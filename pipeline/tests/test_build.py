"""pipeline/build_data.py on a tiny synthetic raw folder: two data years, a few prescribers covering all 14
products (Victoza 2-Pak and 3-Pak rows and two Bydureon pens that must merge), a row at the suppression floor
with suppressed beneficiary fields, a prescriber who moved city, specialties beyond the top eight, and a
geography file per year. Checks schemas and types, pid uniqueness and stability, that no output carries an
NPI or a name, the product mapping, claim sums, meta.json and its checksums, and the build's own refusals.
Expected values are computed here from the raw rows and SPEC section 2, not with the build's own tables."""
import csv
import gzip
import hashlib
import json
import os
import re
from collections import Counter, defaultdict

import duckdb
import pytest

import build_data

YEARS = [2023, 2024]
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
PRODUCTS = ["Ozempic", "Mounjaro", "Trulicity", "Rybelsus", "Victoza", "Liraglutide (generic)", "Bydureon",
            "Byetta", "Soliqua", "Xultophy", "Adlyxin", "Wegovy", "Zepbound", "Saxenda"]  # SPEC: product_id order
BRAND = {  # CMS brand string -> (generic name, product)
    "Ozempic": ("Semaglutide", "Ozempic"), "Rybelsus": ("Semaglutide", "Rybelsus"),
    "Wegovy": ("Semaglutide", "Wegovy"), "Mounjaro": ("Tirzepatide", "Mounjaro"),
    "Zepbound": ("Tirzepatide", "Zepbound"), "Trulicity": ("Dulaglutide", "Trulicity"),
    "Victoza 2-Pak": ("Liraglutide", "Victoza"), "Victoza 3-Pak": ("Liraglutide", "Victoza"),
    "Liraglutide": ("Liraglutide", "Liraglutide (generic)"), "Saxenda": ("Liraglutide", "Saxenda"),
    "Bydureon": ("Exenatide Microspheres", "Bydureon"), "Bydureon Bcise": ("Exenatide Microspheres", "Bydureon"),
    "Byetta": ("Exenatide", "Byetta"), "Adlyxin": ("Lixisenatide", "Adlyxin"),
    "Soliqua 100-33": ("Insulin Glargine/Lixisenatide", "Soliqua"),
    "Xultophy 100-3.6": ("Insulin Degludec/Liraglutide", "Xultophy"),
}
STATE_CODE = {"Ohio": "OH", "Texas": "TX", "Puerto Rico": "PR"}
REGION = {"OH": "Midwest", "TX": "South", "FL": "South", "CA": "West", "NY": "Northeast", "PR": "Other"}
SUPPRESSED = {"Tot_Benes": "", "GE65_Sprsn_Flag": "*", "GE65_Tot_Clms": "", "GE65_Tot_30day_Fills": "",
              "GE65_Tot_Drug_Cst": "", "GE65_Tot_Day_Suply": "", "GE65_Bene_Sprsn_Flag": "*", "GE65_Tot_Benes": ""}
RESIDENT = "Student in an Organized Health Care Education/Training Program"

