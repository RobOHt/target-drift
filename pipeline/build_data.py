"""Build the files the web app ships, from the raw CMS pulls in data/raw.

Inputs (see pipeline/pull_partd.py and README "Data"):
  data/raw/partd/partd_prov_drug_<year>.ndjson.gz   Medicare Part D Prescribers by Provider and Drug,
                                                    GLP-1/GIP generics only, one file per data year
  data/raw/geo/geo_<year>.csv                        Medicare Part D Prescribers by Geography and Drug

Outputs (web/public/data):
  fact.parquet   hcp_id, year, product_id, claims       one row per prescriber x product x year
  hcp.parquet    hcp_id, pid, specialty, specialty_group, city, state, region
  npi_hash.parquet  hcp_id, npi_hash   (fetched only when a user matches an NPI list)
  geo.parquet    level, state, year, product_id, claims, prescribers   unsuppressed national and state totals
  meta.json      products, states, specialties, years, counts, sources, checksums

Prescriber names and NPIs are never written. Each HCP gets a stable pseudonymous id (pid), and
npi_hash = first 16 hex chars of sha256(SALT + ":" + npi) so a user can match their own NPI list
in the browser without the shipped data containing NPIs.

Usage: python -I pipeline/build_data.py [--raw data/raw] [--out web/public/data] [--years 2019,...,2024]
From Python (the tests do this): build(raw, out, years) returns meta.
"""
import argparse
import csv
import datetime as dt
import gzip
import hashlib
import json
import os
import sys
from collections import Counter, defaultdict
from typing import Sequence

import duckdb

SALT = "target-drift-v1"
YEARS = [2019, 2020, 2021, 2022, 2023, 2024]
# Brand string in the CMS file -> product. Pack sizes and pen variants are one product.
PRODUCT_OF_BRAND = {
    "Ozempic": "Ozempic",
    "Rybelsus": "Rybelsus",
    "Wegovy": "Wegovy",
    "Mounjaro": "Mounjaro",
    "Zepbound": "Zepbound",
    "Trulicity": "Trulicity",
    "Victoza 2-Pak": "Victoza",
    "Victoza 3-Pak": "Victoza",
    "Victoza": "Victoza",
    "Liraglutide": "Liraglutide (generic)",
    "Saxenda": "Saxenda",
    "Bydureon": "Bydureon",
    "Bydureon Bcise": "Bydureon",
    "Bydureon Pen": "Bydureon",
    "Byetta": "Byetta",
    "Adlyxin": "Adlyxin",
    "Soliqua 100-33": "Soliqua",
    "Xultophy 100-3.6": "Xultophy",
}
# Product order is the product_id. Makers are public facts about each brand.
PRODUCTS = [
    ("Ozempic", "Semaglutide", "Novo Nordisk", "injectable"),
    ("Mounjaro", "Tirzepatide", "Eli Lilly", "injectable"),
    ("Trulicity", "Dulaglutide", "Eli Lilly", "injectable"),
    ("Rybelsus", "Semaglutide", "Novo Nordisk", "oral"),
    ("Victoza", "Liraglutide", "Novo Nordisk", "injectable"),
    ("Liraglutide (generic)", "Liraglutide", "Generic", "injectable"),
    ("Bydureon", "Exenatide ER", "AstraZeneca", "injectable"),
    ("Byetta", "Exenatide", "AstraZeneca", "injectable"),
    ("Soliqua", "Insulin glargine/lixisenatide", "Sanofi", "injectable"),
    ("Xultophy", "Insulin degludec/liraglutide", "Novo Nordisk", "injectable"),
    ("Adlyxin", "Lixisenatide", "Sanofi", "injectable"),
    ("Wegovy", "Semaglutide", "Novo Nordisk", "injectable"),
    ("Zepbound", "Tirzepatide", "Eli Lilly", "injectable"),
    ("Saxenda", "Liraglutide", "Novo Nordisk", "injectable"),
]
PRODUCT_ID = {p[0]: i for i, p in enumerate(PRODUCTS)}
GLP1_GENERICS = {
    "Semaglutide", "Tirzepatide", "Dulaglutide", "Liraglutide", "Exenatide",
    "Exenatide Microspheres", "Lixisenatide", "Insulin Glargine/Lixisenatide",
    "Insulin Degludec/Liraglutide",
}
REGION = {}
for r, states in {
    "Northeast": "CT ME MA NH RI VT NJ NY PA",
    "Midwest": "IL IN MI OH WI IA KS MN MO NE ND SD",
    "South": "DE FL GA MD NC SC VA DC WV AL KY MS TN AR LA OK TX",
    "West": "AZ CO ID MT NV NM UT WY AK CA HI OR WA",
}.items():
    for s in states.split():
        REGION[s] = r
