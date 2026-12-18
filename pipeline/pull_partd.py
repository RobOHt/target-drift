"""Pull "Medicare Part D Prescribers - by Provider and Drug" from the data.cms.gov data API.

For each data year this writes <out>/partd_prov_drug_<year>.ndjson.gz: one JSON object per line, the
row exactly as the API returned it (every value a string) plus "year": <int>, and records the pull in
<out>/pull_summary.json, which pipeline/build_data.py checks its row counts against.

Usage
  python -I pipeline/pull_partd.py                          # the nine GLP-1/GIP generics, 2019 to 2024
  python -I pipeline/pull_partd.py --years 2024 --dry-run   # counts and page plan, nothing downloaded
  python -I pipeline/pull_partd.py --years 2023,2024 --column Brnd_Name --values Ozempic,Mounjaro
  python -I pipeline/pull_partd.py --years 2024 --values Exenatide --where Prscrbr_State_Abrvtn=OH

What the API does, and how this script copes (measured 2026-12-17, see docs/agents/pipeline.md)
  * GET <base>/dataset/<uuid>/data?size=&offset= returns a JSON array of row objects, and
    <base>/dataset/<uuid>/data/stats with the same filter returns {"found_rows", "total_rows"}.
  * A page size above 6500 is cut to 6500 with HTTP 200 and nothing says so, and a page can come back
    short. So the plan comes from found_rows, never from a short page: page i covers
    [i * size, min((i + 1) * size, found_rows)), and when a reply is short the rest of the page is
    requested from where it stopped. After the last page, a probe at offset found_rows must be empty.
  * A condition on a column that does not exist is ignored: found_rows comes back equal to
    total_rows. With a filter set, that is refused instead of downloading 25 million rows.
  * No rate limit is documented. The client still keeps at most --workers requests in flight, retries
    408, 425, 429, 5xx, connection resets, truncated bodies and timeouts with capped exponential
    backoff and full jitter, and honours Retry-After (seconds or an HTTP date) by pausing every
    worker, not only the one that was told. After --attempts tries it stops with an error that names
    the URL and the last failure.

Files
  <out>/.parts/<year>-<fingerprint>/page-NNNNN.ndjson.gz
      one per finished page, written atomically (temp file, fsync, rename), so a rerun after a crash
      or a failure fetches only the missing pages. The fingerprint covers the source, dataset,
      filter, page size, found_rows and total_rows: when any of them changes, old parts are ignored.
  <out>/partd_prov_drug_<year>.ndjson.gz
      merged only when the row count equals found_rows, no key (Prscrbr_NPI, Brnd_Name, Gnrc_Name)
      repeats and every row meets the filter; written atomically. Parts are deleted after a verified
      merge unless --keep-parts. A year whose file matches its summary entry is skipped on rerun.
  <out>/pull_requests.csv   every HTTP attempt: ts, url, status, attempt, bytes, ms, note
  <out>/pull_summary.json   one entry per year, merged with the entries already there

Run one pull at a time per output folder. Exit status: 0 done, 1 a request failed for good,
2 bad arguments, 3 the data did not verify, 130 interrupted (finished pages are kept).

Standard library only, so it runs anywhere Python 3.9 or later does.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import email.utils
import gzip
import hashlib
import http.client
import json
import math
import os
import random
import shutil
import socket
import ssl
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from concurrent.futures import CancelledError, ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Sequence

API_BASE = "https://data.cms.gov/data-api/v1"
USER_AGENT = "partd-pull/1.0 (python-urllib)"
# "Medicare Part D Prescribers - by Provider and Drug": one data.cms.gov dataset per data year.
YEAR_UUID = {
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
DEFAULT_YEARS = (2019, 2020, 2021, 2022, 2023, 2024)
GLP1_GENERICS = (
    "Semaglutide", "Tirzepatide", "Dulaglutide", "Liraglutide", "Exenatide",
    "Exenatide Microspheres", "Lixisenatide", "Insulin Glargine/Lixisenatide",
    "Insulin Degludec/Liraglutide",
)
ROW_KEY = ("Prscrbr_NPI", "Brnd_Name", "Gnrc_Name")  # unique per row of this dataset
DOCUMENTED_MAX_PAGE = 5000  # the API documentation; larger sizes are silently cut to 6500
MAX_WORKERS = 16
RETRY_STATUSES = frozenset({408, 425, 429, *range(500, 600)})
LOG_FIELDS = ("ts", "url", "status", "attempt", "bytes", "ms", "note")
SUMMARY_FILE = "pull_summary.json"
LOG_FILE = "pull_requests.csv"
CHUNK = 1 << 16
KEY_SEP = chr(31)  # ASCII unit separator: cannot occur in CMS text values


# --------------------------------------------------------------------------- errors


class PullError(RuntimeError):
    """A request failed for good: retries used up, or an answer that retrying cannot fix."""


class VerificationError(PullError):
    """The rows do not add up: wrong count, a repeated key, a row outside the filter."""


class Cancelled(PullError):
    """The run was stopped (another page failed for good, or Ctrl-C) while this request waited."""


class BadResponse(Exception):
    """One attempt failed. `retryable` says whether another attempt can help."""

    def __init__(self, message: str, *, status: int | None = None, retryable: bool = True,
                 retry_after: float | None = None, nbytes: int = 0):
        super().__init__(message)
        self.status = status
        self.retryable = retryable
        self.retry_after = retry_after
        self.nbytes = nbytes


# --------------------------------------------------------------------------- retry policy


def parse_retry_after(value: str | None, now: float | None = None) -> float | None:
    """Seconds to wait from a Retry-After header: delta-seconds ("120") or an HTTP date
    ("Wed, 21 Oct 2026 07:28:00 GMT"). None when absent or unreadable; never negative."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        seconds = float(text)
    except ValueError:
        pass
    else:
        return seconds if math.isfinite(seconds) and seconds >= 0 else None
    try:
        when = email.utils.parsedate_to_datetime(text)
    except (TypeError, ValueError, IndexError, OverflowError):
        return None
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=dt.timezone.utc)
    current = time.time() if now is None else now
    return max(0.0, when.timestamp() - current)


