/**
 * Shared types: the contract between the engine (src/engine), Ask (src/advisor) and the UI (web/src).
 * Definitions are in docs/SPEC.md; section numbers below refer to it.
 */
import type { Db } from './db';

// ---------- Data (SPEC 2) ----------

export interface ProductYear {
  /** Claims in the prescriber file (cells of 11+ claims only). */
  claims: number;
  /** Unsuppressed national claims from the Geography and Drug file. */
  nationalClaims: number;
}

export interface Product {
  id: number;
  name: string;
  molecule: string;
  maker: string;
  form: string;
  brands: string[];
  byYear: Record<string, ProductYear>;
}

export interface StateInfo {
  code: string;
  name: string;
  region: string;
  hcps: number;
}

export interface DataMeta {
  version: string;
  builtAt: string;
  salt: string;
  years: number[];
  latestYear: number;
  rows: number;
  hcps: number;
  files: Record<string, { bytes: number; sha256: string }>;
  yearsDetail: { year: number; rows: number; claims: number; hcps: number; nationalClaims: number; coverage: number | null }[];
  products: Product[];
  states: StateInfo[];
  specialtyGroups: { name: string; hcps: number }[];
  sources: Record<string, { title: string; publisher: string; url: string; retrieved: string; [k: string]: unknown }>;
}

// ---------- Scope and weights ----------

/** Where the user is looking. Territory filters narrow the call plan; scores stay national (SPEC 3.2). */
export interface Scope {
  /** product_id of the brand B */
  brand: number;
  /** analysis year Y (2020..2024) */
  year: number;
  region?: string;
  state?: string;
  city?: string;
  specialtyGroup?: string;
}

export type FactorKey = 'brandVolume' | 'brandTrend' | 'brandShare' | 'classVolume' | 'switchOpportunity' | 'classGrowth';

/** Integer weights that sum to 100 (SPEC 3.2). */
export type Weights = Record<FactorKey, number>;

export const DEFAULT_WEIGHTS: Weights = {
  brandVolume: 25,
  brandTrend: 20,
  brandShare: 15,
  classVolume: 20,
  switchOpportunity: 12,
  classGrowth: 8,
};

export const FACTOR_GROUPS: { group: 'Current value' | 'Potential'; factors: FactorKey[] }[] = [
  { group: 'Current value', factors: ['brandVolume', 'brandTrend', 'brandShare'] },
  { group: 'Potential', factors: ['classVolume', 'switchOpportunity', 'classGrowth'] },
];

export type Segment =
  | 'lapsed'
  | 'new_writer'
  | 'switch_out'
  | 'switch_in'
  | 'grower'
  | 'shrinker'
  | 'steady'
  | 'untapped'
  | 'non_writer';

export type ReasonKind = 'risk' | 'new' | 'growth' | 'opportunity' | 'watch' | 'none';

export type Tier = 'A' | 'B' | 'C' | 'D';

// ---------- Per HCP features (SPEC 3) ----------

/** One HCP for (brand, year): raw numbers, factor values, segment. Score depends on weights. */
export interface HcpFeatures {
  hcpId: number;
  pid: string;
  specialty: string;
  specialtyGroup: string;
  city: string;
  state: string;
  region: string;
  b1: number;
  b0: number;
  c1: number;
  c0: number;
  s1: number;
  s0: number;
  ds: number;
  /** competitor with the largest gain Y vs P (null if none gained) */
  topGainer: number | null;
  topGainerK0: number;
  topGainerK1: number;
  /** competitor with the largest loss Y vs P (null if none lost) */
  topLoser: number | null;
  topLoserK0: number;
  topLoserK1: number;
  /** product with the most claims at this HCP in Y (any product, including B) */
  leadProduct: number | null;
  leadShare: number;
  segment: Segment;
  /** factor values 0..100 */
  factors: Record<FactorKey, number>;
  /** cume_dist of c1 among current writers, 0..1 (for "top x% nationally") */
  classVolumePct: number;
  /** for new writers: High, Moderate or Low among new B writers in the same state */
  newWriterLevel: 'High' | 'Moderate' | 'Low' | null;
}

export interface Reason {
  kind: ReasonKind;
  title: string;
  text: string;
  /** every number in text, with what it is, so answers and tests can trace them */
  facts: { label: string; value: number; unit: 'claims' | 'share' | 'pts' | 'pct' | 'year' | 'rank' }[];
}

