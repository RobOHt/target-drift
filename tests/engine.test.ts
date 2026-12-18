import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine, scenarioDriver } from '../src/engine/engine';
import { textProblems } from '../src/engine/format';
import { BOOSTS, FACTOR_KEYS, SEGMENTS } from '../src/engine/model';
import { type NodeData, openNodeEngine } from '../src/engine/node-data';
import { isValidNpi, npiHash } from '../src/engine/npi';
import { DEFAULT_WEIGHTS, type CallPlanRow, type Engine, type Scope, type Segment, type Weights } from '../src/engine/types';

const TRULICITY: Scope = { brand: 2, year: 2024 };
const OHIO: Scope = { ...TRULICITY, state: 'OH' };

let data: NodeData & { engine: Engine };
let engine: Engine;

beforeAll(async () => {
  data = await openNodeEngine();
  engine = data.engine;
  await engine.ensureFeatures(2, 2024);
});
afterAll(async () => data.db.close());

/** Plan order of SPEC 3.3 as a comparator. */
const planOrder = (a: CallPlanRow, b: CallPlanRow) => b.priority - a.priority || b.score - a.score || b.c1 - a.c1 || a.hcpId - b.hcpId;

describe('features', () => {
  it('builds a view with the SPEC 4 columns over a numeric core table', async () => {
    const cols = await engine.sql<{ column_name: string }>('DESCRIBE feat_b2_y2024');
    expect(cols.map((c) => c.column_name)).toContain('new_writer_level');
    expect(cols).toHaveLength(31);
    const [n] = await engine.sql<{ n: number; writers: number }>(
      'SELECT count(*)::INTEGER AS n, count(*) FILTER (WHERE b0 > 0)::INTEGER AS writers FROM feat_b2_y2024',
    );
    expect(n).toEqual({ n: 221708, writers: 109569 });
  });
  it('refuses unknown brands and years without a prior year', async () => {
    await expect(engine.ensureFeatures(99, 2024)).rejects.toThrow(/unknown brand/);
    await expect(engine.ensureFeatures(2, 2019)).rejects.toThrow(/needs data/);
  });
});