@dataclass(frozen=True)
class RetryPolicy:
    """How hard to try. Times are seconds.

    attempts         tries per request, the first one included
    base, cap        backoff before retry n is uniform(0, min(cap, base * 2 ** (n - 1))): capped
                     exponential backoff with full jitter
    max_retry_after  the longest Retry-After honoured; a longer one stops the run with a clear error
    timeout          socket timeout for connecting and for each read
    deadline         total time for one attempt, body included (checked between reads, so the
                     worst case is deadline + timeout)
    """

    attempts: int = 7
    base: float = 1.0
    cap: float = 60.0
    max_retry_after: float = 300.0
    timeout: float = 120.0
    deadline: float = 600.0

    def backoff(self, attempt: int, rng: random.Random) -> float:
        return rng.uniform(0.0, min(self.cap, self.base * 2.0 ** min(attempt - 1, 62)))


class Gate:
    """A pause shared by all workers: a Retry-After seen by one worker holds back every worker's
    next request until it has passed. cancel() wakes every waiter with Cancelled."""

    def __init__(self) -> None:
        self._until = 0.0
        self._lock = threading.Lock()
        self._cancel = threading.Event()

    def pause(self, seconds: float) -> None:
        with self._lock:
            self._until = max(self._until, time.monotonic() + seconds)

    def cancel(self) -> None:
        self._cancel.set()

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def sleep(self, seconds: float) -> None:
        if self._cancel.wait(max(0.0, seconds)):
            raise Cancelled("run cancelled")

    def wait(self) -> None:
        while True:
            if self._cancel.is_set():
                raise Cancelled("run cancelled")
            with self._lock:
                remaining = self._until - time.monotonic()
            if remaining <= 0:
                return
            self.sleep(remaining)


# --------------------------------------------------------------------------- request log


class RequestLog:
    """Append-only CSV with one row per HTTP attempt; thread safe; flushed per row so that a crash
    keeps it. path=None keeps only the counters (dry runs)."""

    def __init__(self, path: str | None = None):
        self.path = path
        self.attempts = 0
        self.failures = 0
        self._lock = threading.Lock()
        self._fh = None
        if path:
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
            if os.path.exists(path) and os.path.getsize(path) > 0:
                with open(path, encoding="utf-8", newline="") as fh:
                    header = next(csv.reader(fh), [])
                if tuple(header) != LOG_FIELDS:
                    raise PullError(f"{path} has columns {header}, expected {list(LOG_FIELDS)}; "
                                    "pass another --log path")
                new = False
            else:
                new = True
            self._fh = open(path, "a", encoding="utf-8", newline="")
            self._csv = csv.writer(self._fh)
            if new:
                self._csv.writerow(LOG_FIELDS)
                self._fh.flush()

    def write(self, *, ts: str, url: str, status: int | None, attempt: int, nbytes: int, ms: int,
              note: str, ok: bool) -> None:
        with self._lock:
            self.attempts += 1
            self.failures += 0 if ok else 1
            if self._fh is not None:
                self._csv.writerow([ts, url, "" if status is None else status, attempt, nbytes, ms, note])
                self._fh.flush()

    def close(self) -> None:
        with self._lock:
            if self._fh is not None:
                self._fh.close()
                self._fh = None


# --------------------------------------------------------------------------- HTTP client


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _error_snippet(err: urllib.error.HTTPError) -> str:
    """The start of an error body, for the message; never raises. Closes the response."""
    try:
        raw = err.read(2048) or b""
        if err.headers is not None and (err.headers.get("Content-Encoding") or "").lower() == "gzip":
            raw = zlib.decompressobj(zlib.MAX_WBITS | 16).decompress(raw)
        text = " ".join(raw.decode("utf-8", "replace").split())[:120]
    except Exception:
        return ""
    finally:
        try:
            err.close()
        except Exception:
            pass
    return f": {text}" if text else ""


