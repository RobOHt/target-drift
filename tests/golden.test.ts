/**
 * The engine (SQL) against pipeline/golden.py (an independent pandas implementation of SPEC 3).
 * Integers, strings and segments must be equal; doubles within 1e-9. Regenerate the golden files with
 * `python -I pipeline/golden.py` when the data or the spec changes.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type NodeData, openNodeEngine } from '../src/engine/node-data';
import { featStatsTable, featTable, litList, priorityExpr, scoreExpr, tierExpr } from '../src/engine/sql';
import { DEFAULT_WEIGHTS, type Engine, type Weights } from '../src/engine/types';

interface DriftGolden {
  baseYear: number;
  year: number;
  minDecile: number;
  listSize: number;
  currentSize: number;
  kept: number;
  fellOut: number;
  lapsed: number;
  listCapture: number;
  currentCapture: number;
  decliners: number;
  lostClaims: number;
  wentTo: { productId: number; change: number; hcps: number }[];
  missingCurrent: number;
  missingCurrentCapture: number;
  missingTierA: number;
  storiesLost: number[];
  storiesMissing: number[];
}

interface Golden {
  dataVersion: string;
  brand: number;
  year: number;
  stats: { writers: number; brandWriters: number; c1Median: number; c1Q75: number };
  universe: number;
  segments: Record<string, number>;
  tiers: Record<string, number>;
  deciles: { decile: number; hcps: number; claims: number; share: number; minClaims: number; maxClaims: number }[];
  scenario: { from: Weights; to: Weights; total: number; up: number; down: number; same: number; matrix: number[][]; topUp: number[]; topDown: number[] };
  sample: { columns: string[]; rows: (string | number | null)[][] };
  drift?: DriftGolden[];
}

const FILES = ['trulicity_2024', 'mounjaro_2024', 'ozempic_2022'];
const DOUBLE_TOLERANCE = 1e-9;
const DOUBLES = new Set(['s1', 's0', 'ds', 'lead_share', 'f_brand_volume', 'f_brand_trend', 'f_brand_share', 'f_class_volume', 'f_switch_opportunity', 'f_class_growth', 'class_volume_pct', 'score', 'priority']);

let data: NodeData & { engine: Engine };

beforeAll(async () => {
  data = await openNodeEngine();
});
afterAll(async () => data.db.close());

/** Field by field differences between a golden row and an engine row. */
function differences(columns: string[], golden: (string | number | null)[], engine: Record<string, unknown>): string[] {
  const out: string[] = [];
  columns.forEach((c, i) => {
    const g = golden[i] ?? null;
    const e = engine[c] ?? null;
    if (DOUBLES.has(c)) {
      if (typeof g !== 'number' || typeof e !== 'number' || Math.abs(g - e) > DOUBLE_TOLERANCE) out.push(`${c}: golden ${g}, engine ${e}`);
    } else if (g !== e) out.push(`${c}: golden ${g}, engine ${e}`);
  });
  return out;
}

