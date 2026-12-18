import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPORTING_FLOOR, SHARE_MOVE } from '../src/engine/model';
import { type NodeData, openNodeData } from '../src/engine/node-data';
import {
  FEATURE_COLUMNS,
  PACK,
  featStatsTable,
  featTable,
  featureBuildSql,
  int,
  lit,
  litList,
  priorityExpr,
  scopeConditions,
  scoreExpr,
  tierExpr,
  weightTotal,
} from '../src/engine/sql';
import { DEFAULT_WEIGHTS, type Segment, type Weights } from '../src/engine/types';

describe('literals and names', () => {
  it('quotes strings and checks numbers', () => {
    expect(lit("O'Fallon")).toBe("'O''Fallon'");
    expect(lit("x'; DROP TABLE fact; --")).toBe("'x''; DROP TABLE fact; --'");
    expect(lit(42)).toBe('42');
    expect(lit(-5)).toBe('(-5)');
    expect(lit(0.75)).toBe('0.75');
    expect(lit(true)).toBe('TRUE');
    expect(lit(null)).toBe('NULL');
    expect(() => lit(Number.NaN)).toThrow();
    expect(() => lit(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => lit('a\u0000b')).toThrow();
    expect(int(7)).toBe('7');
    expect(() => int(1.5)).toThrow();
    expect(litList([1, 2])).toBe('(1, 2)');
    expect(litList(['a', "b'c"])).toBe("('a', 'b''c')");
    expect(litList([])).toBe('(NULL)');
  });
  it('names feature tables and refuses odd input', () => {
    expect(featTable(2, 2024)).toBe('feat_b2_y2024');
    expect(featStatsTable(2, 2024)).toBe('feat_b2_y2024_stats');
    expect(() => featTable(-1, 2024)).toThrow();
    expect(() => featTable(2.5, 2024)).toThrow();
  });
  it('builds scope conditions only through lit', () => {
    expect(scopeConditions({ state: 'OH', city: "Coeur d'Alene", hcpIds: [3, 1] }, 'h')).toEqual([
      "h.state = 'OH'",
      "h.city = 'Coeur d''Alene'",
      'h.hcp_id IN (3, 1)',
    ]);
    expect(scopeConditions({})).toEqual([]);
  });
  it('validates weights', () => {
    expect(weightTotal(DEFAULT_WEIGHTS)).toBe(100);
    expect(() => weightTotal({ ...DEFAULT_WEIGHTS, brandVolume: -1 })).toThrow();
    expect(() => weightTotal({ ...DEFAULT_WEIGHTS, classGrowth: Number.NaN })).toThrow();
    const zero = Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, 0])) as Weights;
    expect(() => weightTotal(zero)).toThrow();
  });
});

describe('score, tier and priority expressions', () => {
  let data: NodeData;
  beforeAll(async () => {
    data = await openNodeData();
  });
  afterAll(async () => data.db.close());

  const factorRow = (f: number[], segment: Segment, c1: number) =>
    `(SELECT ${f[0]}::DOUBLE AS f_brand_volume, ${f[1]}::DOUBLE AS f_brand_trend, ${f[2]}::DOUBLE AS f_brand_share,
             ${f[3]}::DOUBLE AS f_class_volume, ${f[4]}::DOUBLE AS f_switch_opportunity, ${f[5]}::DOUBLE AS f_class_growth,
             '${segment}' AS segment, ${c1} AS c1)`;

  async function evaluate(f: number[], segment: Segment, c1: number, w: Weights = DEFAULT_WEIGHTS, median = 56) {
    const rows = await data.db.query<{ score: number; tier: string; priority: number }>(
      `SELECT score, ${tierExpr('score')} AS tier, ${priorityExpr('score', median)} AS priority
       FROM (SELECT *, ${scoreExpr(w)} AS score FROM ${factorRow(f, segment, c1)})`,
    );
    return rows[0]!;
  }

  it('weights the factors and rounds to one decimal', async () => {
    expect(await evaluate([100, 100, 100, 100, 100, 100], 'steady', 100)).toEqual({ score: 10, tier: 'A', priority: 10 });
    // 25*80 + 20*60 + 15*40 + 20*90 + 12*30 + 8*10 = 6040 -> 6.04 -> 6.0
    expect(await evaluate([80, 60, 40, 90, 30, 10], 'switch_out', 100)).toEqual({ score: 6, tier: 'B', priority: 7.5 });
    expect((await evaluate([0, 0, 0, 0, 0, 0], 'untapped', 500)).priority).toBe(1);
  });
  it('uses DuckDB rounding: the exact binary value, ties away from zero', async () => {
    const onlyShare = { ...DEFAULT_WEIGHTS, brandVolume: 0, brandTrend: 0, classVolume: 0, switchOpportunity: 0, classGrowth: 0, brandShare: 100 };
    // raw score 0.85 is stored as 0.8499999999999999778, so it rounds down (Math.round(8.5) would give 0.9)
    expect((await evaluate([0, 0, 8.5, 0, 0, 0], 'steady', 1, onlyShare)).score).toBe(0.8);
    // 0.25 is exact, so it is a true tie and goes up
    expect((await evaluate([0, 0, 2.5, 0, 0, 0], 'steady', 1, onlyShare)).score).toBe(0.3);
  });
  it('cuts tiers at 7.5, 5.5 and 3.5 on the rounded score', async () => {
    const one = (v: number) => [v, v, v, v, v, v];
    expect((await evaluate(one(75), 'steady', 1)).tier).toBe('A');
    // 7.49 rounds to 7.5 before the cut, so it is tier A; 7.44 rounds to 7.4
    expect((await evaluate(one(74.9), 'steady', 1)).tier).toBe('A');
    expect((await evaluate(one(74.4), 'steady', 1)).tier).toBe('B');
    expect((await evaluate(one(55), 'steady', 1)).tier).toBe('B');
    expect((await evaluate(one(35), 'steady', 1)).tier).toBe('C');
    expect((await evaluate(one(34.4), 'steady', 1)).tier).toBe('D');
  });
  it('gives lapsed HCPs their boost only at or above the median of c1', async () => {
    // (20 + 12 + 8) * 50 / 100 / 10 = 2.0
    expect((await evaluate([0, 0, 0, 50, 50, 50], 'lapsed', 56)).priority).toBeCloseTo(2.5, 12);
    expect((await evaluate([0, 0, 0, 50, 50, 50], 'lapsed', 55)).priority).toBeCloseTo(2, 12);
    expect((await evaluate([0, 0, 0, 0, 0, 0], 'non_writer', 900)).priority).toBe(0);
  });
});