class HttpClient:
    """GET with retries, shared by all workers of a run. Asks for gzip and decodes it; checks the
    body against Content-Length and the gzip trailer, so a cut connection is a retry, not data."""

    def __init__(self, policy: RetryPolicy | None = None, log: RequestLog | None = None, *,
                 gate: Gate | None = None, rng: random.Random | None = None,
                 user_agent: str = USER_AGENT, opener: urllib.request.OpenerDirector | None = None):
        self.policy = policy or RetryPolicy()
        self.log = log or RequestLog(None)
        self.gate = gate or Gate()
        self.rng = rng or random.Random()
        self.user_agent = user_agent
        self.opener = opener or urllib.request.build_opener()

    def get_json(self, url: str, check: Callable[[Any], str] | None = None) -> Any:
        """GET and parse JSON. check(data) may raise BadResponse to fail the attempt, or return a
        note for the log (for example "short page")."""

        def parse(body: bytes) -> tuple[Any, str]:
            try:
                data = json.loads(body.decode("utf-8"))
            except ValueError as e:  # UnicodeDecodeError and JSONDecodeError
                raise BadResponse(f"body is not JSON ({type(e).__name__}: {str(e)[:80]})") from None
            return data, (check(data) if check else "")

        return self.request(url, parse)

    def get_bytes(self, url: str, check: Callable[[bytes], str] | None = None) -> bytes:
        return self.request(url, lambda body: (body, check(body) if check else ""))

    def request(self, url: str, parse: Callable[[bytes], tuple[Any, str]]) -> Any:
        policy = self.policy
        last: BadResponse | None = None
        for attempt in range(1, policy.attempts + 1):
            self.gate.wait()
            ts, t0 = utc_now(), time.monotonic()
            status, nbytes = None, 0
            try:
                status, nbytes, body = self._fetch(url)
                value, note = parse(body)
            except BadResponse as e:
                last = e
                status = e.status if e.status is not None else status
                nbytes = e.nbytes or nbytes
                self.log.write(ts=ts, url=url, status=status, attempt=attempt, nbytes=nbytes,
                               ms=round((time.monotonic() - t0) * 1000), note=str(e), ok=False)
            else:
                self.log.write(ts=ts, url=url, status=status, attempt=attempt, nbytes=nbytes,
                               ms=round((time.monotonic() - t0) * 1000), note=note, ok=True)
                return value
            if not last.retryable:
                raise PullError(f"GET {url} failed: {last} (not retryable)") from last
            if attempt == policy.attempts:
                break
            if last.retry_after is not None:
                if last.retry_after > policy.max_retry_after:
                    raise PullError(f"GET {url}: the server asked to wait {last.retry_after:.0f} s "
                                    f"(Retry-After), more than the {policy.max_retry_after:.0f} s allowed; "
                                    "try again later") from last
                self.gate.pause(last.retry_after)
                delay = last.retry_after + self.rng.uniform(0.0, min(1.0, policy.base))
            else:
                delay = policy.backoff(attempt, self.rng)
            self.gate.sleep(delay)
        raise PullError(f"GET {url} failed after {policy.attempts} attempts; last error: {last}") from last

    def _fetch(self, url: str) -> tuple[int, int, bytes]:
        """One GET. Returns (status, bytes on the wire, decoded body) or raises BadResponse."""
        req = urllib.request.Request(url, headers={
            "User-Agent": self.user_agent, "Accept-Encoding": "gzip", "Accept": "*/*"})
        deadline = time.monotonic() + self.policy.deadline
        try:
            with self.opener.open(req, timeout=self.policy.timeout) as resp:
                return self._read(resp, deadline)
        except urllib.error.HTTPError as e:
            retry_after = parse_retry_after(e.headers.get("Retry-After")) if e.headers else None
            raise BadResponse(f"HTTP {e.code} {e.reason}{_error_snippet(e)}", status=e.code,
                              retryable=e.code in RETRY_STATUSES, retry_after=retry_after) from None
        except BadResponse:
            raise
        except (TimeoutError, socket.timeout):
            raise BadResponse(f"timeout: no data for {self.policy.timeout:g} s") from None
        except urllib.error.URLError as e:
            if isinstance(e.reason, ssl.SSLCertVerificationError):
                raise BadResponse(f"TLS certificate rejected: {e.reason}", retryable=False) from None
            if isinstance(e.reason, (TimeoutError, socket.timeout)):
                raise BadResponse(f"timeout connecting ({self.policy.timeout:g} s)") from None
            raise BadResponse(f"connection failed: {e.reason}") from None
        except http.client.IncompleteRead as e:
            raise BadResponse(f"truncated body: {len(e.partial)} bytes read", nbytes=len(e.partial)) from None
        except (ConnectionError, http.client.HTTPException, OSError, EOFError, zlib.error) as e:
            # ConnectionResetError, RemoteDisconnected, BadStatusLine, ssl.SSLError, a corrupt gzip body
            raise BadResponse(f"{type(e).__name__}: {e}") from None

    def _read(self, resp: http.client.HTTPResponse, deadline: float) -> tuple[int, int, bytes]:
        status = resp.status
        encoding = (resp.headers.get("Content-Encoding") or "").strip().lower()
        if encoding not in ("", "identity", "gzip"):
            raise BadResponse(f"unsupported Content-Encoding {encoding!r}", status=status, retryable=False)
        inflater = zlib.decompressobj(zlib.MAX_WBITS | 16) if encoding == "gzip" else None
        length = resp.headers.get("Content-Length")
        # read1 makes at most one recv per call, so a body that trickles in cannot outlast the deadline
        # (read(n) would block until n bytes or the end of the body arrived).
        read = getattr(resp, "read1", resp.read)
        parts, wire = [], 0
        while True:
            if time.monotonic() > deadline:
                raise BadResponse(f"deadline: body incomplete after {self.policy.deadline:g} s",
                                  status=status, nbytes=wire)
            chunk = read(CHUNK)
            if not chunk:
                break
            wire += len(chunk)
            parts.append(inflater.decompress(chunk) if inflater else chunk)
        # read(amt) returns b"" when the peer closes early instead of raising, so compare ourselves.
        if length is not None and length.strip().isdigit() and int(length) != wire:
            raise BadResponse(f"truncated body: {wire} of {int(length)} bytes", status=status, nbytes=wire)
        if inflater is not None:
            parts.append(inflater.flush())
            if not inflater.eof:
                raise BadResponse("truncated gzip body", status=status, nbytes=wire)
        return status, wire, b"".join(parts)


# --------------------------------------------------------------------------- files


