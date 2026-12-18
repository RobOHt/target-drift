"""A local stand-in for the data.cms.gov data API with scriptable faults, for the puller tests.

Serves what the real API serves (measured 2026-12-17):
  GET /data-api/v1/dataset/<uuid>/data/stats?<filter>           {"found_rows", "total_rows"}
  GET /data-api/v1/dataset/<uuid>/data?<filter>&size=&offset=   a JSON array of row objects; a size
      above `cap` (6500 by default) is cut to `cap` with HTTP 200; conditions on columns the dataset
      does not have are ignored, as the real API does
  GET /data-api/v1/dataset-resources/<uuid>                     {"data": [{"name", "fileSize", "downloadURL"}]}
  GET /files/<name>                                             file bytes
An unknown dataset is a 404 with a text body. Bodies are gzip encoded when the client asks for it and
always carry Content-Length.

Faults are queued with add_fault(kind, endpoint=..., offset=..., times=...). Each fires `times` times on
requests to its endpoint ("stats", "data", "resources", "file" or "any"), and for "data" optionally only
at one offset:
  status      reply with an HTTP status, extra headers and a body (429 with Retry-After, 503, 404)
  hang        read the request, then send nothing until `seconds` pass or the server stops
  reset       close the connection with a TCP reset before any response
  truncate    send the headers and half the body, then close (Content-Length promises more)
  drip        send the body in 16 byte pieces, one every `interval` seconds
  garbage     reply 200 with an HTML page instead of JSON
  short       reply with only the first `rows` rows of the page
  shift       reply with the page one row earlier (unstable ordering: one row repeats, one is lost)
  unfiltered  reply with the page taken from the unfiltered rows (the filter silently not applied)

Every request is recorded in `hits` with its offset, size, fault, status and monotonic start/end times;
`max_in_flight` is the most requests the server was handling at once.
"""
from __future__ import annotations

import gzip
import json
import os
import re
import socket
import struct
import threading
import time
import urllib.parse
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

ROUTES = [
    ("stats", re.compile(r"^/data-api/v1/dataset/([^/]+)/data/stats$")),
    ("data", re.compile(r"^/data-api/v1/dataset/([^/]+)/data$")),
    ("resources", re.compile(r"^/data-api/v1/dataset-resources/([^/]+)$")),
    ("file", re.compile(r"^/files/(.+)$")),
]
FILTER_KEY = re.compile(r"^filter\[([^\]]+)\]\[condition\]\[(path|operator|value)\](\[\])?$")


@dataclass
class Fault:
    kind: str
    endpoint: str = "data"
    offset: int | None = None
    times: int = 1
    status: int = 503
    headers: dict = field(default_factory=dict)
    body: bytes = b""
    seconds: float = 30.0
    rows: int = 0
    interval: float = 0.05


@dataclass
class Hit:
    endpoint: str
    target: str  # dataset uuid or file name
    params: list
    offset: int | None
    size: int | None
    started: float
    fault: str | None = None
    status: int | None = None
    ended: float = 0.0


def parse_conditions(pairs: list[tuple[str, str]]) -> list[dict]:
    conds: dict[str, dict] = {}
    for key, value in pairs:
        m = FILTER_KEY.match(key)
        if not m:
            continue
        label, part, _ = m.groups()
        c = conds.setdefault(label, {"path": None, "operator": "=", "values": []})
        if part == "value":
            c["values"].append(value)
        else:
            c[part] = value
    return list(conds.values())


def apply_conditions(rows: list[dict], conds: list[dict]) -> list[dict]:
    columns = set(rows[0]) if rows else set()
    for c in conds:
        if c["path"] not in columns:  # the real API ignores conditions on unknown columns
            continue
        wanted = {v.casefold() for v in c["values"]}
        op = c["operator"].upper()
        if op in ("IN", "="):
            rows = [r for r in rows if r[c["path"]].casefold() in wanted]
        elif op in ("NOT IN", "<>"):
            rows = [r for r in rows if r[c["path"]].casefold() not in wanted]
    return rows