describe('callPlan', () => {
  it('orders by plan rank with consecutive ranks, and pages continue each other', async () => {
    const one = await engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, limit: 200 });
    const p1 = await engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, limit: 100 });
    const p2 = await engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, limit: 100, offset: 100 });
    expect(one.rows.map((r) => r.rank)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    expect([...p1.rows, ...p2.rows].map((r) => r.hcpId)).toEqual(one.rows.map((r) => r.hcpId));
    expect([...one.rows].sort(planOrder).map((r) => r.hcpId)).toEqual(one.rows.map((r) => r.hcpId));
    expect(one.total).toBe(125706);
    expect(one.segmentCounts.non_writer).toBe(74249);
    expect(Object.keys(one.segmentCounts).sort()).toEqual([...SEGMENTS].sort());
    const listed = SEGMENTS.filter((s) => s !== 'non_writer').reduce((t, s) => t + one.segmentCounts[s], 0);
    expect(one.total).toBe(listed);
  });

  it('gives the same ranks through the top-N page and the cached ranked plan', async () => {
    const allListed = SEGMENTS.filter((s) => s !== 'non_writer');
    for (const offset of [0, 5000]) {
      const top = await engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, limit: 150, offset });
      const cached = await engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, limit: 150, offset, segments: allListed });
      expect(cached.rows.map((r) => [r.hcpId, r.rank])).toEqual(top.rows.map((r) => [r.hcpId, r.rank]));
    }
  });

  it('ranks after the territory filter and keeps ranks under segment filters', async () => {
    const oh = await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, limit: 3000 });
    expect(oh.rows.every((r) => r.state === 'OH')).toBe(true);
    expect(oh.rows[0]!.rank).toBe(1);
    const ohListed = SEGMENTS.filter((s) => s !== 'non_writer').reduce((t, s) => t + oh.segmentCounts[s], 0);
    expect(oh.total).toBe(ohListed);
    expect(oh.rows).toHaveLength(Math.min(oh.total, 3000));
    expect(oh.total).toBeLessThan(125706);
    const rankOf = new Map(oh.rows.map((r) => [r.hcpId, r.rank]));
    const so = await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, segments: ['switch_out', 'new_writer'], limit: 50 });
    expect(so.rows.every((r) => r.segment === 'switch_out' || r.segment === 'new_writer')).toBe(true);
    expect(so.total).toBe(so.segmentCounts.switch_out + so.segmentCounts.new_writer);
    for (const r of so.rows) if (rankOf.has(r.hcpId)) expect(r.rank).toBe(rankOf.get(r.hcpId));
    expect(so.rows.map((r) => r.rank)).toEqual([...so.rows.map((r) => r.rank)].sort((a, b) => a - b));
    // segment counts describe the scope, not the segment filter
    expect(so.segmentCounts).toEqual(oh.segmentCounts);
    expect(await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, segments: ['non_writer'] })).toMatchObject({ rows: [], total: 0 });
  });

  it('filters by region, city, specialty group and an uploaded list', async () => {
    const west = await engine.callPlan({ scope: { ...TRULICITY, region: 'West' }, weights: DEFAULT_WEIGHTS, limit: 50 });
    expect(west.rows.every((r) => r.region === 'West')).toBe(true);
    const columbus = await engine.callPlan({ scope: { ...OHIO, city: 'Columbus' }, weights: DEFAULT_WEIGHTS, limit: 50 });
    expect(columbus.rows.length).toBeGreaterThan(0);
    expect(columbus.rows.every((r) => r.city === 'Columbus' && r.state === 'OH')).toBe(true);
    const endo = await engine.callPlan({ scope: { ...TRULICITY, specialtyGroup: 'Endocrinology' }, weights: DEFAULT_WEIGHTS, limit: 50 });
    expect(endo.rows.every((r) => r.specialtyGroup === 'Endocrinology')).toBe(true);
    const ids = columbus.rows.slice(0, 5).map((r) => r.hcpId);
    const list = await engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, hcpIds: ids });
    expect(list.rows.map((r) => r.hcpId).sort()).toEqual([...ids].sort());
    expect(list.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect((await engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, hcpIds: [] })).total).toBe(0);
  });

  it('sorts by score, brand claims, class claims and share change', async () => {
    const check = async (sort: 'score' | 'brandClaims' | 'classClaims' | 'shareChange', key: (r: CallPlanRow) => number) => {
      const res = await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, sort, limit: 300 });
      const values = res.rows.map(key);
      for (let i = 1; i < values.length; i++) expect(values[i]!).toBeLessThanOrEqual(values[i - 1]!);
    };
    await check('score', (r) => r.score);
    await check('brandClaims', (r) => r.b1);
    await check('classClaims', (r) => r.c1);
    await check('shareChange', (r) => r.ds);
  });

  it('ranks differently from score order where boosts apply, and the HCP panel says why', async () => {
    const res = await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, limit: 400 });
    const byScore = [...res.rows].sort((a, b) => b.score - a.score || b.c1 - a.c1 || a.hcpId - b.hcpId);
    expect(byScore.map((r) => r.hcpId)).not.toEqual(res.rows.map((r) => r.hcpId));
    const jumper = res.rows.find((r, i) => i > 0 && r.score < res.rows[i - 1]!.score - 0.5 && BOOSTS[r.segment] > BOOSTS[res.rows[i - 1]!.segment]);
    expect(jumper).toBeDefined();
    const detail = await engine.hcpDetail(OHIO, jumper!.hcpId, DEFAULT_WEIGHTS);
    expect(detail.row.rank).toBe(jumper!.rank);
    expect(detail.breakdown.rankNote).toMatch(/^Ranked \d+(st|nd|rd|th) in Ohio with score \d+\.\d: .+ adds [\d.]+\.$/);
  });

  it('returns sparklines, reasons and clean text for every row', async () => {
    const res = await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, limit: 500 });
    for (const r of res.rows) {
      expect(r.spark).toHaveLength(6);
      expect(r.spark[5]).toBe(r.b1);
      expect(r.spark[4]).toBe(r.b0);
      expect(textProblems(r.reason.text)).toEqual([]);
      expect(r.tier).toMatch(/^[ABCD]$/);
    }
  });

  it('validates paging and weights', async () => {
    await expect(engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, limit: 0 })).rejects.toThrow();
    await expect(engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, offset: -1 })).rejects.toThrow();
    await expect(engine.callPlan({ scope: TRULICITY, weights: { ...DEFAULT_WEIGHTS, brandVolume: Number.NaN } })).rejects.toThrow();
  });
});

