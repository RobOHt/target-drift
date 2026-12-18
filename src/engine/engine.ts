/**
 * createEngine(db, meta): the Engine of types.ts on any Db (DuckDB-WASM in the browser, node in tests).
 *
 * The features of each (brand, year) are built once and cached (SPEC 4); everything that depends on
 * weights, filters or pages is a light query over them. All SQL comes from sql.ts and all sentences
 * from reasons.ts and narrate.ts; this file runs queries and assembles results.
 */
import type { Db, Row } from './db';
import { fmtInt } from './format';
import { FACTOR_KEYS, SEGMENTS, TIERS, boostFor, factorLabel, tierOf } from './model';
import {
  driftHeadline,
  factorHow,
  factorRaw,
  lostStoryText,
  missingStoryText,
  moverText,
  type RankStanding,
  rankNote,
  scopeLabel,
} from './narrate';
import { cleanNpi, isValidNpi, npiHash } from './npi';
import { type ReasonContext, reasonContext, reasonFor } from './reasons';
import { toFeatures, toScored } from './rows';
import * as q from './sql';
import type {
  BacktestRow,
  CallPlanQuery,
  CallPlanResult,
  CallPlanRow,
  DataMeta,
  DriftCurvePoint,
  DriftQuery,
  DriftReport,
  DriftStory,
  Engine,
  FactorKey,
  HcpDetail,
  HcpFeatures,
  ScenarioMover,
  ScenarioQuery,
  ScenarioResult,
  Scope,
  ScoreBreakdown,
  Segment,
  Tier,
  Weights,
} from './types';
import { DEFAULT_WEIGHTS, FACTOR_GROUPS } from './types';

export interface EngineOptions {
  /** Fetches another shipped file by name (npi_hash.parquet): fetch in the browser, a disk read in node. */
  loadFile?: (name: string) => Promise<Uint8Array>;
  /** Feature sets kept at once; the least recently used is dropped (default 8). */
  maxFeatureTables?: number;
  /** Ranked call plans kept at once (default 4). */
  maxPlans?: number;
}

/** The features of one (brand, year): table names and national cut points from the stats table. */
export interface FeatureInfo {
  brand: number;
  year: number;
  /** the SPEC 4 view, feat_b{B}_y{Y} */
  view: string;
  /** the numeric table behind it, feat_b{B}_y{Y}_core */
  core: string;
  writers: number;
  brandWriters: number;
  brandClaims: number;
  c1Median: number;
  c1Q75: number;
  buildMs: number;
}

export const DEFAULT_PAGE_SIZE = 100;
export const MAX_PAGE_SIZE = 50000;
export const NPI_HASH_FILE = 'npi_hash.parquet';

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));
const ratio = (a: number, b: number): number => (b > 0 ? a / b : 0);

export function createEngine(db: Db, meta: DataMeta, options: EngineOptions = {}): Engine {
  return new SqlEngine(db, meta, options);
}

/** A small least recently used cache of promises; `drop` runs for entries pushed out. */
class LruPromises<T> {
  private readonly map = new Map<string, Promise<T>>();
  constructor(
    private readonly max: number,
    private readonly drop: (value: T) => Promise<void>,
  ) {}

  get(key: string, make: () => Promise<T>): Promise<T> {
    const hit = this.map.get(key);
    if (hit) {
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    const made = make();
    this.map.set(key, made);
    made.catch(() => {
      if (this.map.get(key) === made) this.map.delete(key);
    });
    for (const [k, v] of this.map) {
      if (this.map.size <= this.max) break;
      this.map.delete(k);
      v.then(this.drop).catch(() => undefined);
    }
    return made;
  }
}

class SqlEngine implements Engine {
  private readonly features: LruPromises<FeatureInfo>;
  private readonly plans: LruPromises<string>;
  private readonly productNames: Map<number, string>;
  private readonly stateCodes: Set<string>;
  private npiTable: Promise<void> | null = null;
  private seq = 0;