export interface CallPlanRow extends HcpFeatures {
  score: number;
  tier: Tier;
  priority: number;
  rank: number;
  reason: Reason;
  /** B claims by year 2019..2024 for the sparkline (0 where not visible) */
  spark: number[];
}

export interface CallPlanQuery {
  scope: Scope;
  weights: Weights;
  segments?: Segment[];
  sort?: 'rank' | 'score' | 'brandClaims' | 'classClaims' | 'shareChange';
  offset?: number;
  limit?: number;
  /** restrict to these hcp ids (an uploaded list) */
  hcpIds?: number[];
}

export interface CallPlanResult {
  rows: CallPlanRow[];
  total: number;
  segmentCounts: Record<Segment, number>;
  ms: number;
}

// ---------- HCP detail and score breakdown ----------

export interface FactorBreakdown {
  key: FactorKey;
  label: string;
  weight: number;
  /** 0..100 */
  value: number;
  /** contribution to the 0..10 score */
  contribution: number;
  /** the raw quantity behind the factor, formatted, e.g. "412 claims" or "+6 pts" */
  raw: string;
  /** one line on how the factor is computed */
  how: string;
}

export interface ScoreBreakdown {
  score: number;
  tier: Tier;
  groups: { group: 'Current value' | 'Potential'; weight: number; factors: FactorBreakdown[] }[];
  /** e.g. "Ranked 3rd in Ohio with score 6.9: switch out risk adds 1.5." */
  rankNote: string;
  peerGroup: string;
  sources: string[];
}

export interface HcpDetail {
  row: CallPlanRow;
  breakdown: ScoreBreakdown;
  /** claims by year for B and the HCP's top competitors (up to 4 series) */
  history: { productId: number; byYear: { year: number; claims: number }[] }[];
  /** class claims by year */
  classByYear: { year: number; claims: number }[];
}

// ---------- Drift (SPEC 3.5, 3.6) ----------

export type ListSpec =
  | { kind: 'deciles'; baseYear: number; minDecile: number }
  | { kind: 'npis'; hcpIds: number[]; label?: string };

export interface DriftQuery {
  scope: Scope;
  list: ListSpec;
  /** decile cut for the "current" list; defaults to the list's own minDecile or 6 */
  minDecile?: number;
  weights?: Weights;
}

export interface DriftStory {
  hcpId: number;
  pid: string;
  specialty: string;
  city: string;
  state: string;
  bBase: number;
  bNow: number;
  topGainer: number | null;
  topGainerChange: number;
  text: string;
}

export interface DriftReport {
  brand: number;
  baseYear: number | null;
  year: number;
  minDecile: number;
  listSize: number;
  currentSize: number;
  kept: number;
  fellOut: number;
  lapsed: number;
  /** list members' share of B's Y volume, 0..1 */
  listCapture: number;
  /** the current list's share of B's Y volume, 0..1 */
  currentCapture: number;
  /** members whose B claims fell base -> Y */
  decliners: number;
  /** sum of B claims lost at decliners */
  lostClaims: number;
  /** competitor claim change at the decliners, base -> Y, sorted desc */
  wentTo: { productId: number; change: number; hcps: number }[];
  missingCurrent: number;
  missingCurrentCapture: number;
  missingTierA: number;
  storiesLost: DriftStory[];
  storiesMissing: DriftStory[];
  headline: string;
  ms: number;
}

export interface DriftCurvePoint {
  baseYear: number;
  listSize: number;
  retention: number;
  capture: number;
}

// ---------- Scenario (SPEC 3.7) ----------

export interface ScenarioQuery {
  scope: Scope;
  from: Weights;
  to: Weights;
}

export interface ScenarioMover {
  hcpId: number;
  pid: string;
  specialty: string;
  city: string;
  state: string;
  scoreFrom: number;
  scoreTo: number;
  tierFrom: Tier;
  tierTo: Tier;
  driver: FactorKey;
  text: string;
}

export interface ScenarioResult {
  total: number;
  up: number;
  down: number;
  same: number;
  /** matrix[from][to] counts, tiers in order A, B, C, D */
  matrix: number[][];
  topUp: ScenarioMover[];
  topDown: ScenarioMover[];
  ms: number;
}

export interface Approval {
  id: string;
  createdAt: string;
  brand: number;
  year: number;
  scope: Scope;
  from: Weights;
  to: Weights;
  summary: string;
  status: 'pending' | 'approved' | 'rejected';
  decidedAt?: string;
}