class FakeCMS:
    def __init__(self, *, cap: int = 6500, default_size: int = 1000, delay: float = 0.0):
        self.datasets: dict[str, list[dict]] = {}
        self.resources: dict[str, list[dict]] = {}
        self.files: dict[str, bytes] = {}
        self.stats_override: dict[str, tuple[int, int]] = {}  # uuid -> (found_rows, total_rows) to report
        self.cap = cap
        self.default_size = default_size
        self.delay = delay  # seconds added to every data reply
        self.faults: list[Fault] = []
        self.hits: list[Hit] = []
        self.max_in_flight = 0
        self.stop = threading.Event()
        self._in_flight = 0
        self._lock = threading.Lock()

    # lifecycle
    def start(self) -> "FakeCMS":
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _handler(self))
        self.httpd.daemon_threads = True
        self.httpd.block_on_close = False
        self.httpd.handle_error = lambda request, address: None  # a client that went away is expected here
        self.thread = threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        self.thread.start()
        port = self.httpd.server_address[1]
        self.root = f"http://127.0.0.1:{port}"
        self.base_url = f"{self.root}/data-api/v1"
        return self

    def close(self) -> None:
        self.stop.set()
        self.httpd.shutdown()
        self.httpd.server_close()

    def __enter__(self) -> "FakeCMS":
        return self.start()

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # scripting
    def add_fault(self, kind: str, **kw: Any) -> Fault:
        fault = Fault(kind, **kw)
        with self._lock:
            self.faults.append(fault)
        return fault

    def clear_faults(self) -> None:
        with self._lock:
            self.faults.clear()

    def _take_fault(self, endpoint: str, offset: int | None) -> Fault | None:
        with self._lock:
            for f in self.faults:
                if f.times > 0 and f.endpoint in (endpoint, "any") and (f.offset is None or f.offset == offset):
                    f.times -= 1
                    return f
        return None

    # inspection
    def data_hits(self) -> list[Hit]:
        return [h for h in self.hits if h.endpoint == "data"]

    def offsets(self) -> list[int]:
        return [h.offset for h in self.data_hits()]  # type: ignore[misc]

    def rows_for(self, uuid: str, pairs: list[tuple[str, str]]) -> list[dict]:
        return apply_conditions(self.datasets[uuid], parse_conditions(pairs))