  constructor(
    readonly db: Db,
    readonly meta: DataMeta,
    private readonly options: EngineOptions,
  ) {
    this.features = new LruPromises(Math.max(2, options.maxFeatureTables ?? 8), async (f) => {
      await this.db.exec(`DROP VIEW IF EXISTS ${f.view}`, 'drop features');
      await this.db.exec(`DROP TABLE IF EXISTS ${f.core}`, 'drop features');
      await this.db.exec(`DROP TABLE IF EXISTS ${q.featStatsTable(f.brand, f.year)}`, 'drop features');
    });
    this.plans = new LruPromises(Math.max(1, options.maxPlans ?? 4), (table) => this.db.exec(`DROP TABLE IF EXISTS ${table}`, 'drop plan'));
    this.productNames = new Map(meta.products.map((p) => [p.id, p.name]));
    this.stateCodes = new Set(meta.states.map((s) => s.code));
  }

  // ---------- Features ----------

  async ensureFeatures(brand: number, year: number): Promise<void> {
    await this.feature(brand, year);
  }

  /** The features of (brand, year), built on first use. */
  private feature(brand: number, year: number): Promise<FeatureInfo> {
    this.checkBrandYear(brand, year);
    return this.features.get(`${brand}:${year}`, () => this.build(brand, year));
  }

  private async build(brand: number, year: number): Promise<FeatureInfo> {
    const t0 = performance.now();
    const label = `${this.productName(brand)} ${year}`;
    for (const step of q.featureBuildSql(brand, year)) await this.db.exec(step.sql, `${step.label} ${label}`);
    const [s] = await this.db.query(`SELECT * FROM ${q.featStatsTable(brand, year)}`, `feature stats ${label}`);
    return {
      brand,
      year,
      view: q.featTable(brand, year),
      core: q.featCoreTable(brand, year),
      writers: num(s?.writers),
      brandWriters: num(s?.brand_writers),
      brandClaims: num(s?.brand_claims),
      c1Median: num(s?.c1_median),
      c1Q75: num(s?.c1_q75),
      buildMs: performance.now() - t0,
    };
  }

  private checkBrandYear(brand: number, year: number): void {
    if (!this.productNames.has(brand)) throw new Error(`unknown brand ${brand}`);
    if (!this.meta.years.includes(year) || !this.meta.years.includes(year - 1)) {
      throw new Error(`year ${year} needs data for ${year} and ${year - 1} (years ${this.meta.years.join(', ')})`);
    }
  }

  private productName(id: number): string {
    return this.productNames.get(id) ?? `product ${id}`;
  }

  private territory(scope: Scope): q.ScopeFilter {
    return { region: scope.region, state: scope.state, city: scope.city, specialtyGroup: scope.specialtyGroup };
  }

  // ---------- Call plan ----------

  async callPlan(query: CallPlanQuery): Promise<CallPlanResult> {
    const t0 = performance.now();
    const { scope } = query;
    const f = await this.feature(scope.brand, scope.year);
    const offset = query.offset ?? 0;
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const sort = query.sort ?? 'rank';
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error(`offset must be a non-negative integer, got ${offset}`);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) throw new Error(`limit must be 1..${MAX_PAGE_SIZE}, got ${limit}`);
    q.weightTotal(query.weights);

    const filter: q.ScopeFilter = { ...this.territory(scope), hcpIds: query.hcpIds };
    const plan: q.PlanOptions = { core: f.core, view: f.view, weights: query.weights, c1Median: f.c1Median, scope: filter };
    // non_writer is never listed, so asking for it alone gives an empty page
    const segments = query.segments?.filter((s) => s !== 'non_writer');
    // The default view (rank order, every segment) is a top-N with exact ranks; anything else pages
    // through the ranked plan, built once per (brand, year, weights, scope) and cached.
    const rows =
      sort === 'rank' && !segments
        ? await this.db.query(q.callPlanTopSql(plan, offset, limit), 'call plan page')
        : await this.db.query(q.planPageSql(await this.rankedPlan(plan), f.view, segments, sort, offset, limit), 'call plan page');
    const counts = await this.db.query<{ segment: Segment; n: number }>(q.segmentCountsSql(f.core, filter), 'call plan segments');

    const segmentCounts = Object.fromEntries(SEGMENTS.map((s) => [s, 0])) as Record<Segment, number>;
    for (const c of counts) segmentCounts[c.segment] = num(c.n);
    const listed = (segments ?? SEGMENTS).filter((s) => s !== 'non_writer');
    const total = listed.reduce((sum, s) => sum + segmentCounts[s], 0);

    const sparks = await this.sparks(scope.brand, rows.map((r) => num(r.hcp_id)));
    const ctx = reasonContext(this.meta, scope.brand, scope.year);
    return {
      rows: rows.map((r) => this.planRow(r, ctx, sparks)),
      total,
      segmentCounts,
      ms: performance.now() - t0,
    };
  }

