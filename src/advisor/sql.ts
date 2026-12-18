/**
 * SQL for the skills the Engine interface has no method for (lost_to, the geo_slippage breakdown,
 * new_writers, missed, concentration extras). Builders only, over the documented tables: the feature table
 * `feat_b{B}_y{Y}` (SPEC 4), `fact`, `hcp` and `geo`.
 *
 * Same rules as src/engine/sql.ts, whose helpers these reuse: values reach SQL only through lit() and int()
 * (and only after the router mapped them to known codes), every numeric output is cast to INTEGER or DOUBLE,
 * "year" is quoted, and every ORDER BY ends in a unique key so results are deterministic. Sums are taken over
 * integers and cast afterwards, so parallel aggregation cannot change a digit between runs.
 */
import { TIER_CUTS, TIERS } from '../engine/model';
import { featTable, int, litList, scopeConditions, scoreExpr, writerDecilesSql, type ScopeFilter } from '../engine/sql';
import type { Tier, Weights } from '../engine/types';

function where(conds: string[]): string {
  return conds.length ? conds.join(' AND ') : 'TRUE';
}

function inScope(scope: ScopeFilter, alias?: string): string {
  return where(scopeConditions(scope, alias));
}

/** Tier as a number, 3 = A to 0 = D: how many of the SPEC 3.2 tier cuts (model.ts TIER_CUTS) a score reaches. */
export function tierRankExpr(scoreSql: string): string {
  return `(${TIER_CUTS.map((c) => `(${scoreSql} >= ${c.min})::INTEGER`).join(' + ')})`;
}

/** The tier letter of a rank from tierRankExpr. */
export function tierOfRank(rank: number): Tier {
  return TIERS[TIER_CUTS.length - rank] ?? 'D';
}

/** Current writers in the call plan of a scope (c1 > 0, non_writer excluded, as the engine ranks them). */
export function planSizeSql(brand: number, year: number, scope: ScopeFilter): string {
  return `SELECT count(*)::INTEGER AS n
FROM ${featTable(brand, year)}
WHERE c1 > 0 AND segment <> 'non_writer' AND ${inScope(scope)}`;
}

// ---------- lost_to ----------

/** HCPs who wrote less B in Y than in P (b1 < b0), split into those under the floor and those still writing. */
export function declinersSql(brand: number, year: number, scope: ScopeFilter): string {
  const t = featTable(brand, year);
  return `SELECT count(*)::INTEGER AS decliners,
       coalesce(sum(b0 - b1), 0)::DOUBLE AS lost,
       count(*) FILTER (WHERE b1 = 0)::INTEGER AS lapsed_hcps,
       coalesce(sum(b0) FILTER (WHERE b1 = 0), 0)::DOUBLE AS lapsed_lost,
       count(*) FILTER (WHERE b1 > 0)::INTEGER AS shrink_hcps,
       coalesce(sum(b0 - b1) FILTER (WHERE b1 > 0), 0)::DOUBLE AS shrink_lost,
       count(*) FILTER (WHERE segment = 'switch_out')::INTEGER AS switch_outs,
       (SELECT count(*) FROM ${t} WHERE b0 > 0 AND ${inScope(scope)})::INTEGER AS prior_writers
FROM ${t}
WHERE b1 < b0 AND ${inScope(scope)}`;
}

/**
 * Competitor claim changes at the decliners, and how much of B's loss each competitor's gains match.
 * Per HCP, the loss L = b0 - b1 is matched to competitors that grew there, in proportion to their gains and
 * never more than a gain: matched_k = least(L * gain_k / total_gain, gain_k). The matched amounts add up to
 * L when competitors gained at least L there, and to their total gain otherwise. Amounts are kept in
 * thousandths of a claim as integers before summing, so the totals are exact and repeatable.
 */
