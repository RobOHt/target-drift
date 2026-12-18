/**
 * Fixture data for the component gallery only. Product claims are copied from meta.json (2026-12-17 build)
 * so the charts look like the real thing; everything else is made up. The app itself never uses this file.
 */
import type { Db, QueryStat } from '../../../src/engine/db';
import type { DataMeta, DriftCurvePoint, Segment, Tier } from '../../../src/engine/types';
import type { AppData } from '../app-context';
import type { BootTimings } from '../lib/boot';
import { buildTerritoryIndex, type Place } from '../lib/territory';

export const YEARS = [2019, 2020, 2021, 2022, 2023, 2024];

/** Prescriber-file claims by year (copied from meta.json byYear.claims). */
export const PRODUCT_CLAIMS: Record<number, { name: string; values: (number | null)[] }> = {
  0: { name: 'Ozempic', values: [387438, 996503, 1703541, 2976893, 6416007, 9930484] },
  2: { name: 'Trulicity', values: [1849035, 2486752, 3313160, 4174280, 4851616, 3816376] },
  1: { name: 'Mounjaro', values: [null, null, null, 39468, 1521598, 4694896] },
  4: { name: 'Victoza', values: [1085898, 951951, 750962, 569902, 425747, 71722] },
  3: { name: 'Rybelsus', values: [null, 22397, 218708, 457989, 755052, 899704] },
};

/** National claims by year for the share stack (copied from meta.json byYear.nationalClaims). */
export const NATIONAL_CLAIMS: Record<number, number[]> = {
  0: [523451, 1203976, 2015882, 3410067, 6925667, 10413554],
  2: [2138205, 2822715, 3703271, 4609369, 5313751, 4303409],
  1: [0, 0, 0, 121050, 1820883, 5103556],
  4: [1578130, 1441017, 1234578, 1032125, 867399, 289496],
  3: [400, 68082, 367757, 686142, 1074653, 1251182],
};
export const PRODUCT_NAMES: Record<number, string> = {
  0: 'Ozempic',
  1: 'Mounjaro',
  2: 'Trulicity',
  3: 'Rybelsus',
  4: 'Victoza',
  6: 'Bydureon',
  8: 'Soliqua',
  9: 'Xultophy',
};

export const CLASS_NATIONAL = [4948180, 6246865, 7938736, 10404638, 16547277, 22156331];

const STATES: DataMeta['states'] = [
  { code: 'AZ', name: 'Arizona', region: 'West', hcps: 5101 },
  { code: 'CA', name: 'California', region: 'West', hcps: 21490 },
  { code: 'FL', name: 'Florida', region: 'South', hcps: 17922 },
  { code: 'GA', name: 'Georgia', region: 'South', hcps: 8061 },
  { code: 'IL', name: 'Illinois', region: 'Midwest', hcps: 10307 },
  { code: 'MA', name: 'Massachusetts', region: 'Northeast', hcps: 6644 },
  { code: 'MI', name: 'Michigan', region: 'Midwest', hcps: 9110 },
  { code: 'NC', name: 'North Carolina', region: 'South', hcps: 8803 },
  { code: 'NY', name: 'New York', region: 'Northeast', hcps: 17266 },
  { code: 'OH', name: 'Ohio', region: 'Midwest', hcps: 9970 },
  { code: 'PA', name: 'Pennsylvania', region: 'Northeast', hcps: 11236 },
  { code: 'PR', name: 'Puerto Rico', region: 'Other', hcps: 1371 },
  { code: 'TX', name: 'Texas', region: 'South', hcps: 17140 },
  { code: 'WA', name: 'Washington', region: 'West', hcps: 4820 },
];

const PLACES: Place[] = [
  { state: 'NY', city: 'New York', hcps: 2512 },
  { state: 'IL', city: 'Chicago', hcps: 1882 },
  { state: 'TX', city: 'Houston', hcps: 1818 },
  { state: 'NY', city: 'Brooklyn', hcps: 1615 },
  { state: 'PA', city: 'Philadelphia', hcps: 1534 },
  { state: 'CA', city: 'Los Angeles', hcps: 1487 },
  { state: 'NY', city: 'Bronx', hcps: 1378 },
  { state: 'MA', city: 'Boston', hcps: 1364 },
  { state: 'TX', city: 'San Antonio', hcps: 1343 },
  { state: 'FL', city: 'Miami', hcps: 1084 },
  { state: 'TX', city: 'Dallas', hcps: 1077 },
  { state: 'AZ', city: 'Phoenix', hcps: 1047 },
  { state: 'OH', city: 'Columbus', hcps: 1012 },
  { state: 'OH', city: 'Cleveland', hcps: 958 },
  { state: 'OH', city: 'Cincinnati', hcps: 902 },
  { state: 'MI', city: 'Detroit', hcps: 811 },
  { state: 'GA', city: 'Atlanta', hcps: 1010 },
  { state: 'NC', city: 'Charlotte', hcps: 790 },
  { state: 'WA', city: 'Seattle', hcps: 744 },
  { state: 'MI', city: 'Ann Arbor', hcps: 402 },
  { state: 'OH', city: 'Columbiana', hcps: 21 },
];