for (const file of FILES) {
  const golden = JSON.parse(readFileSync(`tests/golden/${file}.json`, 'utf8')) as Golden;
  const scope = { brand: golden.brand, year: golden.year };

  describe(`golden ${file}`, () => {
    beforeAll(async () => {
      await data.engine.ensureFeatures(golden.brand, golden.year);
    });

    it('was computed on the shipped data version', () => {
      expect(golden.dataVersion).toBe(data.meta.version);
    });

    it('has the same universe, segment counts and national cut points', async () => {
      const view = featTable(golden.brand, golden.year);
      const counts = await data.engine.sql<{ segment: string; n: number }>(`SELECT segment, count(*)::INTEGER AS n FROM ${view} GROUP BY 1`);
      expect(Object.fromEntries(counts.map((c) => [c.segment, c.n]))).toEqual(golden.segments);
      expect(counts.reduce((s, c) => s + c.n, 0)).toBe(golden.universe);
      const [st] = await data.engine.sql<Record<string, number>>(`SELECT * FROM ${featStatsTable(golden.brand, golden.year)}`);
      expect({ writers: st!.writers, brandWriters: st!.brand_writers, c1Median: st!.c1_median, c1Q75: st!.c1_q75 }).toEqual(golden.stats);
    });

    it('has the same tier counts under the default weights', async () => {
      const rows = await data.engine.sql<{ tier: string; n: number }>(
        `SELECT ${tierExpr('score')} AS tier, count(*)::INTEGER AS n
         FROM (SELECT ${scoreExpr(DEFAULT_WEIGHTS)} AS score FROM ${featTable(golden.brand, golden.year)} WHERE c1 > 0)
         GROUP BY 1`,
      );
      expect(Object.fromEntries(['A', 'B', 'C', 'D'].map((t) => [t, rows.find((r) => r.tier === t)?.n ?? 0]))).toEqual(golden.tiers);
    });

    it(`matches all features, factors, scores and tiers of ${2000} sampled HCPs`, async () => {
      const { columns, rows } = golden.sample;
      const ids = rows.map((r) => r[0] as number);
      const median = golden.stats.c1Median;
      const engineRows = await data.engine.sql(
        `SELECT *, ${tierExpr('score')} AS tier, ${priorityExpr('score', median)} AS priority
         FROM (SELECT *, ${scoreExpr(DEFAULT_WEIGHTS)} AS score FROM ${featTable(golden.brand, golden.year)} WHERE hcp_id IN ${litList(ids)})`,
      );
      const byId = new Map(engineRows.map((r) => [r.hcp_id as number, r]));
      expect(byId.size).toBe(rows.length);
      const failures: string[] = [];
      for (const row of rows) {
        const diff = differences(columns, row, byId.get(row[0] as number) ?? {});
        if (diff.length && failures.length < 10) failures.push(`hcp ${row[0]}: ${diff.join('; ')}`);
      }
      expect(failures).toEqual([]);
    });

    it('has the same decile table', async () => {
      const d = await data.engine.deciles(scope);
      expect(d.map(({ share, ...rest }) => rest)).toEqual(golden.deciles.map(({ share, ...rest }) => rest));
      d.forEach((x, i) => expect(Math.abs(x.share - golden.deciles[i]!.share)).toBeLessThanOrEqual(DOUBLE_TOLERANCE));
    });

    it('has the same scenario counts, tier matrix and top movers for one weight change', async () => {
      const s = await data.engine.scenario({ scope, from: golden.scenario.from, to: golden.scenario.to });
      expect({ total: s.total, up: s.up, down: s.down, same: s.same, matrix: s.matrix }).toEqual({
        total: golden.scenario.total,
        up: golden.scenario.up,
        down: golden.scenario.down,
        same: golden.scenario.same,
        matrix: golden.scenario.matrix,
      });
      expect(s.topUp.map((m) => m.hcpId)).toEqual(golden.scenario.topUp);
      expect(s.topDown.map((m) => m.hcpId)).toEqual(golden.scenario.topDown);
    });

    if (golden.drift) {
      for (const g of golden.drift) {
        it(`has the same drift numbers for the ${g.baseYear} list (deciles ${g.minDecile} to 10)`, async () => {
          const d = await data.engine.drift({ scope: { brand: golden.brand, year: g.year }, list: { kind: 'deciles', baseYear: g.baseYear, minDecile: g.minDecile } });
          const ints = ['listSize', 'currentSize', 'kept', 'fellOut', 'lapsed', 'decliners', 'lostClaims', 'missingCurrent', 'missingTierA'] as const;
          for (const k of ints) expect(d[k], k).toBe(g[k]);
          for (const k of ['listCapture', 'currentCapture', 'missingCurrentCapture'] as const) {
            expect(Math.abs(d[k] - g[k]), k).toBeLessThanOrEqual(DOUBLE_TOLERANCE);
          }
          expect(d.wentTo).toEqual(g.wentTo);
          expect(d.storiesLost.map((s) => s.hcpId)).toEqual(g.storiesLost);
          expect(d.storiesMissing.map((s) => s.hcpId)).toEqual(g.storiesMissing);
        });
      }
    }
  });
}