export function lostToSql(brand: number, year: number, scope: ScopeFilter): string {
  const t = featTable(brand, year);
  const y = int(year);
  const p = int(year - 1);
  return `WITH
d AS (
  SELECT hcp_id, (b0 - b1)::BIGINT AS loss
  FROM ${t}
  WHERE b1 < b0 AND ${inScope(scope)}
),
k AS (
  SELECT f.hcp_id, f.product_id,
         (sum(CASE WHEN f."year" = ${y} THEN f.claims ELSE 0 END) - sum(CASE WHEN f."year" = ${p} THEN f.claims ELSE 0 END))::BIGINT AS change
  FROM fact f
  JOIN d ON d.hcp_id = f.hcp_id
  WHERE f."year" IN (${p}, ${y}) AND f.product_id <> ${int(brand)}
  GROUP BY 1, 2
),
g AS (
  SELECT hcp_id, sum(greatest(change, 0))::BIGINT AS gain
  FROM k
  GROUP BY 1
)
SELECT k.product_id::INTEGER AS product_id,
       sum(k.change)::DOUBLE AS change,
       count(*) FILTER (WHERE k.change > 0)::INTEGER AS hcps_gained,
       (sum(CASE WHEN k.change > 0 THEN round(1000 * least(d.loss * k.change / g.gain, k.change))::BIGINT ELSE 0 END) / 1000)::DOUBLE AS matched
FROM k
JOIN d ON d.hcp_id = k.hcp_id
JOIN g ON g.hcp_id = k.hcp_id
GROUP BY 1
ORDER BY matched DESC, change DESC, product_id`;
}

// ---------- geo_slippage ----------

/** Where B's claims went in each state, from prescriber rows: lapsed, shrinking, new and growing writers. */
export function slippageSql(brand: number, year: number, states: readonly string[]): string {
  return `SELECT state,
       count(*) FILTER (WHERE b0 > 0 AND b1 = 0)::INTEGER AS lapsed_hcps,
       coalesce(sum(b0) FILTER (WHERE b0 > 0 AND b1 = 0), 0)::DOUBLE AS lapsed_lost,
       count(*) FILTER (WHERE b1 > 0 AND b1 < b0)::INTEGER AS shrink_hcps,
       coalesce(sum(b0 - b1) FILTER (WHERE b1 > 0 AND b1 < b0), 0)::DOUBLE AS shrink_lost,
       count(*) FILTER (WHERE b0 = 0 AND b1 > 0)::INTEGER AS new_hcps,
       coalesce(sum(b1) FILTER (WHERE b0 = 0 AND b1 > 0), 0)::DOUBLE AS new_gained,
       coalesce(sum(b1 - b0) FILTER (WHERE b0 > 0 AND b1 > b0), 0)::DOUBLE AS grow_gained,
       coalesce(sum((c1 - b1) - (c0 - b0)) FILTER (WHERE b1 < b0), 0)::DOUBLE AS competitor_change
FROM ${featTable(brand, year)}
WHERE state IN ${litList(states)}
GROUP BY state
ORDER BY state`;
}

/** The competitor whose share of GLP-1 claims rose most in each state, Y against P, from geography totals. */
export function stateGainersSql(brand: number, year: number, states: readonly string[]): string {
  const y = int(year);
  const p = int(year - 1);
  return `WITH
t AS (
  SELECT state, product_id,
         coalesce(sum(claims) FILTER (WHERE "year" = ${y}), 0) AS k1,
         coalesce(sum(claims) FILTER (WHERE "year" = ${p}), 0) AS k0
  FROM geo
  WHERE level = 'state' AND state IN ${litList(states)} AND "year" IN (${p}, ${y})
  GROUP BY 1, 2
),
c AS (
  SELECT state, sum(k1) AS c1, sum(k0) AS c0 FROM t GROUP BY 1
),
s AS (
  SELECT t.state, t.product_id,
         CASE WHEN c.c1 > 0 THEN t.k1 / c.c1 ELSE 0 END AS s1,
         CASE WHEN c.c0 > 0 THEN t.k0 / c.c0 ELSE 0 END AS s0
  FROM t
  JOIN c ON c.state = t.state
  WHERE t.product_id <> ${int(brand)}
)
SELECT state, product_id::INTEGER AS product_id, s1::DOUBLE AS s1, s0::DOUBLE AS s0, (s1 - s0)::DOUBLE AS ds
FROM s
QUALIFY row_number() OVER (PARTITION BY state ORDER BY s1 - s0 DESC, product_id) = 1
ORDER BY state`;
}

// ---------- share_trend for a region ----------