def replace_file(src: str, dst: str, tries: int = 10) -> None:
    """os.replace, retried briefly on Windows where a virus scanner may hold a new file open."""
    for i in range(tries):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if i == tries - 1:
                raise
            time.sleep(0.05 * (i + 1))


class AtomicFile:
    """Write `path` through a temp file in the same folder. commit() flushes, fsyncs and renames it
    over `path`, so readers, and a rerun after a crash, see the old file or the whole new one, never
    part of one. Leaving the block without commit() deletes the temp file. gzip output has no name
    or time in its header, so the same content gives the same bytes."""

    def __init__(self, path: str, *, gzip_level: int | None = None):
        self.path = path
        self.gzip_level = gzip_level
        self.committed = False
        self._tmp = ""
        self._raw: Any = None
        self._gz: gzip.GzipFile | None = None

    def __enter__(self) -> "AtomicFile":
        folder = os.path.dirname(os.path.abspath(self.path))
        os.makedirs(folder, exist_ok=True)
        fd, self._tmp = tempfile.mkstemp(prefix=os.path.basename(self.path) + ".", suffix=".tmp", dir=folder)
        self._raw = os.fdopen(fd, "wb")
        if self.gzip_level is not None:
            self._gz = gzip.GzipFile(filename="", mode="wb", fileobj=self._raw,
                                     compresslevel=self.gzip_level, mtime=0)
        return self

    def write(self, data: bytes) -> None:
        (self._gz if self._gz is not None else self._raw).write(data)

    def commit(self) -> None:
        if self._gz is not None:
            self._gz.close()
        self._raw.flush()
        os.fsync(self._raw.fileno())
        self._raw.close()
        replace_file(self._tmp, self.path)
        self.committed = True

    def __exit__(self, *exc: Any) -> None:
        if self.committed:
            return
        for f in (self._gz, self._raw):
            try:
                if f is not None:
                    f.close()
            except Exception:
                pass
        try:
            os.unlink(self._tmp)
        except OSError:
            pass


def write_json(path: str, data: Any) -> None:
    with AtomicFile(path) as f:
        f.write((json.dumps(data, indent=2) + "\n").encode("utf-8"))
        f.commit()


def read_json(path: str) -> Any:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return None


def file_sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# --------------------------------------------------------------------------- filters and URLs

OPERATORS = frozenset({"=", "<>", ">", ">=", "<", "<=", "STARTS_WITH", "CONTAINS", "ENDS_WITH",
                       "IN", "NOT IN", "BETWEEN", "NOT BETWEEN", "IS NULL", "IS NOT NULL"})
LIST_OPERATORS = frozenset({"IN", "NOT IN", "BETWEEN", "NOT BETWEEN"})
NO_VALUE_OPERATORS = frozenset({"IS NULL", "IS NOT NULL"})
CHECKABLE_OPERATORS = frozenset({"=", "<>", "IN", "NOT IN"})


def _fold(value: Any) -> str:
    return str(value).strip().casefold()


@dataclass(frozen=True)
class Condition:
    """One JSON:API filter condition of the CMS data API, for example
    Condition("Gnrc_Name", "IN", ("Semaglutide", "Tirzepatide")). Conditions are ANDed."""

    path: str
    operator: str = "IN"
    values: tuple = ()

    def __post_init__(self) -> None:
        op = " ".join(str(self.operator).upper().split())
        values = tuple(str(v) for v in self.values)
        object.__setattr__(self, "operator", op)
        object.__setattr__(self, "values", values)
        if not self.path:
            raise ValueError("filter column is empty")
        if op not in OPERATORS:
            raise ValueError(f"unknown operator {self.operator!r}; use one of {sorted(OPERATORS)}")
        n = len(values)
        if op in NO_VALUE_OPERATORS:
            ok = n == 0
        elif op in ("BETWEEN", "NOT BETWEEN"):
            ok = n == 2
        elif op in LIST_OPERATORS:
            ok = n >= 1
        else:
            ok = n == 1
        if not ok:
            raise ValueError(f"{op} on {self.path} cannot take {n} value(s)")
        object.__setattr__(self, "_folded", frozenset(_fold(v) for v in values))

    def params(self, label: str) -> list[tuple[str, str]]:
        base = f"filter[{label}][condition]"
        out = [(f"{base}[path]", self.path), (f"{base}[operator]", self.operator)]
        if self.operator in LIST_OPERATORS:
            out += [(f"{base}[value][]", v) for v in self.values]
        elif self.operator not in NO_VALUE_OPERATORS:
            out.append((f"{base}[value]", self.values[0]))
        return out

    def accepts(self, row: Mapping[str, Any]) -> bool | None:
        """Whether a returned row meets the condition, or None when it cannot be checked here. The
        API compares text case-insensitively, so this does too."""
        if self.operator not in CHECKABLE_OPERATORS:
            return None
        if self.path not in row:
            return False
        inside = _fold(row[self.path]) in self._folded  # type: ignore[attr-defined]
        return inside if self.operator in ("=", "IN") else not inside

    def to_json(self) -> dict:
        return {"path": self.path, "operator": self.operator, "values": list(self.values)}

    def describe(self) -> str:
        if self.operator in LIST_OPERATORS:
            return f"{self.path} {self.operator} ({', '.join(self.values)})"
        return " ".join([self.path, self.operator, *self.values])


def filter_params(conditions: Sequence[Condition]) -> list[tuple[str, str]]:
    # The first label is "g", as in the original pull, so identical page URLs can hit the API's cache.
    params: list[tuple[str, str]] = []
    for i, cond in enumerate(conditions):
        params += cond.params("g" if i == 0 else f"g{i}")
    return params


