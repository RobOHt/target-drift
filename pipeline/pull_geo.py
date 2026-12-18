"""Download "Medicare Part D Prescribers - by Geography and Drug" CSVs from data.cms.gov into
<out>/geo_<year>.csv, the files pipeline/build_data.py reads for unsuppressed national and state totals.

Usage
  python -I pipeline/pull_geo.py                       # data years 2019 to 2024 into data/raw/geo
  python -I pipeline/pull_geo.py --years 2024 --force  # download again even if the file looks current
  python -I pipeline/pull_geo.py --dry-run             # resolve URLs and sizes, download nothing

How
  * The download URL and the expected byte size come from the dataset-resources API:
    GET <base>/dataset-resources/<uuid> returns {"data": [{"name", "fileSize", "downloadURL"}]}, with
    exactly one CSV for these datasets. If that API cannot be reached, the URL and size measured on
    2026-12-17 (KNOWN below) are used instead, with a warning; --known uses them without asking.
  * The CSV is requested with Accept-Encoding: gzip (about 5 MB on the wire instead of 14 MB) and
    decoded. The client checks Content-Length and the gzip trailer, then the decoded size must equal
    the expected size and the header must name the columns the build uses; a wrong size counts as a
    failed attempt and is retried. Retries are the same as pull_partd.py: 408, 425, 429, 5xx, connection
    resets, timeouts, capped exponential backoff with full jitter, Retry-After honoured.
  * The file is written atomically (temp file, fsync, rename): geo_<year>.csv is either the previous
    file or the complete new one. A file that already has the expected size is skipped unless --force.
  * Every HTTP attempt is logged to <out>/pull_requests.csv (ts, url, status, attempt, bytes, ms, note);
    <out>/pull_geo_summary.json records url, size, sha256 and where the expected size came from.

Exit status: 0 done, 1 a download failed for good, 2 bad arguments.
Standard library only.
"""
from __future__ import annotations

import argparse
import csv
import io
import os
import sys
from dataclasses import dataclass
from typing import Any, Callable, Mapping, Sequence

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:  # python -I leaves the script's folder off sys.path
    sys.path.insert(0, HERE)

from pull_partd import (  # noqa: E402  (shared, tested HTTP client and file helpers)
    API_BASE, AtomicFile, BadResponse, HttpClient, PullError, RequestLog, RetryPolicy, file_sha256,
    read_json, utc_now, write_json,
)

DEFAULT_YEARS = (2019, 2020, 2021, 2022, 2023, 2024)
SUMMARY_FILE = "pull_geo_summary.json"
LOG_FILE = "pull_requests.csv"
# Columns pipeline/build_data.py reads from these files.
REQUIRED_COLUMNS = ("Prscrbr_Geo_Lvl", "Prscrbr_Geo_Desc", "Brnd_Name", "Gnrc_Name", "Tot_Prscrbrs", "Tot_Clms")


@dataclass(frozen=True)
class GeoSource:
    uuid: str
    url: str
    size: int
    sha256: str = ""  # of the copy downloaded on 2026-12-17, for the record; not required to match