/** Claims by year and product summed over the states of a region (geography totals). */
export function regionTrendSql(states: readonly string[]): string {
  return `SELECT "year"::INTEGER AS "year", product_id::INTEGER AS product_id, sum(claims)::DOUBLE AS claims
FROM geo
WHERE level = 'state' AND state IN ${litList(states)}
GROUP BY 1, 2
ORDER BY 1, 2`;
}

// ---------- new_writers ----------

export function newWritersSummarySql(brand: number, year: number, scope: ScopeFilter): string {
  return `SELECT count(*) FILTER (WHERE segment = 'new_writer')::INTEGER AS new_hcps,
       coalesce(sum(b1) FILTER (WHERE segment = 'new_writer'), 0)::DOUBLE AS new_claims,
       count(*) FILTER (WHERE segment = 'new_writer' AND new_writer_level = 'High')::INTEGER AS high,
       count(*) FILTER (WHERE b1 > 0)::INTEGER AS writers,
       coalesce(sum(b1), 0)::DOUBLE AS brand_claims
FROM ${featTable(brand, year)}
WHERE ${inScope(scope)}`;
}

export function newWritersBySpecialtySql(brand: number, year: number, scope: ScopeFilter): string {
  return `SELECT specialty_group, count(*)::INTEGER AS hcps, sum(b1)::DOUBLE AS claims
FROM ${featTable(brand, year)}
WHERE segment = 'new_writer' AND ${inScope(scope)}
GROUP BY 1
ORDER BY hcps DESC, specialty_group`;
}

export function newWritersTopSql(brand: number, year: number, scope: ScopeFilter, limit = 10): string {
  return `SELECT hcp_id::INTEGER AS hcp_id, pid, specialty, city, state, b1::INTEGER AS b1, c1::INTEGER AS c1,
       s1::DOUBLE AS s1, new_writer_level
FROM ${featTable(brand, year)}
WHERE segment = 'new_writer' AND ${inScope(scope)}
ORDER BY b1 DESC, hcp_id
LIMIT ${int(limit)}`;
}

// ---------- missed ----------

/**
 * Tier A HCPs in Y (score with the given weights, SPEC 3.2) in scope, each marked on or off the list built
 * on `baseYear` (national deciles >= minDecile, SPEC 3.5; the territory filter applies after the deciles, as
 * in the engine's drift report, so the missing count equals DriftReport.missingTierA).
 */
function missedCtes(brand: number, year: number, baseYear: number, minDecile: number, weights: Weights, scope: ScopeFilter): string {
  return `list AS (
  SELECT hcp_id FROM (${writerDecilesSql(brand, baseYear)}) WHERE decile >= ${int(minDecile)}
),
scored AS (
  SELECT hcp_id, pid, specialty, city, state, segment, b1, c1, ${scoreExpr(weights)} AS score
  FROM ${featTable(brand, year)}
  WHERE c1 > 0 AND ${inScope(scope)}
),
a AS MATERIALIZED (
  SELECT s.*, s.hcp_id IN (SELECT hcp_id FROM list) AS on_list, coalesce(fb.claims, 0)::INTEGER AS base_claims
  FROM scored s
  LEFT JOIN fact fb ON fb.hcp_id = s.hcp_id AND fb.product_id = ${int(brand)} AND fb."year" = ${int(baseYear)}
  WHERE ${tierRankExpr('s.score')} = ${int(TIER_CUTS.length)}
)`;
}

/**
 * One statement: the summary columns on every row, plus the top missing HCPs (highest score, then brand
 * claims, then id). With no missing HCP it returns the summary once with NULL HCP columns.
 */