def stats_url(base: str, uuid: str, conditions: Sequence[Condition]) -> str:
    query = urllib.parse.urlencode(filter_params(conditions))
    return f"{base.rstrip('/')}/dataset/{uuid}/data/stats" + (f"?{query}" if query else "")


def data_url(base: str, uuid: str, conditions: Sequence[Condition], *, size: int, offset: int) -> str:
    query = urllib.parse.urlencode(filter_params(conditions) + [("size", str(size)), ("offset", str(offset))])
    return f"{base.rstrip('/')}/dataset/{uuid}/data?{query}"


# --------------------------------------------------------------------------- API calls


def read_stats(client: HttpClient, url: str) -> tuple[int, int]:
    """(found_rows, total_rows) for a filter."""

    def check(data: Any) -> str:
        try:
            found, total = int(data["found_rows"]), int(data.get("total_rows") or 0)
        except (TypeError, KeyError, ValueError, AttributeError):
            raise BadResponse(f"stats: unexpected reply {str(data)[:120]}") from None
        if found < 0 or total < 0 or (total and found > total):
            raise BadResponse(f"stats: impossible counts found_rows={found} total_rows={total}",
                              retryable=False)
        return ""

    data = client.get_json(url, check)
    return int(data["found_rows"]), int(data.get("total_rows") or 0)


def fetch_page(client: HttpClient, base: str, uuid: str, conditions: Sequence[Condition], *,
               offset: int, expected: int) -> list[dict]:
    """Rows [offset, offset + expected). A short reply is not the end: the rest is requested from
    where it stopped. An empty reply where rows are due is a failed attempt (retried)."""
    rows: list[dict] = []
    while len(rows) < expected:
        want, at = expected - len(rows), offset + len(rows)

        def check(data: Any, want: int = want, at: int = at) -> str:
            if not isinstance(data, list) or not all(isinstance(r, dict) for r in data):
                raise BadResponse("data: expected a JSON array of objects")
            if len(data) > want:
                raise BadResponse(f"data: {len(data)} rows for size={want}", retryable=False)
            if not data:
                raise BadResponse(f"empty page at offset {at:,} where {want:,} rows are due "
                                  "(found_rows may be stale)")
            if len(data) < want:
                return f"short page: {len(data)} of {want} rows, continuing at offset {at + len(data)}"
            return ""

        rows.extend(client.get_json(data_url(base, uuid, conditions, size=want, offset=at), check))
    return rows


def probe_end(client: HttpClient, base: str, uuid: str, conditions: Sequence[Condition], found: int) -> None:
    """Nothing may exist at offset found_rows; rows there mean the dataset changed or stats undercounts."""

    def check(data: Any) -> str:
        if not isinstance(data, list):
            raise BadResponse("data: expected a JSON array")
        return ""

    extra = client.get_json(data_url(base, uuid, conditions, size=1, offset=found), check)
    if extra:
        raise VerificationError(f"rows exist past found_rows={found:,}: the dataset changed during the "
                                "pull or stats undercounts; rerun to start again from fresh counts")


# --------------------------------------------------------------------------- parts and merge


def year_file(year: int) -> str:
    return f"partd_prov_drug_{year}.ndjson.gz"


def part_path(parts_dir: str, page: int) -> str:
    return os.path.join(parts_dir, f"page-{page:05d}.ndjson.gz")


def write_part(path: str, rows: Sequence[dict]) -> None:
    with AtomicFile(path, gzip_level=6) as f:
        for row in rows:
            f.write((json.dumps(row, separators=(",", ":")) + "\n").encode("utf-8"))
        f.commit()


def part_rows(path: str) -> int | None:
    """Rows in a part file, or None when it is missing or unreadable (reading to the end checks
    the gzip CRC)."""
    try:
        with gzip.open(path, "rb") as f:
            return sum(1 for line in f if line.strip())
    except (OSError, EOFError, zlib.error):
        return None


def merge_parts(parts_dir: str, pages: int, found_rows: int, dest: str, *, year: int,
                conditions: Sequence[Condition] = (), key: Sequence[str] = ROW_KEY) -> int:
    """Merge the page parts into dest and return the row count, or raise VerificationError and leave
    dest untouched when a part is missing or unreadable, the rows do not add up to found_rows, a key
    repeats, a row lacks a key column, or a row falls outside the filter. Each line is the row as the
    API sent it plus "year", in compact JSON."""
    checks = [c for c in conditions if c.operator in CHECKABLE_OPERATORS]
    seen: set[str] = set()
    repeated: list[tuple[int, str]] = []
    outside: list[tuple[int, str]] = []
    n_repeated = n_outside = n_keyless = rows = 0
    with AtomicFile(dest, gzip_level=6) as out:
        for page in range(pages):
            path = part_path(parts_dir, page)
            try:
                with gzip.open(path, "rt", encoding="utf-8") as f:
                    for line in f:
                        if not line.strip():
                            continue
                        row = json.loads(line)
                        if key:
                            if any(c not in row for c in key):
                                n_keyless += 1
                            k = KEY_SEP.join(str(row.get(c)) for c in key)
                            if k in seen:
                                n_repeated += 1
                                if len(repeated) < 3:
                                    repeated.append((page, k))
                            else:
                                seen.add(k)
                        for cond in checks:
                            if not cond.accepts(row):
                                n_outside += 1
                                if len(outside) < 3:
                                    outside.append((page, f"{cond.path}={row.get(cond.path)!r}"))
                                break
                        row["year"] = year
                        out.write((json.dumps(row, separators=(",", ":")) + "\n").encode("utf-8"))
                        rows += 1
            except FileNotFoundError:
                raise VerificationError(f"{year}: not merging, page {page} is missing ({path})") from None
            except (OSError, EOFError, zlib.error, ValueError) as e:
                raise VerificationError(f"{year}: not merging, page {page} is unreadable ({e})") from None
        problems = []
        if rows != found_rows:
            problems.append(f"{rows:,} rows in the parts but found_rows is {found_rows:,}")
        if n_repeated:
            problems.append(f"{n_repeated:,} repeated keys {tuple(key)}, first "
                            + ", ".join(f"{tuple(k.split(KEY_SEP))} (page {p})" for p, k in repeated))
        if n_keyless:
            problems.append(f"{n_keyless:,} rows lack a key column")
        if n_outside:
            problems.append(f"{n_outside:,} rows outside the filter, first "
                            + ", ".join(f"{v} (page {p})" for p, v in outside))
        if problems:
            raise VerificationError(f"{year}: not merging into {dest}: " + "; ".join(problems))
        out.commit()
    return rows