# Measured 2026-12-17 from https://data.cms.gov/data.json and the dataset-resources API. The sizes equal
# the files in data/raw/geo used for the shipped data; sha256 is of those files.
KNOWN: dict[int, GeoSource] = {
    2019: GeoSource("73a6335e-f16f-4c81-a84b-6b5a986e2bf8",
                    "https://data.cms.gov/sites/default/files/2021-08/MUP_DPR_RY21_P04_V10_DY19_Geo.csv",
                    14012690, "d87977e5aed2ba7c862165bba0a32e844823ecd1f8cbeebe52a8bcd4f1892e01"),
    2020: GeoSource("83891e77-99cf-4865-b60a-97703b916e09",
                    "https://data.cms.gov/sites/default/files/2022-07/ca71b7df-4d48-4c2d-aded-2ca22285739c/"
                    "MUP_DPR_RY22_P04_V10_DY20_Geo.csv",
                    14111847, "28a7f5558435ac99cb98b113ad054e54cb4fa487b623ae55dc89f6b152a9f57b"),
    2021: GeoSource("7dda2a9d-034a-446a-b4b3-e1254e0127b2",
                    "https://data.cms.gov/sites/default/files/2023-04/3d3ebd5b-b4bf-45b4-876d-afa7916d1b72/"
                    "MUP_DPR_RY23_P04_V10_DY21_Geo.csv",
                    13917671, "e345008b016df5d1e7362f82a0139a57f2d42ceae8f37c3ddc981168c9286535"),
    2022: GeoSource("1fc57194-a51d-4864-aee6-de0889488151",
                    "https://data.cms.gov/sites/default/files/2024-05/410ed206-d782-4dba-b442-6bcd45ae2016/"
                    "MUP_DPR_RY24_P04_V10_DY22_Geo.csv",
                    14020859, "a26588a60a1e6dbb1d39b83d750ed68029b76d35bb08bd72a418172eca867f87"),
    2023: GeoSource("3463648b-1971-478d-84ca-80cadc758153",
                    "https://data.cms.gov/sites/default/files/2025-04/9fe6b8a6-0cb9-4b7c-9760-87800da010a8/"
                    "MUP_DPR_RY25_P04_V10_DY23_Geo.csv",
                    14091098, "876ff262c8a3eb0b8fca312f2004f14d42a8bfd01829e0695d64e34b5191f4f8"),
    2024: GeoSource("c8ea3f8e-3a09-4fea-86f2-8902fb4b0920",
                    "https://data.cms.gov/sites/default/files/2026-05/3e80b44e-5a87-4414-959a-b6a7c8c18720/"
                    "MUP_DPR_RY26_P04_V10_DY24_Geo.csv",
                    14255746, "c84a834ffb34fa1e46c6b8566d1e89d87f40390120393342e050f7203ef3ed68"),
}


def geo_file(year: int) -> str:
    return f"geo_{year}.csv"


def resolve(client: HttpClient, base: str, year: int, source: GeoSource) -> tuple[str, int]:
    """(download URL, expected bytes) of the dataset's CSV from the dataset-resources API."""

    def check(data: Any) -> str:
        items = data.get("data") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise BadResponse(f"dataset-resources: unexpected reply {str(data)[:120]}")
        return ""

    data = client.get_json(f"{base.rstrip('/')}/dataset-resources/{source.uuid}", check)
    csvs = [r for r in data["data"]
            if isinstance(r, dict) and str(r.get("downloadURL", "")).split("?")[0].lower().endswith(".csv")]
    if len(csvs) != 1:
        raise PullError(f"{year}: dataset-resources lists {len(csvs)} CSV files for {source.uuid}, expected one")
    try:
        return str(csvs[0]["downloadURL"]), int(csvs[0]["fileSize"])
    except (KeyError, TypeError, ValueError):
        raise PullError(f"{year}: dataset-resources entry lacks downloadURL or fileSize: {csvs[0]}") from None


def check_csv(body: bytes, expected_size: int) -> str:
    """Fail the attempt unless body is the expected number of bytes and starts with the columns the
    build needs. A wrong size is retried (a cut transfer); a wrong header is not (a different file)."""
    if len(body) != expected_size:
        raise BadResponse(f"got {len(body):,} bytes, expected {expected_size:,}")
    first_line = body[:65536].split(b"\n", 1)[0].decode("utf-8-sig", "replace")
    header = next(csv.reader(io.StringIO(first_line)), [])
    missing = [c for c in REQUIRED_COLUMNS if c not in header]
    if missing:
        raise BadResponse(f"not the expected CSV: header lacks {missing}", retryable=False)
    return ""


