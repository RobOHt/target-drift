"""pipeline/pull_partd.py against a fake CMS API (fake_cms.py) that reproduces how the real one behaves
and fails: the silent 6,500 row cap, short pages, 429 with Retry-After, 5xx, a hanging request, a
connection reset, truncated and slow bodies, a crash mid run, and counts that do not add up."""
import csv
import dataclasses
import email.utils
import glob
import gzip
import json
import os
import random
import re
import subprocess
import sys
import time
import urllib.parse

import pytest

import pull_partd as pp
from fake_cms import make_rows

UUID = "11111111-2222-3333-4444-555555555555"
GENERICS = ("Semaglutide", "Tirzepatide")
FILTER = (pp.Condition("Gnrc_Name", "IN", GENERICS),)
FAST = pp.RetryPolicy(attempts=5, base=0.01, cap=0.05, max_retry_after=5.0, timeout=2.0, deadline=5.0)
SCRIPT = os.path.join(os.path.dirname(os.path.abspath(pp.__file__)), "pull_partd.py")


def quiet(msg):
    pass


def serve(cms, n_rows=189):
    """Serve n_rows rows; the filter keeps rows 0, 1, 4, 5, ... (95 of the default 189: 10 pages of 10,
    the last one 5 rows)."""
    cms.datasets[UUID] = make_rows(n_rows)
    return [r for r in cms.datasets[UUID] if r["Gnrc_Name"] in GENERICS]


def config(cms, out, **kw):
    settings = dict(out_dir=str(out), years=[2024], conditions=FILTER, size=10, workers=2,
                    base_url=cms.base_url, uuids={2024: UUID}, policy=FAST)
    settings.update(kw)
    return pp.PullConfig(**settings)


def final(cfg):
    return os.path.join(cfg.out_dir, pp.year_file(2024))


def output(cfg):
    with gzip.open(final(cfg), "rt", encoding="utf-8") as f:
        return [json.loads(line) for line in f]


def without_year(rows):
    return [{k: v for k, v in r.items() if k != "year"} for r in rows]


def log(cfg):
    with open(os.path.join(cfg.out_dir, pp.LOG_FILE), encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def query(url):
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))


def attempts_at(cfg, offset):
    """(status, attempt, note) of every logged request for one data offset, in order."""
    return [(e["status"], e["attempt"], e["note"]) for e in log(cfg)
            if "/data?" in e["url"] and query(e["url"]).get("offset") == str(offset)]


def parts(out):
    return sorted(glob.glob(os.path.join(str(out), ".parts", "2024-*", "page-*.ndjson.gz")))


# ----------------------------------------------------------------------------- building blocks


def test_filter_params_and_urls_follow_the_documented_syntax():
    cond, state = FILTER[0], pp.Condition("Prscrbr_State_Abrvtn", "=", ("OH",))
    assert pp.filter_params([cond, state]) == [
        ("filter[g][condition][path]", "Gnrc_Name"),
        ("filter[g][condition][operator]", "IN"),
        ("filter[g][condition][value][]", "Semaglutide"),
        ("filter[g][condition][value][]", "Tirzepatide"),
        ("filter[g1][condition][path]", "Prscrbr_State_Abrvtn"),
        ("filter[g1][condition][operator]", "="),
        ("filter[g1][condition][value]", "OH"),
    ]
    url = pp.data_url("https://h/data-api/v1/", "u", [cond], size=5000, offset=10000)
    assert url.startswith("https://h/data-api/v1/dataset/u/data?filter%5Bg%5D%5Bcondition%5D%5Bpath%5D=Gnrc_Name&")
    assert url.endswith("&size=5000&offset=10000")
    assert pp.stats_url("https://h/data-api/v1", "u", []) == "https://h/data-api/v1/dataset/u/data/stats"
    # rows are checked against the filter the way the API compares: case-insensitive, trimmed
    assert cond.accepts({"Gnrc_Name": " semaglutide "}) is True
    assert cond.accepts({"Gnrc_Name": "Dulaglutide"}) is False
    assert cond.accepts({}) is False
    assert pp.Condition("Gnrc_Name", "NOT IN", GENERICS).accepts({"Gnrc_Name": "Dulaglutide"}) is True
    assert pp.Condition("Brnd_Name", "CONTAINS", ("zem",)).accepts({"Brnd_Name": "Ozempic"}) is None
    for bad in [("Gnrc_Name", "IN", ()), ("Gnrc_Name", "LIKE", ("x",)), ("Gnrc_Name", "=", ("a", "b")), ("", "IN", ("x",))]:
        with pytest.raises(ValueError):
            pp.Condition(*bad)