# --------------------------------------------------------------------------- the pull


@dataclass
class PullConfig:
    out_dir: str = os.path.join("data", "raw", "partd")
    years: Sequence[int] = DEFAULT_YEARS
    conditions: Sequence[Condition] = (Condition("Gnrc_Name", "IN", GLP1_GENERICS),)
    size: int = DOCUMENTED_MAX_PAGE
    workers: int = 4
    base_url: str = API_BASE
    uuids: Mapping[int, str] = field(default_factory=lambda: dict(YEAR_UUID))
    key: Sequence[str] = ROW_KEY
    max_rows: int = 5_000_000
    keep_parts: bool = False
    force: bool = False
    dry_run: bool = False
    log_path: str | None = None  # default <out_dir>/pull_requests.csv
    policy: RetryPolicy = field(default_factory=RetryPolicy)


def fingerprint(base: str, uuid: str, conditions: Sequence[Condition], size: int, found: int, total: int) -> str:
    blob = json.dumps({"base": base.rstrip("/"), "uuid": uuid, "filter": [c.to_json() for c in conditions],
                       "size": size, "found_rows": found, "total_rows": total}, sort_keys=True)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:12]


def describe(conditions: Sequence[Condition]) -> str:
    return " AND ".join(c.describe() for c in conditions) if conditions else "no filter"


def summary_entry(out_dir: str, year: int) -> dict | None:
    data = read_json(os.path.join(out_dir, SUMMARY_FILE)) or {}
    return next((y for y in data.get("years", []) if y.get("year") == year), None)


def update_summary(cfg: PullConfig, entry: dict) -> None:
    """Add or replace this year's entry in pull_summary.json; other years are kept."""
    path = os.path.join(cfg.out_dir, SUMMARY_FILE)
    data = read_json(path) or {}
    years = [y for y in data.get("years", []) if y.get("year") != entry["year"]] + [entry]
    data["years"] = sorted(years, key=lambda y: y["year"])
    data["workers"], data["size"] = cfg.workers, cfg.size
    generics = [c for c in cfg.conditions if c.path == "Gnrc_Name" and c.operator == "IN"]
    if generics:
        data["generics"] = list(generics[0].values)
    write_json(path, data)


def fetch_pages(cfg: PullConfig, client: HttpClient, uuid: str, year: int, parts_dir: str,
                todo: Sequence[int], pages: int, expected: Callable[[int], int],
                say: Callable[[str], None]) -> None:
    """Fetch and save the pages in `todo` with at most cfg.workers requests in flight. The first page
    that fails for good cancels the rest; pages already saved stay for the next run."""
    if not todo:
        return
    t0 = time.monotonic()

    def work(page: int) -> int:
        rows = fetch_page(client, cfg.base_url, uuid, cfg.conditions,
                          offset=page * cfg.size, expected=expected(page))
        write_part(part_path(parts_dir, page), rows)
        return len(rows)

    pool = ThreadPoolExecutor(max_workers=max(1, min(cfg.workers, len(todo))), thread_name_prefix=f"pull{year}")
    futures = {pool.submit(work, page): page for page in todo}
    failures: list[tuple[int, BaseException]] = []
    finished = 0
    try:
        for fut in as_completed(futures):
            page = futures[fut]
            try:
                n = fut.result()
            except (Cancelled, CancelledError):
                continue
            except Exception as exc:
                failures.append((page, exc))
                if len(failures) == 1:
                    client.gate.cancel()
                    for other in futures:
                        other.cancel()
                continue
            finished += 1
            say(f"{year}: page {page + 1}/{pages} saved ({n:,} rows); {finished}/{len(todo)} this run, "
                f"{time.monotonic() - t0:.1f} s")
    except BaseException:  # Ctrl-C: stop handing out pages; saved pages stay
        client.gate.cancel()
        pool.shutdown(wait=False, cancel_futures=True)
        raise
    pool.shutdown(wait=True)
    if failures:
        page, exc = failures[0]
        raise PullError(f"{year}: page {page} (offset {page * cfg.size:,}) failed: {exc}\n"
                        f"{finished} page(s) fetched in this run are saved in {parts_dir}; "
                        "rerun the same command to fetch only the missing pages") from exc