  /** The temp table with the whole ranked plan of (brand, year, weights, scope). */
  private rankedPlan(plan: q.PlanOptions): Promise<string> {
    const s = plan.scope;
    const key = JSON.stringify([plan.core, FACTOR_KEYS.map((k) => plan.weights[k]), s.region, s.state, s.city, s.specialtyGroup, s.hcpIds]);
    return this.plans.get(key, async () => {
      const table = q.planTable(++this.seq);
      await this.db.exec(q.planTableSql(plan, table), 'rank plan');
      return table;
    });
  }

  private planRow(r: Row, ctx: ReasonContext, sparks: Map<number, number[]>): CallPlanRow {
    const features = toFeatures(r);
    return {
      ...features,
      ...toScored(r),
      rank: num(r.plan_rank),
      reason: reasonFor(features, ctx),
      spark: sparks.get(features.hcpId) ?? this.meta.years.map(() => 0),
    };
  }

  /** B claims by year (all data years, 0 where not visible) for the given HCPs. */
  private async sparks(brand: number, hcpIds: number[]): Promise<Map<number, number[]>> {
    const out = new Map<number, number[]>();
    if (!hcpIds.length) return out;
    const years = this.meta.years;
    for (const id of hcpIds) out.set(id, years.map(() => 0));
    const rows = await this.db.query(q.brandHistorySql(brand, hcpIds), 'sparklines');
    for (const r of rows) {
      const i = years.indexOf(num(r.year));
      const series = out.get(num(r.hcp_id));
      if (series && i >= 0) series[i] = num(r.claims);
    }
    return out;
  }

  // ---------- HCP detail ----------

  async hcpDetail(scope: Scope, hcpId: number, weights: Weights): Promise<HcpDetail> {
    const f = await this.feature(scope.brand, scope.year);
    q.weightTotal(weights);
    const plan: q.PlanOptions = { core: f.core, view: f.view, weights, c1Median: f.c1Median, scope: this.territory(scope) };
    const ctx = reasonContext(this.meta, scope.brand, scope.year);

    const [row] = await this.db.query(q.featureRowSql(f.view, weights, hcpId), 'hcp features');
    const [standingRow] = await this.db.query(q.planStandingSql(plan, hcpId), 'hcp plan standing');
    const features = row ? toFeatures(row) : await this.emptyFeatures(hcpId);
    const score = row ? num(row.score) : 0;
    const scored = { score, tier: tierOf(score), priority: score + boostFor(features.segment, features.c1, f.c1Median) };
    const standing: RankStanding = standingRow
      ? {
          kind: 'ranked',
          rank: num(standingRow.plan_rank),
          scoreRank: num(standingRow.score_rank),
          boost: boostFor(features.segment, features.c1, f.c1Median),
        }
      : features.c1 === 0
        ? { kind: 'no_claims' }
        : features.segment === 'non_writer'
          ? { kind: 'non_writer' }
          : { kind: 'outside_scope' };
    if (standingRow) Object.assign(scored, toScored(standingRow));

    const { history, classByYear, spark } = await this.history(hcpId, scope.brand, scope.year);
    const detailRow: CallPlanRow = {
      ...features,
      ...scored,
      rank: standing.kind === 'ranked' ? standing.rank : 0,
      reason: reasonFor(features, ctx),
      spark,
    };
    const note = rankNote(standing, {
      score: scored.score,
      segment: features.segment,
      brandName: ctx.brandName,
      year: scope.year,
      scopeText: scopeLabel(scope, this.meta),
      city: features.city,
      state: features.state,
    });
    return { row: detailRow, breakdown: this.breakdown(detailRow, weights, f, note), history, classByYear };
  }

  /** An HCP with no GLP-1 claims in Y or P: attributes only, zero numbers. */
  private async emptyFeatures(hcpId: number): Promise<HcpFeatures> {
    const [h] = await this.db.query(q.hcpRowSql(hcpId), 'hcp attributes');
    if (!h) throw new Error(`unknown hcp_id ${hcpId}`);
    return toFeatures({ ...h, segment: 'non_writer' });
  }

