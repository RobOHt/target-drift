"""pipeline/pull_geo.py against the fake CMS API: the expected size comes from dataset-resources (or the
known size when that API is down), a cut transfer is retried, a wrong size or a different file is
refused without touching the existing file, and a current file is not downloaded again."""
import json
import os

import pytest

import pull_geo as pg
import pull_partd as pp

UUID = pg.KNOWN[2024].uuid
NAME = "MUP_DPR_RY26_P04_V10_DY24_Geo.csv"
FAST = pp.RetryPolicy(attempts=3, base=0.01, cap=0.05, timeout=2.0, deadline=5.0)
HEADER = ("Prscrbr_Geo_Lvl,Prscrbr_Geo_Cd,Prscrbr_Geo_Desc,Brnd_Name,Gnrc_Name,Tot_Prscrbrs,Tot_Clms,"
          "Tot_30day_Fills,Tot_Drug_Cst,Tot_Benes\n")
CSV = (HEADER + "".join(f"State,{i:02d},State {i},Ozempic,Semaglutide,{100 + i},{1000 + i},1500.5,99.25,\n"
                        for i in range(300))).encode()


def quiet(msg):
    pass


def publish(cms, body=CSV, size=None):
    """Serve the CSV and its dataset-resources entry (next to a PDF, as on data.cms.gov); return the
    matching known table."""
    url = f"{cms.root}/files/{NAME}"
    cms.files[NAME] = body
    cms.resources[UUID] = [
        {"name": "Medicare Part D Prescribers - by Geography and Drug 2024",
         "fileSize": len(body) if size is None else size, "downloadURL": url},
        {"name": "Medicare Part D Prescribers Methodology", "fileSize": 411887,
         "downloadURL": f"{cms.root}/files/methodology.pdf"},
    ]
    return {2024: pg.GeoSource(UUID, url, len(body))}


def run(cms, out, known, **kw):
    log = pp.RequestLog(os.path.join(str(out), pg.LOG_FILE))
    try:
        return pg.pull_geo([2024], str(out), client=pp.HttpClient(FAST, log), base_url=cms.base_url,
                           known=known, say=quiet, **kw)
    finally:
        log.close()


def hits(cms, endpoint):
    return [h for h in cms.hits if h.endpoint == endpoint]


def test_download_is_verified_and_written_atomically(cms, tmp_path):
    known = publish(cms)
    [entry] = run(cms, tmp_path, known)
    dest = tmp_path / "geo_2024.csv"
    assert dest.read_bytes() == CSV
    assert entry["size_from"] == "dataset-resources" and entry["bytes"] == len(CSV)
    assert entry["sha256"] == pp.file_sha256(str(dest))
    summary = json.loads((tmp_path / pg.SUMMARY_FILE).read_text(encoding="utf-8"))
    assert [y["year"] for y in summary["years"]] == [2024]
    assert [h.endpoint for h in cms.hits] == ["resources", "file"]
    assert sorted(os.listdir(tmp_path)) == sorted(["geo_2024.csv", pg.SUMMARY_FILE, pg.LOG_FILE])  # no temp files


def test_cut_transfer_is_retried(cms, tmp_path):
    known = publish(cms)
    cms.add_fault("truncate", endpoint="file")
    run(cms, tmp_path, known)
    assert (tmp_path / "geo_2024.csv").read_bytes() == CSV
    assert len(hits(cms, "file")) == 2


def test_wrong_size_is_retried_then_refused_and_the_old_file_is_kept(cms, tmp_path):
    known = publish(cms, size=len(CSV) + 5)
    (tmp_path / "geo_2024.csv").write_bytes(b"old copy")
    with pytest.raises(pp.PullError, match=f"got {len(CSV):,} bytes, expected {len(CSV) + 5:,}"):
        run(cms, tmp_path, known)
    assert (tmp_path / "geo_2024.csv").read_bytes() == b"old copy"
    assert len(hits(cms, "file")) == FAST.attempts


def test_a_different_file_is_refused_without_retrying(cms, tmp_path):
    other = b"Rndrng_NPI,Rndrng_Prvdr_Last_Org_Name\n1234567890,Smith\n"
    known = publish(cms, body=other)
    with pytest.raises(pp.PullError, match="header lacks"):
        run(cms, tmp_path, known)
    assert not (tmp_path / "geo_2024.csv").exists()
    assert len(hits(cms, "file")) == 1


def test_resources_api_down_falls_back_to_the_known_size(cms, tmp_path):
    known = publish(cms)
    cms.add_fault("status", endpoint="resources", status=500, times=10)
    [entry] = run(cms, tmp_path, known)
    assert entry["size_from"].startswith("known")
    assert (tmp_path / "geo_2024.csv").read_bytes() == CSV


def test_current_file_is_skipped(cms, tmp_path):
    known = publish(cms)
    (tmp_path / "geo_2024.csv").write_bytes(CSV)
    [entry] = run(cms, tmp_path, known)
    assert entry["skipped"] and hits(cms, "file") == []
    [entry] = run(cms, tmp_path, known, force=True)
    assert not entry.get("skipped") and len(hits(cms, "file")) == 1


def test_dry_run_downloads_nothing(cms, tmp_path):
    known = publish(cms)
    log = pp.RequestLog(None)
    [plan] = pg.pull_geo([2024], str(tmp_path / "out"), client=pp.HttpClient(FAST, log),
                         base_url=cms.base_url, known=known, dry_run=True, say=quiet)
    assert plan["dry_run"] and plan["bytes"] == len(CSV)
    assert hits(cms, "file") == [] and not (tmp_path / "out").exists()


def test_command_line(cms, tmp_path):
    publish(cms)  # served under the real 2024 dataset uuid, so the built in table resolves through it
    args = ["--out", str(tmp_path), "--years", "2024", "--base-url", cms.base_url, "--backoff-base", "0.01",
            "--attempts", "2"]
    assert pg.main(args) == 0
    assert (tmp_path / "geo_2024.csv").read_bytes() == CSV
    publish(cms, body=b"not,the,file\n")
    assert pg.main(args + ["--force"]) == 1
    assert (tmp_path / "geo_2024.csv").read_bytes() == CSV