def _handler(server: FakeCMS) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args: Any) -> None:  # quiet
            pass

        def do_GET(self) -> None:  # noqa: N802
            url = urllib.parse.urlsplit(self.path)
            pairs = urllib.parse.parse_qsl(url.query, keep_blank_values=True)
            params = dict(pairs)
            endpoint, target = "unknown", ""
            for name, rx in ROUTES:
                m = rx.match(url.path)
                if m:
                    endpoint, target = name, urllib.parse.unquote(m.group(1))
                    break
            offset = int(params.get("offset", 0)) if endpoint == "data" else None
            size = int(params.get("size", server.default_size)) if endpoint == "data" else None
            hit = Hit(endpoint, target, pairs, offset, size, time.monotonic())
            with server._lock:
                server.hits.append(hit)
                server._in_flight += 1
                server.max_in_flight = max(server.max_in_flight, server._in_flight)
            try:
                fault = server._take_fault(endpoint, offset)
                hit.fault = fault.kind if fault else None
                self._serve(endpoint, target, pairs, hit, fault)
            except OSError:
                pass  # the client went away (timeouts, resets): expected in these tests
            finally:
                hit.ended = time.monotonic()
                with server._lock:
                    server._in_flight -= 1

        def _serve(self, endpoint: str, target: str, pairs: list, hit: Hit, fault: Fault | None) -> None:
            if fault is not None:
                if fault.kind == "status":
                    return self._reply(hit, fault.status, fault.body or b"fault", "text/plain", fault.headers)
                if fault.kind == "hang":
                    server.stop.wait(fault.seconds)
                    self.close_connection = True
                    return None
                if fault.kind == "reset":
                    return self._reset()
                if fault.kind == "garbage":
                    return self._reply(hit, 200, b"<html><body>Service temporarily unavailable</body></html>",
                                       "text/html")
            known = target in server.datasets
            if endpoint in ("stats", "data") and not known:
                return self._reply(hit, 404, b"The requested dataset cannot be found", "text/plain")
            if endpoint == "stats":
                rows = server.rows_for(target, pairs)
                found, total = server.stats_override.get(target, (len(rows), len(server.datasets[target])))
                return self._reply(hit, 200, json.dumps({"found_rows": found, "total_rows": total}).encode(),
                                   "application/json")
            if endpoint == "data":
                rows = server.rows_for(target, pairs)
                start, count = hit.offset or 0, min(hit.size or 0, server.cap)
                if fault is not None and fault.kind == "unfiltered":
                    rows = server.datasets[target]
                if fault is not None and fault.kind == "shift":
                    start = max(0, start - 1)
                page = rows[start:start + count]
                if fault is not None and fault.kind == "short":
                    page = page[:fault.rows]
                if server.delay:
                    server.stop.wait(server.delay)
                return self._reply(hit, 200, json.dumps(page).encode(), "application/json", fault=fault)
            if endpoint == "resources":
                if target not in server.resources:
                    return self._reply(hit, 404, b"The requested dataset cannot be found", "text/plain")
                body = {"meta": {"success": True}, "data": server.resources[target]}
                return self._reply(hit, 200, json.dumps(body).encode(), "application/json", fault=fault)
            if endpoint == "file" and target in server.files:
                return self._reply(hit, 200, server.files[target], "text/csv", fault=fault)
            return self._reply(hit, 404, b"not found", "text/plain")

        def _reply(self, hit: Hit, status: int, body: bytes, ctype: str, headers: dict | None = None,
                   fault: Fault | None = None) -> None:
            gz = "gzip" in (self.headers.get("Accept-Encoding") or "")
            payload = gzip.compress(body, compresslevel=1, mtime=0) if gz else body
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            if gz:
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(payload)))
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            hit.status = status
            if fault is not None and fault.kind == "truncate":
                self.wfile.write(payload[: len(payload) // 2])
                self.wfile.flush()
                self.close_connection = True
                return
            if fault is not None and fault.kind == "drip":
                for i in range(0, len(payload), 16):
                    if server.stop.is_set():
                        return
                    self.wfile.write(payload[i:i + 16])
                    self.wfile.flush()
                    time.sleep(fault.interval)
                return
            self.wfile.write(payload)

        def _reset(self) -> None:
            """Abort the connection: SO_LINGER with a zero timeout makes close() send a TCP RST."""
            linger = struct.pack("HH", 1, 0) if os.name == "nt" else struct.pack("ii", 1, 0)
            try:
                self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, linger)
            except OSError:
                pass
            self.rfile.close()
            self.connection.close()
            self.close_connection = True

    return Handler


# ----------------------------------------------------------------------------- sample data

BRANDS = [("Ozempic", "Semaglutide"), ("Mounjaro", "Tirzepatide"), ("Lantus", "Insulin Glargine"),
          ("Trulicity", "Dulaglutide")]


def make_rows(n: int) -> list[dict]:
    """n Part D style rows (every value a string), unique by (Prscrbr_NPI, Brnd_Name, Gnrc_Name).
    Brands cycle through BRANDS, so a filter on Semaglutide and Tirzepatide keeps half of them."""
    rows = []
    for i in range(n):
        brand, generic = BRANDS[i % len(BRANDS)]
        npi = str(1_000_000_000 + i // len(BRANDS))
        rows.append({
            "Prscrbr_NPI": npi, "Prscrbr_Last_Org_Name": f"Last{i // len(BRANDS)}",
            "Prscrbr_First_Name": f"First{i // len(BRANDS)}", "Prscrbr_City": "Columbus",
            "Prscrbr_State_Abrvtn": "OH", "Prscrbr_Type": "Endocrinology", "Brnd_Name": brand,
            "Gnrc_Name": generic, "Tot_Clms": str(11 + i % 50), "Tot_Benes": "" if i % 7 else "12",
        })
    return rows