def pull_year(cfg: PullConfig, client: HttpClient, year: int, say: Callable[[str], None]) -> dict:
    uuid = cfg.uuids.get(year)
    if not uuid:
        raise PullError(f"{year}: no dataset uuid known; pass --uuid {year}=<uuid>")
    t0 = time.monotonic()
    attempts0, failures0 = client.log.attempts, client.log.failures
    surl = stats_url(cfg.base_url, uuid, cfg.conditions)
    found, total = read_stats(client, surl)
    if cfg.conditions and total and found == total:
        raise PullError(f"{year}: the filter matched all {total:,} rows of the dataset. The API ignores "
                        f"conditions on columns it does not have; check the column names in: "
                        f"{describe(cfg.conditions)}")
    if found > cfg.max_rows:
        raise PullError(f"{year}: {found:,} rows match, more than --max-rows {cfg.max_rows:,}")
    pages = math.ceil(found / cfg.size)
    fp = fingerprint(cfg.base_url, uuid, cfg.conditions, cfg.size, found, total)
    final = os.path.join(cfg.out_dir, year_file(year))

    previous = summary_entry(cfg.out_dir, year)
    if (not cfg.force and previous and previous.get("fingerprint") == fp and os.path.exists(final)
            and previous.get("sha256") == file_sha256(final)):
        say(f"{year}: up to date, {found:,} rows in {final}")
        return {**previous, "skipped": True}
    if os.path.exists(final) and not cfg.dry_run:
        say(f"{year}: {final} exists but its summary entry does not match these counts, filter and "
            "checksum; it is replaced only after the new pull verifies")

    parts_dir = os.path.join(cfg.out_dir, ".parts", f"{year}-{fp}")

    def expected(page: int) -> int:
        return min(cfg.size, found - page * cfg.size)

    if cfg.force and not cfg.dry_run and os.path.isdir(parts_dir):
        shutil.rmtree(parts_dir)
    on_disk = [p for p in range(pages) if part_rows(part_path(parts_dir, p)) == expected(p)] \
        if os.path.isdir(parts_dir) else []
    done = set(on_disk)
    todo = [p for p in range(pages) if p not in done]
    say(f"{year}: {found:,} of {total:,} rows match {describe(cfg.conditions)}; {pages} page(s) of "
        f"{cfg.size:,}, {len(done)} on disk, {len(todo)} to fetch")
    if cfg.dry_run:
        say(f"  stats: {surl}")
        if todo:
            say(f"  first page: {data_url(cfg.base_url, uuid, cfg.conditions, size=expected(todo[0]), offset=todo[0] * cfg.size)}")
        return {"year": year, "uuid": uuid, "found_rows": found, "total_rows": total, "pages": pages,
                "pages_on_disk": len(done), "pages_to_fetch": len(todo), "dry_run": True}

    os.makedirs(parts_dir, exist_ok=True)
    for name in os.listdir(parts_dir):  # temp files of a run that crashed mid write
        if name.endswith(".tmp"):
            try:
                os.unlink(os.path.join(parts_dir, name))
            except OSError:
                pass
    write_json(os.path.join(parts_dir, "manifest.json"), {
        "year": year, "base_url": cfg.base_url, "uuid": uuid, "filter": [c.to_json() for c in cfg.conditions],
        "size": cfg.size, "found_rows": found, "total_rows": total, "pages": pages})
    fetch_pages(cfg, client, uuid, year, parts_dir, todo, pages, expected, say)
    probe_end(client, cfg.base_url, uuid, cfg.conditions, found)
    written = merge_parts(parts_dir, pages, found, final, year=year, conditions=cfg.conditions, key=cfg.key)
    if not cfg.keep_parts:
        shutil.rmtree(parts_dir, ignore_errors=True)
        try:
            os.rmdir(os.path.dirname(parts_dir))
        except OSError:
            pass
    entry = {
        "year": year, "uuid": uuid, "found_rows": found, "total_rows": total, "written": written,
        "pages": pages, "pages_fetched": len(todo), "pages_reused": len(done),
        "requests": client.log.attempts - attempts0, "failed_attempts": client.log.failures - failures0,
        "seconds": round(time.monotonic() - t0, 1), "size": cfg.size,
        "filter": [c.to_json() for c in cfg.conditions], "fingerprint": fp, "file": year_file(year),
        "bytes": os.path.getsize(final), "sha256": file_sha256(final), "pulled_at": utc_now(),
    }
    update_summary(cfg, entry)
    say(f"{year}: wrote {written:,} rows to {final} ({len(todo)} pages fetched, {len(done)} reused, "
        f"{entry['requests']} requests, {entry['failed_attempts']} failed attempts, {entry['seconds']} s)")
    return entry


def pull(cfg: PullConfig, *, say: Callable[[str], None] = print, client: HttpClient | None = None) -> list[dict]:
    """Pull every year in cfg.years, one after the other (pages within a year run concurrently)."""
    if cfg.size < 1 or cfg.workers < 1 or not cfg.years:
        raise ValueError("size and workers must be at least 1, and years must not be empty")
    log = None
    if client is None:
        log = RequestLog(None if cfg.dry_run else (cfg.log_path or os.path.join(cfg.out_dir, LOG_FILE)))
        client = HttpClient(cfg.policy, log)
    try:
        return [pull_year(cfg, client, year, say) for year in cfg.years]
    finally:
        if log is not None:
            log.close()


# --------------------------------------------------------------------------- command line


def _years(text: str) -> list[int]:
    try:
        years = [int(y) for y in text.split(",") if y.strip()]
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a comma separated list of years: {text!r}") from None
    if not years:
        raise argparse.ArgumentTypeError("no years given")
    return years