describe('hcpDetail and findByPid', () => {
  it('explains the score: weights, values, contributions and raw numbers', async () => {
    const [top] = (await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, limit: 1 })).rows;
    const d = await engine.hcpDetail(OHIO, top!.hcpId, DEFAULT_WEIGHTS);
    expect(d.row.rank).toBe(1);
    expect(d.row.score).toBe(top!.score);
    const factors = d.breakdown.groups.flatMap((g) => g.factors);
    expect(factors.map((f) => f.key)).toEqual([...FACTOR_KEYS]);
    expect(d.breakdown.groups.reduce((s, g) => s + g.weight, 0)).toBe(100);
    const raw = factors.reduce((s, f) => s + f.contribution, 0);
    expect(Math.abs(raw - d.row.score)).toBeLessThanOrEqual(0.05 + 1e-9);
    for (const f of factors) expect(textProblems(`${f.raw} ${f.how}`)).toEqual([]);
    expect(d.history[0]!.productId).toBe(2);
    expect(d.history.length).toBeLessThanOrEqual(4);
    expect(d.history[0]!.byYear.map((y) => y.claims)).toEqual(d.row.spark);
    for (const y of d.classByYear) {
      const shown = d.history.reduce((s, h) => s + h.byYear.find((b) => b.year === y.year)!.claims, 0);
      expect(y.claims).toBeGreaterThanOrEqual(shown);
    }
    expect(d.breakdown.peerGroup).toBe('Current GLP-1 writers nationally in 2024 (199,955 HCPs)');
  });

  it('says why an HCP is not ranked', async () => {
    const [cal] = (await engine.callPlan({ scope: { ...TRULICITY, state: 'CA' }, weights: DEFAULT_WEIGHTS, limit: 1 })).rows;
    const outside = await engine.hcpDetail(OHIO, cal!.hcpId, DEFAULT_WEIGHTS);
    expect(outside.row.rank).toBe(0);
    expect(outside.breakdown.rankNote).toMatch(/^Not ranked in Ohio: this HCP is in .+, CA\.$/);
    const [gone] = await engine.sql<{ hcp_id: number }>(
      `SELECT hcp_id::INTEGER AS hcp_id FROM hcp WHERE hcp_id NOT IN (SELECT hcp_id FROM fact WHERE "year" IN (2023, 2024)) LIMIT 1`,
    );
    const none = await engine.hcpDetail(TRULICITY, gone!.hcp_id, DEFAULT_WEIGHTS);
    expect(none.row).toMatchObject({ rank: 0, score: 0, c1: 0, segment: 'non_writer' });
    expect(none.breakdown.rankNote).toBe('Not ranked: no reported GLP-1 claims in 2024.');
    expect(none.row.reason.text).toBe('No GLP-1 claims reported in 2024.');
    await expect(engine.hcpDetail(TRULICITY, 99999999, DEFAULT_WEIGHTS)).rejects.toThrow(/unknown hcp_id/);
  });

  it('finds HCPs by pid, forgiving case and Crockford look-alikes', async () => {
    const [row] = await engine.sql<{ hcp_id: number; pid: string }>(
      `SELECT hcp_id::INTEGER AS hcp_id, pid FROM hcp WHERE pid LIKE '%0%' OR pid LIKE '%1%' LIMIT 1`,
    );
    expect(await engine.findByPid(row!.pid)).toBe(row!.hcp_id);
    expect(await engine.findByPid(` ${row!.pid.toLowerCase()} `)).toBe(row!.hcp_id);
    expect(await engine.findByPid(row!.pid.replace(/0/g, 'O').replace(/1/g, 'l'))).toBe(row!.hcp_id);
    expect(await engine.findByPid('ZZZZZZ')).toBeNull();
    expect(await engine.findByPid("x'; DROP TABLE hcp; --")).toBeNull();
    expect(await engine.findByPid('UUUUUU')).toBeNull();
  });
});