def test_retry_after_is_read_as_seconds_or_an_http_date():
    now = 1_800_000_000.0
    assert pp.parse_retry_after("1") == 1.0
    assert pp.parse_retry_after(" 120 ") == 120.0
    assert pp.parse_retry_after("0") == 0.0
    assert pp.parse_retry_after(email.utils.formatdate(now + 30, usegmt=True), now=now) == pytest.approx(30, abs=1)
    assert pp.parse_retry_after(email.utils.formatdate(now - 30, usegmt=True), now=now) == 0.0
    for unreadable in (None, "", "soon", "-1", "nan", "inf"):
        assert pp.parse_retry_after(unreadable) is None


def test_backoff_is_capped_exponential_with_full_jitter():
    policy, rng = pp.RetryPolicy(base=0.5, cap=8.0), random.Random(7)
    for attempt in range(1, 12):
        ceiling = min(8.0, 0.5 * 2 ** (attempt - 1))
        draws = [policy.backoff(attempt, rng) for _ in range(300)]
        assert all(0.0 <= d <= ceiling for d in draws)
        assert max(draws) > 0.9 * ceiling and min(draws) < 0.1 * ceiling  # full jitter spans 0..ceiling
    assert 0.0 <= policy.backoff(10_000, rng) <= 8.0  # no overflow


def test_request_log_with_other_columns_is_not_appended_to(tmp_path):
    old = tmp_path / "request_log.csv"
    old.write_text("tag,attempt,status,bytes,seconds,error\n2019:stats,1,200,58,0.634,\n")
    with pytest.raises(pp.PullError, match="has columns"):
        pp.RequestLog(str(old))


# ----------------------------------------------------------------------------- the happy path


def test_pull_writes_a_verified_file_a_summary_and_a_request_log(cms, tmp_path):
    expected = serve(cms)
    cfg = config(cms, tmp_path / "out")
    [entry] = pp.pull(cfg, say=quiet)
    rows = output(cfg)
    assert without_year(rows) == expected  # every row once, in API order
    assert {r["year"] for r in rows} == {2024}
    with gzip.open(final(cfg), "rt", encoding="utf-8") as f:  # same line format as the original pull
        assert f.readline().rstrip("\n") == json.dumps({**expected[0], "year": 2024}, separators=(",", ":"))
    assert (entry["found_rows"], entry["written"], entry["pages"]) == (95, 95, 10)
    summary = json.load(open(os.path.join(cfg.out_dir, pp.SUMMARY_FILE), encoding="utf-8"))
    [year] = summary["years"]
    assert year["sha256"] == pp.file_sha256(final(cfg)) and year["uuid"] == UUID and year["found_rows"] == 95
    assert summary["generics"] == list(GENERICS)
    assert not os.path.exists(os.path.join(cfg.out_dir, ".parts"))  # parts go after a verified merge
    entries = log(cfg)
    assert list(entries[0]) == list(pp.LOG_FIELDS)
    assert {e["status"] for e in entries} == {"200"} and all(int(e["bytes"]) > 0 for e in entries)
    # one stats request, ten pages (the last asks for exactly 5 rows), one probe at offset found_rows
    assert [h.endpoint for h in cms.hits].count("stats") == 1
    assert sorted((h.offset, h.size) for h in cms.data_hits()) == \
        [(o, 10) for o in range(0, 90, 10)] + [(90, 5), (95, 1)]