export function missedSql(brand: number, year: number, baseYear: number, minDecile: number, weights: Weights, scope: ScopeFilter, limit = 10): string {
  return `WITH
${missedCtes(brand, year, baseYear, minDecile, weights, scope)},
summary AS (
  SELECT count(*)::INTEGER AS tier_a,
         count(*) FILTER (WHERE NOT on_list)::INTEGER AS missing,
         coalesce(sum(b1) FILTER (WHERE NOT on_list), 0)::DOUBLE AS missing_claims,
         count(*) FILTER (WHERE NOT on_list AND base_claims = 0)::INTEGER AS no_base_claims,
         count(*) FILTER (WHERE NOT on_list AND segment = 'new_writer')::INTEGER AS new_writers,
         (SELECT coalesce(sum(b1), 0) FROM ${featTable(brand, year)} WHERE ${inScope(scope)})::DOUBLE AS brand_claims
  FROM a
),
top AS (
  SELECT hcp_id::INTEGER AS hcp_id, pid, specialty, city, state, segment, b1::INTEGER AS b1, c1::INTEGER AS c1,
         score::DOUBLE AS score, base_claims
  FROM a
  WHERE NOT on_list
  ORDER BY score DESC, b1 DESC, hcp_id
  LIMIT ${int(limit)}
)
SELECT summary.*, top.*
FROM summary
LEFT JOIN top ON TRUE
ORDER BY top.score DESC NULLS LAST, top.b1 DESC, top.hcp_id`;
}

// ---------- what_if ----------

/**
 * One HCP that moves up a tier and one that moves down, preferring moves into and out of tier A, then the
 * largest score change (scores as the engine's scenario computes them: rounded, current writers in scope).
 * The engine's own top movers are ranked by score change alone and often stay in their tier, which says less.
 */
export function tierMoversSql(brand: number, year: number, scope: ScopeFilter, from: Weights, to: Weights): string {
  const table = featTable(brand, year);
  // Scores are materialized once and tiers compared as ranks (3 = A ... 0 = D), integer sums over the same
  // TIER_CUTS as tierExpr: a string CASE over an inlined score expression recomputes the score per branch.
  return `WITH
s AS MATERIALIZED (
  SELECT hcp_id, ${scoreExpr(from)} AS score_from, ${scoreExpr(to)} AS score_to
  FROM ${table}
  WHERE c1 > 0 AND ${inScope(scope)}
),
t AS (
  SELECT hcp_id, score_from, score_to, ${tierRankExpr('score_from')} AS rank_from, ${tierRankExpr('score_to')} AS rank_to
  FROM s
),
picked AS (
  (SELECT 'up' AS direction, * FROM t WHERE rank_to > rank_from ORDER BY rank_to DESC, score_to - score_from DESC, score_to DESC, hcp_id LIMIT 1)
  UNION ALL
  (SELECT 'down' AS direction, * FROM t WHERE rank_to < rank_from ORDER BY rank_from DESC, score_to - score_from ASC, score_to ASC, hcp_id LIMIT 1)
)
SELECT p.direction, p.hcp_id, p.score_from, p.score_to, p.rank_from::INTEGER AS rank_from, p.rank_to::INTEGER AS rank_to,
       f.pid, f.specialty, f.city, f.state
FROM picked p
JOIN ${table} f ON f.hcp_id = p.hcp_id
ORDER BY p.direction DESC`;
}

// ---------- concentration ----------

/** Share of B's claims written by the top 1%, 10% and 20% of B writers in scope (ranked by claims, ties by id). */
export function topWritersSql(brand: number, year: number, scope: ScopeFilter): string {
  const conds = scopeConditions(scope, 'h');
  const from = conds.length ? 'fact f JOIN hcp h ON h.hcp_id = f.hcp_id' : 'fact f';
  return `WITH w AS (
  SELECT f.claims,
         row_number() OVER (ORDER BY f.claims DESC, f.hcp_id) AS rn,
         count(*) OVER () AS n
  FROM ${from}
  WHERE f.product_id = ${int(brand)} AND f."year" = ${int(year)} AND ${where(conds)}
)
SELECT coalesce(max(n), 0)::INTEGER AS writers,
       coalesce(sum(claims), 0)::DOUBLE AS claims,
       coalesce(ceil(max(n) * 0.01), 0)::INTEGER AS top1_n,
       coalesce(sum(claims) FILTER (WHERE rn <= ceil(n * 0.01)), 0)::DOUBLE AS top1_claims,
       coalesce(ceil(max(n) * 0.1), 0)::INTEGER AS top10_n,
       coalesce(sum(claims) FILTER (WHERE rn <= ceil(n * 0.1)), 0)::DOUBLE AS top10_claims
FROM w`;
}