describe('drift', () => {
  it('reproduces the list sizes and retention of the known facts', async () => {
    const d23 = await engine.drift({ scope: TRULICITY, list: { kind: 'deciles', baseYear: 2023, minDecile: 6 } });
    expect(d23).toMatchObject({ listSize: 18682, currentSize: 19497, kept: 13259, baseYear: 2023, minDecile: 6 });
    const d22 = await engine.drift({ scope: TRULICITY, list: { kind: 'deciles', baseYear: 2022, minDecile: 6 } });
    expect(d22).toMatchObject({ listSize: 15708, currentSize: 19497, kept: 9905 });
    for (const d of [d22, d23]) {
      expect(d.kept + d.fellOut + d.lapsed).toBe(d.listSize);
      expect(d.missingCurrent).toBe(d.currentSize - d.kept);
      expect(d.currentCapture).toBeGreaterThan(0.49);
      expect(d.currentCapture).toBeLessThan(0.6);
      expect(d.listCapture).toBeLessThan(d.currentCapture);
      // the current list's capture = kept members' + missing members'; the old list's = kept + fell out
      expect(d.missingCurrentCapture).toBeLessThan(d.currentCapture);
      expect(d.wentTo[0]!.productId).toBe(1); // Mounjaro
      for (let i = 1; i < d.wentTo.length; i++) expect(d.wentTo[i]!.change).toBeLessThanOrEqual(d.wentTo[i - 1]!.change);
      expect(d.wentTo.reduce((s, w) => s + w.hcps, 0)).toBeLessThanOrEqual(d.decliners);
      expect(d.storiesLost).toHaveLength(5);
      expect(d.storiesMissing).toHaveLength(5);
      const losses = d.storiesLost.map((s) => s.bBase - s.bNow);
      expect(losses).toEqual([...losses].sort((a, b) => b - a));
      const now = d.storiesMissing.map((s) => s.bNow);
      expect(now).toEqual([...now].sort((a, b) => b - a));
      for (const text of [d.headline, ...d.storiesLost.map((s) => s.text), ...d.storiesMissing.map((s) => s.text)]) {
        expect(textProblems(text)).toEqual([]);
      }
      expect(d.missingTierA).toBeGreaterThan(0);
    }
    expect(d23.headline).toContain('Of the 18,682 HCPs on the 2023 Trulicity list (deciles 6 to 10), 13,259 (71%) are still on it in 2024.');
  });

  it('agrees with the 41,363 Trulicity writers who lost claims while Mounjaro rose', async () => {
    const [r] = await engine.sql<{ writers: number; switched: number }>(`
      WITH t AS (
        SELECT hcp_id,
               sum(claims) FILTER (WHERE product_id = 2 AND "year" = 2023) AS t0,
               coalesce(sum(claims) FILTER (WHERE product_id = 2 AND "year" = 2024), 0) AS t1,
               coalesce(sum(claims) FILTER (WHERE product_id = 1 AND "year" = 2023), 0) AS m0,
               coalesce(sum(claims) FILTER (WHERE product_id = 1 AND "year" = 2024), 0) AS m1
        FROM fact GROUP BY hcp_id)
      SELECT count(*) FILTER (WHERE t0 > 0)::INTEGER AS writers, count(*) FILTER (WHERE t0 > 0 AND t1 < t0 AND m1 > m0)::INTEGER AS switched FROM t`);
    expect(r).toEqual({ writers: 109569, switched: 41363 });
  });

  it('runs on a territory and on an uploaded list', async () => {
    const oh = await engine.drift({ scope: OHIO, list: { kind: 'deciles', baseYear: 2022, minDecile: 6 } });
    expect(oh.listSize).toBeGreaterThan(0);
    expect(oh.listSize).toBeLessThan(15708);
    expect(oh.headline).toContain(' in Ohio on the 2022 Trulicity list');
    const plan = await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, limit: 300 });
    const ids = plan.rows.map((r) => r.hcpId);
    const up = await engine.drift({ scope: TRULICITY, list: { kind: 'npis', hcpIds: ids } });
    expect(up).toMatchObject({ baseYear: null, listSize: 300, minDecile: 6 });
    expect(up.headline).toMatch(/^Of the 300 uploaded HCPs, /);
    expect(textProblems(up.headline)).toEqual([]);
    for (const s of up.storiesMissing) expect(s.text).toContain('is not on the uploaded list');
    await expect(engine.drift({ scope: TRULICITY, list: { kind: 'deciles', baseYear: 2024, minDecile: 6 } })).rejects.toThrow();
    await expect(engine.drift({ scope: TRULICITY, list: { kind: 'deciles', baseYear: 2022, minDecile: 11 } })).rejects.toThrow();
  });

  it('draws a drift curve where older lists keep fewer HCPs', async () => {
    const curve = await engine.driftCurve(TRULICITY, 6);
    expect(curve.map((p) => p.baseYear)).toEqual([2019, 2020, 2021, 2022, 2023, 2024]);
    expect(curve.at(-1)).toMatchObject({ baseYear: 2024, listSize: 19497, retention: 1 });
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i]!.retention).toBeGreaterThanOrEqual(curve[i - 1]!.retention);
      expect(curve[i]!.capture).toBeGreaterThanOrEqual(curve[i - 1]!.capture);
    }
    expect(curve.find((p) => p.baseYear === 2023)).toMatchObject({ listSize: 18682, retention: 13259 / 18682 });
    const d22 = await engine.drift({ scope: TRULICITY, list: { kind: 'deciles', baseYear: 2022, minDecile: 6 } });
    expect(curve.find((p) => p.baseYear === 2022)!.capture).toBeCloseTo(d22.listCapture, 12);
    const mounjaro = await engine.driftCurve({ brand: 1, year: 2024 }, 6);
    expect(mounjaro[0]!.baseYear).toBe(2022);
  });
});