  private breakdown(row: CallPlanRow, weights: Weights, f: FeatureInfo, note: string): ScoreBreakdown {
    const total = q.weightTotal(weights);
    const brandName = this.productName(f.brand);
    const how = { brandName, year: f.year, writers: f.writers, brandWriters: f.brandWriters };
    const factor = (key: FactorKey) => ({
      key,
      label: factorLabel(key, brandName),
      weight: weights[key],
      value: row.factors[key],
      contribution: (weights[key] * row.factors[key]) / total / 10,
      raw: factorRaw(key, row, brandName),
      how: factorHow(key, how),
    });
    const source = this.meta.sources.prescriber;
    return {
      score: row.score,
      tier: row.tier,
      groups: FACTOR_GROUPS.map((g) => ({
        group: g.group,
        weight: g.factors.reduce((s, k) => s + weights[k], 0),
        factors: g.factors.map(factor),
      })),
      rankNote: note,
      peerGroup: `Current GLP-1 writers nationally in ${f.year} (${fmtInt(f.writers)} HCPs)`,
      sources: [`${source?.title ?? 'Medicare Part D Prescribers by Provider and Drug'}, ${f.year - 1} and ${f.year}, ${source?.publisher ?? 'CMS'}`],
    };
  }

  /** Claims by year for B and up to 3 competitors (most claims in Y first), class totals, and B's sparkline. */
  private async history(hcpId: number, brand: number, year: number) {
    const rows = await this.db.query(q.hcpHistorySql(hcpId), 'hcp history');
    const years = this.meta.years;
    const byProduct = new Map<number, Map<number, number>>();
    for (const r of rows) {
      const p = num(r.product_id);
      if (!byProduct.has(p)) byProduct.set(p, new Map());
      byProduct.get(p)!.set(num(r.year), num(r.claims));
    }
    const claims = (p: number, y: number) => byProduct.get(p)?.get(y) ?? 0;
    const totalOf = (p: number) => years.reduce((s, y) => s + claims(p, y), 0);
    const competitors = [...byProduct.keys()]
      .filter((p) => p !== brand)
      .sort((a, b) => claims(b, year) - claims(a, year) || totalOf(b) - totalOf(a) || a - b)
      .slice(0, 3);
    const series = (p: number) => ({ productId: p, byYear: years.map((y) => ({ year: y, claims: claims(p, y) })) });
    return {
      history: [brand, ...competitors].map(series),
      classByYear: years.map((y) => ({ year: y, claims: [...byProduct.keys()].reduce((s, p) => s + claims(p, y), 0) })),
      spark: years.map((y) => claims(brand, y)),
    };
  }

  async findByPid(pid: string): Promise<number | null> {
    // Crockford base32: case-insensitive, O reads as 0 and I or L as 1; spaces and dashes are ignored
    const norm = pid
      .trim()
      .toUpperCase()
      .replace(/[\s-]/g, '')
      .replace(/O/g, '0')
      .replace(/[IL]/g, '1');
    if (!/^[0-9A-HJKMNP-TV-Z]{6}$/.test(norm)) return null;
    const [r] = await this.db.query(q.findByPidSql(norm), 'find pid');
    return r ? num(r.hcp_id) : null;
  }

  // ---------- Drift ----------