// ---------- Backtest (SPEC 3.8) ----------

export interface BacktestRow {
  brand: number;
  year: number;
  k: number;
  n: number;
  metric: 'growth_capture' | 'loss_capture';
  byScore: number;
  byPriority: number;
  byStaticVolume: number;
  random: number;
}

// ---------- Ask (SPEC 5) ----------

export type SkillName =
  | 'share_trend'
  | 'lost_to'
  | 'geo_slippage'
  | 'explain_score'
  | 'what_if'
  | 'new_writers'
  | 'missed'
  | 'concentration'
  | 'drift';

export type RefusalCategory =
  | 'new_rx'
  | 'payer'
  | 'future_year'
  | 'identity'
  | 'patient'
  | 'other_class'
  | 'price'
  | 'unknown';

export interface SkillCall {
  skill: SkillName;
  params: Record<string, string | number | boolean | null>;
  /** notes shown with the answer, e.g. "Public data is annual, so this uses 2024 against 2023." */
  notes: string[];
}

export interface AskContext {
  scope: Scope;
  weights: Weights;
}

export interface AnswerVisual {
  kind: 'line' | 'bar' | 'stacked' | 'table' | 'matrix' | 'factors';
  title: string;
  /** chart ready series; shapes are per kind and documented in src/advisor/visuals.ts */
  data: unknown;
  /** text alternative for screen readers */
  summary: string;
}

export interface NextStep {
  label: string;
  /** what the UI does when clicked */
  action:
    | { type: 'open_call_plan'; scope: Partial<Scope>; segments?: Segment[] }
    | { type: 'open_hcp'; hcpId: number }
    | { type: 'open_drift'; list: ListSpec }
    | { type: 'open_what_if'; to: Weights }
    | { type: 'send_for_approval'; from: Weights; to: Weights }
    | { type: 'none' };
}

export interface Answer {
  question: string;
  kind: 'answer' | 'refusal' | 'help';
  call: SkillCall | null;
  refusal?: { category: RefusalCategory; reason: string; alternative: string };
  /** "Comparing 2024 Trulicity claims by state" */
  progress: string;
  /** narrative with **bold** markers around key numbers */
  narrative: string;
  visual: AnswerVisual | null;
  sources: string;
  /** 8 hex chars, stable for the same skill call and data version */
  answerId: string;
  sql: string[];
  nextStep: NextStep | null;
  followUps: string[];
  /** every number in the narrative with where it came from (grounding eval) */
  numbers: { text: string; value: number; source: string }[];
  ms: number;
}

// ---------- The engine ----------

export interface Engine {
  readonly meta: DataMeta;
  readonly db: Db;
  /** Build (or reuse) the feature table for (brand, year). */
  ensureFeatures(brand: number, year: number): Promise<void>;
  callPlan(q: CallPlanQuery): Promise<CallPlanResult>;
  hcpDetail(scope: Scope, hcpId: number, weights: Weights): Promise<HcpDetail>;
  findByPid(pid: string): Promise<number | null>;
  drift(q: DriftQuery): Promise<DriftReport>;
  driftCurve(scope: Scope, minDecile: number): Promise<DriftCurvePoint[]>;
  scenario(q: ScenarioQuery): Promise<ScenarioResult>;
  backtest(brand: number, year: number, weights: Weights): Promise<BacktestRow[]>;
  /** Load npi_hash.parquet on first use and map NPIs to hcp ids. */
  matchNpis(npis: string[]): Promise<{ matched: number[]; unmatched: string[]; invalid: string[] }>;
  /** Geography totals: B and class claims by year for the US or a state (SPEC 2, geo.parquet). */
  geoTrend(brand: number, state: string | null): Promise<{ year: number; brand: number; cls: number; byProduct: Record<number, number> }[]>;
  /** State share change Y vs P from geo totals, all states. */
  stateShares(brand: number, year: number): Promise<{ state: string; s1: number; s0: number; ds: number; b1: number; b0: number; c1: number; c0: number }[]>;
  /** Decile table for (brand, year) within the scope filter. */
  deciles(scope: Scope): Promise<{ decile: number; hcps: number; claims: number; share: number; minClaims: number; maxClaims: number }[]>;
  /** Run read only SQL for the diagnostics panel and Ask's "Show SQL". */
  sql<T extends Record<string, unknown> = Record<string, unknown>>(query: string, label?: string): Promise<T[]>;
}