describe('scenario', () => {
  const toGrowth: Weights = { brandVolume: 15, brandTrend: 13, brandShare: 15, classVolume: 20, switchOpportunity: 12, classGrowth: 25 };

  it('conserves HCPs: up + down + same = total, and the matrix adds up', async () => {
    const s = await engine.scenario({ scope: TRULICITY, from: DEFAULT_WEIGHTS, to: toGrowth });
    expect(s.total).toBe(199955);
    expect(s.up + s.down + s.same).toBe(s.total);
    expect(s.matrix.flat().reduce((a, b) => a + b, 0)).toBe(s.total);
    expect(s.matrix.reduce((t, row, i) => t + row[i]!, 0)).toBe(s.same);
    const above = s.matrix.reduce((t, row, i) => t + row.slice(0, i).reduce((a, b) => a + b, 0), 0);
    expect(above).toBe(s.up);
    const [tiers] = await engine.sql<Record<string, number>>(`
      SELECT count(*) FILTER (WHERE s >= 7.5)::INTEGER AS a, count(*) FILTER (WHERE s >= 5.5 AND s < 7.5)::INTEGER AS b
      FROM (SELECT round((25 * f_brand_volume + 20 * f_brand_trend + 15 * f_brand_share + 20 * f_class_volume + 12 * f_switch_opportunity + 8 * f_class_growth) / 100 / 10, 1) AS s
            FROM feat_b2_y2024 WHERE c1 > 0)`);
    expect(s.matrix[0]!.reduce((a, b) => a + b, 0)).toBe(tiers!.a);
    expect(s.matrix[1]!.reduce((a, b) => a + b, 0)).toBe(tiers!.b);
  });

  it('names the biggest movers and the factor that drove each', async () => {
    const s = await engine.scenario({ scope: OHIO, from: DEFAULT_WEIGHTS, to: toGrowth });
    expect(s.topUp.length).toBe(10);
    expect(s.topDown.length).toBe(10);
    const changes = s.topUp.map((m) => Math.round((m.scoreTo - m.scoreFrom) * 10));
    expect(changes).toEqual([...changes].sort((a, b) => b - a));
    for (const m of [...s.topUp, ...s.topDown]) {
      expect(m.state).toBe('OH');
      expect(textProblems(m.text)).toEqual([]);
      expect(m.text).toMatch(m.scoreTo > m.scoreFrom ? /^Up \d+\.\d: / : /^Down \d+\.\d: /);
    }
    expect(s.topUp[0]!.driver).toBe('classGrowth');
    // a factor whose percentile rounds to 100 reads "in the top percentile", never "the 100th percentile"
    expect(s.topUp[0]!.text).toMatch(/^Up \d+\.\d: GLP-1 growth weight 8% to 25%, and this HCP is (at the \d+(st|nd|rd|th)|in the top) percentile for GLP-1 growth\.$/);
    for (const m of [...s.topUp, ...s.topDown]) expect(m.text).not.toMatch(/100th percentile/);
  });

  it('moves nobody when the weights do not change', async () => {
    const s = await engine.scenario({ scope: OHIO, from: DEFAULT_WEIGHTS, to: { ...DEFAULT_WEIGHTS } });
    expect(s).toMatchObject({ up: 0, down: 0, topUp: [], topDown: [] });
    expect(s.same).toBe(s.total);
  });

  it('picks the driver with the largest change in contribution', () => {
    const row = { factors: { brandVolume: 90, brandTrend: 10, brandShare: 50, classVolume: 50, switchOpportunity: 50, classGrowth: 99 } };
    const driver = scenarioDriver(row as never, DEFAULT_WEIGHTS, 100, toGrowth, 100);
    expect(driver).toBe('classGrowth'); // 99 * 17 = 1683 beats 90 * 10 = 900
  });
});