describe('feature table, Trulicity 2024', () => {
  let data: NodeData;
  const table = featTable(2, 2024);
  beforeAll(async () => {
    data = await openNodeData();
    for (const step of featureBuildSql(2, 2024)) await data.db.exec(step.sql);
  });
  afterAll(async () => data.db.close());

  it('keeps claims under the packing bound used for the top competitor keys', async () => {
    const [m] = await data.db.query<{ m: number }>(`SELECT max(claims)::INTEGER AS m FROM fact`);
    expect(m!.m).toBeLessThan(PACK);
  });

  it('has exactly the columns of SPEC 4, with integer counts and double ratios', async () => {
    const cols = await data.db.query<{ column_name: string; column_type: string }>(`DESCRIBE ${table}`);
    expect(cols.map((c) => c.column_name)).toEqual([...FEATURE_COLUMNS]);
    const type = Object.fromEntries(cols.map((c) => [c.column_name, c.column_type]));
    for (const c of ['hcp_id', 'b1', 'b0', 'c1', 'c0', 'top_gainer', 'top_gainer_k0', 'top_gainer_k1', 'top_loser', 'top_loser_k0', 'top_loser_k1', 'lead_product']) {
      expect(type[c], c).toBe('INTEGER');
    }
    for (const c of ['s1', 's0', 'ds', 'lead_share', 'f_brand_volume', 'f_brand_trend', 'f_brand_share', 'f_class_volume', 'f_switch_opportunity', 'f_class_growth', 'class_volume_pct']) {
      expect(type[c], c).toBe('DOUBLE');
    }
    expect(type.segment).toBe('VARCHAR');
    expect(type.new_writer_level).toBe('VARCHAR');
  });

  it('has one row per HCP with claims in 2023 or 2024, and the brand totals', async () => {
    const [u] = await data.db.query<{ n: number }>(
      `SELECT count(DISTINCT hcp_id)::INTEGER AS n FROM fact WHERE "year" IN (2023, 2024)`,
    );
    const [t] = await data.db.query<{ n: number; ids: number; b1: number; b0: number; writers: number }>(
      `SELECT count(*)::INTEGER AS n, count(DISTINCT hcp_id)::INTEGER AS ids, sum(b1)::DOUBLE AS b1, sum(b0)::DOUBLE AS b0,
              count(*) FILTER (WHERE b0 > 0)::INTEGER AS writers FROM ${table}`,
    );
    expect(t!.n).toBe(u!.n);
    expect(t!.ids).toBe(t!.n);
    expect(t!.b1).toBe(3816376);
    expect(t!.b0).toBe(4851616);
    expect(t!.writers).toBe(109569);
  });

  it('computes percentile factors equal, bit for bit, to cume_dist() windows', async () => {
    const [d] = await data.db.query<Record<string, number>>(`
      WITH w AS (
        SELECT hcp_id,
          CASE WHEN b1 > 0 THEN 100 * cume_dist() OVER (PARTITION BY b1 > 0 ORDER BY b1) ELSE 0 END AS f1,
          CASE WHEN c1 > 0 AND (b0 > 0 OR b1 > 0) THEN 100 * cume_dist() OVER (PARTITION BY c1 > 0 AND (b0 > 0 OR b1 > 0) ORDER BY ds) ELSE 0 END AS f2,
          CASE WHEN c1 > 0 THEN cume_dist() OVER (PARTITION BY c1 > 0 ORDER BY c1) ELSE 0 END AS cv,
          CASE WHEN c1 > 0 THEN 100 * cume_dist() OVER (PARTITION BY c1 > 0 ORDER BY c1 - b1) ELSE 0 END AS f5,
          CASE WHEN c1 > 0 THEN 100 * cume_dist() OVER (PARTITION BY c1 > 0 ORDER BY (c1 - c0) / greatest(c0, 11)::DOUBLE) ELSE 0 END AS f6
        FROM ${table})
      SELECT count(*) FILTER (WHERE w.f1 <> f.f_brand_volume)::INTEGER AS brand_volume,
             count(*) FILTER (WHERE w.f2 <> f.f_brand_trend)::INTEGER AS brand_trend,
             count(*) FILTER (WHERE w.cv <> f.class_volume_pct OR 100 * w.cv <> f.f_class_volume)::INTEGER AS class_volume,
             count(*) FILTER (WHERE w.f5 <> f.f_switch_opportunity)::INTEGER AS switch_opportunity,
             count(*) FILTER (WHERE w.f6 <> f.f_class_growth)::INTEGER AS class_growth,
             count(*) FILTER (WHERE f.f_brand_share <> 100 * f.s1)::INTEGER AS brand_share
      FROM w JOIN ${table} f USING (hcp_id)`);
    expect(d).toEqual({ brand_volume: 0, brand_trend: 0, class_volume: 0, switch_opportunity: 0, class_growth: 0, brand_share: 0 });
  });

  it('keeps factors in 0..100 and at 0 outside their populations', async () => {
    const [d] = await data.db.query<Record<string, number>>(`
      SELECT count(*) FILTER (WHERE least(f_brand_volume, f_brand_trend, f_brand_share, f_class_volume, f_switch_opportunity, f_class_growth) < 0
                                OR greatest(f_brand_volume, f_brand_trend, f_brand_share, f_class_volume, f_switch_opportunity, f_class_growth) > 100)::INTEGER AS out_of_range,
             count(*) FILTER (WHERE b1 = 0 AND f_brand_volume <> 0)::INTEGER AS volume_outside,
             count(*) FILTER (WHERE b1 = 0 AND b0 = 0 AND f_brand_trend <> 0)::INTEGER AS trend_outside,
             count(*) FILTER (WHERE c1 = 0 AND (f_brand_trend <> 0 OR f_class_volume <> 0 OR f_switch_opportunity <> 0 OR f_class_growth <> 0 OR class_volume_pct <> 0))::INTEGER AS not_current,
             count(*) FILTER (WHERE b1 > 0 AND f_brand_volume = 0)::INTEGER AS writer_zero
      FROM ${table}`);
    expect(d).toEqual({ out_of_range: 0, volume_outside: 0, trend_outside: 0, not_current: 0, writer_zero: 0 });
  });

  it('assigns segments by the rules of SPEC 3.1 (checked by a second implementation over every row)', async () => {
    const [stats] = await data.db.query<{ c1_q75: number; c1_median: number }>(`SELECT * FROM ${featStatsTable(2, 2024)}`);
    expect(stats!.c1_q75).toBe(117);
    expect(stats!.c1_median).toBe(56);
    const rows = await data.db.query<{
      b0: number; b1: number; c1: number; ds: number; g0: number; g1: number; l0: number; l1: number; segment: Segment;
    }>(`SELECT b0, b1, c1, ds, top_gainer_k0 AS g0, top_gainer_k1 AS g1, top_loser_k0 AS l0, top_loser_k1 AS l1, segment FROM ${table}`);
    const rule = (r: (typeof rows)[number]): Segment => {
      const topGain = r.g1 - r.g0;
      const topLoss = r.l0 - r.l1;
      if (r.b0 > 0 && r.b1 === 0) return 'lapsed';
      if (r.b0 === 0 && r.b1 > 0) return 'new_writer';
      if (r.b0 > 0 && r.b1 < r.b0 && r.ds <= -SHARE_MOVE && topGain >= Math.max(REPORTING_FLOOR, 0.5 * (r.b0 - r.b1))) return 'switch_out';
      if (r.b0 > 0 && r.b1 > r.b0 && r.ds >= SHARE_MOVE && topLoss >= Math.max(REPORTING_FLOOR, 0.5 * (r.b1 - r.b0))) return 'switch_in';
      if (r.b0 > 0 && r.b1 > 0 && r.ds >= SHARE_MOVE) return 'grower';
      if (r.b0 > 0 && r.b1 > 0 && r.ds <= -SHARE_MOVE) return 'shrinker';
      if (r.b0 > 0 && r.b1 > 0) return 'steady';
      if (r.b0 === 0 && r.b1 === 0 && r.c1 >= stats!.c1_q75) return 'untapped';
      return 'non_writer';
    };
    const wrong = rows.filter((r) => rule(r) !== r.segment);
    expect(wrong.length).toBe(0);
    const counts = new Map<Segment, number>();
    for (const r of rows) counts.set(r.segment, (counts.get(r.segment) ?? 0) + 1);
    expect(counts.size).toBe(9);
  });

  it('picks the top competitor gainer and loser with ties to the lower product_id', async () => {
    const [d] = await data.db.query<Record<string, number>>(`
      WITH k AS (
        SELECT hcp_id, product_id::INTEGER AS product_id,
               coalesce(sum(claims) FILTER (WHERE "year" = 2024), 0)::INTEGER AS k1,
               coalesce(sum(claims) FILTER (WHERE "year" = 2023), 0)::INTEGER AS k0
        FROM fact WHERE "year" IN (2023, 2024) AND product_id <> 2 GROUP BY ALL),
      g AS (SELECT *, row_number() OVER (PARTITION BY hcp_id ORDER BY k1 - k0 DESC, product_id) AS rn,
                      count(*) OVER (PARTITION BY hcp_id, k1 - k0) AS tied
            FROM k WHERE k1 > k0),
      l AS (SELECT *, row_number() OVER (PARTITION BY hcp_id ORDER BY k1 - k0, product_id) AS rn FROM k WHERE k1 < k0)
      SELECT
        count(*) FILTER (WHERE f.top_gainer IS DISTINCT FROM g.product_id OR f.top_gainer_k0 <> coalesce(g.k0, 0) OR f.top_gainer_k1 <> coalesce(g.k1, 0))::INTEGER AS gainer_wrong,
        count(*) FILTER (WHERE f.top_loser IS DISTINCT FROM l.product_id OR f.top_loser_k0 <> coalesce(l.k0, 0) OR f.top_loser_k1 <> coalesce(l.k1, 0))::INTEGER AS loser_wrong,
        count(*) FILTER (WHERE g.tied > 1)::INTEGER AS ties_exercised
      FROM ${table} f
      LEFT JOIN g ON g.hcp_id = f.hcp_id AND g.rn = 1
      LEFT JOIN l ON l.hcp_id = f.hcp_id AND l.rn = 1`);
    expect(d!.gainer_wrong).toBe(0);
    expect(d!.loser_wrong).toBe(0);
    expect(d!.ties_exercised).toBeGreaterThan(0);
  });

  it('sets the lead product and new writer levels', async () => {
    const [d] = await data.db.query<Record<string, number>>(`
      SELECT count(*) FILTER (WHERE c1 > 0 AND (lead_product IS NULL OR lead_share <= 0 OR lead_share > 1))::INTEGER AS bad_lead,
             count(*) FILTER (WHERE c1 = 0 AND (lead_product IS NOT NULL OR lead_share <> 0))::INTEGER AS lead_without_claims,
             count(*) FILTER (WHERE (segment = 'new_writer') <> (new_writer_level IS NOT NULL))::INTEGER AS level_mismatch,
             count(*) FILTER (WHERE c1 > 0 AND lead_product = 2 AND s1 <> lead_share)::INTEGER AS brand_lead_mismatch
      FROM ${table}`);
    expect(d).toEqual({ bad_lead: 0, lead_without_claims: 0, level_mismatch: 0, brand_lead_mismatch: 0 });
    // Within one state, a higher b1 never gets a lower level.
    const [m] = await data.db.query<{ n: number }>(`
      WITH lv AS (SELECT state, b1, CASE new_writer_level WHEN 'High' THEN 3 WHEN 'Moderate' THEN 2 ELSE 1 END AS lv
                  FROM ${table} WHERE segment = 'new_writer')
      SELECT count(*)::INTEGER AS n FROM lv a JOIN lv b ON a.state = b.state AND a.b1 > b.b1 AND a.lv < b.lv`);
    expect(m!.n).toBe(0);
  });
});