STATE_NAME = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado",
    "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia",
    "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas",
    "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts",
    "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana",
    "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico",
    "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
    "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
    "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming", "PR": "Puerto Rico", "VI": "Virgin Islands",
    "GU": "Guam", "MP": "Northern Mariana Islands", "AS": "American Samoa", "AA": "Armed Forces Americas",
    "AE": "Armed Forces Europe", "AP": "Armed Forces Pacific", "XX": "Unknown", "ZZ": "Foreign country",
}
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
SPECIALTY_ALIAS = {"Student in an Organized Health Care Education/Training Program": "Resident or trainee"}
SPECIALTY_GROUPS = 8  # the most common specialties keep their own group, the rest are "Other"


def b32(digest: bytes, n: int, offset: int = 0) -> str:
    v = int.from_bytes(digest, "big") >> (offset * 5)
    out = []
    for _ in range(n):
        out.append(CROCKFORD[v & 31])
        v >>= 5
    return "".join(out)


def sha(npi: str) -> bytes:
    return hashlib.sha256(f"{SALT}:{npi}".encode()).digest()


def file_sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default="data/raw")
    ap.add_argument("--out", default="web/public/data")
    ap.add_argument("--years", default=",".join(map(str, YEARS)), help="comma separated data years")
    a = ap.parse_args()
    build(a.raw, a.out, [int(y) for y in a.years.split(",") if y.strip()])


