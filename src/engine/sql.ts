/**
 * Every SQL statement the engine runs (SPEC 4), as builders that return strings.
 *
 * Rules:
 *  - values from outside this file reach SQL only through lit() (strings quoted, numbers checked)
 *    or int() (safe integers), so user text cannot change a statement;
 *  - every numeric output column is cast to INTEGER or DOUBLE;
 *  - the column "year" is always quoted;
 *  - the features of (B, Y) are built once (featureCoreSql) and everything that depends on weights,
 *    filters or pages is a light query over them (scoreExpr, tierExpr, priorityExpr).
 *
 * Storage of the features (measured in DuckDB-WASM, see docs/agents/engine.md):
 *  - `feat_b{B}_y{Y}_core`  temp table, every SPEC 4 column except the six hcp attributes;
 *  - `feat_b{B}_y{Y}`       temp view, exactly the SPEC 4 columns (core joined with `hcp`), for Ask;
 *  - `feat_b{B}_y{Y}_stats` one row: national median and 75th percentile of c1, writer counts.
 * Copying the attribute strings into every feature table cost about 0.45 s of a 1.5 s budget in WASM;
 * through the view, DuckDB reads only the attribute columns a query uses.
 */
import { BOOSTS, FACTOR_COLUMN, FACTOR_KEYS, REPORTING_FLOOR, RISK_SEGMENTS, SEGMENTS, SHARE_MOVE, TIER_CUTS } from './model';
import type { Segment, Weights } from './types';

// ---------- Literals and names ----------

/** A SQL literal for a string, number, boolean or null. The only way outside values enter SQL. */
export function lit(v: string | number | boolean | null): string {
  if (v === null) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`lit: not a finite number: ${v}`);
    return v < 0 ? `(${v})` : String(v);
  }
  if (typeof v !== 'string') throw new Error(`lit: unsupported value ${String(v)}`);
  if (v.includes('\u0000')) throw new Error('lit: NUL character in string');
  return `'${v.replace(/'/g, "''")}'`;
}

/** A safe integer as SQL text; throws on anything else. */
export function int(v: number): string {
  if (!Number.isSafeInteger(v)) throw new Error(`int: not a safe integer: ${v}`);
  return v < 0 ? `(${v})` : String(v);
}

/** `(a, b, c)` for IN lists; an empty list gives `(NULL)`, which matches nothing. */
export function litList(values: readonly (string | number)[]): string {
  return values.length ? `(${values.map((v) => (typeof v === 'number' ? int(v) : lit(v))).join(', ')})` : '(NULL)';
}