  async drift(query: DriftQuery): Promise<DriftReport> {
    const t0 = performance.now();
    const { brand, year } = query.scope;
    this.checkBrandYear(brand, year);
    const list = query.list;
    const minDecile = query.minDecile ?? (list.kind === 'deciles' ? list.minDecile : 6);
    checkDecile(minDecile);
    const baseYear = list.kind === 'deciles' ? list.baseYear : null;
    if (list.kind === 'deciles') {
      checkDecile(list.minDecile);
      if (!this.meta.years.includes(list.baseYear) || list.baseYear >= year) {
        throw new Error(`base year ${list.baseYear} must be a data year before ${year}`);
      }
    }
    const compareYear = baseYear ?? year - 1;
    const scope = this.territory(query.scope);
    const opts: q.DriftOptions = {
      brand,
      year,
      compareYear,
      list: list.kind === 'deciles' ? list : { kind: 'ids', hcpIds: list.hcpIds },
      minDecile,
      scope,
      sets: q.driftSetsTable(++this.seq),
    };
    const f = await this.feature(brand, year);
    await this.db.exec(q.driftSetsSql(opts), 'drift sets');
    try {
      const [s] = await this.db.query(q.driftSummarySql(opts), 'drift summary');
      const wentTo = await this.db.query(q.driftWentToSql(opts), 'drift went to');
      const lost = await this.db.query(q.driftStoriesSql(opts, 'lost'), 'drift stories lost');
      const missing = await this.db.query(q.driftStoriesSql(opts, 'missing'), 'drift stories missing');
      const [tierA] = await this.db.query(q.missingTierASql(f.core, query.weights ?? DEFAULT_WEIGHTS, scope, opts.sets), 'drift missing tier A');

      const bTotal = num(s?.b_total);
      const brandName = this.productName(brand);
      const storyCtx = { brandName, compareYear, year, listName: baseYear === null ? 'uploaded list' : `${baseYear} list` };
      const report: Omit<DriftReport, 'headline' | 'ms'> = {
        brand,
        baseYear,
        year,
        minDecile,
        listSize: num(s?.list_size),
        currentSize: num(s?.current_size),
        kept: num(s?.kept),
        fellOut: num(s?.fell_out),
        lapsed: num(s?.lapsed),
        listCapture: ratio(num(s?.list_claims), bTotal),
        currentCapture: ratio(num(s?.current_claims), bTotal),
        decliners: num(s?.decliners),
        lostClaims: num(s?.lost_claims),
        wentTo: wentTo.map((r) => ({ productId: num(r.product_id), change: num(r.change), hcps: num(r.hcps) })),
        missingCurrent: num(s?.missing_current),
        missingCurrentCapture: ratio(num(s?.missing_claims), bTotal),
        missingTierA: num(tierA?.n),
        storiesLost: lost.map((r) => this.story(r, (n) => lostStoryText(n, storyCtx))),
        storiesMissing: missing.map((r) => this.story(r, (n) => missingStoryText(n, storyCtx))),
      };
      const headline = driftHeadline(report, { brandName, scopeText: scopeLabel(query.scope, this.meta) });
      return { ...report, headline, ms: performance.now() - t0 };
    } finally {
      await this.db.exec(`DROP TABLE IF EXISTS ${opts.sets}`, 'drop drift sets');
    }
  }

  private story(r: Row, text: (n: { bBase: number; bNow: number; topGainerName: string | null; topGainerChange: number }) => string): DriftStory {
    const topGainer = r.top_gainer === null || r.top_gainer === undefined ? null : num(r.top_gainer);
    const n = {
      bBase: num(r.b_base),
      bNow: num(r.b_now),
      topGainerName: topGainer === null ? null : this.productName(topGainer),
      topGainerChange: num(r.top_gainer_change),
    };
    return {
      hcpId: num(r.hcp_id),
      pid: String(r.pid),
      specialty: String(r.specialty),
      city: String(r.city),
      state: String(r.state),
      bBase: n.bBase,
      bNow: n.bNow,
      topGainer,
      topGainerChange: n.topGainerChange,
      text: text(n),
    };
  }

  async driftCurve(scope: Scope, minDecile: number): Promise<DriftCurvePoint[]> {
    this.checkBrandYear(scope.brand, scope.year);
    checkDecile(minDecile);
    const firstYear = Math.min(...this.meta.years);
    const rows = await this.db.query(
      q.driftCurveSql(scope.brand, scope.year, firstYear, minDecile, this.territory(scope)),
      'drift curve',
    );
    return rows
      .filter((r) => num(r.list_size) > 0)
      .map((r) => ({
        baseYear: num(r.base_year),
        listSize: num(r.list_size),
        retention: ratio(num(r.kept), num(r.list_size)),
        capture: ratio(num(r.list_claims), num(r.total_claims)),
      }));
  }

  // ---------- Scenario ----------

