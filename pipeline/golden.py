"""Golden values for the engine, computed with pandas from docs/SPEC.md section 3.

This is an independent implementation: it follows the definitions in the spec text (and the
interpretations recorded in docs/agents/engine.md), not the SQL in src/engine/sql.ts, so that
tests/golden.test.ts can catch a SQL bug by disagreement.

Writes tests/golden/<brand>_<year>.json for Trulicity 2024, Mounjaro 2024 and Ozempic 2022:
segment counts, tier counts (default weights), national cut points, a seeded sample of 2,000 HCPs
with every feature, factor, score, tier and priority, the decile table, a scenario (one weight
change), and for Trulicity 2024 the drift numbers of the 2022 and 2023 lists (deciles 6 to 10).

Usage: python -I pipeline/golden.py [--data web/public/data] [--out tests/golden]
"""
import argparse
import json
import os
import sys
from decimal import ROUND_HALF_UP, Decimal

import numpy as np
import pandas as pd

sys.stdout.reconfigure(encoding="utf-8")

N_PRODUCTS = 14
CASES = [("trulicity", 2, 2024), ("mounjaro", 1, 2024), ("ozempic", 0, 2022)]
SAMPLE_SIZE = 2000
SEED = 20241218
FACTORS = ["brandVolume", "brandTrend", "brandShare", "classVolume", "switchOpportunity", "classGrowth"]
DEFAULT_WEIGHTS = {"brandVolume": 25, "brandTrend": 20, "brandShare": 15, "classVolume": 20,
                   "switchOpportunity": 12, "classGrowth": 8}
# One weight change for the scenario check: GLP-1 growth up, brand volume and trend down (sums to 100).
SCENARIO_TO = {"brandVolume": 15, "brandTrend": 13, "brandShare": 15, "classVolume": 20,
               "switchOpportunity": 12, "classGrowth": 25}
BOOST = {"switch_out": 1.5, "new_writer": 1.0, "untapped": 1.0, "shrinker": 0.75, "lapsed": 0.5,
         "switch_in": 0.25, "grower": 0.25, "steady": 0.0, "non_writer": 0.0}
TIERS = ["A", "B", "C", "D"]
FLOOR = 11  # CMS reports cells of 11 or more claims


# ---------- helpers ----------

def cume_dist(values: pd.Series, population: pd.Series) -> pd.Series:
    """Fraction of the population at or below each value (DuckDB cume_dist); 0 outside the population."""
    out = pd.Series(0.0, index=values.index)
    v = values[population]
    if len(v):
        out[population] = v.rank(method="max") / len(v)
    return out


