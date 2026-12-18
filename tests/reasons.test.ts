import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { digitGroups, fmtFact, textProblems } from '../src/engine/format';
import { SEGMENT_KIND } from '../src/engine/model';
import { type NodeData, openNodeData } from '../src/engine/node-data';
import { type ReasonContext, reasonContext, reasonFor, topShareNationally } from '../src/engine/reasons';
import { toFeatures } from '../src/engine/rows';
import { featTable, featureBuildSql } from '../src/engine/sql';
import type { DataMeta, HcpFeatures, Reason, Segment } from '../src/engine/types';

/** Problems with one reason: text hygiene, kind, and numbers that are not in `facts`. */
function reasonProblems(r: Reason, segment: Segment): string[] {
  const out = [...textProblems(r.title).map((p) => `title: ${p}`), ...textProblems(r.text).map((p) => `text: ${p}`)];
  if (r.kind !== SEGMENT_KIND[segment]) out.push(`kind ${r.kind} for ${segment}`);
  if (!r.title || !r.text.endsWith('.')) out.push('empty title or unfinished text');
  const allowed = new Set(r.facts.flatMap((f) => digitGroups(fmtFact(f.unit, f.value))));
  for (const g of digitGroups(`${r.title} ${r.text}`)) if (!allowed.has(g)) out.push(`number ${g} not in facts`);
  for (const f of r.facts) if (!Number.isFinite(f.value)) out.push(`fact ${f.label} is not finite`);
  return out;
}

const base: HcpFeatures = {
  hcpId: 1, pid: 'ABC123', specialty: 'Family Practice', specialtyGroup: 'Family Practice', city: 'Columbus', state: 'OH', region: 'Midwest',
  b1: 0, b0: 0, c1: 0, c0: 0, s1: 0, s0: 0, ds: 0,
  topGainer: null, topGainerK0: 0, topGainerK1: 0, topLoser: null, topLoserK0: 0, topLoserK1: 0,
  leadProduct: null, leadShare: 0, segment: 'non_writer',
  factors: { brandVolume: 0, brandTrend: 0, brandShare: 0, classVolume: 0, switchOpportunity: 0, classGrowth: 0 },
  classVolumePct: 0, newWriterLevel: null,
};