export const FIXTURE_META = {
  version: 'fixture0000',
  builtAt: '2026-12-18T03:54:33Z',
  salt: 'target-drift-v1',
  years: YEARS,
  latestYear: 2024,
  rows: 1439897,
  hcps: 253669,
  files: {
    'fact.parquet': { bytes: 5193630, sha256: '' },
    'hcp.parquet': { bytes: 2110961, sha256: '' },
    'geo.parquet': { bytes: 15521, sha256: '' },
  },
  yearsDetail: [],
  products: Object.entries(PRODUCT_CLAIMS).map(([id, p]) => ({
    id: Number(id),
    name: p.name,
    molecule: '',
    maker: '',
    form: 'injectable',
    brands: [p.name],
    byYear: Object.fromEntries(YEARS.map((y, i) => [String(y), { claims: p.values[i] ?? 0, nationalClaims: NATIONAL_CLAIMS[Number(id)]?.[i] ?? 0 }])),
  })),
  states: STATES,
  specialtyGroups: [],
  sources: {},
} satisfies DataMeta;

export const FIXTURE_TERRITORIES = buildTerritoryIndex(FIXTURE_META, PLACES);

// ---------- Call plan rows for the table ----------

export interface FixtureRow {
  id: number;
  rank: number;
  score: number;
  tier: Tier;
  pid: string;
  specialty: string;
  city: string;
  state: string;
  segment: Segment;
  why: string;
  b1: number;
  b0: number;
  s1: number;
  ds: number;
  c1: number;
  spark: number[];
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SPECIALTIES = ['Family Practice', 'Internal Medicine', 'Nurse Practitioner', 'Endocrinology', 'Physician Assistant', 'Cardiology'];
const SEGMENTS: { s: Segment; why: string }[] = [
  { s: 'switch_out', why: 'Switching to Mounjaro' },
  { s: 'new_writer', why: 'New Trulicity writer' },
  { s: 'untapped', why: 'Large GLP-1 writer, no Trulicity' },
  { s: 'shrinker', why: 'Losing share' },
  { s: 'grower', why: 'Gaining share' },
  { s: 'switch_in', why: 'Winning from Ozempic' },
  { s: 'steady', why: 'Steady' },
  { s: 'lapsed', why: 'Trulicity below the reporting floor' },
];

export function makeRows(n: number, seed = 7): FixtureRow[] {
  const rnd = mulberry32(seed);
  const rows: FixtureRow[] = [];
  let score = 9.9;
  for (let i = 0; i < n; i++) {
    score = Math.max(0, score - rnd() * (20 / n) * 4.2);
    const seg = SEGMENTS[Math.floor(rnd() * SEGMENTS.length)]!;
    const place = PLACES[Math.floor(rnd() * PLACES.length)]!;
    const b0 = seg.s === 'new_writer' || seg.s === 'untapped' ? 0 : Math.round(20 + rnd() * 600);
    const b1 = seg.s === 'lapsed' || seg.s === 'untapped' ? 0 : Math.round(Math.max(11, b0 * (0.4 + rnd() * 1.2)));
    const c1 = Math.max(b1, Math.round(60 + rnd() * 1600));
    const s1 = c1 > 0 ? b1 / c1 : 0;
    const ds = (rnd() - 0.55) * 0.3;
    const sc = Math.round(score * 10) / 10;
    let pid = '';
    for (let k = 0; k < 6; k++) pid += CROCKFORD[Math.floor(rnd() * 32)];
    rows.push({
      id: i,
      rank: i + 1,
      score: sc,
      tier: sc >= 7.5 ? 'A' : sc >= 5.5 ? 'B' : sc >= 3.5 ? 'C' : 'D',
      pid,
      specialty: SPECIALTIES[Math.floor(rnd() * SPECIALTIES.length)]!,
      city: place.city,
      state: place.state,
      segment: seg.s,
      why: seg.why,
      b1,
      b0,
      s1,
      ds,
      c1,
      spark: YEARS.map((_, y) => Math.max(0, Math.round(b0 * (0.5 + y * 0.12) + (rnd() - 0.5) * 60))),
    });
  }
  return rows;
}

// ---------- Charts ----------

export const DRIFT_POINTS: DriftCurvePoint[] = [
  { baseYear: 2024, listSize: 41210, retention: 1, capture: 0.5 },
  { baseYear: 2023, listSize: 39880, retention: 0.71, capture: 0.44 },
  { baseYear: 2022, listSize: 33650, retention: 0.56, capture: 0.38 },
  { baseYear: 2021, listSize: 27410, retention: 0.46, capture: 0.33 },
  { baseYear: 2020, listSize: 21980, retention: 0.39, capture: 0.29 },
  { baseYear: 2019, listSize: 17040, retention: 0.33, capture: 0.25 },
];

export const TIER_MATRIX = [
  [3120, 410, 12, 0],
  [655, 8120, 1290, 30],
  [20, 1544, 14210, 2210],
  [0, 45, 3010, 61230],
];

export const BREAKDOWN = {
  score: 6.9,
  tier: 'B' as Tier,
  groups: [
    {
      group: 'Current value',
      weight: 60,
      factors: [
        { key: 'brandVolume', label: 'Trulicity volume', weight: 25, value: 82, contribution: 2.05, raw: '412 claims, 82nd percentile', how: 'Trulicity claims as a percentile among Trulicity writers.' },
        { key: 'brandTrend', label: 'Trulicity share trend', weight: 20, value: 31, contribution: 0.62, raw: 'Share down 6 pts', how: 'Change in Trulicity share since last year, as a percentile.' },
        { key: 'brandShare', label: 'Trulicity share of GLP-1', weight: 15, value: 41, contribution: 0.62, raw: '41% of GLP-1 claims', how: "Trulicity share of the HCP's own GLP-1 claims." },
      ],
    },
    {
      group: 'Potential',
      weight: 40,
      factors: [
        { key: 'classVolume', label: 'GLP-1 volume', weight: 20, value: 94, contribution: 1.88, raw: '1,004 GLP-1 claims', how: 'GLP-1 claims as a percentile among current writers.' },
        { key: 'switchOpportunity', label: 'Competitor volume', weight: 12, value: 96, contribution: 1.15, raw: '592 claims of other GLP-1s', how: 'GLP-1 claims that are not Trulicity, as a percentile.' },
        { key: 'classGrowth', label: 'GLP-1 growth', weight: 8, value: 77, contribution: 0.62, raw: 'GLP-1 claims up 18%', how: 'GLP-1 claim growth since last year, as a percentile.' },
      ],
    },
  ],
};

// ---------- A fake app context for the drawers ----------

const LOG: QueryStat[] = [
  { label: 'load fact', sql: "CREATE OR REPLACE TABLE fact AS SELECT * FROM 'fact.parquet'", ms: 412.4, rows: 0, at: Date.now() - 60000 },
  { label: 'load hcp', sql: "CREATE OR REPLACE TABLE hcp AS SELECT * FROM 'hcp.parquet'", ms: 188.1, rows: 0, at: Date.now() - 59000 },
  { label: 'territory index', sql: 'SELECT state, city, count(*)::INTEGER AS hcps\nFROM hcp\nGROUP BY state, city\nORDER BY hcps DESC, state, city', ms: 31.7, rows: 12932, at: Date.now() - 58000 },
  { label: 'features b2 y2024', sql: 'CREATE TEMP TABLE feat_b2_y2024 AS\nWITH cur AS (...)\nSELECT ...', ms: 903.2, rows: 0, at: Date.now() - 30000 },
  { label: 'call plan page', sql: 'SELECT * FROM feat_b2_y2024\nORDER BY priority DESC\nLIMIT 100', ms: 46.9, rows: 100, at: Date.now() - 20000 },
];

const fakeDb: Db = {
  log: LOG,
  query: async () => [],
  exec: async () => undefined,
  registerFile: async () => undefined,
  close: async () => undefined,
};

const TIMINGS: BootTimings = {
  engineMs: 1840,
  metaMs: 22,
  dataMs: 610,
  verifyMs: 18,
  registerMs: 6,
  buildMs: 740,
  analyticsMs: 0,
  totalMs: 2650,
  sincePageLoadMs: 2900,
  engineBytes: 33728679,
  dataBytes: 7320112,
  verified: true,
};

export const FIXTURE_APP: AppData = {
  db: fakeDb,
  meta: FIXTURE_META,
  engine: null,
  engineReason: 'Gallery fixture: no engine.',
  timings: TIMINGS,
  places: PLACES,
  placesMs: 31,
  territories: FIXTURE_TERRITORIES,
};