def round1(x: float) -> float:
    """SPEC 3.2 round(x, 1) as DuckDB defines it: the exact binary value, exact ties away from zero."""
    return float(Decimal(float(x)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def tier_of(score: float) -> str:
    return "A" if score >= 7.5 else "B" if score >= 5.5 else "C" if score >= 3.5 else "D"


def first_max(matrix: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Column index of each row's largest valid value; numpy returns the first (lowest product_id) on ties."""
    masked = np.where(valid, matrix, -np.inf)
    return masked.argmax(axis=1)


# ---------- SPEC 3: features of one (brand, year) ----------

def claims_by_product(fact: pd.DataFrame, year: int) -> pd.DataFrame:
    """HCP x product claims in one year; a missing row is 0 (cells under 11 claims are suppressed)."""
    y = fact[fact.year == year]
    return y.pivot_table(index="hcp_id", columns="product_id", values="claims", aggfunc="sum", fill_value=0)


def features(fact: pd.DataFrame, hcp: pd.DataFrame, brand: int, year: int) -> tuple[pd.DataFrame, dict]:
    prior = year - 1
    k1 = claims_by_product(fact, year)
    k0 = claims_by_product(fact, prior)
    universe = k1.index.union(k0.index)  # U(Y): any GLP-1 claims in Y or P
    products = list(range(N_PRODUCTS))
    k1 = k1.reindex(index=universe, columns=products, fill_value=0).astype(np.int64)
    k0 = k0.reindex(index=universe, columns=products, fill_value=0).astype(np.int64)

    f = pd.DataFrame(index=universe)
    f["b1"], f["b0"] = k1[brand], k0[brand]
    f["c1"], f["c0"] = k1.sum(axis=1), k0.sum(axis=1)
    f["s1"] = np.where(f.c1 > 0, f.b1 / f.c1.where(f.c1 > 0, 1), 0.0)
    f["s0"] = np.where(f.c0 > 0, f.b0 / f.c0.where(f.c0 > 0, 1), 0.0)
    f["ds"] = f.s1 - f.s0

    # Competitors k != B: gain_k = k1 - k0; top gainer = argmax gain (ties: lower product_id), among k with
    # gain > 0; top loser = argmin gain among k with gain < 0 (ties: lower product_id).
    comps = [p for p in products if p != brand]
    g1, g0 = k1[comps].to_numpy(), k0[comps].to_numpy()
    gain = g1 - g0
    rows = np.arange(len(f))
    gi = first_max(gain, gain > 0)
    has_gainer = (gain > 0).any(axis=1)
    li = first_max(-gain, gain < 0)
    has_loser = (gain < 0).any(axis=1)
    comp_ids = np.array(comps)
    f["top_gainer"] = np.where(has_gainer, comp_ids[gi], -1)
    f["top_gainer_k0"] = np.where(has_gainer, g0[rows, gi], 0)
    f["top_gainer_k1"] = np.where(has_gainer, g1[rows, gi], 0)
    f["top_loser"] = np.where(has_loser, comp_ids[li], -1)
    f["top_loser_k0"] = np.where(has_loser, g0[rows, li], 0)
    f["top_loser_k1"] = np.where(has_loser, g1[rows, li], 0)
    top_gain = np.where(has_gainer, gain[rows, gi], 0)
    top_loss = np.where(has_loser, -gain[rows, li], 0)

    # Lead product: most claims in Y, any product, ties to the lower product_id.
    all1 = k1.to_numpy()
    lead = first_max(all1, all1 > 0)
    has_lead = f.c1.to_numpy() > 0
    f["lead_product"] = np.where(has_lead, lead, -1)
    f["lead_share"] = np.where(has_lead, all1[rows, lead] / np.maximum(f.c1.to_numpy(), 1), 0.0)

    # Segments, first match wins (SPEC 3.1).
    current = f.c1 > 0
    q75 = float(np.percentile(f.c1[current], 75))
    b0, b1, ds = f.b0, f.b1, f.ds
    conditions = [
        (b0 > 0) & (b1 == 0),
        (b0 == 0) & (b1 > 0),
        (b0 > 0) & (b1 < b0) & (ds <= -0.05) & (top_gain >= np.maximum(FLOOR, 0.5 * (b0 - b1))),
        (b0 > 0) & (b1 > b0) & (ds >= 0.05) & (top_loss >= np.maximum(FLOOR, 0.5 * (b1 - b0))),
        (b0 > 0) & (b1 > 0) & (ds >= 0.05),
        (b0 > 0) & (b1 > 0) & (ds <= -0.05),
        (b0 > 0) & (b1 > 0),
        (b0 == 0) & (b1 == 0) & (f.c1 >= q75),
    ]
    names = ["lapsed", "new_writer", "switch_out", "switch_in", "grower", "shrinker", "steady", "untapped"]
    f["segment"] = np.select(conditions, names, default="non_writer")

    # Factors (SPEC 3.2), over current writers nationally.
    f["f_brand_volume"] = 100 * cume_dist(f.b1, f.b1 > 0)
    f["f_brand_trend"] = 100 * cume_dist(f.ds, current & ((f.b0 > 0) | (f.b1 > 0)))
    f["f_brand_share"] = 100 * f.s1
    f["class_volume_pct"] = cume_dist(f.c1, current)
    f["f_class_volume"] = 100 * f.class_volume_pct
    f["f_switch_opportunity"] = 100 * cume_dist(f.c1 - f.b1, current)
    growth = (f.c1 - f.c0) / np.maximum(f.c0, FLOOR)
    f["f_class_growth"] = 100 * cume_dist(growth, current)

    # Attributes, and the new writer level by thirds of b1 among new writers of B in the same state.
    f = f.join(hcp.set_index("hcp_id")[["pid", "specialty", "specialty_group", "city", "state", "region"]])
    new = f.segment == "new_writer"
    at_or_below = f[new].groupby("state").b1.rank(method="max")
    in_state = f[new].groupby("state").b1.transform("size")
    level = np.where(3 * at_or_below > 2 * in_state, "High", np.where(3 * at_or_below > in_state, "Moderate", "Low"))
    f["new_writer_level"] = None
    f.loc[new, "new_writer_level"] = level

    stats = {
        "writers": int(current.sum()),
        "brandWriters": int((f.b1 > 0).sum()),
        "c1Median": float(np.median(f.c1[current])),
        "c1Q75": q75,
    }
    return f, stats


def score(f: pd.DataFrame, weights: dict) -> tuple[pd.Series, pd.Series]:
    """(raw, rounded) score: sum(w_i F_i) / sum(w) / 10, terms added in SPEC order."""
    total = sum(weights[k] for k in FACTORS)
    cols = {"brandVolume": "f_brand_volume", "brandTrend": "f_brand_trend", "brandShare": "f_brand_share",
            "classVolume": "f_class_volume", "switchOpportunity": "f_switch_opportunity", "classGrowth": "f_class_growth"}
    acc = None
    for k in FACTORS:
        term = weights[k] * f[cols[k]]
        acc = term if acc is None else acc + term
    raw = acc / total / 10
    return raw, raw.map(round1)


def priority(f: pd.DataFrame, rounded: pd.Series, c1_median: float) -> pd.Series:
    boost = f.segment.map(BOOST).astype(float)
    boost = np.where((f.segment == "lapsed") & (f.c1 < c1_median), 0.0, boost)
    return rounded + boost


# ---------- SPEC 3.5: deciles ----------

def deciles(fact: pd.DataFrame, brand: int, year: int) -> pd.DataFrame:
    """B writers in `year` ordered by claims desc (ties hcp_id); decile = 10 - floor(10 * above / total), exactly."""
    w = fact[(fact.product_id == brand) & (fact.year == year)][["hcp_id", "claims"]].copy()
    w["claims"] = w.claims.astype(np.int64)
    w = w.sort_values(["claims", "hcp_id"], ascending=[False, True]).reset_index(drop=True)
    total = int(w.claims.sum())
    above = w.claims.cumsum() - w.claims
    w["decile"] = 10 - (10 * above) // total
    return w


def decile_table(w: pd.DataFrame) -> list[dict]:
    total = int(w.claims.sum())
    out = []
    for d, g in w.groupby("decile", sort=False):
        out.append({"decile": int(d), "hcps": int(len(g)), "claims": int(g.claims.sum()),
                    "share": float(g.claims.sum() / total), "minClaims": int(g.claims.min()),
                    "maxClaims": int(g.claims.max())})
    return sorted(out, key=lambda r: -r["decile"])


# ---------- SPEC 3.6: drift ----------

def drift(fact: pd.DataFrame, feats: pd.DataFrame, brand: int, base: int, year: int, min_decile: int) -> dict:
    listed = deciles(fact, brand, base)
    current = deciles(fact, brand, year)
    members = set(listed.hcp_id[listed.decile >= min_decile])
    now_list = set(current.hcp_id[current.decile >= min_decile])
    b_now = current.set_index("hcp_id").claims
    b_base = listed.set_index("hcp_id").claims
    total_now = int(current.claims.sum())

    def now(h):
        return int(b_now.get(h, 0))

    def then(h):
        return int(b_base.get(h, 0))

    kept = members & now_list
    lapsed = {h for h in members if now(h) == 0}
    fell_out = {h for h in members if h not in now_list and now(h) > 0}
    decliners = sorted(h for h in members if now(h) < then(h))
    missing = now_list - members

    # Where it went: competitor change base -> Y at the decliners, and their top gaining competitor.
    comp = fact[(fact.product_id != brand) & fact.year.isin([base, year]) & fact.hcp_id.isin(decliners)]
    change = comp.pivot_table(index="hcp_id", columns=["year", "product_id"], values="claims", aggfunc="sum",
                              fill_value=0)
    comps = [p for p in range(N_PRODUCTS) if p != brand]
    c_now = change[year].reindex(columns=comps, fill_value=0) if year in change.columns.levels[0] else None
    c_base = change[base].reindex(columns=comps, fill_value=0) if base in change.columns.levels[0] else None
    delta = (c_now.reindex(index=change.index, fill_value=0) - c_base.reindex(index=change.index, fill_value=0))
    went = []
    top = first_max(delta.to_numpy(), delta.to_numpy() > 0)
    has_top = (delta.to_numpy() > 0).any(axis=1)
    toward = pd.Series(np.array(comps)[top][has_top]).value_counts()
    for p in comps:
        ch = int(delta[p].sum())
        n = int(toward.get(p, 0))
        if ch != 0 or n > 0:
            went.append({"productId": p, "change": ch, "hcps": n})
    went.sort(key=lambda r: (-r["change"], r["productId"]))

    # Tier A in Y with default weights, current writers, not on the list.
    _, rounded = score(feats, DEFAULT_WEIGHTS)
    tier_a = set(feats.index[(feats.c1 > 0) & (rounded >= 7.5)])

    lost_order = sorted(decliners, key=lambda h: (-(then(h) - now(h)), h))[:5]
    missing_order = sorted(missing, key=lambda h: (-now(h), h))[:5]
    return {
        "baseYear": base, "year": year, "minDecile": min_decile,
        "listSize": len(members), "currentSize": len(now_list), "kept": len(kept),
        "fellOut": len(fell_out), "lapsed": len(lapsed),
        "listCapture": sum(now(h) for h in members) / total_now,
        "currentCapture": sum(now(h) for h in now_list) / total_now,
        "decliners": len(decliners), "lostClaims": sum(then(h) - now(h) for h in decliners),
        "wentTo": went,
        "missingCurrent": len(missing), "missingCurrentCapture": sum(now(h) for h in missing) / total_now,
        "missingTierA": len(tier_a - members),
        "storiesLost": [int(h) for h in lost_order],
        "storiesMissing": [int(h) for h in missing_order],
    }


# ---------- SPEC 3.7: scenario ----------

def scenario(f: pd.DataFrame, frm: dict, to: dict) -> dict:
    cur = f[f.c1 > 0]
    raw_from, s_from = score(cur, frm)
    raw_to, s_to = score(cur, to)
    t_from = s_from.map(tier_of)
    t_to = s_to.map(tier_of)
    idx_from = t_from.map(TIERS.index)
    idx_to = t_to.map(TIERS.index)
    matrix = [[int(((t_from == a) & (t_to == b)).sum()) for b in TIERS] for a in TIERS]
    # Biggest movers: by score change (rounded to 0.1), then the unrounded change, then hcp_id.
    movers = pd.DataFrame({
        "change": (s_to - s_from).map(round1).to_numpy(),
        "raw": (raw_to - raw_from).to_numpy(),
        "hcp_id": cur.index.to_numpy(),
        "went_up": (s_to > s_from).to_numpy(),
        "went_down": (s_to < s_from).to_numpy(),
    })
    up = movers[movers.went_up].sort_values(["change", "raw", "hcp_id"], ascending=[False, False, True])
    down = movers[movers.went_down].sort_values(["change", "raw", "hcp_id"], ascending=[True, True, True])
    return {
        "from": frm, "to": to, "total": int(len(cur)),
        "up": int((idx_to < idx_from).sum()), "down": int((idx_to > idx_from).sum()),
        "same": int((idx_to == idx_from).sum()), "matrix": matrix,
        "topUp": [int(h) for h in up.hcp_id[:10]], "topDown": [int(h) for h in down.hcp_id[:10]],
    }


# ---------- output ----------

SAMPLE_COLUMNS = [
    "hcp_id", "pid", "state", "b1", "b0", "c1", "c0", "s1", "s0", "ds",
    "top_gainer", "top_gainer_k0", "top_gainer_k1", "top_loser", "top_loser_k0", "top_loser_k1",
    "lead_product", "lead_share", "segment",
    "f_brand_volume", "f_brand_trend", "f_brand_share", "f_class_volume", "f_switch_opportunity", "f_class_growth",
    "class_volume_pct", "new_writer_level", "score", "tier", "priority",
]
NULLABLE = {"top_gainer", "top_loser", "lead_product"}
STRINGS = {"pid", "state", "segment", "new_writer_level", "tier"}
DOUBLES = {"s1", "s0", "ds", "lead_share", "f_brand_volume", "f_brand_trend", "f_brand_share", "f_class_volume",
           "f_switch_opportunity", "f_class_growth", "class_volume_pct", "score", "priority"}


def sample_rows(f: pd.DataFrame, rounded: pd.Series, prio: pd.Series) -> dict:
    """A seeded sample of HCPs in U(Y), stored column names + rows to keep the file small."""
    rng = np.random.default_rng(SEED)
    ids = np.sort(rng.choice(f.index.to_numpy(), size=SAMPLE_SIZE, replace=False))
    s = f.loc[ids].copy()
    s["hcp_id"] = s.index
    s["score"] = rounded[ids]
    s["tier"] = s.score.map(tier_of)
    s["priority"] = prio[ids]
    rows = []
    for _, r in s.iterrows():
        row = []
        for c in SAMPLE_COLUMNS:
            v = r[c]
            if c in NULLABLE:
                row.append(None if v < 0 else int(v))
            elif c in STRINGS:
                row.append(None if v is None or (isinstance(v, float) and np.isnan(v)) else str(v))
            elif c in DOUBLES:
                row.append(float(v))
            else:
                row.append(int(v))
        rows.append(row)
    return {"columns": SAMPLE_COLUMNS, "rows": rows}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="web/public/data")
    ap.add_argument("--out", default="tests/golden")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    fact = pd.read_parquet(os.path.join(a.data, "fact.parquet"))
    fact = fact.astype({"hcp_id": np.int64, "year": np.int64, "product_id": np.int64, "claims": np.int64})
    hcp = pd.read_parquet(os.path.join(a.data, "hcp.parquet"))
    hcp["hcp_id"] = hcp.hcp_id.astype(np.int64)
    version = json.load(open(os.path.join(a.data, "meta.json"), encoding="utf-8"))["version"]

    for name, brand, year in CASES:
        f, stats = features(fact, hcp, brand, year)
        _, rounded = score(f, DEFAULT_WEIGHTS)
        prio = priority(f, rounded, stats["c1Median"])
        current = f.c1 > 0
        tiers = rounded[current].map(tier_of).value_counts()
        golden = {
            "about": "pipeline/golden.py: pandas implementation of docs/SPEC.md section 3",
            "dataVersion": version, "brand": brand, "year": year, "stats": stats,
            "universe": int(len(f)),
            "segments": {k: int(v) for k, v in f.segment.value_counts().sort_index().items()},
            "tiers": {t: int(tiers.get(t, 0)) for t in TIERS},
            "deciles": decile_table(deciles(fact, brand, year)),
            "scenario": scenario(f, DEFAULT_WEIGHTS, SCENARIO_TO),
            "sample": sample_rows(f, rounded, prio),
        }
        if name == "trulicity":
            golden["drift"] = [drift(fact, f, brand, base, year, 6) for base in (2022, 2023)]
        path = os.path.join(a.out, f"{name}_{year}.json")
        with open(path, "w", encoding="utf-8") as out:
            json.dump(golden, out, separators=(",", ":"))
        print(f"{path}: universe {golden['universe']}, segments {golden['segments']}, tiers {golden['tiers']}")
        if "drift" in golden:
            for d in golden["drift"]:
                print(f"  drift {d['baseYear']}: list {d['listSize']}, current {d['currentSize']}, kept {d['kept']}")


if __name__ == "__main__":
    main()
