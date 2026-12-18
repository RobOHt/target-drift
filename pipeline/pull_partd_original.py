"""Pull a therapeutic-area slice of "Medicare Part D Prescribers - by Provider
and Drug" from the data.cms.gov data API, one year at a time, into gzipped
NDJSON files, with retries, exponential backoff and a per-request log.

Usage:
  python -I pull_partd_slice.py <out_dir> [--years 2019,2020,...]
         [--generics "Semaglutide,Tirzepatide,..."] [--workers 4] [--size 5000]

API facts this relies on (checked 2026-12-17):
  * GET https://data.cms.gov/data-api/v1/dataset/<uuid>/data?size=&offset=
  * GET .../data/stats with the same filters returns {"found_rows", "total_rows"}
  * JSON:API style filters, e.g. an IN condition on Gnrc_Name
  * documented max page size is 5000 rows (observed cap is 6500)
"""
import argparse
import csv
import gzip
import json
import math
import os
import random
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

sys.stdout.reconfigure(encoding="utf-8")

API = "https://data.cms.gov/data-api/v1/dataset"
UA = {"User-Agent": "research-script/1.0", "Accept-Encoding": "gzip"}
YEAR_UUID = {  # "Medicare Part D Prescribers - by Provider and Drug", per data year
    2013: "c6905d43-45de-470d-897c-9ed8e75e256d",
    2014: "0779bc8d-18dd-40b8-9d61-7addc8b0daf1",
    2015: "1d650894-8afe-4056-ba31-a85cb0e3cee6",
    2016: "25106f9d-0eb8-4ba7-b237-486ee87d910a",
    2017: "05f108dd-76c4-49f4-9fdc-788d8f4251ec",
    2018: "802fe556-311f-4962-8d75-d5f4ff405884",
    2019: "2a6705e6-7a1e-460c-ba22-35249a531918",
    2020: "7795fe20-e80e-435a-a9ed-d2d65e05feeb",
    2021: "f68114ed-f854-4ffc-9c6e-ed78b5e2f8d0",
    2022: "b101b457-ffa4-49bb-8fd9-27c1266086e2",
    2023: "e54db557-cd82-4e91-a0fe-61aad5865d69",
    2024: "d5aa71a8-dcc0-4570-8bcf-bd39deac69fe",
}
GLP1 = [
    "Semaglutide", "Tirzepatide", "Dulaglutide", "Liraglutide", "Exenatide",
    "Exenatide Microspheres", "Lixisenatide", "Insulin Glargine/Lixisenatide",
    "Insulin Degludec/Liraglutide",
]
RETRYABLE = {408, 425, 429, 500, 502, 503, 504}
log_lock = threading.Lock()


def filter_params(generics):
    p = [("filter[g][condition][path]", "Gnrc_Name"),
         ("filter[g][condition][operator]", "IN")]
    p += [("filter[g][condition][value][]", g) for g in generics]
    return p


def fetch_json(url, log, tag, max_attempts=7):
    """GET url and parse JSON, retrying transient failures with capped
    exponential backoff plus jitter, honouring Retry-After when present."""
    for attempt in range(1, max_attempts + 1):
        t0 = time.perf_counter()
        status, nbytes, err, retry_after = None, 0, "", None
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as resp:
                status = resp.status
                raw = resp.read()
                nbytes = len(raw)
                if resp.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
                data = json.loads(raw.decode("utf-8"))
            with log_lock:
                log.writerow([tag, attempt, status, nbytes, f"{time.perf_counter()-t0:.3f}", ""])
            return data
        except urllib.error.HTTPError as e:
            status, err = e.code, f"HTTPError {e.code}"
            retry_after = e.headers.get("Retry-After")
            if e.code not in RETRYABLE:
                with log_lock:
                    log.writerow([tag, attempt, status, nbytes, f"{time.perf_counter()-t0:.3f}", err])
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, json.JSONDecodeError, OSError) as e:
            err = f"{type(e).__name__}: {e}"[:200]
        with log_lock:
            log.writerow([tag, attempt, status, nbytes, f"{time.perf_counter()-t0:.3f}", err])
        if attempt == max_attempts:
            raise RuntimeError(f"giving up on {tag} after {attempt} attempts: {err}")
        if retry_after and retry_after.isdigit():
            delay = float(retry_after)
        else:
            delay = min(30.0, 1.0 * 2 ** (attempt - 1)) * (0.5 + random.random())
        time.sleep(delay)


def pull_year(year, generics, out_dir, workers, size, log):
    uuid = YEAR_UUID[year]
    fp = filter_params(generics)
    stats = fetch_json(f"{API}/{uuid}/data/stats?" + urllib.parse.urlencode(fp), log, f"{year}:stats")
    found = int(stats["found_rows"])
    pages = math.ceil(found / size)
    print(f"{year}: {found} rows -> {pages} pages of {size}", flush=True)
    results = {}
    t0 = time.perf_counter()

    def one(page):
        offset = page * size
        expected = min(size, found - offset)
        q = urllib.parse.urlencode(fp + [("size", size), ("offset", offset)])
        for check in range(3):
            rows = fetch_json(f"{API}/{uuid}/data?{q}", log, f"{year}:offset={offset}")
            if len(rows) == expected:
                return page, rows
            with log_lock:
                log.writerow([f"{year}:offset={offset}", f"check{check}", "short", len(rows), "", f"expected {expected}"])
        raise RuntimeError(f"{year} offset {offset}: got {len(rows)} rows, expected {expected}")

    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(one, p) for p in range(pages)]
        for f in as_completed(futs):
            page, rows = f.result()
            results[page] = rows
    path = os.path.join(out_dir, f"partd_prov_drug_{year}.ndjson.gz")
    n = 0
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        for page in range(pages):
            for r in results[page]:
                r["year"] = year
                fh.write(json.dumps(r, separators=(",", ":")) + "\n")
                n += 1
    secs = time.perf_counter() - t0
    print(f"{year}: wrote {n} rows to {path} in {secs:.1f}s", flush=True)
    return {"year": year, "uuid": uuid, "found_rows": found, "written": n,
            "pages": pages, "seconds": round(secs, 1)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out_dir")
    ap.add_argument("--years", default="2019,2020,2021,2022,2023,2024")
    ap.add_argument("--generics", default=",".join(GLP1))
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--size", type=int, default=5000)
    a = ap.parse_args()
    os.makedirs(a.out_dir, exist_ok=True)
    generics = [g.strip() for g in a.generics.split(",") if g.strip()]
    log_path = os.path.join(a.out_dir, "request_log.csv")
    summary = []
    with open(log_path, "a", newline="", encoding="utf-8") as lf:
        log = csv.writer(lf)
        if lf.tell() == 0:
            log.writerow(["tag", "attempt", "status", "bytes", "seconds", "error"])
        for y in [int(x) for x in a.years.split(",")]:
            summary.append(pull_year(y, generics, a.out_dir, a.workers, a.size, log))
            lf.flush()
    with open(os.path.join(a.out_dir, "pull_summary.json"), "w", encoding="utf-8") as fh:
        json.dump({"generics": generics, "workers": a.workers, "size": a.size,
                   "years": summary}, fh, indent=2)
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