  async scenario(query: ScenarioQuery): Promise<ScenarioResult> {
    const t0 = performance.now();
    const { scope, from, to } = query;
    const f = await this.feature(scope.brand, scope.year);
    const fromTotal = q.weightTotal(from);
    const toTotal = q.weightTotal(to);
    const filter = this.territory(scope);

    const cells = await this.db.query(q.scenarioMatrixSql(f.core, filter, from, to), 'scenario matrix');
    const matrix = TIERS.map(() => TIERS.map(() => 0));
    let up = 0;
    let down = 0;
    let same = 0;
    for (const c of cells) {
      const i = TIERS.indexOf(c.tier_from as Tier);
      const j = TIERS.indexOf(c.tier_to as Tier);
      const n = num(c.n);
      matrix[i]![j]! += n;
      if (j < i) up += n;
      else if (j > i) down += n;
      else same += n;
    }

    const brandName = this.productName(scope.brand);
    const mover = (r: Row): ScenarioMover => {
      const row = toFeatures(r);
      const driver = scenarioDriver(row, from, fromTotal, to, toTotal);
      const scoreFrom = num(r.score_from);
      const scoreTo = num(r.score_to);
      return {
        hcpId: row.hcpId,
        pid: row.pid,
        specialty: row.specialty,
        city: row.city,
        state: row.state,
        scoreFrom,
        scoreTo,
        tierFrom: r.tier_from as Tier,
        tierTo: r.tier_to as Tier,
        driver,
        text: moverText({
          change: scoreTo - scoreFrom,
          driver,
          fromShare: from[driver] / fromTotal,
          toShare: to[driver] / toTotal,
          row,
          brandName,
          year: scope.year,
        }),
      };
    };
    const topUp = (await this.db.query(q.scenarioMoversSql(f.core, filter, from, to, 'up'), 'scenario movers up')).map(mover);
    const topDown = (await this.db.query(q.scenarioMoversSql(f.core, filter, from, to, 'down'), 'scenario movers down')).map(mover);
    return { total: up + down + same, up, down, same, matrix, topUp, topDown, ms: performance.now() - t0 };
  }

  // ---------- Backtest ----------

  /**
   * Growth and loss capture of the ranking built in `year` against `year + 1` (SPEC 3.8). `random` is the
   * expected capture of K HCPs drawn at random from the pool: K / N of what the pool holds. For growth
   * that is less than K / N of all growth, because new writers outside the pool also add claims.
   */
  async backtest(brand: number, year: number, weights: Weights): Promise<BacktestRow[]> {
    if (!this.meta.years.includes(year + 1)) return [];
    const f = await this.feature(brand, year);
    const [r] = await this.db.query(q.backtestSql(f.core, weights, f.c1Median, brand, year), `backtest ${this.productName(brand)} ${year}`);
    const n = num(r?.n);
    const k = num(r?.k);
    const growth = num(r?.growth);
    const loss = num(r?.loss);
    const row = (metric: BacktestRow['metric'], total: number, byScore: number, byPriority: number, byVolume: number, pool: number): BacktestRow => ({
      brand,
      year,
      k,
      n,
      metric,
      byScore: ratio(byScore, total),
      byPriority: ratio(byPriority, total),
      byStaticVolume: ratio(byVolume, total),
      random: ratio(k, n) * ratio(pool, total),
    });
    return [
      row('growth_capture', growth, num(r?.growth_by_score), num(r?.growth_by_priority), num(r?.growth_by_volume), num(r?.pool_growth)),
      row('loss_capture', loss, num(r?.loss_by_score), num(r?.loss_by_priority), num(r?.loss_by_volume), num(r?.pool_loss)),
    ];
  }

  // ---------- NPI matching ----------

  async matchNpis(npis: string[]): Promise<{ matched: number[]; unmatched: string[]; invalid: string[] }> {
    const invalid: string[] = [];
    const valid: string[] = [];
    const seen = new Set<string>();
    for (const raw of npis) {
      const npi = cleanNpi(raw);
      if (!npi) continue;
      if (!isValidNpi(npi)) invalid.push(npi);
      else if (!seen.has(npi)) {
        seen.add(npi);
        valid.push(npi);
      }
    }
    if (!valid.length) return { matched: [], unmatched: [], invalid };
    await this.loadNpiTable();
    const hashes = await Promise.all(valid.map((npi) => npiHash(npi, this.meta.salt)));
    const found = new Map<string, number>();
    for (let i = 0; i < hashes.length; i += 5000) {
      const rows = await this.db.query(q.matchHashesSql(hashes.slice(i, i + 5000)), 'match npi hashes');
      for (const r of rows) found.set(String(r.npi_hash), num(r.hcp_id));
    }
    const matched: number[] = [];
    const unmatched: string[] = [];
    valid.forEach((npi, i) => {
      const id = found.get(hashes[i]!);
      if (id === undefined) unmatched.push(npi);
      else matched.push(id);
    });
    return { matched, unmatched, invalid };
  }