def build(raw: str = "data/raw", out: str = "web/public/data", years: Sequence[int] = YEARS) -> dict:
    """Build the shipped files from raw into out for the given data years; returns meta."""
    years = list(years)
    os.makedirs(out, exist_ok=True)

    # 1. Read prescriber x brand x year rows, map brands to products, keep the latest attributes per NPI.
    agg = defaultdict(int)  # (npi, year, product) -> claims
    attrs = {}  # npi -> (year, city, state, specialty)
    raw_rows = Counter()
    raw_claims = Counter()
    unknown_brands = Counter()
    for year in years:
        path = os.path.join(raw, "partd", f"partd_prov_drug_{year}.ndjson.gz")
        with gzip.open(path, "rt", encoding="utf-8") as f:
            for line in f:
                if not line.strip():
                    continue
                r = json.loads(line)
                if r["Gnrc_Name"] not in GLP1_GENERICS:
                    raise SystemExit(f"unexpected generic {r['Gnrc_Name']!r} in {path}")
                brand = r["Brnd_Name"]
                product = PRODUCT_OF_BRAND.get(brand)
                if product is None:
                    unknown_brands[brand] += 1
                    continue
                claims = int(r["Tot_Clms"])
                npi = r["Prscrbr_NPI"]
                raw_rows[year] += 1
                raw_claims[(year, product)] += claims
                agg[(npi, year, PRODUCT_ID[product])] += claims
                prev = attrs.get(npi)
                if prev is None or year >= prev[0]:
                    attrs[npi] = (year, r["Prscrbr_City"].strip(), r["Prscrbr_State_Abrvtn"].strip(),
                                  SPECIALTY_ALIAS.get(r["Prscrbr_Type"].strip(), r["Prscrbr_Type"].strip()) or "Unknown")
    if unknown_brands:
        raise SystemExit(f"brands with no product mapping: {dict(unknown_brands)}")

    # 2. Pseudonymous ids, unique by construction (a collision moves to the next slice of the hash).
    specialty_counts = Counter(v[3] for v in attrs.values())
    top_specialties = [s for s, _ in specialty_counts.most_common(SPECIALTY_GROUPS)]
    hcps = []
    used = set()
    for npi, (_, city, state, spec) in attrs.items():
        d = sha(npi)
        offset = 0
        pid = b32(d, 6)
        while pid in used:
            offset += 6
            pid = b32(d, 6, offset)
        used.add(pid)
        hcps.append({
            "npi": npi,
            "pid": pid,
            "npi_hash": d.hex()[:16],
            "specialty": spec,
            "specialty_group": spec if spec in top_specialties else "Other",
            "city": city.title() if city.isupper() or city.islower() else city,
            "state": state,
            "region": REGION.get(state, "Other"),
        })
    # Dense ids sorted by territory, so a state or city filter reads a contiguous range.
    hcps.sort(key=lambda h: (h["state"], h["city"], h["specialty"], h["npi_hash"]))
    hcp_id = {}
    for i, h in enumerate(hcps):
        h["hcp_id"] = i
        hcp_id[h["npi"]] = i

    # 3. Write Parquet through DuckDB with tight types, sorted for compression and pruning.
    #    Rows go in as pandas frames (row by row inserts take minutes for 1.4M rows).
    import pandas as pd
    con = duckdb.connect()
    keys = list(agg.keys())
    fact_df = pd.DataFrame({
        "hcp_id": [hcp_id[k[0]] for k in keys],
        "year": [k[1] for k in keys],
        "product_id": [k[2] for k in keys],
        "claims": [agg[k] for k in keys],
    })
    con.register("fact_df", fact_df)
    con.execute("""CREATE TABLE fact AS SELECT hcp_id::UINTEGER AS hcp_id, "year"::USMALLINT AS "year",
                   product_id::UTINYINT AS product_id, claims::UINTEGER AS claims FROM fact_df""")
    hcp_df = pd.DataFrame([{k: h[k] for k in ("hcp_id", "pid", "npi_hash", "specialty", "specialty_group",
                                               "city", "state", "region")} for h in hcps])
    con.register("hcp_df", hcp_df)
    con.execute("""CREATE TABLE hcp AS SELECT hcp_id::UINTEGER AS hcp_id, pid, npi_hash, specialty,
                   specialty_group, city, state, region FROM hcp_df""")
    # npi_hash only matters when a user matches their own NPI list, so it ships in its own file
    # that the app fetches on demand, keeping the first load small.

    # Unsuppressed national and state totals from the Geography and Drug files.
    geo_rows = []
    state_by_name = {v: k for k, v in STATE_NAME.items()}
    for year in years:
        path = os.path.join(raw, "geo", f"geo_{year}.csv")
        with open(path, encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                if r["Gnrc_Name"] not in GLP1_GENERICS:
                    continue
                product = PRODUCT_OF_BRAND.get(r["Brnd_Name"])
                if product is None:
                    continue
                level = r["Prscrbr_Geo_Lvl"]
                state = "US" if level == "National" else None
                if level == "State":
                    # Geo_Cd is the FIPS code, Geo_Desc the state name.
                    state = state_by_name.get(r["Prscrbr_Geo_Desc"].strip())
                    if state is None:
                        continue
                claims = int(float(r["Tot_Clms"])) if r["Tot_Clms"] else 0
                prescribers = int(float(r["Tot_Prscrbrs"])) if r["Tot_Prscrbrs"] else 0
                geo_rows.append((level.lower(), state, year, PRODUCT_ID[product], claims, prescribers))
    geo_df = pd.DataFrame(geo_rows, columns=["level", "state", "year", "product_id", "claims", "prescribers"])
    con.register("geo_df", geo_df)
    # Prescriber counts are per brand string, so summing them over pack sizes can double count an HCP;
    # they are kept only as an upper bound and the app does not use them for shares.
    con.execute("""CREATE TABLE geo2 AS SELECT level, state, "year"::USMALLINT AS "year", product_id::UTINYINT AS product_id,
                   sum(claims)::UINTEGER AS claims, sum(prescribers)::UINTEGER AS prescribers FROM geo_df GROUP BY ALL""")

    fact_path = os.path.join(out, "fact.parquet")
    hcp_path = os.path.join(out, "hcp.parquet")
    npi_hash_path = os.path.join(out, "npi_hash.parquet")
    geo_path = os.path.join(out, "geo.parquet")
    con.execute(f"COPY (SELECT * FROM fact ORDER BY product_id, year, hcp_id) TO '{fact_path}' "
                "(FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 122880)")
    con.execute(f"COPY (SELECT * EXCLUDE (npi_hash) FROM hcp ORDER BY hcp_id) TO '{hcp_path}' "
                "(FORMAT parquet, COMPRESSION zstd)")
    con.execute(f"COPY (SELECT hcp_id, npi_hash FROM hcp ORDER BY hcp_id) TO '{npi_hash_path}' "
                "(FORMAT parquet, COMPRESSION zstd)")
    con.execute(f"COPY (SELECT * FROM geo2 ORDER BY level, state, year, product_id) TO '{geo_path}' "
                "(FORMAT parquet, COMPRESSION zstd)")

    # 4. Validate against the raw input before writing meta.
    n_fact = con.execute("SELECT count(*) FROM fact").fetchone()[0]
    assert n_fact == len(agg)
    for (year, product), claims in raw_claims.items():
        got = con.execute("SELECT sum(claims) FROM fact WHERE year = ? AND product_id = ?",
                          [year, PRODUCT_ID[product]]).fetchone()[0]
        assert got == claims, (year, product, got, claims)
    assert con.execute("SELECT count(DISTINCT pid) = count(*) FROM hcp").fetchone()[0]
    assert con.execute("SELECT count(*) FROM fact WHERE claims < 11").fetchone()[0] == 0
    pull = json.load(open(os.path.join(raw, "partd", "pull_summary.json"), encoding="utf-8"))
    for y in pull["years"]:
        assert raw_rows[y["year"]] == y["found_rows"], (y["year"], raw_rows[y["year"]], y["found_rows"])

    years_meta = []
    for year in years:
        r = con.execute("SELECT count(*), sum(claims), count(DISTINCT hcp_id) FROM fact WHERE year = ?",
                        [year]).fetchone()
        nat = con.execute("SELECT sum(claims) FROM geo2 WHERE level = 'national' AND year = ?", [year]).fetchone()[0]
        years_meta.append({"year": year, "rows": r[0], "claims": int(r[1]), "hcps": r[2],
                           "nationalClaims": int(nat or 0),
                           "coverage": round(int(r[1]) / nat, 4) if nat else None,
                           "rawRows": raw_rows[year]})
    products_meta = []
    for i, (name, molecule, maker, form) in enumerate(PRODUCTS):
        by_year = {}
        for year in years:
            hcp_claims = con.execute("SELECT coalesce(sum(claims), 0) FROM fact WHERE year=? AND product_id=?",
                                     [year, i]).fetchone()[0]
            nat = con.execute("SELECT coalesce(sum(claims), 0) FROM geo2 WHERE level='national' AND year=? "
                              "AND product_id=?", [year, i]).fetchone()[0]
            by_year[str(year)] = {"claims": int(hcp_claims), "nationalClaims": int(nat)}
        products_meta.append({"id": i, "name": name, "molecule": molecule, "maker": maker, "form": form,
                              "brands": sorted(b for b, p in PRODUCT_OF_BRAND.items() if p == name),
                              "byYear": by_year})
    states_meta = [{"code": s, "name": STATE_NAME.get(s, s), "region": REGION.get(s, "Other"), "hcps": n}
                   for s, n in con.execute("SELECT state, count(*) FROM hcp GROUP BY 1 ORDER BY 1").fetchall()]
    spec_meta = [{"name": s, "hcps": n} for s, n in con.execute(
        "SELECT specialty_group, count(*) FROM hcp GROUP BY 1 ORDER BY 2 DESC").fetchall()]

    files = {}
    for p in (fact_path, hcp_path, npi_hash_path, geo_path):
        files[os.path.basename(p)] = {"bytes": os.path.getsize(p), "sha256": file_sha256(p)}
    version = hashlib.sha256("".join(v["sha256"] for v in files.values()).encode()).hexdigest()[:12]
    meta = {
        "version": version,
        "builtAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "salt": SALT,
        "years": years,
        "latestYear": years[-1],
        "rows": n_fact,
        "hcps": len(hcps),
        "files": files,
        "yearsDetail": years_meta,
        "products": products_meta,
        "states": states_meta,
        "specialtyGroups": spec_meta,
        "sources": {
            "prescriber": {
                "title": "Medicare Part D Prescribers by Provider and Drug",
                "publisher": "Centers for Medicare & Medicaid Services",
                "url": "https://data.cms.gov/provider-summary-by-type-of-service/medicare-part-d-prescribers/"
                       "medicare-part-d-prescribers-by-provider-and-drug",
                "datasets": {str(y["year"]): y["uuid"] for y in pull["years"]} | {
                    "2019": "2a6705e6-7a1e-460c-ba22-35249a531918"},
                "retrieved": "2026-12-17",
                "filter": "Gnrc_Name in " + ", ".join(sorted(GLP1_GENERICS)),
            },
            "geography": {
                "title": "Medicare Part D Prescribers by Geography and Drug",
                "publisher": "Centers for Medicare & Medicaid Services",
                "url": "https://data.cms.gov/provider-summary-by-type-of-service/medicare-part-d-prescribers/"
                       "medicare-part-d-prescribers-by-geography-and-drug",
                "retrieved": "2026-12-17",
            },
        },
    }
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    print(json.dumps({"rows": n_fact, "hcps": len(hcps), "files": files, "version": version}, indent=1))
    print("coverage by year:", [(y["year"], y["coverage"]) for y in years_meta])
    print("specialty groups:", spec_meta)
    return meta


if __name__ == "__main__":
    main()