def test_concurrency_is_bounded_by_workers(cms, tmp_path):
    expected = serve(cms, 240)  # 120 rows, 12 pages
    cms.delay = 0.05
    cfg = config(cms, tmp_path / "out", workers=3)
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    assert 2 <= cms.max_in_flight <= 3


def test_dry_run_reads_counts_and_writes_nothing(cms, tmp_path):
    serve(cms)
    lines = []
    cfg = config(cms, tmp_path / "out", dry_run=True)
    [plan] = pp.pull(cfg, say=lines.append)
    assert (plan["found_rows"], plan["pages"], plan["pages_to_fetch"], plan["dry_run"]) == (95, 10, 10, True)
    assert not os.path.exists(cfg.out_dir)
    assert [h.endpoint for h in cms.hits] == ["stats"]
    assert any("first page:" in line and "size=10&offset=0" in line for line in lines)


def test_rerun_of_a_finished_year_only_reads_counts_until_the_data_changes(cms, tmp_path):
    serve(cms)
    cfg = config(cms, tmp_path / "out")
    pp.pull(cfg, say=quiet)
    cms.hits.clear()
    [entry] = pp.pull(cfg, say=quiet)
    assert entry["skipped"] and [h.endpoint for h in cms.hits] == ["stats"]
    cms.datasets[UUID] = make_rows(197)  # CMS republished: 4 more matching rows
    [entry] = pp.pull(cfg, say=quiet)
    assert entry["written"] == 99 and not entry.get("skipped")
    assert len(output(cfg)) == 99


# ----------------------------------------------------------------------------- what the API does


def test_silent_6500_cap_never_loses_rows(cms, tmp_path):
    expected = serve(cms, 28_000)  # 14,000 rows match
    # the fake behaves like the real API: size=10000 quietly returns 6,500 rows with HTTP 200
    direct = pp.HttpClient(FAST).get_json(pp.data_url(cms.base_url, UUID, FILTER, size=10_000, offset=0))
    assert len(direct) == 6500
    cms.hits.clear()
    cfg = config(cms, tmp_path / "out", size=10_000)
    pp.pull(cfg, say=quiet)
    rows = without_year(output(cfg))
    assert len(rows) == 14_000 and rows == expected
    requested = [(h.offset, h.size) for h in cms.data_hits()]
    assert {(0, 10_000), (6_500, 3_500), (10_000, 4_000)} <= set(requested)  # the cut page was continued
    short = [e["note"] for e in log(cfg) if e["note"].startswith("short page")]
    assert short == ["short page: 6500 of 10000 rows, continuing at offset 6500"]