def pull_geo(years: Sequence[int], out_dir: str, *, client: HttpClient, base_url: str = API_BASE,
             known: Mapping[int, GeoSource] = KNOWN, use_api: bool = True, force: bool = False,
             dry_run: bool = False, say: Callable[[str], None] = print) -> list[dict]:
    results = []
    for year in years:
        source = known.get(year)
        if source is None:
            raise PullError(f"{year}: no dataset uuid known for the Geography and Drug file")
        url, size, size_from = source.url, source.size, "known (2026-12-17)"
        if use_api:
            try:
                url, size = resolve(client, base_url, year, source)
                size_from = "dataset-resources"
            except PullError as e:
                say(f"{year}: warning: dataset-resources failed ({e}); using the URL and size measured on 2026-12-17")
        dest = os.path.join(out_dir, geo_file(year))
        have = os.path.getsize(dest) if os.path.exists(dest) else None
        if have == size and not force:
            say(f"{year}: up to date, {dest} has the expected {size:,} bytes ({size_from})")
            results.append({"year": year, "file": geo_file(year), "bytes": size, "skipped": True})
            continue
        state = "missing" if have is None else f"{have:,} bytes on disk"
        say(f"{year}: {state}; downloading {size:,} bytes ({size_from}) from {url}")
        if dry_run:
            results.append({"year": year, "url": url, "bytes": size, "size_from": size_from, "dry_run": True})
            continue
        body = client.get_bytes(url, lambda b, size=size: check_csv(b, size))
        with AtomicFile(dest) as f:
            f.write(body)
            f.commit()
        digest = file_sha256(dest)
        if source.size == size and source.sha256 and digest != source.sha256:
            say(f"{year}: note: same size as the 2026-12-17 copy but different content (sha256 {digest[:12]})")
        entry = {"year": year, "uuid": source.uuid, "url": url, "file": geo_file(year), "bytes": size,
                 "size_from": size_from, "sha256": digest, "retrieved_at": utc_now()}
        summary_path = os.path.join(out_dir, SUMMARY_FILE)
        summary = read_json(summary_path) or {}
        kept = [y for y in summary.get("years", []) if y.get("year") != year]
        summary["years"] = sorted(kept + [entry], key=lambda y: y["year"])
        write_json(summary_path, summary)
        say(f"{year}: wrote {dest} ({size:,} bytes, sha256 {digest[:12]})")
        results.append(entry)
    return results


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="pull_geo.py", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", default=os.path.join("data", "raw", "geo"), help="output folder (default %(default)s)")
    p.add_argument("--years", default=",".join(map(str, DEFAULT_YEARS)), help="comma separated data years")
    p.add_argument("--known", action="store_true", help="use the URLs and sizes measured on 2026-12-17")
    p.add_argument("--force", action="store_true", help="download even if the file has the expected size")
    p.add_argument("--dry-run", action="store_true", help="resolve URLs and sizes; download nothing")
    p.add_argument("--base-url", default=API_BASE, help="API root for dataset-resources")
    p.add_argument("--attempts", type=int, default=7)
    p.add_argument("--timeout", type=float, default=120.0)
    p.add_argument("--deadline", type=float, default=600.0)
    p.add_argument("--backoff-base", type=float, default=1.0)
    p.add_argument("--backoff-cap", type=float, default=60.0)
    p.add_argument("--max-retry-after", type=float, default=300.0)
    p.add_argument("--log", help=f"request log CSV (default <out>/{LOG_FILE})")
    a = p.parse_args(argv)
    try:
        years = [int(y) for y in a.years.split(",") if y.strip()]
    except ValueError:
        p.error(f"--years wants comma separated years, got {a.years!r}")
    if not years or a.attempts < 1 or a.timeout <= 0 or a.deadline <= 0:
        p.error("--years must not be empty; --attempts, --timeout and --deadline must be positive")
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):
            pass

    def say(msg: str) -> None:
        print(msg, flush=True)

    log = RequestLog(None if a.dry_run else (a.log or os.path.join(a.out, LOG_FILE)))
    policy = RetryPolicy(attempts=a.attempts, base=a.backoff_base, cap=a.backoff_cap,
                         max_retry_after=a.max_retry_after, timeout=a.timeout, deadline=a.deadline)
    try:
        pull_geo(years, a.out, client=HttpClient(policy, log), base_url=a.base_url, use_api=not a.known,
                 force=a.force, dry_run=a.dry_run, say=say)
    except PullError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    finally:
        log.close()
    if a.dry_run:
        say("dry run: nothing was written")
    return 0


if __name__ == "__main__":
    sys.exit(main())