describe('backtest', () => {
  it('reports growth and loss capture at K with a random baseline', async () => {
    const rows = await engine.backtest(2, 2023, DEFAULT_WEIGHTS);
    expect(rows.map((r) => r.metric)).toEqual(['growth_capture', 'loss_capture']);
    for (const r of rows) {
      expect(r).toMatchObject({ brand: 2, year: 2023 });
      expect(r.k).toBe(Math.round(r.n / 10));
      for (const v of [r.byScore, r.byPriority, r.byStaticVolume, r.random]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(r.random).toBeLessThanOrEqual(r.k / r.n + 1e-12);
    }
    expect(rows[1]!.random).toBeCloseTo(rows[1]!.k / rows[1]!.n, 12); // every decline happens in the pool
    expect(await engine.backtest(2, 2024, DEFAULT_WEIGHTS)).toEqual([]);
  });

  it('ranks Mounjaro growth above random', async () => {
    const [growth] = await engine.backtest(1, 2023, DEFAULT_WEIGHTS);
    expect(growth!.byScore).toBeGreaterThan(growth!.random);
    expect(growth!.byPriority).toBeGreaterThan(growth!.random);
  });
});

describe('matchNpis', () => {
  it('checks NPIs with the Luhn digit and the 80840 prefix', () => {
    expect(isValidNpi('1234567893')).toBe(true); // the CMS example
    expect(isValidNpi('1234567890')).toBe(false);
    expect(isValidNpi('123456789')).toBe(false);
    expect(isValidNpi('12345678931')).toBe(false);
    expect(isValidNpi('12345a7893')).toBe(false);
  });

  it('hashes like the pipeline: first 16 hex of sha256("target-drift-v1:" + npi)', async () => {
    const expected = createHash('sha256').update('target-drift-v1:1234567893').digest('hex').slice(0, 16);
    expect(await npiHash('1234567893', 'target-drift-v1')).toBe(expected);
  });

  it('matches uploaded NPIs to hcp ids through the hash file, in input order', async () => {
    // Synthetic NPIs with valid check digits, mapped to two hcp ids in a hash file made for the test,
    // so the repository never holds a real prescriber's NPI.
    const valid: string[] = [];
    for (let n = 1000000000; valid.length < 3; n++) if (isValidNpi(String(n))) valid.push(String(n));
    const [a, b, c] = valid as [string, string, string];
    const dir = mkdtempSync(join(tmpdir(), 'npi-test-'));
    const file = join(dir, 'npi_hash.parquet').replace(/\\/g, '/');
    await data.db.exec(
      `COPY (SELECT * FROM (VALUES (11, '${await npiHash(a, data.meta.salt)}'), (12, '${await npiHash(b, data.meta.salt)}')) t(hcp_id, npi_hash)) TO '${file}' (FORMAT parquet)`,
    );
    const { openNodeDb } = await import('../src/engine/db-node');
    const db = await openNodeDb();
    try {
      const own = createEngine(db, data.meta, { loadFile: async () => new Uint8Array(readFileSync(file)) });
      const res = await own.matchNpis([` "${b}" `, a, 'not-an-npi', '1234567890', a, '', c]);
      expect(res).toEqual({ matched: [12, 11], unmatched: [c], invalid: ['not-an-npi', '1234567890'] });
    } finally {
      await db.close();
    }
  });

  it('loads the shipped hash file and reports valid NPIs that are not in it', async () => {
    // 1234567893 is the CMS documentation example: valid, and not a Part D GLP-1 prescriber
    const res = await engine.matchNpis(['1234567893', 'abc']);
    expect(res).toEqual({ matched: [], unmatched: ['1234567893'], invalid: ['abc'] });
    const [n] = await engine.sql<{ n: number }>('SELECT count(*)::INTEGER AS n FROM npi_hash');
    expect(n!.n).toBe(data.meta.hcps);
  });
});

describe('geography, deciles and SQL', () => {
  it('reads geography totals that match meta', async () => {
    const us = await engine.geoTrend(2, null);
    expect(us.map((g) => g.year)).toEqual(data.meta.years);
    for (const g of us) {
      expect(g.brand).toBe(data.meta.products[2]!.byYear[String(g.year)]!.nationalClaims);
      expect(g.cls).toBe(data.meta.yearsDetail.find((y) => y.year === g.year)!.nationalClaims);
      expect(Object.keys(g.byProduct)).toHaveLength(14);
    }
    const oh = await engine.geoTrend(2, 'OH');
    expect(oh.at(-1)!.brand).toBeGreaterThan(0);
    expect(oh.at(-1)!.brand).toBeLessThan(us.at(-1)!.brand);
    await expect(engine.geoTrend(2, "OH' OR 1=1")).rejects.toThrow(/unknown state/);
  });

  it('computes state shares and their change', async () => {
    const shares = await engine.stateShares(2, 2024);
    expect(shares.length).toBeGreaterThan(50);
    for (const s of shares) {
      expect(s.s1).toBeCloseTo(s.c1 > 0 ? s.b1 / s.c1 : 0, 12);
      expect(s.ds).toBeCloseTo(s.s1 - s.s0, 12);
    }
  });

  it('builds cumulative volume deciles', async () => {
    const d = await engine.deciles(TRULICITY);
    expect(d.map((x) => x.decile)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(d.reduce((s, x) => s + x.hcps, 0)).toBe(101479);
    expect(d.reduce((s, x) => s + x.claims, 0)).toBe(3816376);
    expect(d.filter((x) => x.decile >= 6).reduce((s, x) => s + x.hcps, 0)).toBe(19497);
    expect(d.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 12);
    for (let i = 1; i < d.length; i++) expect(d[i]!.maxClaims).toBeLessThanOrEqual(d[i - 1]!.minClaims);
    const oh = await engine.deciles(OHIO);
    expect(oh.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 12);
  });

  it('runs read only SQL and refuses the rest', async () => {
    expect(await engine.sql('SELECT 1::INTEGER AS one')).toEqual([{ one: 1 }]);
    expect(await engine.sql('-- note\nWITH t AS (SELECT 2::INTEGER AS x) SELECT x FROM t;')).toEqual([{ x: 2 }]);
    expect((await engine.sql("SELECT 'a;b' AS s"))[0]).toEqual({ s: 'a;b' });
    await expect(engine.sql('DROP TABLE fact')).rejects.toThrow(/read only/);
    await expect(engine.sql('SELECT 1; DROP TABLE fact')).rejects.toThrow(/one statement/);
    await expect(engine.sql('EXPLAIN ANALYZE CREATE TABLE x AS SELECT 1')).rejects.toThrow(/read only/);
    await expect(engine.sql('COPY fact TO \'x.csv\'')).rejects.toThrow(/read only/);
  });
});

describe('feature cache', () => {
  it('drops the least recently used features and rebuilds them on demand', async () => {
    const { openNodeDb } = await import('../src/engine/db-node');
    const { loadTables, DATA_FILES } = await import('../src/engine/load');
    const db = await openNodeDb();
    try {
      const files = Object.fromEntries(DATA_FILES.map((f) => [f, new Uint8Array(readFileSync(join('web/public/data', f)))])) as never;
      await loadTables(db, files, data.meta);
      const small = createEngine(db, data.meta, { maxFeatureTables: 2 });
      await small.ensureFeatures(2, 2024);
      await small.ensureFeatures(1, 2024);
      await small.ensureFeatures(0, 2024);
      // the drop runs after the third build settles
      await new Promise((r) => setTimeout(r, 50));
      const views = await db.query<{ n: number }>(`SELECT count(*)::INTEGER AS n FROM duckdb_views() WHERE view_name = 'feat_b2_y2024'`);
      expect(views[0]!.n).toBe(0);
      const plan = await small.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS, limit: 5 });
      expect(plan.rows).toHaveLength(5);
    } finally {
      await db.close();
    }
  });
});

describe('segment boosts', () => {
  it('match SPEC 3.3', () => {
    const expected: Record<Segment, number> = {
      switch_out: 1.5, new_writer: 1, untapped: 1, shrinker: 0.75, lapsed: 0.5, switch_in: 0.25, grower: 0.25, steady: 0, non_writer: 0,
    };
    expect(BOOSTS).toEqual(expected);
  });
});