ALVARADO, BRENNAN, OKONKWO, DUBOIS, EVANGELISTA = "1000000001", "1000000002", "1000000003", "1000000004", "1000000005"
CORE = [  # year, npi, last name, first name, city, state, specialty, brand, claims[, overrides]
    (2023, ALVARADO, "Alvarado", "Marisol", "Columbus", "OH", "Endocrinology", "Ozempic", 40),
    (2023, ALVARADO, "Alvarado", "Marisol", "Columbus", "OH", "Endocrinology", "Victoza 2-Pak", 12),
    (2023, ALVARADO, "Alvarado", "Marisol", "Columbus", "OH", "Endocrinology", "Victoza 3-Pak", 15),
    (2024, ALVARADO, "Alvarado", "Marisol", "CLEVELAND", "OH", "Endocrinology", "Ozempic", 55),  # moved
    (2024, ALVARADO, "Alvarado", "Marisol", "CLEVELAND", "OH", "Endocrinology", "Mounjaro", 20),
    (2024, ALVARADO, "Alvarado", "Marisol", "CLEVELAND", "OH", "Endocrinology", "Victoza 3-Pak", 11),
    (2023, BRENNAN, "Brennan", "Thaddeus", "columbus", "OH", "Family Practice", "Trulicity", 30),
    (2024, BRENNAN, "Brennan", "Thaddeus", "columbus", "OH", "Family Practice", "Trulicity", 25),
    (2024, BRENNAN, "Brennan", "Thaddeus", "columbus", "OH", "Family Practice", "Liraglutide", 14),
    (2024, OKONKWO, "Okonkwo", "Chiamaka", "Houston", "TX", RESIDENT, "Mounjaro", 11, SUPPRESSED),  # floor
    (2023, DUBOIS, "Dubois", "Amaury", "San Juan", "PR", "Internal Medicine", "Bydureon Bcise", 18),
    (2023, DUBOIS, "Dubois", "Amaury", "San Juan", "PR", "Internal Medicine", "Bydureon", 12),
    (2024, DUBOIS, "Dubois", "Amaury", "San Juan", "PR", "Internal Medicine", "Soliqua 100-33", 16),
    (2024, DUBOIS, "Dubois", "Amaury", "San Juan", "PR", "Internal Medicine", "Xultophy 100-3.6", 13),
    (2023, EVANGELISTA, "Evangelista", "Leilani", "Los Angeles", "CA", "Nurse Practitioner", "Byetta", 11),
    (2023, EVANGELISTA, "Evangelista", "Leilani", "Los Angeles", "CA", "Nurse Practitioner", "Adlyxin", 12),
    (2024, EVANGELISTA, "Evangelista", "Leilani", "Los Angeles", "CA", "Nurse Practitioner", "Wegovy", 19),
    (2024, EVANGELISTA, "Evangelista", "Leilani", "Los Angeles", "CA", "Nurse Practitioner", "Zepbound", 23),
    (2024, EVANGELISTA, "Evangelista", "Leilani", "Los Angeles", "CA", "Nurse Practitioner", "Saxenda", 17),
    (2024, EVANGELISTA, "Evangelista", "Leilani", "Los Angeles", "CA", "Nurse Practitioner", "Rybelsus", 21),
]
# Two more prescribers in each of eight specialties, so those eight are the top specialty groups and the
# resident (one prescriber) falls into "Other".
FILLER_SPECIALTIES = ["Endocrinology", "Family Practice", "Internal Medicine", "Nurse Practitioner",
                      "Physician Assistant", "Cardiology", "General Practice", "Nephrology"]