  private loadNpiTable(): Promise<void> {
    this.npiTable ??= (async () => {
      const load = this.options.loadFile;
      if (!load) throw new Error('matchNpis needs createEngine(db, meta, { loadFile })');
      await this.db.registerFile(NPI_HASH_FILE, await load(NPI_HASH_FILE));
      await this.db.exec(q.npiHashTableSql(NPI_HASH_FILE), 'load npi hashes');
    })().catch((e: unknown) => {
      this.npiTable = null;
      throw e;
    });
    return this.npiTable;
  }

  // ---------- Geography, deciles, SQL ----------

  async geoTrend(brand: number, state: string | null) {
    if (!this.productNames.has(brand)) throw new Error(`unknown brand ${brand}`);
    if (state !== null && !this.stateCodes.has(state)) throw new Error(`unknown state ${state}`);
    const rows = await this.db.query(q.geoTrendSql(state), state ? `geo trend ${state}` : 'geo trend US');
    return this.meta.years.map((year) => {
      const byProduct: Record<number, number> = Object.fromEntries(this.meta.products.map((p) => [p.id, 0]));
      for (const r of rows) if (num(r.year) === year) byProduct[num(r.product_id)] = num(r.claims);
      const cls = Object.values(byProduct).reduce((s, v) => s + v, 0);
      return { year, brand: byProduct[brand] ?? 0, cls, byProduct };
    });
  }

  async stateShares(brand: number, year: number) {
    this.checkBrandYear(brand, year);
    const rows = await this.db.query(q.stateSharesSql(brand, year), 'state shares');
    return rows.map((r) => ({
      state: String(r.state),
      s1: num(r.s1),
      s0: num(r.s0),
      ds: num(r.ds),
      b1: num(r.b1),
      b0: num(r.b0),
      c1: num(r.c1),
      c0: num(r.c0),
    }));
  }

  async deciles(scope: Scope) {
    if (!this.productNames.has(scope.brand)) throw new Error(`unknown brand ${scope.brand}`);
    if (!this.meta.years.includes(scope.year)) throw new Error(`no data for ${scope.year}`);
    const rows = await this.db.query(q.decileTableSql(scope.brand, scope.year, this.territory(scope)), 'deciles');
    return rows.map((r) => ({
      decile: num(r.decile),
      hcps: num(r.hcps),
      claims: num(r.claims),
      share: num(r.share),
      minClaims: num(r.min_claims),
      maxClaims: num(r.max_claims),
    }));
  }

  async sql<T extends Record<string, unknown> = Record<string, unknown>>(query: string, label = 'sql'): Promise<T[]> {
    assertReadOnly(query);
    return this.db.query<T>(query, label);
  }
}

// ---------- helpers ----------

function checkDecile(d: number): void {
  if (!Number.isSafeInteger(d) || d < 1 || d > 10) throw new Error(`decile cut must be 1..10, got ${d}`);
}

/**
 * The factor that moved the score most between two weight sets: largest |F_i (wTo_i / sumTo - wFrom_i / sumFrom)|,
 * ties to the earlier factor in SPEC order (SPEC 3.7).
 */
export function scenarioDriver(row: HcpFeatures, from: Weights, fromTotal: number, to: Weights, toTotal: number): FactorKey {
  let best: FactorKey = FACTOR_KEYS[0]!;
  let bestSize = -1;
  for (const k of FACTOR_KEYS) {
    const size = Math.abs((row.factors[k] * (to[k] / toTotal - from[k] / fromTotal)) / 10);
    if (size > bestSize) {
      best = k;
      bestSize = size;
    }
  }
  return best;
}

const READ_ONLY_START = /^(SELECT|WITH|FROM|VALUES|TABLE|DESCRIBE|SHOW|SUMMARIZE|PIVOT|UNPIVOT|EXPLAIN\s+(ANALYZE\s+)?(SELECT|WITH|FROM))\b/i;

/** engine.sql() runs one read only statement: a query, DESCRIBE, SHOW, SUMMARIZE or EXPLAIN of a query. */
export function assertReadOnly(sql: string): void {
  const body = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;\s*$/, '');
  if (!READ_ONLY_START.test(body)) throw new Error('engine.sql runs read only queries (SELECT, WITH, DESCRIBE, SUMMARIZE, EXPLAIN)');
  if (/;\s*\S/.test(body.replace(/'(?:[^']|'')*'/g, "''"))) throw new Error('engine.sql runs one statement at a time');
}