def test_short_page_that_is_not_the_last_is_completed(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("short", offset=20, rows=3)
    cfg = config(cms, tmp_path / "out")
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    assert (23, 7) in [(h.offset, h.size) for h in cms.data_hits()]


def test_filter_on_a_missing_column_is_refused_before_any_download(cms, tmp_path):
    serve(cms)
    cfg = config(cms, tmp_path / "out", conditions=(pp.Condition("Gnrc_Nme", "IN", GENERICS),))
    with pytest.raises(pp.PullError, match="matched all 189 rows"):
        pp.pull(cfg, say=quiet)
    assert cms.data_hits() == []


def test_more_rows_than_max_rows_is_refused(cms, tmp_path):
    serve(cms)
    with pytest.raises(pp.PullError, match="more than --max-rows 50"):
        pp.pull(config(cms, tmp_path / "out", max_rows=50), say=quiet)
    assert cms.data_hits() == []


# ----------------------------------------------------------------------------- retries


def test_429_with_retry_after_is_honoured(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("status", offset=30, status=429, headers={"Retry-After": "1"})
    cfg = config(cms, tmp_path / "out")
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    first, second = [h for h in cms.data_hits() if h.offset == 30]
    assert (first.status, second.status) == (429, 200)
    assert second.started - first.started >= 1.0
    assert [a[:2] for a in attempts_at(cfg, 30)] == [("429", "1"), ("200", "2")]


def test_retry_after_pauses_every_worker(cms, tmp_path):
    serve(cms, 1600)  # 80 pages: without a shared pause, 4 workers keep requesting for about 0.6 s
    cms.delay = 0.03
    cms.add_fault("status", offset=0, status=429, headers={"Retry-After": "1"})
    cfg = config(cms, tmp_path / "out", workers=4)
    pp.pull(cfg, say=quiet)
    t429 = next(h for h in cms.data_hits() if h.status == 429).started
    starts = [h.started - t429 for h in cms.data_hits()]
    assert [s for s in starts if 0.4 < s < 0.95] == []  # nobody started a request during the pause
    assert len([s for s in starts if s >= 1.0]) >= 70  # the rest of the pages came after it


def test_retry_after_longer_than_allowed_stops_with_a_clear_error(cms, tmp_path):
    serve(cms)
    cms.add_fault("status", offset=0, status=503, headers={"Retry-After": "3600"})
    with pytest.raises(pp.PullError, match="asked to wait 3600 s"):
        pp.pull(config(cms, tmp_path / "out", workers=1), say=quiet)


def test_503_twice_then_success(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("status", offset=40, status=503, times=2)
    cfg = config(cms, tmp_path / "out")
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    assert [a[:2] for a in attempts_at(cfg, 40)] == [("503", "1"), ("503", "2"), ("200", "3")]


def test_hanging_request_hits_the_client_timeout(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("hang", offset=10, seconds=30)
    cfg = config(cms, tmp_path / "out", policy=dataclasses.replace(FAST, timeout=0.75))
    t0 = time.monotonic()
    pp.pull(cfg, say=quiet)
    assert time.monotonic() - t0 < 10
    assert without_year(output(cfg)) == expected
    (status1, n1, note1), (status2, n2, note2) = attempts_at(cfg, 10)
    assert (status1, n1, status2, n2, note2) == ("", "1", "200", "2", "")
    assert "timeout" in note1


def test_connection_reset_is_retried(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("reset", offset=50)
    cfg = config(cms, tmp_path / "out")
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    (status1, _, note1), (status2, n2, _) = attempts_at(cfg, 50)
    assert status1 == "" and (status2, n2) == ("200", "2")
    assert re.search(r"ConnectionResetError|ConnectionAbortedError|RemoteDisconnected|connection failed", note1), note1


def test_truncated_body_is_retried(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("truncate", offset=60)
    cfg = config(cms, tmp_path / "out")
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    (status1, _, note1), (status2, n2, _) = attempts_at(cfg, 60)
    assert "truncated" in note1 and (status2, n2) == ("200", "2")


def test_slow_body_hits_the_attempt_deadline(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("drip", offset=0, interval=0.05)
    cfg = config(cms, tmp_path / "out", policy=dataclasses.replace(FAST, deadline=0.75))
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    (_, _, note1), (status2, n2, _) = attempts_at(cfg, 0)
    assert note1.startswith("deadline") and (status2, n2) == ("200", "2")


def test_html_instead_of_json_is_retried(cms, tmp_path):
    expected = serve(cms)
    cms.add_fault("garbage", offset=70)
    cfg = config(cms, tmp_path / "out")
    pp.pull(cfg, say=quiet)
    assert without_year(output(cfg)) == expected
    (_, _, note1), (status2, n2, _) = attempts_at(cfg, 70)
    assert "not JSON" in note1 and (status2, n2) == ("200", "2")


def test_gives_up_after_the_attempt_limit_with_a_clear_error(cms, tmp_path):
    serve(cms)
    cms.add_fault("status", offset=0, status=503, times=100)
    cfg = config(cms, tmp_path / "out", workers=1, policy=dataclasses.replace(FAST, attempts=3))
    with pytest.raises(pp.PullError) as err:
        pp.pull(cfg, say=quiet)
    message = str(err.value)
    assert "page 0 (offset 0) failed" in message and "after 3 attempts" in message and "HTTP 503" in message
    assert "offset=0" in message  # the URL is named
    assert [a[:2] for a in attempts_at(cfg, 0)] == [("503", "1"), ("503", "2"), ("503", "3")]
    assert not os.path.exists(final(cfg))


def test_non_retryable_status_fails_at_once(cms, tmp_path):
    serve(cms)
    cms.add_fault("status", offset=10, status=404, times=100)
    cfg = config(cms, tmp_path / "out", workers=1)
    with pytest.raises(pp.PullError, match="HTTP 404.*not retryable"):
        pp.pull(cfg, say=quiet)
    assert [a[:2] for a in attempts_at(cfg, 10)] == [("404", "1")]


# ----------------------------------------------------------------------------- resume


def test_failure_then_resume_fetches_only_missing_and_damaged_pages(cms, tmp_path):
    expected = serve(cms)
    clean = config(cms, tmp_path / "clean")
    pp.pull(clean, say=quiet)
    cms.hits.clear()

    cfg = config(cms, tmp_path / "out", workers=1)
    cms.add_fault("status", offset=30, status=404)
    with pytest.raises(pp.PullError):
        pp.pull(cfg, say=quiet)
    saved = parts(cfg.out_dir)
    pages = [int(os.path.basename(p)[5:10]) for p in saved]
    # pages 0 to 2 finished before page 3 failed; a page already in flight then may also finish
    assert pages[:3] == [0, 1, 2] and 3 not in pages
    with open(saved[1], "rb") as f:  # damage page 1 and leave a temp file, as a crash mid write could
        damaged = f.read()[:40]
    with open(saved[1], "wb") as f:
        f.write(damaged)
    with open(os.path.join(os.path.dirname(saved[1]), "page-00003.ndjson.gz.x1.tmp"), "wb") as f:
        f.write(b"half a file")

    cms.hits.clear()
    [entry] = pp.pull(cfg, say=quiet)
    missing = [p for p in range(10) if p not in pages]
    assert sorted(cms.offsets()) == [10] + [p * 10 for p in missing] + [95]  # damaged, missing, probe
    assert (entry["pages_reused"], entry["pages_fetched"]) == (len(pages) - 1, len(missing) + 1)
    assert without_year(output(cfg)) == expected
    assert pp.file_sha256(final(cfg)) == pp.file_sha256(final(clean))  # resumed file == clean file


def test_crash_mid_run_then_resume_fetches_only_missing_pages(cms, tmp_path):
    expected = serve(cms)
    out = tmp_path / "out"
    cms.add_fault("hang", offset=50, seconds=60)  # page 5 never answers
    cmd = [sys.executable, "-I", SCRIPT, "--out", str(out), "--years", "2024", "--uuid", f"2024={UUID}",
           "--base-url", cms.base_url, "--values", ",".join(GENERICS), "--size", "10", "--workers", "1",
           "--timeout", "30", "--backoff-base", "0.01"]
    console = tmp_path / "run1.txt"
    with open(console, "wb") as fh:
        proc = subprocess.Popen(cmd, stdout=fh, stderr=subprocess.STDOUT)
    try:
        deadline = time.monotonic() + 30
        while not any(h.offset == 50 for h in cms.data_hits()) and proc.poll() is None \
                and time.monotonic() < deadline:
            time.sleep(0.05)
        assert any(h.offset == 50 for h in cms.data_hits()), console.read_text(errors="replace")
    finally:
        proc.kill()  # a crash: no cleanup runs
        proc.wait(timeout=30)
    assert not os.path.exists(os.path.join(str(out), pp.year_file(2024)))
    assert [os.path.basename(p) for p in parts(out)] == [f"page-0000{i}.ndjson.gz" for i in range(5)]

    cms.clear_faults()
    cms.hits.clear()
    cfg = config(cms, out, workers=1)
    [entry] = pp.pull(cfg, say=quiet)
    assert sorted(cms.offsets()) == [50, 60, 70, 80, 90, 95]  # only the missing pages, then the probe
    assert (entry["pages_reused"], entry["pages_fetched"]) == (5, 5)
    assert without_year(output(cfg)) == expected


# ----------------------------------------------------------------------------- verification


def test_merge_refuses_when_counts_differ(tmp_path):
    rows = make_rows(25)
    parts_dir = str(tmp_path / "parts")
    for page, chunk in enumerate([rows[0:10], rows[10:20], rows[20:25]]):
        pp.write_part(pp.part_path(parts_dir, page), chunk)
    dest = str(tmp_path / "merged.ndjson.gz")
    with pytest.raises(pp.VerificationError, match="25 rows in the parts but found_rows is 26"):
        pp.merge_parts(parts_dir, 3, 26, dest, year=2024)
    assert sorted(os.listdir(tmp_path)) == ["parts"]  # no file, no temp file left behind
    os.remove(pp.part_path(parts_dir, 1))
    with pytest.raises(pp.VerificationError, match="page 1 is missing"):
        pp.merge_parts(parts_dir, 3, 25, dest, year=2024)
    pp.write_part(pp.part_path(parts_dir, 1), rows[10:20])
    pp.write_part(pp.part_path(parts_dir, 2), rows[19:24])  # one row repeated, one lost: count still 25
    with pytest.raises(pp.VerificationError, match="1 repeated keys"):
        pp.merge_parts(parts_dir, 3, 25, dest, year=2024)
    pp.write_part(pp.part_path(parts_dir, 2), rows[20:25])
    assert pp.merge_parts(parts_dir, 3, 25, dest, year=2024) == 25


def test_stats_overcount_never_merges(cms, tmp_path):
    expected = serve(cms)
    cms.stats_override[UUID] = (len(expected) + 1, 189)  # one row fewer exists than stats claims
    cfg = config(cms, tmp_path / "out", policy=dataclasses.replace(FAST, attempts=3))
    with pytest.raises(pp.PullError, match="empty page at offset 95"):
        pp.pull(cfg, say=quiet)
    assert not os.path.exists(final(cfg))


def test_stats_undercount_is_caught_by_the_end_probe(cms, tmp_path):
    expected = serve(cms)
    cms.stats_override[UUID] = (len(expected) - 1, 189)
    cfg = config(cms, tmp_path / "out")
    with pytest.raises(pp.VerificationError, match="rows exist past found_rows=94"):
        pp.pull(cfg, say=quiet)
    assert not os.path.exists(final(cfg))


def test_unstable_paging_repeats_a_row_and_the_merge_refuses(cms, tmp_path):
    serve(cms)
    cms.add_fault("shift", offset=30)  # page 3 comes back one row early: row 29 twice, row 39 never
    cfg = config(cms, tmp_path / "out")
    with pytest.raises(pp.VerificationError, match="1 repeated keys"):
        pp.pull(cfg, say=quiet)
    assert not os.path.exists(final(cfg))
    assert len(parts(cfg.out_dir)) == 10  # kept for a look; a rerun starts the merge again


def test_rows_outside_the_filter_refuse_the_merge(cms, tmp_path):
    serve(cms)
    cms.add_fault("unfiltered", offset=0)  # the API silently skips the filter for one page
    cfg = config(cms, tmp_path / "out")
    with pytest.raises(pp.VerificationError, match="rows outside the filter, first Gnrc_Name='Insulin Glargine'"):
        pp.pull(cfg, say=quiet)
    assert not os.path.exists(final(cfg))


def test_command_line_exit_codes(cms, tmp_path):
    serve(cms)
    args = ["--out", str(tmp_path / "out"), "--years", "2024", "--uuid", f"2024={UUID}", "--base-url",
            cms.base_url, "--values", ",".join(GENERICS), "--size", "10", "--backoff-base", "0.01",
            "--attempts", "2"]
    assert pp.main(args) == 0
    good = pp.file_sha256(os.path.join(str(tmp_path / "out"), pp.year_file(2024)))
    cms.add_fault("shift", offset=30)
    assert pp.main(args + ["--force"]) == 3  # did not verify
    assert pp.file_sha256(os.path.join(str(tmp_path / "out"), pp.year_file(2024))) == good  # old file kept
    cms.add_fault("status", offset=0, status=503, times=10)
    assert pp.main(args + ["--force"]) == 1  # gave up
    with pytest.raises(SystemExit) as usage:
        pp.main(args + ["--workers", "40"])
    assert usage.value.code == 2