function nonNegativeInt(v: number, what: string): number {
  if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${what} must be a non-negative integer, got ${v}`);
  return v;
}

/** The feature table of (brand, year) as SPEC 4 names it, `feat_b2_y2024`: a view with exactly its columns. */
export function featTable(brand: number, year: number): string {
  return `feat_b${nonNegativeInt(brand, 'brand')}_y${nonNegativeInt(year, 'year')}`;
}

/** The numeric features of (brand, year), one row per HCP in U(Y): `feat_b2_y2024_core`. */
export function featCoreTable(brand: number, year: number): string {
  return `${featTable(brand, year)}_core`;
}

/** One row companion with the national cut points of (brand, year): `feat_b2_y2024_stats`. */
export function featStatsTable(brand: number, year: number): string {
  return `${featTable(brand, year)}_stats`;
}

/** A ranked call plan cached for one (brand, year, weights, scope). */
export function planTable(seq: number): string {
  return `plan_${nonNegativeInt(seq, 'plan sequence')}`;
}

/** Temp table of one drift report (list and current list, in scope); one per call, dropped after. */
export function driftSetsTable(seq: number): string {
  return `drift_sets_${nonNegativeInt(seq, 'drift sequence')}`;
}

/** Table created from npi_hash.parquet on the first NPI match. */
export const NPI_HASH_TABLE = 'npi_hash';

// ---------- Scope filters ----------

/** Territory and list filters. Scores stay national; these only choose rows. */
export interface ScopeFilter {
  region?: string;
  state?: string;
  city?: string;
  specialtyGroup?: string;
  hcpIds?: readonly number[];
}

/** Conditions on the hcp attribute columns (of `hcp` or the feature view, under `alias`). */
export function attributeConditions(s: ScopeFilter, alias?: string): string[] {
  const a = alias ? `${alias}.` : '';
  const out: string[] = [];
  if (s.region) out.push(`${a}region = ${lit(s.region)}`);
  if (s.state) out.push(`${a}state = ${lit(s.state)}`);
  if (s.city) out.push(`${a}city = ${lit(s.city)}`);
  if (s.specialtyGroup) out.push(`${a}specialty_group = ${lit(s.specialtyGroup)}`);
  return out;
}

/** Attribute and list conditions on a relation with the attribute columns (`hcp` or the feature view). */
export function scopeConditions(s: ScopeFilter, alias?: string): string[] {
  const out = attributeConditions(s, alias);
  if (s.hcpIds) out.push(`${alias ? `${alias}.` : ''}hcp_id IN ${litList(s.hcpIds)}`);
  return out;
}

/** The same filter on a relation that has only hcp_id (a core table): attributes through a semi join on hcp. */
export function coreScopeConditions(s: ScopeFilter): string[] {
  const attrs = attributeConditions(s);
  const out = attrs.length ? [`hcp_id IN (SELECT hcp_id FROM hcp WHERE ${and(attrs)})`] : [];
  if (s.hcpIds) out.push(`hcp_id IN ${litList(s.hcpIds)}`);
  return out;
}

function and(conditions: string[]): string {
  return conditions.length ? conditions.join(' AND ') : 'TRUE';
}

/** `fact f` restricted to the scope: joins `hcp h` only when a territory filter needs it. */
function factInScope(scope: ScopeFilter): { from: string; where: string } {
  const conds = scopeConditions(scope, 'h');
  return conds.length
    ? { from: 'fact f JOIN hcp h ON h.hcp_id = f.hcp_id', where: and(conds) }
    : { from: 'fact f', where: 'TRUE' };
}

// ---------- Features (SPEC 3, 4) ----------

/** Column order of the feature table, exactly as SPEC 4 lists it. */
export const FEATURE_COLUMNS = [
  'hcp_id', 'pid', 'specialty', 'specialty_group', 'city', 'state', 'region',
  'b1', 'b0', 'c1', 'c0', 's1', 's0', 'ds',
  'top_gainer', 'top_gainer_k0', 'top_gainer_k1', 'top_loser', 'top_loser_k0', 'top_loser_k1',
  'lead_product', 'lead_share', 'segment',
  'f_brand_volume', 'f_brand_trend', 'f_brand_share', 'f_class_volume', 'f_switch_opportunity', 'f_class_growth',
  'class_volume_pct', 'new_writer_level',
] as const;

/** The columns of FEATURE_COLUMNS that come from `hcp`; the rest are in the core table, in the same order. */
export const ATTRIBUTE_COLUMNS: readonly string[] = ['pid', 'specialty', 'specialty_group', 'city', 'state', 'region'];

/**
 * Top competitor and lead product use a packed BIGINT key so that a plain max() finds the winning row:
 * key = (amount * 16 + 15 - product_id) * 2^20 + k1. The largest amount wins, ties go to the lower
 * product_id, and k1 rides along (it never decides: product_id is unique within an HCP). Claims of one
 * HCP x product x year are under 2^20 (the largest is 5,444; tests/sql.test.ts checks the bound).
 * Nine arg_max aggregates took 1.2 s in DuckDB-WASM; three max() take 0.2 s.
 */
export const PACK = 1048576;
const packKey = (amount: string) => `((${amount})::BIGINT * 16 + 15 - product_id) * ${PACK} + k1`;
const keyProduct = (key: string) => `(15 - (${key} // ${PACK}) % 16)`;
const keyAmount = (key: string) => `(${key} // ${PACK} // 16)`;
const keyK1 = (key: string) => `(${key} % ${PACK})`;

/** The segment rules of SPEC 3.1 as one CASE, first match wins. Needs b0, b1, ds, top_gain, top_loss, c1, q75. */
function segmentCase(): string {
  const move = `${SHARE_MOVE}::DOUBLE`;
  const floor = REPORTING_FLOOR;
  return `CASE
      WHEN b0 > 0 AND b1 = 0 THEN 'lapsed'
      WHEN b0 = 0 AND b1 > 0 THEN 'new_writer'
      WHEN b0 > 0 AND b1 < b0 AND ds <= -${move} AND top_gain >= greatest(${floor}, 0.5 * (b0 - b1)) THEN 'switch_out'
      WHEN b0 > 0 AND b1 > b0 AND ds >= ${move} AND top_loss >= greatest(${floor}, 0.5 * (b1 - b0)) THEN 'switch_in'
      WHEN b0 > 0 AND b1 > 0 AND ds >= ${move} THEN 'grower'
      WHEN b0 > 0 AND b1 > 0 AND ds <= -${move} THEN 'shrinker'
      WHEN b0 > 0 AND b1 > 0 THEN 'steady'
      WHEN b0 = 0 AND b1 = 0 AND c1 >= q75 THEN 'untapped'
      ELSE 'non_writer'
    END`;
}

/**
 * Percentile factors of SPEC 3.2: cume_dist of a value over a population, 0 outside the population.
 * `value` and `population` are expressions over the `classified` CTE of featureCoreSql.
 */
export const PERCENTILE_FACTORS = [
  { lookup: 'cd_brand_volume', column: 'f_brand_volume', value: 'b1', population: 'b1 > 0' },
  { lookup: 'cd_brand_trend', column: 'f_brand_trend', value: 'ds', population: 'c1 > 0 AND (b0 > 0 OR b1 > 0)' },
  { lookup: 'cd_class_volume', column: 'f_class_volume', value: 'c1', population: 'c1 > 0' },
  { lookup: 'cd_switch_opportunity', column: 'f_switch_opportunity', value: 'c1 - b1', population: 'c1 > 0' },
  { lookup: 'cd_class_growth', column: 'f_class_growth', value: 'class_growth', population: 'c1 > 0' },
] as const;

/**
 * A lookup (v, cd) with cume_dist of `value` over the rows of `source` where `population` holds:
 * rows at or below v over rows, as DuckDB's cume_dist() defines it. It sorts the distinct values
 * (513 for b1, 1,466 for c1) instead of 220k rows; tests/sql.test.ts checks the values are bit for bit
 * equal to cume_dist() OVER (...). Five windows took 1.3 s single threaded in node, the lookups 0.3 s.
 */
function cumeDistLookup(name: string, source: string, value: string, population: string): string {
  return `${name} AS (
  SELECT v, (sum(n) OVER (ORDER BY v) / sum(n) OVER ())::DOUBLE AS cd
  FROM (SELECT ${value} AS v, count(*) AS n FROM ${source} WHERE ${population} GROUP BY 1)
)`;
}

/** Prefix the `classified` columns used in factor expressions with its alias `c`. */
function qualify(expr: string): string {
  return expr.replace(/\b(b0|b1|c0|c1|ds|class_growth)\b/g, 'c.$1');
}

/**
 * One statement that builds `feat_b{B}_y{Y}_core`: one row per HCP in U(Y) (any GLP-1 claims in Y or P)
 * with every numeric column of SPEC 4, the segment and the new writer level.
 */
export function featureCoreSql(brand: number, year: number): string {
  const b = int(brand);
  const y = int(year);
  const p = int(year - 1);
  return `CREATE OR REPLACE TEMP TABLE ${featCoreTable(brand, year)} AS
WITH
-- Claims per HCP x product in Y (k1) and P (k0). A missing fact row is a cell under 11 claims, read as 0.
by_product AS (
  SELECT hcp_id::INTEGER AS hcp_id,
         product_id::INTEGER AS product_id,
         coalesce(sum(claims) FILTER (WHERE "year" = ${y}), 0)::INTEGER AS k1,
         coalesce(sum(claims) FILTER (WHERE "year" = ${p}), 0)::INTEGER AS k0
  FROM fact
  WHERE "year" IN (${p}, ${y})
  GROUP BY ALL
),
-- One row per HCP: brand and class claims, and packed keys for the top competitor gainer and loser
-- (Y vs P, competitors only) and the lead product in Y (any product).
per_hcp AS (
  SELECT hcp_id,
         coalesce(sum(k1) FILTER (WHERE product_id = ${b}), 0)::INTEGER AS b1,
         coalesce(sum(k0) FILTER (WHERE product_id = ${b}), 0)::INTEGER AS b0,
         sum(k1)::INTEGER AS c1,
         sum(k0)::INTEGER AS c0,
         max(${packKey('k1 - k0')}) FILTER (WHERE product_id <> ${b} AND k1 > k0) AS gainer_key,
         max(${packKey('k0 - k1')}) FILTER (WHERE product_id <> ${b} AND k1 < k0) AS loser_key,
         max(k1::BIGINT * 16 + 15 - product_id) FILTER (WHERE k1 > 0) AS lead_key
  FROM by_product
  GROUP BY hcp_id
),
-- B's share of the HCP's own GLP-1 claims in each year and its change; the top competitor's gain and loss.
measures AS (
  SELECT *,
         CASE WHEN c1 > 0 THEN b1::DOUBLE / c1 ELSE 0 END AS s1,
         CASE WHEN c0 > 0 THEN b0::DOUBLE / c0 ELSE 0 END AS s0,
         s1 - s0 AS ds,
         (c1 - c0) / greatest(c0, ${REPORTING_FLOOR})::DOUBLE AS class_growth,
         coalesce(${keyAmount('gainer_key')}, 0) AS top_gain,
         coalesce(${keyAmount('loser_key')}, 0) AS top_loss
  FROM per_hcp
),
-- Untapped cut: 75th percentile (linear interpolation) of c1 among current writers in Y, nationally.
class_cut AS (
  SELECT quantile_cont(c1, 0.75) AS q75 FROM per_hcp WHERE c1 > 0
),
-- Referenced seven times below, so it is computed once.
classified AS MATERIALIZED (
  SELECT measures.*,
         ${segmentCase()} AS segment
  FROM measures CROSS JOIN class_cut
),
-- Percentile factors (SPEC 3.2): value -> cume_dist over the factor's population.
${PERCENTILE_FACTORS.map((f) => cumeDistLookup(f.lookup, 'classified', f.value, f.population)).join(',\n')},
-- New writers by b1 within their state: High when more than 2/3 of the state's new writers have b1 at or
-- below theirs, Moderate when more than 1/3, else Low. Integer counts, so a third is exact.
new_writer_levels AS (
  SELECT c.hcp_id,
         count(*) OVER (PARTITION BY h.state ORDER BY c.b1 RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS at_or_below,
         count(*) OVER (PARTITION BY h.state) AS in_state
  FROM classified c
  JOIN hcp h ON h.hcp_id = c.hcp_id
  WHERE c.segment = 'new_writer'
)
SELECT c.hcp_id,
       c.b1, c.b0, c.c1, c.c0,
       c.s1::DOUBLE AS s1, c.s0::DOUBLE AS s0, c.ds::DOUBLE AS ds,
       ${keyProduct('c.gainer_key')}::INTEGER AS top_gainer,
       coalesce(${keyK1('c.gainer_key')} - ${keyAmount('c.gainer_key')}, 0)::INTEGER AS top_gainer_k0,
       coalesce(${keyK1('c.gainer_key')}, 0)::INTEGER AS top_gainer_k1,
       ${keyProduct('c.loser_key')}::INTEGER AS top_loser,
       coalesce(${keyK1('c.loser_key')} + ${keyAmount('c.loser_key')}, 0)::INTEGER AS top_loser_k0,
       coalesce(${keyK1('c.loser_key')}, 0)::INTEGER AS top_loser_k1,
       (15 - c.lead_key % 16)::INTEGER AS lead_product,
       (CASE WHEN c.c1 > 0 THEN (c.lead_key // 16)::DOUBLE / c.c1 ELSE 0 END)::DOUBLE AS lead_share,
       c.segment,
       (100 * coalesce(cd_brand_volume.cd, 0))::DOUBLE AS f_brand_volume,
       (100 * coalesce(cd_brand_trend.cd, 0))::DOUBLE AS f_brand_trend,
       (100 * c.s1)::DOUBLE AS f_brand_share,
       (100 * coalesce(cd_class_volume.cd, 0))::DOUBLE AS f_class_volume,
       (100 * coalesce(cd_switch_opportunity.cd, 0))::DOUBLE AS f_switch_opportunity,
       (100 * coalesce(cd_class_growth.cd, 0))::DOUBLE AS f_class_growth,
       coalesce(cd_class_volume.cd, 0)::DOUBLE AS class_volume_pct,
       CASE WHEN l.hcp_id IS NULL THEN NULL
            WHEN 3 * l.at_or_below > 2 * l.in_state THEN 'High'
            WHEN 3 * l.at_or_below > l.in_state THEN 'Moderate'
            ELSE 'Low' END AS new_writer_level
FROM classified c
${PERCENTILE_FACTORS.map((f) => `LEFT JOIN ${f.lookup} ON (${qualify(f.population)}) AND ${f.lookup}.v = ${qualify(f.value)}`).join('\n')}
LEFT JOIN new_writer_levels l ON l.hcp_id = c.hcp_id`;
}

/** The SPEC 4 feature table of (brand, year) as a view: the core table joined with the hcp attributes. */
export function featureViewSql(brand: number, year: number): string {
  const columns = FEATURE_COLUMNS.map((c) => (ATTRIBUTE_COLUMNS.includes(c) ? `h.${c}` : `c.${c}`)).join(', ');
  return `CREATE OR REPLACE TEMP VIEW ${featTable(brand, year)} AS
SELECT ${columns}
FROM ${featCoreTable(brand, year)} c
JOIN hcp h ON h.hcp_id = c.hcp_id`;
}

/**
 * National cut points, stored next to the features (`feat_b{B}_y{Y}_stats`, one row): the median of c1
 * among current writers (the lapsed boost, SPEC 3.3), the untapped cut q75, and writer counts.
 */
export function featureStatsSql(brand: number, year: number): string {
  return `CREATE OR REPLACE TEMP TABLE ${featStatsTable(brand, year)} AS
SELECT count(*)::INTEGER AS writers,
       count(*) FILTER (WHERE b1 > 0)::INTEGER AS brand_writers,
       coalesce(sum(b1), 0)::DOUBLE AS brand_claims,
       median(c1)::DOUBLE AS c1_median,
       quantile_cont(c1, 0.75)::DOUBLE AS c1_q75
FROM ${featCoreTable(brand, year)}
WHERE c1 > 0`;
}

/** The statements that build the features of (brand, year), in order: core table, view, stats. */
export function featureBuildSql(brand: number, year: number): { label: string; sql: string }[] {
  return [
    { label: 'features', sql: featureCoreSql(brand, year) },
    { label: 'feature view', sql: featureViewSql(brand, year) },
    { label: 'feature stats', sql: featureStatsSql(brand, year) },
  ];
}

// ---------- Score, tier, priority (SPEC 3.2, 3.3) ----------

/** Weights must be finite, non-negative and not all zero. Returns the total. */
export function weightTotal(w: Weights): number {
  let total = 0;
  for (const k of FACTOR_KEYS) {
    const v = w[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`weight ${k} must be a non-negative number, got ${v}`);
    total += v;
  }
  if (total <= 0) throw new Error('weights must not all be zero');
  return total;
}

/** sum(w_i * F_i) / sum(w_i) / 10 before rounding, terms in SPEC order so every caller adds alike. */
export function rawScoreExpr(w: Weights): string {
  const total = weightTotal(w);
  const terms = FACTOR_KEYS.map((k) => `${lit(w[k])} * ${FACTOR_COLUMN[k]}`).join(' + ');
  return `((${terms}) / ${lit(total)} / 10)`;
}

/** The 0..10 opportunity score: DuckDB round(x, 1) of the raw score (exact ties go away from zero). */
export function scoreExpr(w: Weights): string {
  return `round(${rawScoreExpr(w)}, 1)::DOUBLE`;
}

/** Tier from a rounded score column or expression. */
export function tierExpr(scoreSql: string): string {
  const whens = TIER_CUTS.map((c) => `WHEN ${scoreSql} >= ${c.min} THEN '${c.tier}'`).join(' ');
  return `CASE ${whens} ELSE 'D' END`;
}

/**
 * priority = score + boost(segment) (SPEC 3.3). `c1Median` is the national median of c1 among current
 * writers for the year, read from the stats table; lapsed HCPs get their boost only at or above it.
 */
export function priorityExpr(scoreSql: string, c1Median: number): string {
  const whens = SEGMENTS.filter((s) => BOOSTS[s] > 0)
    .map((s) =>
      s === 'lapsed'
        ? `WHEN 'lapsed' THEN CASE WHEN c1 >= ${lit(c1Median)} THEN ${BOOSTS.lapsed} ELSE 0 END`
        : `WHEN '${s}' THEN ${BOOSTS[s]}`,
    )
    .join(' ');
  return `(${scoreSql} + CASE segment ${whens} ELSE 0 END)::DOUBLE`;
}

// ---------- Call plan and HCP detail ----------

export interface PlanOptions {
  /** the core table of (B, Y) */
  core: string;
  /** the feature view of (B, Y), for the attributes of the rows a query returns */
  view: string;
  weights: Weights;
  c1Median: number;
  /** territory, specialty group and list filters: they define who is ranked */
  scope: ScopeFilter;
}

/** Plan order (SPEC 3.3): priority, then score, then class volume, then hcp_id. */
const PLAN_ORDER = 'priority DESC, score DESC, c1 DESC, hcp_id';

/**
 * CTE `scored`: the call plan population (current writers in scope, non_writer excluded) with score,
 * tier and priority, carrying only the columns ranking and sorting need.
 */
function scoredCte(o: PlanOptions): string {
  return `scored AS (
  SELECT hcp_id, segment, b1, c1, ds, score, ${tierExpr('score')} AS tier, ${priorityExpr('score', o.c1Median)} AS priority
  FROM (
    SELECT hcp_id, segment, b1, c1, ds, ${scoreExpr(o.weights)} AS score
    FROM ${o.core}
    WHERE c1 > 0 AND segment <> 'non_writer' AND ${and(coreScopeConditions(o.scope))}
  )
)`;
}

/**
 * A page of the plan in rank order, without ranking everyone: a top-N in plan order, whose ranks are
 * the offset plus the position in the page. Exact, and about 3x faster than a row_number() window.
 */
export function callPlanTopSql(o: PlanOptions, offset: number, limit: number): string {
  return `WITH
${scoredCte(o)},
page AS (
  SELECT * FROM scored ORDER BY ${PLAN_ORDER} LIMIT ${int(limit)} OFFSET ${int(offset)}
)
SELECT f.*, p.score, p.tier, p.priority,
       (${int(offset)} + row_number() OVER (ORDER BY p.${PLAN_ORDER.replace(/, /g, ', p.')}))::INTEGER AS plan_rank
FROM page p
JOIN ${o.view} f ON f.hcp_id = p.hcp_id
ORDER BY plan_rank`;
}

/** The ranked plan as a temp table, for segment filters, other sorts and deep pages of the same plan. */
export function planTableSql(o: PlanOptions, name: string): string {
  return `CREATE OR REPLACE TEMP TABLE ${name} AS
WITH
${scoredCte(o)}
SELECT *, row_number() OVER (ORDER BY ${PLAN_ORDER})::INTEGER AS plan_rank
FROM scored`;
}

export type PlanSort = 'rank' | 'score' | 'brandClaims' | 'classClaims' | 'shareChange';

/** Sort keys of the call plan; every sort is descending and falls back to the plan rank. */
const SORT_SQL: Record<PlanSort, (alias: string) => string> = {
  rank: (a) => `${a}plan_rank`,
  score: (a) => `${a}score DESC, ${a}plan_rank`,
  brandClaims: (a) => `${a}b1 DESC, ${a}plan_rank`,
  classClaims: (a) => `${a}c1 DESC, ${a}plan_rank`,
  shareChange: (a) => `${a}ds DESC, ${a}plan_rank`,
};

/** A page of a cached plan. `segments` filters rows after ranking, so a row keeps its rank. */
export function planPageSql(plan: string, view: string, segments: readonly Segment[] | undefined, sort: PlanSort, offset: number, limit: number): string {
  return `WITH
page AS (
  SELECT * FROM ${plan}
  WHERE ${segments ? `segment IN ${litList(segments)}` : 'TRUE'}
  ORDER BY ${SORT_SQL[sort]('')}
  LIMIT ${int(limit)} OFFSET ${int(offset)}
)
SELECT f.*, p.score, p.tier, p.priority, p.plan_rank
FROM page p
JOIN ${view} f ON f.hcp_id = p.hcp_id
ORDER BY ${SORT_SQL[sort]('p.')}`;
}

/** Current writers in scope by segment (non_writer included, though it is never listed). */
export function segmentCountsSql(core: string, scope: ScopeFilter): string {
  return `SELECT segment, count(*)::INTEGER AS n
FROM ${core}
WHERE c1 > 0 AND ${and(coreScopeConditions(scope))}
GROUP BY segment`;
}

/**
 * One HCP's place in the plan: its rank (rows ahead in plan order, plus one), its place by score alone,
 * and the plan size, by counting instead of ranking everyone. No row if the HCP is not in the plan.
 */
export function planStandingSql(o: PlanOptions, hcpId: number): string {
  return `WITH
${scoredCte(o)},
me AS (SELECT * FROM scored WHERE hcp_id = ${int(hcpId)})
SELECT any_value(me.score) AS score, any_value(me.tier) AS tier, any_value(me.priority) AS priority,
       (1 + count(*) FILTER (WHERE (s.priority, s.score, s.c1, -s.hcp_id) > (me.priority, me.score, me.c1, -me.hcp_id)))::INTEGER AS plan_rank,
       (1 + count(*) FILTER (WHERE (s.score, s.c1, -s.hcp_id) > (me.score, me.c1, -me.hcp_id)))::INTEGER AS score_rank,
       count(*)::INTEGER AS plan_size
FROM scored s CROSS JOIN me
GROUP BY me.hcp_id`;
}

/** One HCP's row of the feature view with its score under `weights`. */
export function featureRowSql(view: string, weights: Weights, hcpId: number): string {
  return `SELECT *, ${scoreExpr(weights)} AS score FROM ${view} WHERE hcp_id = ${int(hcpId)}`;
}

/** B claims by year for a set of HCPs (sparklines). */
export function brandHistorySql(brand: number, hcpIds: readonly number[]): string {
  return `SELECT hcp_id::INTEGER AS hcp_id, "year"::INTEGER AS "year", claims::INTEGER AS claims
FROM fact
WHERE product_id = ${int(brand)} AND hcp_id IN ${litList(hcpIds)}
ORDER BY 1, 2`;
}

/** Every product's claims by year for one HCP (detail panel). */
export function hcpHistorySql(hcpId: number): string {
  return `SELECT product_id::INTEGER AS product_id, "year"::INTEGER AS "year", claims::INTEGER AS claims
FROM fact
WHERE hcp_id = ${int(hcpId)}
ORDER BY 1, 2`;
}

/** hcp attributes of one HCP. */
export function hcpRowSql(hcpId: number): string {
  return `SELECT hcp_id::INTEGER AS hcp_id, pid, specialty, specialty_group, city, state, region FROM hcp WHERE hcp_id = ${int(hcpId)}`;
}

export function findByPidSql(pid: string): string {
  return `SELECT hcp_id::INTEGER AS hcp_id FROM hcp WHERE pid = ${lit(pid)}`;
}

// ---------- Deciles and lists (SPEC 3.5) ----------

/**
 * Adds the cumulative volume decile to `source` (a relation with hcp_id, claims): order by claims desc
 * (ties: hcp_id); `above` = claims of the writers ranked above; decile = 10 - floor(10 * above / total).
 * Integer division keeps a writer that sits exactly on a cut from moving with float rounding.
 */
function decileSelect(source: string, partitionBy = ''): string {
  const part = partitionBy ? `PARTITION BY ${partitionBy} ` : '';
  return `SELECT *,
         (10 - (10 * coalesce(sum(claims) OVER (${part}ORDER BY claims DESC, hcp_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))
               // sum(claims) OVER (${part.trim()}))::INTEGER AS decile
  FROM ${source}`;
}

/** National deciles of B in `year`: hcp_id, claims, decile. */
export function writerDecilesSql(brand: number, year: number): string {
  return decileSelect(
    `(SELECT hcp_id::INTEGER AS hcp_id, claims::BIGINT AS claims FROM fact WHERE product_id = ${int(brand)} AND "year" = ${int(year)})`,
  );
}

/** Decile table of B in `year`, with deciles recomputed among the B writers in scope. */
export function decileTableSql(brand: number, year: number, scope: ScopeFilter): string {
  const s = factInScope(scope);
  return `WITH
writers AS (
  SELECT f.hcp_id::INTEGER AS hcp_id, f.claims::BIGINT AS claims
  FROM ${s.from}
  WHERE f.product_id = ${int(brand)} AND f."year" = ${int(year)} AND ${s.where}
),
with_decile AS (
  ${decileSelect('writers')}
)
SELECT decile,
       count(*)::INTEGER AS hcps,
       sum(claims)::INTEGER AS claims,
       (sum(claims) / sum(sum(claims)) OVER ())::DOUBLE AS share,
       min(claims)::INTEGER AS min_claims,
       max(claims)::INTEGER AS max_claims
FROM with_decile
GROUP BY decile
ORDER BY decile DESC`;
}

// ---------- Drift (SPEC 3.6) ----------

export type DriftListSql = { kind: 'deciles'; baseYear: number; minDecile: number } | { kind: 'ids'; hcpIds: readonly number[] };

export interface DriftOptions {
  brand: number;
  year: number;
  /** year the members' B claims are compared with: the list's base year, or Y - 1 for an uploaded list */
  compareYear: number;
  list: DriftListSql;
  /** decile cut of the current list */
  minDecile: number;
  /** territory filter, applied after the national deciles */
  scope: ScopeFilter;
  /** name of this report's temp table, from driftSetsTable() */
  sets: string;
}

function intArray(ids: readonly number[]): string {
  return `[${ids.map(int).join(', ')}]::INTEGER[]`;
}

/**
 * The drift sets table (`o.sets`): one row per HCP on the list or the current list (in scope), with B
 * claims in the compare year (b_base) and in Y (b_now). Every drift number is a light query over it.
 */
export function driftSetsSql(o: DriftOptions): string {
  const listSql =
    o.list.kind === 'deciles'
      ? `SELECT hcp_id FROM (${writerDecilesSql(o.brand, o.list.baseYear)}) WHERE decile >= ${int(o.list.minDecile)}`
      : `SELECT DISTINCT unnest(${intArray(o.list.hcpIds)}) AS hcp_id`;
  return `CREATE OR REPLACE TEMP TABLE ${o.sets} AS
WITH
-- the target list (national rule, or the uploaded HCPs)
list AS (
  ${listSql}
),
-- the same rule applied in Y
current_list AS (
  SELECT hcp_id FROM (${writerDecilesSql(o.brand, o.year)}) WHERE decile >= ${int(o.minDecile)}
),
members AS (
  SELECT hcp_id, bool_or(src = 'list') AS in_list, bool_or(src = 'current') AS in_current
  FROM (SELECT hcp_id, 'list' AS src FROM list UNION ALL SELECT hcp_id, 'current' AS src FROM current_list)
  GROUP BY hcp_id
),
-- B claims in the compare year and in Y
brand_claims AS (
  SELECT hcp_id::INTEGER AS hcp_id,
         coalesce(sum(claims) FILTER (WHERE "year" = ${int(o.compareYear)}), 0)::INTEGER AS b_base,
         coalesce(sum(claims) FILTER (WHERE "year" = ${int(o.year)}), 0)::INTEGER AS b_now
  FROM fact
  WHERE product_id = ${int(o.brand)} AND "year" IN (${int(o.compareYear)}, ${int(o.year)})
  GROUP BY 1
)
SELECT m.hcp_id::INTEGER AS hcp_id, m.in_list, m.in_current,
       coalesce(c.b_base, 0)::INTEGER AS b_base,
       coalesce(c.b_now, 0)::INTEGER AS b_now
FROM members m
JOIN hcp h ON h.hcp_id = m.hcp_id
LEFT JOIN brand_claims c ON c.hcp_id = m.hcp_id
WHERE ${and(attributeConditions(o.scope, 'h'))}`;
}

/** Totals of a drift report over its sets table, with B's Y volume in scope for the capture shares. */
export function driftSummarySql(o: DriftOptions): string {
  const s = factInScope({ ...o.scope, hcpIds: undefined });
  return `WITH
total AS (
  SELECT coalesce(sum(f.claims), 0)::DOUBLE AS b_total
  FROM ${s.from}
  WHERE f.product_id = ${int(o.brand)} AND f."year" = ${int(o.year)} AND ${s.where}
)
SELECT count(*) FILTER (WHERE in_list)::INTEGER AS list_size,
       count(*) FILTER (WHERE in_current)::INTEGER AS current_size,
       count(*) FILTER (WHERE in_list AND in_current)::INTEGER AS kept,
       count(*) FILTER (WHERE in_list AND NOT in_current AND b_now > 0)::INTEGER AS fell_out,
       count(*) FILTER (WHERE in_list AND b_now = 0)::INTEGER AS lapsed,
       coalesce(sum(b_now) FILTER (WHERE in_list), 0)::DOUBLE AS list_claims,
       coalesce(sum(b_now) FILTER (WHERE in_current), 0)::DOUBLE AS current_claims,
       count(*) FILTER (WHERE in_list AND b_now < b_base)::INTEGER AS decliners,
       coalesce(sum(b_base - b_now) FILTER (WHERE in_list AND b_now < b_base), 0)::INTEGER AS lost_claims,
       count(*) FILTER (WHERE in_current AND NOT in_list)::INTEGER AS missing_current,
       coalesce(sum(b_now) FILTER (WHERE in_current AND NOT in_list), 0)::DOUBLE AS missing_claims,
       any_value(b_total)::DOUBLE AS b_total
FROM ${o.sets} CROSS JOIN total`;
}

/** Competitor claim changes (compare year to Y) at the HCPs of `hcpsSql`, per HCP and product. */
function competitorChangeCte(o: DriftOptions, hcpsSql: string): string {
  return `competitor_change AS (
  SELECT f.hcp_id::INTEGER AS hcp_id, f.product_id::INTEGER AS product_id,
         (coalesce(sum(f.claims) FILTER (WHERE f."year" = ${int(o.year)}), 0)
          - coalesce(sum(f.claims) FILTER (WHERE f."year" = ${int(o.compareYear)}), 0))::INTEGER AS change
  FROM fact f
  WHERE f.product_id <> ${int(o.brand)} AND f."year" IN (${int(o.compareYear)}, ${int(o.year)})
    AND f.hcp_id IN (${hcpsSql})
  GROUP BY 1, 2
),
-- each HCP's top gaining competitor (largest gain, ties to the lower product_id)
top_gainer AS (
  SELECT hcp_id, arg_max(product_id, 16 * change - product_id) AS product_id, max(change) AS change
  FROM competitor_change
  WHERE change > 0
  GROUP BY hcp_id
)`;
}

/** Where it went: competitor change at list members whose B claims fell, and how many switched toward each. */
export function driftWentToSql(o: DriftOptions): string {
  return `WITH
${competitorChangeCte(o, `SELECT hcp_id FROM ${o.sets} WHERE in_list AND b_now < b_base`)},
changes AS (
  SELECT product_id, sum(change)::INTEGER AS change FROM competitor_change GROUP BY product_id
),
switched AS (
  SELECT product_id, count(*)::INTEGER AS hcps FROM top_gainer GROUP BY product_id
)
SELECT c.product_id, c.change, coalesce(s.hcps, 0)::INTEGER AS hcps
FROM changes c
LEFT JOIN switched s ON s.product_id = c.product_id
WHERE c.change <> 0 OR s.hcps > 0
ORDER BY c.change DESC, c.product_id`;
}

/** Five story HCPs: list members with the largest B loss, or missing HCPs with the most B claims in Y. */
export function driftStoriesSql(o: DriftOptions, kind: 'lost' | 'missing', limit = 5): string {
  const pick =
    kind === 'lost'
      ? `SELECT hcp_id, b_base, b_now, b_base - b_now AS sort_key FROM ${o.sets} WHERE in_list AND b_now < b_base`
      : `SELECT hcp_id, b_base, b_now, b_now AS sort_key FROM ${o.sets} WHERE in_current AND NOT in_list`;
  return `WITH
picked AS (
  ${pick}
  ORDER BY sort_key DESC, hcp_id
  LIMIT ${int(limit)}
),
${competitorChangeCte(o, 'SELECT hcp_id FROM picked')}
SELECT p.hcp_id, h.pid, h.specialty, h.city, h.state,
       p.b_base::INTEGER AS b_base, p.b_now::INTEGER AS b_now,
       t.product_id::INTEGER AS top_gainer, coalesce(t.change, 0)::INTEGER AS top_gainer_change
FROM picked p
JOIN hcp h ON h.hcp_id = p.hcp_id
LEFT JOIN top_gainer t ON t.hcp_id = p.hcp_id
ORDER BY p.sort_key DESC, p.hcp_id`;
}

/** Tier A HCPs in Y (given weights) in scope that are not on the list. */
export function missingTierASql(core: string, weights: Weights, scope: ScopeFilter, sets: string): string {
  return `WITH
scored AS (
  SELECT hcp_id, ${scoreExpr(weights)} AS score
  FROM ${core}
  WHERE c1 > 0 AND ${and(coreScopeConditions(scope))}
)
SELECT count(*)::INTEGER AS n
FROM scored
WHERE ${tierExpr('score')} = 'A'
  AND hcp_id NOT IN (SELECT hcp_id FROM ${sets} WHERE in_list)`;
}

/**
 * Drift curve (SPEC 3.6): for every base year from `firstYear` to Y, the deciles list of that year
 * against the list rebuilt in Y: list size, members still on it, and the members' B claims in Y.
 */
export function driftCurveSql(brand: number, year: number, firstYear: number, minDecile: number, scope: ScopeFilter): string {
  const conds = attributeConditions(scope, 'h');
  const inScope = conds.length ? `JOIN hcp h ON h.hcp_id = d.hcp_id WHERE ${and(conds)}` : '';
  return `WITH
writers AS (
  SELECT hcp_id::INTEGER AS hcp_id, "year"::INTEGER AS "year", claims::BIGINT AS claims
  FROM fact
  WHERE product_id = ${int(brand)} AND "year" BETWEEN ${int(firstYear)} AND ${int(year)}
),
-- national deciles, one ranking per year
deciles AS (
  ${decileSelect('writers', '"year"')}
),
in_scope AS (
  SELECT d.* FROM deciles d ${inScope}
),
lists AS (
  SELECT hcp_id, "year" AS base_year FROM in_scope WHERE decile >= ${int(minDecile)}
),
current_list AS (
  SELECT hcp_id FROM lists WHERE base_year = ${int(year)}
),
now AS (
  SELECT hcp_id, claims FROM in_scope WHERE "year" = ${int(year)}
)
SELECT l.base_year::INTEGER AS base_year,
       count(*)::INTEGER AS list_size,
       count(c.hcp_id)::INTEGER AS kept,
       coalesce(sum(n.claims), 0)::DOUBLE AS list_claims,
       (SELECT coalesce(sum(claims), 0) FROM now)::DOUBLE AS total_claims
FROM lists l
LEFT JOIN current_list c ON c.hcp_id = l.hcp_id
LEFT JOIN now n ON n.hcp_id = l.hcp_id
GROUP BY l.base_year
ORDER BY 1`;
}

// ---------- Scenario (SPEC 3.7) ----------

/** CTE `moves`: every current writer in scope with raw and rounded score and tier under both weight sets. */
function scenarioCte(core: string, scope: ScopeFilter, from: Weights, to: Weights): string {
  return `scored AS (
  SELECT *, ${rawScoreExpr(from)} AS raw_from, ${rawScoreExpr(to)} AS raw_to
  FROM ${core}
  WHERE c1 > 0 AND ${and(coreScopeConditions(scope))}
),
rounded AS (
  SELECT *, round(raw_from, 1)::DOUBLE AS score_from, round(raw_to, 1)::DOUBLE AS score_to FROM scored
),
moves AS (
  SELECT *, ${tierExpr('score_from')} AS tier_from, ${tierExpr('score_to')} AS tier_to FROM rounded
)`;
}

/** Tier matrix: counts by (tier_from, tier_to). */
export function scenarioMatrixSql(core: string, scope: ScopeFilter, from: Weights, to: Weights): string {
  return `WITH
${scenarioCte(core, scope, from, to)}
SELECT tier_from, tier_to, count(*)::INTEGER AS n FROM moves GROUP BY ALL`;
}

/** The biggest score movers one way: by rounded score change, then raw change, then hcp_id; with attributes. */
export function scenarioMoversSql(core: string, scope: ScopeFilter, from: Weights, to: Weights, direction: 'up' | 'down', limit = 10): string {
  const up = direction === 'up';
  const order = (a: string) =>
    `round(${a}score_to - ${a}score_from, 1) ${up ? 'DESC' : 'ASC'}, ${a}raw_to - ${a}raw_from ${up ? 'DESC' : 'ASC'}, ${a}hcp_id`;
  return `WITH
${scenarioCte(core, scope, from, to)},
top AS (
  SELECT * FROM moves
  WHERE score_to ${up ? '>' : '<'} score_from
  ORDER BY ${order('')}
  LIMIT ${int(limit)}
)
SELECT t.*, h.pid, h.specialty, h.specialty_group, h.city, h.state, h.region
FROM top t
JOIN hcp h ON h.hcp_id = t.hcp_id
ORDER BY ${order('t.')}`;
}

// ---------- Backtest (SPEC 3.8) ----------

/**
 * Backtest of the ranking built in T against B claim changes from T to T+1, in one query.
 * Pool = current B writers plus untapped HCPs in T; K = round(10% of the pool). Growth capture = share
 * of all positive B changes (every HCP) that falls in the top K of each order. Loss capture = share of
 * all B declines that falls in the top K of the risk segments (by score or priority) or of B volume.
 * `pool_growth` and `pool_loss` are what the whole pool holds, for the random baseline.
 */
export function backtestSql(core: string, weights: Weights, c1Median: number, brand: number, year: number): string {
  const t = int(year);
  const next = int(year + 1);
  return `WITH
scored AS (
  SELECT hcp_id, b1, c1, segment, ${scoreExpr(weights)} AS score
  FROM ${core}
  WHERE c1 > 0
),
prioritized AS (
  SELECT *, ${priorityExpr('score', c1Median)} AS priority FROM scored
),
-- B claim change T -> T+1 for every HCP with B claims in either year
moves AS (
  SELECT hcp_id::INTEGER AS hcp_id,
         (coalesce(sum(claims) FILTER (WHERE "year" = ${next}), 0)
          - coalesce(sum(claims) FILTER (WHERE "year" = ${t}), 0))::DOUBLE AS change
  FROM fact
  WHERE product_id = ${int(brand)} AND "year" IN (${t}, ${next})
  GROUP BY 1
),
totals AS (
  SELECT coalesce(sum(greatest(change, 0)), 0) AS growth, coalesce(sum(greatest(-change, 0)), 0) AS loss FROM moves
),
pool AS (
  SELECT p.*, coalesce(m.change, 0) AS change,
         row_number() OVER (ORDER BY score DESC, c1 DESC, p.hcp_id) AS by_score,
         row_number() OVER (ORDER BY priority DESC, score DESC, c1 DESC, p.hcp_id) AS by_priority,
         row_number() OVER (ORDER BY b1 DESC, p.hcp_id) AS by_volume
  FROM prioritized p
  LEFT JOIN moves m ON m.hcp_id = p.hcp_id
  WHERE p.b1 > 0 OR p.segment = 'untapped'
),
risk AS (
  SELECT p.*, coalesce(m.change, 0) AS change,
         row_number() OVER (ORDER BY score DESC, c1 DESC, p.hcp_id) AS by_score,
         row_number() OVER (ORDER BY priority DESC, score DESC, c1 DESC, p.hcp_id) AS by_priority
  FROM prioritized p
  LEFT JOIN moves m ON m.hcp_id = p.hcp_id
  WHERE p.segment IN ${litList(RISK_SEGMENTS)}
),
k AS (
  SELECT count(*)::INTEGER AS n, round(count(*) / 10.0)::INTEGER AS k FROM pool
)
SELECT k.n, k.k,
       (SELECT coalesce(sum(greatest(change, 0)) FILTER (WHERE by_score <= k.k), 0) FROM pool)::DOUBLE AS growth_by_score,
       (SELECT coalesce(sum(greatest(change, 0)) FILTER (WHERE by_priority <= k.k), 0) FROM pool)::DOUBLE AS growth_by_priority,
       (SELECT coalesce(sum(greatest(change, 0)) FILTER (WHERE by_volume <= k.k), 0) FROM pool)::DOUBLE AS growth_by_volume,
       (SELECT coalesce(sum(greatest(change, 0)), 0) FROM pool)::DOUBLE AS pool_growth,
       (SELECT coalesce(sum(greatest(-change, 0)) FILTER (WHERE by_score <= k.k), 0) FROM risk)::DOUBLE AS loss_by_score,
       (SELECT coalesce(sum(greatest(-change, 0)) FILTER (WHERE by_priority <= k.k), 0) FROM risk)::DOUBLE AS loss_by_priority,
       (SELECT coalesce(sum(greatest(-change, 0)) FILTER (WHERE by_volume <= k.k), 0) FROM pool)::DOUBLE AS loss_by_volume,
       (SELECT coalesce(sum(greatest(-change, 0)), 0) FROM pool)::DOUBLE AS pool_loss,
       totals.growth::DOUBLE AS growth,
       totals.loss::DOUBLE AS loss
FROM k CROSS JOIN totals`;
}

// ---------- Geography totals (geo.parquet) ----------

/** Claims by year and product, nationally or for one state, from the unsuppressed geography totals. */
export function geoTrendSql(state: string | null): string {
  const where = state === null ? `level = 'national'` : `level = 'state' AND state = ${lit(state)}`;
  return `SELECT "year"::INTEGER AS "year", product_id::INTEGER AS product_id, sum(claims)::DOUBLE AS claims
FROM geo
WHERE ${where}
GROUP BY 1, 2
ORDER BY 1, 2`;
}

/** B and class claims by state in Y and P, with B's share and its change. */
export function stateSharesSql(brand: number, year: number): string {
  const b = int(brand);
  const y = int(year);
  const p = int(year - 1);
  return `WITH
totals AS (
  SELECT state,
         coalesce(sum(claims) FILTER (WHERE product_id = ${b} AND "year" = ${y}), 0)::DOUBLE AS b1,
         coalesce(sum(claims) FILTER (WHERE product_id = ${b} AND "year" = ${p}), 0)::DOUBLE AS b0,
         coalesce(sum(claims) FILTER (WHERE "year" = ${y}), 0)::DOUBLE AS c1,
         coalesce(sum(claims) FILTER (WHERE "year" = ${p}), 0)::DOUBLE AS c0
  FROM geo
  WHERE level = 'state' AND "year" IN (${p}, ${y})
  GROUP BY state
),
shares AS (
  SELECT *,
         CASE WHEN c1 > 0 THEN b1 / c1 ELSE 0 END AS s1,
         CASE WHEN c0 > 0 THEN b0 / c0 ELSE 0 END AS s0
  FROM totals
  WHERE c1 > 0 OR c0 > 0
)
SELECT state, s1::DOUBLE AS s1, s0::DOUBLE AS s0, (s1 - s0)::DOUBLE AS ds, b1, b0, c1, c0
FROM shares
ORDER BY state`;
}

// ---------- NPI matching ----------

export function npiHashTableSql(file: string): string {
  return `CREATE TABLE IF NOT EXISTS ${NPI_HASH_TABLE} AS SELECT hcp_id::INTEGER AS hcp_id, npi_hash FROM ${lit(file)}`;
}

export function matchHashesSql(hashes: readonly string[]): string {
  for (const h of hashes) if (!/^[0-9a-f]{16}$/.test(h)) throw new Error(`not an npi hash: ${h}`);
  return `SELECT hcp_id, npi_hash FROM ${NPI_HASH_TABLE} WHERE npi_hash IN ${litList(hashes)}`;
}