describe('reasonFor templates', () => {
  let ctx: ReasonContext;
  beforeAll(async () => {
    const meta = (await import('../web/public/data/meta.json', { with: { type: 'json' } })).default as unknown as DataMeta;
    ctx = reasonContext(meta, 2, 2024);
  });

  it('switch out names the competitor and the numbers', () => {
    const r = reasonFor({ ...base, segment: 'switch_out', b0: 120, b1: 40, c0: 150, c1: 160, s0: 0.8, s1: 0.25, ds: -0.55, topGainer: 1, topGainerK0: 12, topGainerK1: 95 }, ctx);
    expect(r).toMatchObject({ kind: 'risk', title: 'Switching to Mounjaro' });
    expect(r.text).toBe(
      "Trulicity fell from 120 to 40 claims while Mounjaro rose from 12 to 95. Trulicity share of this HCP's GLP-1 claims fell 55 pts to 25%.",
    );
    expect(reasonProblems(r, 'switch_out')).toEqual([]);
  });
  it('switch in, grower and shrinker', () => {
    const si = reasonFor({ ...base, segment: 'switch_in', b0: 30, b1: 80, c0: 100, c1: 110, s0: 0.3, s1: 0.727, ds: 0.427, topLoser: 4, topLoserK0: 60, topLoserK1: 11 }, ctx);
    expect(si.text).toBe('Trulicity rose from 30 to 80 claims as Victoza fell from 60 to 11. Share up 43 pts to 73%.');
    const gr = reasonFor({ ...base, segment: 'grower', b0: 50, b1: 60, c0: 200, c1: 201, s0: 0.25, s1: 0.2985, ds: 0.0485 + 0.002 }, ctx);
    expect(gr.text).toBe("Trulicity share up 5 pts to 30% (50 to 60 claims) while this HCP's GLP-1 claims held flat.");
    const sh = reasonFor({ ...base, segment: 'shrinker', b0: 90, b1: 70, c0: 150, c1: 168, s0: 0.6, s1: 0.4167, ds: -0.1833 }, ctx);
    expect(sh.text).toBe("Trulicity share down 18 pts to 42% (90 to 70 claims) while this HCP's GLP-1 claims grew 12%.");
    for (const [r, s] of [[si, 'switch_in'], [gr, 'grower'], [sh, 'shrinker']] as const) expect(reasonProblems(r, s)).toEqual([]);
  });
  it('new writer, lapsed, untapped, steady and non writer', () => {
    const nw = reasonFor({ ...base, segment: 'new_writer', b1: 45, c1: 90, newWriterLevel: 'High' }, ctx);
    expect(nw.text).toBe('Started writing Trulicity in 2024 with 45 claims, high among new Trulicity writers in Ohio.');
    const la = reasonFor({ ...base, segment: 'lapsed', b0: 33, c0: 60, c1: 75 }, ctx);
    expect(la.title).toBe('Trulicity below the reporting floor');
    expect(la.text).toBe('Trulicity fell under 11 claims after 33 in 2023, while this HCP wrote 75 GLP-1 claims in 2024.');
    const gone = reasonFor({ ...base, segment: 'lapsed', b0: 33, c0: 60, c1: 0 }, ctx);
    expect(gone.text).toBe('Trulicity fell under 11 claims after 33 in 2023, and no GLP-1 product reached the floor at this HCP in 2024.');
    const un = reasonFor({ ...base, segment: 'untapped', c1: 1234, c0: 1000, classVolumePct: 0.876, leadProduct: 0, leadShare: 0.6123 }, ctx);
    expect(un.text).toBe('Writes 1,234 GLP-1 claims a year (top 13% nationally) and none are Trulicity. Ozempic leads with 61%.');
    const st = reasonFor({ ...base, segment: 'steady', b0: 100, b1: 101, c0: 200, c1: 202, s0: 0.5, s1: 0.5, ds: -0.0000004 }, ctx);
    expect(st.text).toBe("Trulicity steady at 101 claims, 50% of this HCP's GLP-1 claims (0 pts).");
    const nwr = reasonFor({ ...base, segment: 'non_writer', c1: 40 }, ctx);
    expect(nwr).toMatchObject({ kind: 'none', title: 'No Trulicity claims', text: 'Wrote 40 GLP-1 claims in 2024, none of them Trulicity.' });
    for (const [r, s] of [[nw, 'new_writer'], [la, 'lapsed'], [gone, 'lapsed'], [un, 'untapped'], [st, 'steady'], [nwr, 'non_writer']] as const) {
      expect(reasonProblems(r, s)).toEqual([]);
    }
  });
  it('rounds "top x%" up so it never overstates', () => {
    expect(topShareNationally(0.87)).toBeCloseTo(0.13, 12);
    expect(topShareNationally(0.876)).toBeCloseTo(0.13, 12);
    expect(topShareNationally(0.9955)).toBeCloseTo(0.005, 12);
    expect(topShareNationally(1)).toBeCloseTo(0.001, 12);
    expect(topShareNationally(0.75)).toBeCloseTo(0.25, 12);
  });
});

describe('reasonFor over every HCP', () => {
  let data: NodeData;
  beforeAll(async () => {
    data = await openNodeData();
  });
  afterAll(async () => data.db.close());

  const cases: [number, number][] = [
    [2, 2024], // Trulicity
    [1, 2024], // Mounjaro
    [0, 2023], // Ozempic
    [4, 2024], // Victoza
  ];
  for (const [brand, year] of cases) {
    it(`brand ${brand}, ${year}: clean text, kinds and facts for every row`, async () => {
      for (const step of featureBuildSql(brand, year)) await data.db.exec(step.sql);
      const rows = await data.db.query(`SELECT * FROM ${featTable(brand, year)}`);
      const ctx = reasonContext(data.meta, brand, year);
      const failures: string[] = [];
      const seen = new Set<Segment>();
      for (const raw of rows) {
        const row = toFeatures(raw);
        seen.add(row.segment);
        const problems = reasonProblems(reasonFor(row, ctx), row.segment);
        if (problems.length && failures.length < 5) failures.push(`${row.pid} ${row.segment}: ${problems.join('; ')}`);
      }
      expect(failures).toEqual([]);
      expect(rows.length).toBeGreaterThan(100000);
      expect(seen.size).toBeGreaterThanOrEqual(8);
    }, 120000);
  }
});