def parse_args(argv: Sequence[str] | None = None) -> tuple[PullConfig, argparse.Namespace]:
    p = argparse.ArgumentParser(prog="pull_partd.py", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", default=os.path.join("data", "raw", "partd"), help="output folder (default %(default)s)")
    p.add_argument("--years", type=_years, default=list(DEFAULT_YEARS), help="comma separated data years")
    p.add_argument("--column", default="Gnrc_Name", help="filter column (default %(default)s)")
    p.add_argument("--operator", default="IN", help="filter operator (default IN)")
    p.add_argument("--values", help="comma separated filter values (default: the nine GLP-1/GIP generics)")
    p.add_argument("--value", action="append", default=[], help="one filter value; repeat for values with commas")
    p.add_argument("--where", action="append", default=[], metavar="COLUMN=VALUE",
                   help="an extra equality condition, ANDed with the filter (repeatable)")
    p.add_argument("--no-filter", action="store_true", help="pull whole datasets (mind --max-rows)")
    p.add_argument("--size", type=int, default=DOCUMENTED_MAX_PAGE, help="rows per page (default %(default)s)")
    p.add_argument("--workers", type=int, default=4, help=f"requests in flight, 1 to {MAX_WORKERS} (default 4)")
    p.add_argument("--attempts", type=int, default=7, help="tries per request (default 7)")
    p.add_argument("--timeout", type=float, default=120.0, help="socket timeout in seconds (default 120)")
    p.add_argument("--deadline", type=float, default=600.0, help="seconds allowed per attempt (default 600)")
    p.add_argument("--backoff-base", type=float, default=1.0, help="first backoff ceiling in seconds")
    p.add_argument("--backoff-cap", type=float, default=60.0, help="largest backoff in seconds")
    p.add_argument("--max-retry-after", type=float, default=300.0, help="longest Retry-After honoured")
    p.add_argument("--max-rows", type=int, default=5_000_000, help="refuse filters matching more rows")
    p.add_argument("--key", default=",".join(ROW_KEY), help="columns that must be unique (empty: no check)")
    p.add_argument("--uuid", action="append", default=[], metavar="YEAR=UUID", help="dataset uuid override")
    p.add_argument("--base-url", default=API_BASE, help="API root (default %(default)s)")
    p.add_argument("--log", help=f"request log CSV (default <out>/{LOG_FILE})")
    p.add_argument("--keep-parts", action="store_true", help="keep page parts after the merge")
    p.add_argument("--force", action="store_true", help="refetch every page even if parts or the file exist")
    p.add_argument("--dry-run", action="store_true", help="read counts and print the plan; write nothing")
    a = p.parse_args(argv)
    if not 1 <= a.workers <= MAX_WORKERS:
        p.error(f"--workers must be 1 to {MAX_WORKERS}: this is a free public API")
    if a.size < 1 or a.attempts < 1 or a.timeout <= 0 or a.deadline <= 0 or a.max_rows < 0:
        p.error("--size, --attempts, --timeout, --deadline must be positive")
    uuids = dict(YEAR_UUID)
    for item in a.uuid:
        year, sep, uuid = item.partition("=")
        if not sep or not year.strip().isdigit() or not uuid.strip():
            p.error(f"--uuid wants YEAR=UUID, got {item!r}")
        uuids[int(year)] = uuid.strip()
    try:
        conditions: list[Condition] = []
        if not a.no_filter:
            values = list(a.value)
            if a.values:
                values += [v.strip() for v in a.values.split(",") if v.strip()]
            if not values and a.column == "Gnrc_Name" and a.operator.upper() == "IN":
                values = list(GLP1_GENERICS)
            conditions.append(Condition(a.column, a.operator, tuple(values)))
        for item in a.where:
            column, sep, value = item.partition("=")
            if not sep or not column.strip():
                p.error(f"--where wants COLUMN=VALUE, got {item!r}")
            conditions.append(Condition(column.strip(), "=", (value,)))
    except ValueError as e:
        p.error(str(e))
    cfg = PullConfig(
        out_dir=a.out, years=a.years, conditions=tuple(conditions), size=a.size, workers=a.workers,
        base_url=a.base_url, uuids=uuids, key=tuple(k.strip() for k in a.key.split(",") if k.strip()),
        max_rows=a.max_rows, keep_parts=a.keep_parts, force=a.force, dry_run=a.dry_run, log_path=a.log,
        policy=RetryPolicy(attempts=a.attempts, base=a.backoff_base, cap=a.backoff_cap,
                           max_retry_after=a.max_retry_after, timeout=a.timeout, deadline=a.deadline))
    return cfg, a


def main(argv: Sequence[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):
            pass
    cfg, _ = parse_args(argv)

    def say(msg: str) -> None:
        print(msg, flush=True)

    if cfg.size > DOCUMENTED_MAX_PAGE:
        say(f"note: --size {cfg.size} is above the documented maximum of {DOCUMENTED_MAX_PAGE}; the API cuts "
            "pages to 6500 rows and the rest of each page is fetched with extra requests")
    try:
        results = pull(cfg, say=say)
    except VerificationError as e:
        print(f"error: {e}", file=sys.stderr)
        return 3
    except PullError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("interrupted: finished pages are saved; rerun the same command to resume", file=sys.stderr, flush=True)
        os._exit(130)  # do not wait for requests still in flight; every saved file is already complete
    if cfg.dry_run:
        say("dry run: nothing was written")
    else:
        say(json.dumps([{k: r.get(k) for k in ("year", "found_rows", "written", "pages", "seconds")} for r in results]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