PLACES = [("Albany", "NY"), ("Miami", "FL"), ("Dallas", "TX"), ("Akron", "OH")]
FILLERS = [(2024, f"10000001{i:02d}", f"Surname{i:02d}", f"Given{i:02d}", *PLACES[i % 4],
            FILLER_SPECIALTIES[i // 2], "Trulicity", 11 + i) for i in range(16)]
ROWS = CORE + FILLERS

GEO_HEADER = ["Prscrbr_Geo_Lvl", "Prscrbr_Geo_Cd", "Prscrbr_Geo_Desc", "Brnd_Name", "Gnrc_Name", "Tot_Prscrbrs",
              "Tot_Clms", "Tot_30day_Fills", "Tot_Drug_Cst", "Tot_Benes", "GE65_Sprsn_Flag", "GE65_Tot_Clms",
              "GE65_Tot_30day_Fills", "GE65_Tot_Drug_Cst", "GE65_Bene_Sprsn_Flag", "GE65_Tot_Benes",
              "LIS_Bene_Cst_Shr", "NonLIS_Bene_Cst_Shr", "Opioid_Drug_Flag", "Opioid_LA_Drug_Flag",
              "Antbtc_Drug_Flag", "Antpsyct_Drug_Flag"]
GEO = {  # level, code, description, brand, generic, prescribers, claims
    2023: [("National", "", "National", "Ozempic", "Semaglutide", "5000", "60000"),
           ("National", "", "National", "Victoza 2-Pak", "Liraglutide", "800", "9000"),
           ("National", "", "National", "Victoza 3-Pak", "Liraglutide", "700", "11000"),
           ("National", "", "National", "Trulicity", "Dulaglutide", "4000", "50000"),
           ("National", "", "National", "Bydureon Bcise", "Exenatide Microspheres", "300", "3000"),
           ("National", "", "National", "Lantus", "Insulin Glargine", "9000", "90000"),  # not GLP-1
           ("State", "39", "Ohio", "Ozempic", "Semaglutide", "300", "4000"),
           ("State", "39", "Ohio", "Victoza 2-Pak", "Liraglutide", "20", "300"),
           ("State", "39", "Ohio", "Victoza 3-Pak", "Liraglutide", "50", "700"),
           ("State", "72", "Puerto Rico", "Bydureon", "Exenatide Microspheres", "", "120"),  # count suppressed
           ("State", "", "Foreign Country", "Ozempic", "Semaglutide", "3", "40")],  # no state code
    2024: [("National", "", "National", "Ozempic", "Semaglutide", "6000", "70000"),
           ("National", "", "National", "Mounjaro", "Tirzepatide", "3000", "40000"),
           ("National", "", "National", "Victoza 3-Pak", "Liraglutide", "500", "5000"),
           ("National", "", "National", "Trulicity", "Dulaglutide", "3500", "45000"),
           ("National", "", "National", "Zepbound", "Tirzepatide", "200", "3000"),
           ("State", "48", "Texas", "Mounjaro", "Tirzepatide", "250", "3500"),
           ("State", "39", "Ohio", "Mounjaro", "Tirzepatide", "180", "2600"),
           ("State", "", "Foreign Country", "Mounjaro", "Tirzepatide", "2", "30")],
}
NPIS = sorted({r[1] for r in ROWS})
NAMES = sorted({r[2] for r in ROWS} | {r[3] for r in ROWS})


def cms_row(year, npi, last, first, city, state, specialty, brand, claims, overrides=None):
    """A row shaped like the API's (every value a string), as pull_partd.py writes it."""
    row = {"Prscrbr_NPI": npi, "Prscrbr_Last_Org_Name": last, "Prscrbr_First_Name": first, "Prscrbr_City": city,
           "Prscrbr_State_Abrvtn": state, "Prscrbr_State_FIPS": "39", "Prscrbr_Type": specialty,
           "Prscrbr_Type_Src": "S", "Brnd_Name": brand, "Gnrc_Name": BRAND.get(brand, ("Semaglutide",))[0],
           "Tot_Clms": str(claims), "Tot_30day_Fills": f"{claims * 1.5:.1f}", "Tot_Day_Suply": str(claims * 30),
           "Tot_Drug_Cst": f"{claims * 812.37:.2f}", "Tot_Benes": str(max(11, claims // 2)), "GE65_Sprsn_Flag": "",
           "GE65_Tot_Clms": str(claims // 2), "GE65_Tot_30day_Fills": f"{claims * 0.7:.1f}",
           "GE65_Tot_Drug_Cst": f"{claims * 400.1:.2f}", "GE65_Tot_Day_Suply": str(claims * 15),
           "GE65_Bene_Sprsn_Flag": "#", "GE65_Tot_Benes": "", "year": year}
    row.update(overrides or {})
    return row


def write_raw(root, rows=ROWS, found_rows=None):
    os.makedirs(os.path.join(root, "partd"), exist_ok=True)
    os.makedirs(os.path.join(root, "geo"), exist_ok=True)
    counts = Counter()
    for year in YEARS:
        with gzip.open(os.path.join(root, "partd", f"partd_prov_drug_{year}.ndjson.gz"), "wt", encoding="utf-8") as f:
            for r in rows:
                if r[0] == year:
                    f.write(json.dumps(cms_row(*r), separators=(",", ":")) + "\n")
                    counts[year] += 1
            f.write("\n")  # a blank line is skipped
        with open(os.path.join(root, "geo", f"geo_{year}.csv"), "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(GEO_HEADER)
            for g in GEO[year]:
                w.writerow(list(g) + ["1.0", "2.0", "", "", "", "", "", "", "", "", "", "N", "N", "N", "N"])
    summary = {"years": [{"year": y, "uuid": f"uuid-{y}", "found_rows": (found_rows or counts)[y]} for y in YEARS]}
    with open(os.path.join(root, "partd", "pull_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f)


def expected_pid(npi):
    """SPEC: 6 Crockford base32 characters of sha256("target-drift-v1:" + npi), low bits first."""
    v = int.from_bytes(hashlib.sha256(f"target-drift-v1:{npi}".encode()).digest(), "big")
    return "".join(CROCKFORD[(v >> (5 * i)) & 31] for i in range(6))


def npi_hash(npi):
    return hashlib.sha256(f"target-drift-v1:{npi}".encode()).hexdigest()[:16]


def table(out, name):
    con = duckdb.connect()
    cur = con.execute(f"SELECT * FROM read_parquet('{os.path.join(str(out), name)}')")
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, row)) for row in cur.fetchall()]


def schema(out, name):
    con = duckdb.connect()
    return con.execute(f"DESCRIBE SELECT * FROM read_parquet('{os.path.join(str(out), name)}')").fetchall()


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    raw, out = tmp_path_factory.mktemp("raw"), tmp_path_factory.mktemp("out")
    write_raw(str(raw))
    meta = build_data.build(str(raw), str(out), YEARS)
    return str(raw), str(out), meta


def hcp_of_npi(out):
    """hcp_id per NPI, found the way the app matches an uploaded NPI list: through npi_hash."""
    by_hash = {r["npi_hash"]: r["hcp_id"] for r in table(out, "npi_hash.parquet")}
    return {npi: by_hash[npi_hash(npi)] for npi in NPIS}


# ----------------------------------------------------------------------------- tests


def test_schemas_and_types(built):
    _, out, meta = built
    expected = {
        "fact.parquet": [("hcp_id", "UINTEGER"), ("year", "USMALLINT"), ("product_id", "UTINYINT"), ("claims", "UINTEGER")],
        "hcp.parquet": [("hcp_id", "UINTEGER"), ("pid", "VARCHAR"), ("specialty", "VARCHAR"),
                        ("specialty_group", "VARCHAR"), ("city", "VARCHAR"), ("state", "VARCHAR"), ("region", "VARCHAR")],
        "npi_hash.parquet": [("hcp_id", "UINTEGER"), ("npi_hash", "VARCHAR")],
        "geo.parquet": [("level", "VARCHAR"), ("state", "VARCHAR"), ("year", "USMALLINT"), ("product_id", "UTINYINT"),
                        ("claims", "UINTEGER"), ("prescribers", "UINTEGER")],
    }
    for name, columns in expected.items():
        assert [(c[0], c[1]) for c in schema(out, name)] == columns, name
    assert sorted(os.listdir(out)) == ["fact.parquet", "geo.parquet", "hcp.parquet", "meta.json", "npi_hash.parquet"]
    assert json.load(open(os.path.join(out, "meta.json"), encoding="utf-8")) == meta


def test_fact_maps_brands_to_products_merges_pack_sizes_and_keeps_claim_sums(built):
    _, out, meta = built
    hcp = hcp_of_npi(out)
    expected = defaultdict(int)
    for r in ROWS:
        expected[(hcp[r[1]], r[0], PRODUCTS.index(BRAND[r[7]][1]))] += r[8]
    fact = table(out, "fact.parquet")
    assert {(f["hcp_id"], f["year"], f["product_id"]): f["claims"] for f in fact} == dict(expected)
    assert len(fact) == len(expected)  # one row per HCP x product x year
    assert expected[(hcp[ALVARADO], 2023, PRODUCTS.index("Victoza"))] == 27  # 2-Pak 12 + 3-Pak 15
    assert expected[(hcp[DUBOIS], 2023, PRODUCTS.index("Bydureon"))] == 30  # Bydureon 12 + Bydureon Bcise 18
    assert expected[(hcp[OKONKWO], 2024, PRODUCTS.index("Mounjaro"))] == 11  # the floor row is kept
    assert {f["product_id"] for f in fact} == set(range(14))  # every product is reachable
    assert min(f["claims"] for f in fact) >= 11
    keys = [(f["product_id"], f["year"], f["hcp_id"]) for f in fact]
    assert keys == sorted(keys)  # sorted by product_id, year, hcp_id
    for p in meta["products"]:
        for y in YEARS:
            raw_sum = sum(r[8] for r in ROWS if r[0] == y and BRAND[r[7]][1] == p["name"])
            assert p["byYear"][str(y)]["claims"] == raw_sum, (p["name"], y)


def test_hcp_attributes_come_from_the_latest_visible_year(built):
    _, out, _ = built
    hcp = hcp_of_npi(out)
    rows = {r["hcp_id"]: r for r in table(out, "hcp.parquet")}
    assert sorted(rows) == list(range(len(NPIS)))  # dense ids
    a = rows[hcp[ALVARADO]]
    assert (a["city"], a["state"], a["region"], a["specialty"]) == ("Cleveland", "OH", "Midwest", "Endocrinology")
    assert rows[hcp[BRENNAN]]["city"] == "Columbus"  # all lower case input is title cased
    o = rows[hcp[OKONKWO]]
    assert (o["specialty"], o["specialty_group"]) == ("Resident or trainee", "Other")  # alias, ninth specialty
    assert (rows[hcp[DUBOIS]]["region"], rows[hcp[EVANGELISTA]]["region"]) == ("Other", "West")
    assert {r["specialty_group"] for r in rows.values()} == set(FILLER_SPECIALTIES) | {"Other"}
    assert all(r["region"] == REGION[r["state"]] for r in rows.values())
    territory = [(rows[i]["state"], rows[i]["city"]) for i in sorted(rows)]
    assert territory == sorted(territory)  # a state or a city is a contiguous id range


def test_pid_is_unique_documented_and_stable(built, tmp_path):
    raw, out, meta = built
    hcp = hcp_of_npi(out)
    pids = {r["hcp_id"]: r["pid"] for r in table(out, "hcp.parquet")}
    assert len(set(pids.values())) == len(pids)
    assert all(re.fullmatch(f"[{CROCKFORD}]{{6}}", p) for p in pids.values())
    assert {npi: pids[hcp[npi]] for npi in NPIS} == {npi: expected_pid(npi) for npi in NPIS}
    # the same input builds the same bytes
    again = tmp_path / "again"
    build_data.build(raw, str(again), YEARS)
    assert json.load(open(again / "meta.json", encoding="utf-8"))["files"] == meta["files"]
    # a new prescriber changes ids, not the existing pids
    raw2, out2 = tmp_path / "raw2", tmp_path / "out2"
    write_raw(str(raw2), ROWS + [(2024, "1000000999", "Newcomer", "Nadia", "Boise", "ID", "Endocrinology", "Ozempic", 31)])
    build_data.build(str(raw2), str(out2), YEARS)
    by_hash = {r["npi_hash"]: r["hcp_id"] for r in table(str(out2), "npi_hash.parquet")}
    pids2 = {r["hcp_id"]: r["pid"] for r in table(str(out2), "hcp.parquet")}
    assert {npi: pids2[by_hash[npi_hash(npi)]] for npi in NPIS} == {npi: expected_pid(npi) for npi in NPIS}


def test_no_output_contains_npis_or_names(built):
    _, out, _ = built
    allowed_columns = {"hcp_id", "year", "product_id", "claims", "pid", "specialty", "specialty_group", "city",
                       "state", "region", "npi_hash", "level", "prescribers"}
    texts = []
    for name in sorted(os.listdir(out)):
        path = os.path.join(out, name)
        with open(path, "rb") as f:
            texts.append(f.read().decode("latin-1"))  # raw bytes, compressed pages included
        if name.endswith(".parquet"):
            rows = table(out, name)
            assert set(rows[0]) <= allowed_columns, name
            texts.append("\n".join(str(v) for r in rows for v in r.values()))  # decoded values
    blob = "\n".join(texts)
    for npi in NPIS:
        assert npi not in blob
    for name in NAMES:
        assert not re.search(rf"\b{re.escape(name)}\b", blob), name
    hashes = {r["npi_hash"] for r in table(out, "npi_hash.parquet")}
    assert hashes == {npi_hash(n) for n in NPIS}  # salted hashes, never the NPI itself


def test_geo_keeps_glp1_national_and_state_totals_and_merges_pack_sizes(built):
    _, out, _ = built
    expected = defaultdict(lambda: [0, 0])
    for year, rows in GEO.items():
        for level, _, desc, brand, generic, prescribers, claims in rows:
            if brand not in BRAND or BRAND[brand][0] != generic:
                continue
            state = "US" if level == "National" else STATE_CODE.get(desc)
            if state is None:
                continue
            key = (level.lower(), state, year, PRODUCTS.index(BRAND[brand][1]))
            expected[key][0] += int(claims)
            expected[key][1] += int(prescribers or 0)
    geo = table(out, "geo.parquet")
    assert {(g["level"], g["state"], g["year"], g["product_id"]): [g["claims"], g["prescribers"]] for g in geo} \
        == dict(expected)
    assert expected[("national", "US", 2023, PRODUCTS.index("Victoza"))] == [20000, 1500]
    assert expected[("state", "PR", 2023, PRODUCTS.index("Bydureon"))] == [120, 0]
    keys = [(g["level"], g["state"], g["year"], g["product_id"]) for g in geo]
    assert keys == sorted(keys)


def test_meta_fields_and_checksums(built):
    raw, out, meta = built
    assert set(meta) == {"version", "builtAt", "salt", "years", "latestYear", "rows", "hcps", "files", "yearsDetail",
                         "products", "states", "specialtyGroups", "sources"}
    assert (meta["years"], meta["latestYear"], meta["salt"]) == (YEARS, 2024, "target-drift-v1")
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", meta["builtAt"])
    assert list(meta["files"]) == ["fact.parquet", "hcp.parquet", "npi_hash.parquet", "geo.parquet"]
    for name, info in meta["files"].items():
        path = os.path.join(out, name)
        assert info["bytes"] == os.path.getsize(path)
        assert info["sha256"] == hashlib.sha256(open(path, "rb").read()).hexdigest()
    assert meta["version"] == hashlib.sha256("".join(f["sha256"] for f in meta["files"].values()).encode()).hexdigest()[:12]
    fact = table(out, "fact.parquet")
    assert (meta["rows"], meta["hcps"]) == (len(fact), len(NPIS))
    for detail in meta["yearsDetail"]:
        y = detail["year"]
        claims = sum(f["claims"] for f in fact if f["year"] == y)
        national = sum(int(g[6]) for g in GEO[y] if g[0] == "National" and g[3] in BRAND)
        assert (detail["claims"], detail["nationalClaims"]) == (claims, national)
        assert detail["coverage"] == round(claims / national, 4)
        assert detail["rawRows"] == sum(1 for r in ROWS if r[0] == y)
        assert detail["hcps"] == len({f["hcp_id"] for f in fact if f["year"] == y})
    assert [p["name"] for p in meta["products"]] == PRODUCTS and [p["id"] for p in meta["products"]] == list(range(14))
    victoza = meta["products"][PRODUCTS.index("Victoza")]
    assert victoza["brands"] == ["Victoza", "Victoza 2-Pak", "Victoza 3-Pak"]
    assert victoza["byYear"]["2023"] == {"claims": 27, "nationalClaims": 20000}
    states = {s["code"]: s for s in meta["states"]}
    assert states["PR"] == {"code": "PR", "name": "Puerto Rico", "region": "Other", "hcps": 1}
    assert sum(s["hcps"] for s in meta["states"]) == len(NPIS)
    groups = [g["hcps"] for g in meta["specialtyGroups"]]
    assert groups == sorted(groups, reverse=True) and sum(groups) == len(NPIS)
    assert meta["sources"]["prescriber"]["datasets"]["2024"] == "uuid-2024"


def bad_unknown_brand(rows):
    return rows + [(2024, "1000000777", "Quill", "Ivo", "Reno", "NV", "Endocrinology", "Ozempic Pen 2mg", 20)]


def bad_small_cell(rows):
    return rows + [(2024, "1000000778", "Quill", "Ivo", "Reno", "NV", "Endocrinology", "Ozempic", 7)]


@pytest.mark.parametrize("case, error, match", [
    ("unknown brand", SystemExit, "brands with no product mapping"),
    ("generic outside the class", SystemExit, "unexpected generic"),
    ("cell under 11 claims", AssertionError, "claims < 11"),  # for assertions: text of the failing check
    ("pull summary disagrees", AssertionError, "found_rows"),
])
def test_build_refuses_input_it_does_not_understand(tmp_path, case, error, match):
    rows, found = ROWS, None
    if case == "unknown brand":
        rows = bad_unknown_brand(ROWS)
    elif case == "cell under 11 claims":
        rows = bad_small_cell(ROWS)
    elif case == "pull summary disagrees":
        found = {y: sum(1 for r in ROWS if r[0] == y) + (y == 2024) for y in YEARS}
    raw = tmp_path / "raw"
    write_raw(str(raw), rows, found)
    if case == "generic outside the class":
        path = raw / "partd" / "partd_prov_drug_2024.ndjson.gz"
        with gzip.open(path, "at", encoding="utf-8") as f:
            f.write(json.dumps(cms_row(2024, "1000000779", "Quill", "Ivo", "Reno", "NV", "Endocrinology", "Lantus", 40,
                                       {"Gnrc_Name": "Insulin Glargine"})) + "\n")
    with pytest.raises(error) as failure:
        build_data.build(str(raw), str(tmp_path / "out"), YEARS)
    if error is SystemExit:
        assert match in str(failure.value)
    else:  # the build's validations are bare asserts: check which one fired
        assert match in str(failure.traceback[-1].statement)
