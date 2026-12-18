/**
 * npm run eval: the Ask evaluation (SPEC 7), on the real engine and the shipped data in node.
 *
 * For every question in eval/questions.<set>.jsonl (expectations in the semantic vocabulary of expect.ts):
 *   routing accuracy        the right kind; for answers the right skill and every expected field
 *   refusals                precision and recall, overall and by category
 *   help                    asked instead of guessing, where it should
 *   paraphrase consistency  every group of paraphrases gets one answer id
 *   determinism             3 runs give identical answer ids and narratives
 *   grounding               every answer passes groundingCheck(answer, trace)
 *   latency                 p50 and p95 of ask() per question
 * the same routing metrics for the LLM router (eval/llm-router.ts), read from its cache, and for the hybrid
 * router (the rules when they are sure, the LLM's call otherwise).
 *
 * Every figure is scored against the current SPEC; the few expectations a later SPEC decision superseded
 * (expect.ts SUPERSEDED) are also scored as written. The first run, before the fix round, stays the reference:
 * docs/evals/results.first-run.json and routes.first-run.json are read, never written.
 *
 * Writes docs/evals/report.md, docs/evals/results.json and web/public/evals.json (the summary the app shows).
 *
 *   npm run eval                      deterministic router; LLM router from the cache only (no model calls)
 *   npm run eval -- --llm             also call the model for (question, run) pairs not in the cache
 *   npm run eval -- --no-llm          skip the LLM router
 *   options: --runs 3, --sets hand,blind,blind2, --limit N
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { posix } from 'node:path';
import { askWithTrace } from '../src/advisor/ask';
import { groundingCheck } from '../src/advisor/grounding';
import { route, THRESHOLD, type Route } from '../src/advisor/router';
import { openNodeEngine } from '../src/engine/node-data';
import type { Answer, AskContext, DataMeta } from '../src/engine/types';
import { check, currentExpect, describeExpect, describeRouted, expectKind, REFUSAL_CATEGORIES, routedFromAnswer, routedId, SUPERSEDED, toAskContext, type Check, type Routed } from './expect';
import { fmtMs, fmtPct, fmtRatio, loadSets, percentile, ratio, type EvalItem, type LoadedSets, type Ratio } from './lib';
import { BATCH_LOG, DEFAULT_MODEL, PROMPT_VERSIONS, promptForSet, routeBatch, userPrompt, type BatchSummary, type LlmCall } from './llm-router';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const RUNS = Number(arg('runs') ?? 3);
const LIMIT = arg('limit') ? Number(arg('limit')) : Infinity;
const ONLY = arg('sets')?.split(',');
const CALL_LLM = flag('llm');
const SKIP_LLM = flag('no-llm');

const FIRST_RUN_RESULTS = 'docs/evals/results.first-run.json';
const FIRST_RUN_ROUTES = 'docs/evals/routes.first-run.json';
/**
 * The router code as frozen after the fix round, before the second blind set was opened: sha256 over
 * src/engine/narrate.ts and the sorted src/advisor/**.ts files (routerHash below). The report says whether the
 * code it measured still has this hash.
 */
const FROZEN_ROUTER = { sha256: '0cfd5242a2d6b44f730963d21f7d2cc2e511ec0af832e8a78d3a9e7c3302c12b', at: '2026-12-18T15:41:47Z' };

const SET_LABELS: Record<string, string> = {
  hand: 'the eval author, from the catalog and SPEC 5, after reading the router',
  blind: 'another agent, who never saw the router',
  blind2: 'another agent, after the fix round, who never saw the router or its scores',
};

// ---------- per question results ----------

interface Pred {
  routed: Routed;
  /** scored against the current SPEC (expect.ts currentExpect) */
  check: Check;
  /** scored against the expectation as written in the file */
  written: Check;
  /** answer id (deterministic router) or the id of the call the reply maps to (LLM router) */
  id: string;
  ms: number;
}

interface DetItem {
  item: EvalItem;
  ctx: AskContext;
  preds: Pred[];
  answers: Answer[];
  /** same answer id and narrative in every run */
  deterministic: boolean;
  grounded: boolean;
  groundingProblems: string[];
  routeMs: number;
  cold: boolean[];
  /** the hybrid's switch: the rules decide this question (see rulesDecide) */
  rules: boolean;
  topScore: number;
  routeKind: string;
}

interface LlmItem {
  item: EvalItem;
  ctx: AskContext;
  /** runs with a usable result; calls that failed for outside reasons are left out */
  preds: Pred[];
  calls: LlmCall[];
  /** calls that failed for reasons outside the router (not cached, timeout, rate limit) */
  missing: number;
}

/**
 * The hybrid router answers with the rules when a rule fired (a refusal, or one of the help rules for off topic
 * questions, missing data and requests to act), when the question is empty, or when the top intent score
 * clears the threshold (slot help such as a missing pid included); otherwise it uses the LLM's call.
 */
function rulesDecide(r: Route): boolean {
  if (r.kind === 'refusal') return true;
  if (r.kind === 'help' && ['off_topic', 'no_data', 'action', 'empty'].includes(r.help.reason)) return true;
  return (r.trace.scores[0]?.score ?? 0) >= THRESHOLD;
}

// ---------- metrics, the same for every router ----------

interface CategoryScore {
  expected: number;
  predicted: number;
  correct: number;
  precision: Ratio;
  recall: Ratio;
}

interface RouterMetrics {
  questions: number;
  runs: number;
  /** true: accuracy, refusal and help counts are over every (question, run) pair; false: over questions (run 1) */
  pooled: boolean;
  /** passes over the scored pairs (see pooled) */
  routingAccuracy: Ratio;
  routingAccuracyRun1: Ratio;
  /** questions right in every run */
  allRunsCorrect: Ratio;
  answers: { skill: Ratio; full: Ratio };
  refusalCategoryAccuracy: Ratio;
  helpAccuracy: Ratio;
  refusal: { precision: Ratio; recall: Ratio; byCategory: Record<string, CategoryScore> };
  help: { precision: Ratio; recall: Ratio; falseHelp: Ratio };
  paraphrase: { groups: number; consistent: Ratio; consistentAllRuns: Ratio; broken: string[] };
  determinism: Ratio;
  latencyMs: { p50: number; p95: number; n: number };
}

type Scored = { item: EvalItem; preds: Pred[] };

/**
 * Routing metrics. `pooled` scores every run (the LLM and hybrid routers, whose runs can differ); otherwise run 1
 * stands for the question (the deterministic router, whose runs are checked to be identical by `determinism`).
 * Items must carry the expectation and checks of one mode (see inMode).
 */
function metrics<T extends Scored>(items: T[], runs: number, pooled: boolean, sameAcrossRuns: (x: T) => boolean, latencies: number[]): RouterMetrics {
  const pairs = items.flatMap((x) => (pooled ? x.preds : x.preds.slice(0, 1)).map((p) => ({ item: x.item, p })));
  const kindPairs = (k: string) => pairs.filter(({ item }) => expectKind(item.expect) === k);
  const answerPairs = kindPairs('answer');
  const byCategory: Record<string, CategoryScore> = {};
  for (const c of REFUSAL_CATEGORIES) {
    const expected = pairs.filter(({ item }) => 'refusal' in item.expect && item.expect.refusal === c).length;
    const predicted = pairs.filter(({ p }) => p.routed.kind === 'refusal' && p.routed.category === c).length;
    const correct = pairs.filter(({ item, p }) => 'refusal' in item.expect && item.expect.refusal === c && p.routed.kind === 'refusal' && p.routed.category === c).length;
    byCategory[c] = { expected, predicted, correct, precision: ratio(correct, predicted), recall: ratio(correct, expected) };
  }
  const refusedRight = pairs.filter(({ item, p }) => 'refusal' in item.expect && p.routed.kind === 'refusal').length;
  const helpRight = pairs.filter(({ item, p }) => 'help' in item.expect && p.routed.kind === 'help').length;
  // paraphrase groups: two or more questions in a group
  const groups = new Map<string, T[]>();
  for (const x of items) groups.set(x.item.group, [...(groups.get(x.item.group) ?? []), x]);
  const multi = [...groups.entries()].filter(([, xs]) => xs.length > 1);
  const broken: string[] = [];
  let allRuns = 0;
  for (const [g, xs] of multi) {
    const first = new Set(xs.map((x) => x.preds[0]?.id ?? 'missing'));
    if (first.size !== 1) broken.push(g);
    const every = new Set(xs.flatMap((x) => (x.preds.length ? x.preds.map((p) => p.id) : ['missing'])));
    if (every.size === 1) allRuns++;
  }
  return {
    questions: items.length,
    pooled,
    runs,
    routingAccuracy: ratio(pairs.filter(({ p }) => p.check.pass).length, pairs.length),
    routingAccuracyRun1: ratio(items.filter((x) => x.preds[0]?.check.pass).length, items.length),
    allRunsCorrect: ratio(items.filter((x) => x.preds.length > 0 && x.preds.every((p) => p.check.pass)).length, items.length),
    answers: { skill: ratio(answerPairs.filter(({ p }) => p.check.targetOk).length, answerPairs.length), full: ratio(answerPairs.filter(({ p }) => p.check.pass).length, answerPairs.length) },
    refusalCategoryAccuracy: ratio(kindPairs('refusal').filter(({ p }) => p.check.pass).length, kindPairs('refusal').length),
    helpAccuracy: ratio(kindPairs('help').filter(({ p }) => p.check.pass).length, kindPairs('help').length),
    refusal: {
      precision: ratio(refusedRight, pairs.filter(({ p }) => p.routed.kind === 'refusal').length),
      recall: ratio(refusedRight, kindPairs('refusal').length),
      byCategory,
    },
    help: {
      precision: ratio(helpRight, pairs.filter(({ p }) => p.routed.kind === 'help').length),
      recall: ratio(helpRight, kindPairs('help').length),
      falseHelp: ratio(pairs.filter(({ item, p }) => !('help' in item.expect) && p.routed.kind === 'help').length, pairs.filter(({ item }) => !('help' in item.expect)).length),
    },
    paraphrase: { groups: multi.length, consistent: ratio(multi.length - broken.length, multi.length), consistentAllRuns: ratio(allRuns, multi.length), broken },
    determinism: ratio(items.filter(sameAcrossRuns).length, items.length),
    latencyMs: { p50: percentile(latencies, 50), p95: percentile(latencies, 95), n: latencies.length },
  };
}

type Mode = 'current' | 'written';

/** Items with the expectation and checks of one mode: the current SPEC, or the files as written. */
function inMode<T extends Scored>(xs: T[], mode: Mode): T[] {
  if (mode === 'written') return xs.map((x) => ({ ...x, preds: x.preds.map((p) => ({ ...p, check: p.written })) }));
  return xs.map((x) => ({ ...x, item: { ...x.item, expect: currentExpect(x.item.key, x.item.expect) } }));
}

const sameId = (x: Scored) => x.preds.length > 0 && new Set(x.preds.map((p) => p.id)).size === 1;

function scoreBoth(item: EvalItem, routed: Routed, ctx: AskContext, meta: DataMeta, withNotes: boolean): { check: Check; written: Check } {
  return { check: check(currentExpect(item.key, item.expect), routed, ctx, meta, withNotes), written: check(item.expect, routed, ctx, meta, withNotes) };
}

// ---------- the router's code, by hash ----------

/** sha256 over src/engine/narrate.ts and every src/advisor .ts file in path order: the code this run measured. */
function routerHash(): string {
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(posix.join(d, e.name)) : e.name.endsWith('.ts') ? [posix.join(d, e.name)] : []));
  const files = ['src/engine/narrate.ts', ...walk('src/advisor').sort()];
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(f));
  return h.digest('hex');
}

// ---------- the deterministic router ----------

async function runDeterministic(items: EvalItem[], meta: DataMeta, engine: Parameters<typeof askWithTrace>[0], db: { log: { label: string }[] }): Promise<DetItem[]> {
  const out: DetItem[] = [];
  for (const item of items) {
    const ctx = toAskContext(item.context, meta);
    const r0 = performance.now();
    const r = route(item.question, ctx, meta);
    const routeMs = performance.now() - r0;
    const preds: Pred[] = [];
    const answers: Answer[] = [];
    const cold: boolean[] = [];
    const problems = new Set<string>();
    for (let run = 0; run < RUNS; run++) {
      const mark = db.log[db.log.length - 1];
      const t0 = performance.now();
      const { answer, trace } = await askWithTrace(engine, item.question, ctx);
      const ms = performance.now() - t0;
      const ran = mark ? db.log.slice(db.log.lastIndexOf(mark) + 1) : db.log.slice();
      cold.push(ran.some((e) => e.label.startsWith('feature stats ')));
      const routed = routedFromAnswer(answer);
      preds.push({ routed, ...scoreBoth(item, routed, ctx, meta, true), id: answer.answerId, ms });
      answers.push(answer);
      for (const p of groundingCheck(answer, trace.grounding).problems) problems.add(p);
    }
    const a0 = answers[0]!;
    const d: DetItem = {
      item,
      ctx,
      preds,
      answers,
      deterministic: answers.every((a) => a.answerId === a0.answerId && a.narrative === a0.narrative),
      grounded: problems.size === 0,
      groundingProblems: [...problems],
      routeMs,
      cold,
      rules: rulesDecide(r),
      topScore: r.trace.scores[0]?.score ?? 0,
      routeKind: r.kind === 'help' ? `help:${r.help.reason}` : r.kind,
    };
    out.push(d);
    const p0 = preds[0]!;
    process.stdout.write(`${item.key.padEnd(16)} ${p0.check.pass ? 'ok  ' : 'MISS'} ${d.deterministic ? '' : 'NONDETERMINISTIC '}${d.grounded ? '' : 'UNGROUNDED '}${describeRouted(p0.routed, meta)}\n`);
  }
  return out;
}

// ---------- the LLM router, from its cache (or calling it with --llm) ----------

function readBatches(): BatchSummary[] {
  if (!existsSync(BATCH_LOG)) return [];
  return readFileSync(BATCH_LOG, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as BatchSummary);
}

async function runLlm(items: EvalItem[], meta: DataMeta): Promise<{ llm: LlmItem[]; summary: BatchSummary }> {
  const { calls, summary } = await routeBatch(items, meta, RUNS, { offline: !CALL_LLM, model: DEFAULT_MODEL, concurrency: 4, ...(CALL_LLM ? { log: (s: string) => console.log(s) } : {}) });
  const llm = items.map((item) => {
    const ctx = toAskContext(item.context, meta);
    const list = calls.get(item.key) ?? [];
    const preds: Pred[] = [];
    let missing = 0;
    for (const c of list) {
      if (!c || c.error) {
        missing++;
        continue;
      }
      preds.push({ routed: c.routed, ...scoreBoth(item, c.routed, ctx, meta, false), id: routedId(c.routed, meta), ms: c.ms });
    }
    return { item, ctx, preds, calls: list, missing };
  });
  return { llm, summary };
}

// ---------- the first run (before the fix round): the reference ----------

interface FirstRunItem {
  key: string;
  kind: string;
  got: string;
  call: { skill: string; params: Record<string, string | number | boolean | null>; notes: string[] } | null;
  answerIds: string[];
  ms: number[];
  grounded: boolean;
  deterministic: boolean;
}
interface FirstRun {
  generatedAt: string;
  sets: (StoredSet & { set: string })[];
  items: Map<string, FirstRunItem>;
  /** the first-run router's switch for the hybrid, per question (routes.first-run.json) */
  rules: Map<string, boolean>;
  files: { set: string; sha256: string }[];
}
/** A set's metrics as the first run's eval stored them (scored as written; the same metric names). */
type StoredSet = { deterministic: RouterMetrics & { grounding: Ratio; routeMs: { p50: number } }; llm: (RouterMetrics & { model?: string; complete: number; costUsd: number; replies: number }) | null };

function loadFirstRun(): FirstRun | null {
  if (!existsSync(FIRST_RUN_RESULTS) || !existsSync(FIRST_RUN_ROUTES)) return null;
  const r = JSON.parse(readFileSync(FIRST_RUN_RESULTS, 'utf8')) as { generatedAt: string; sets: (StoredSet & { set: string })[]; deterministic: FirstRunItem[]; files: { set: string; sha256: string }[] };
  const routes = JSON.parse(readFileSync(FIRST_RUN_ROUTES, 'utf8')) as { threshold: number; routes: { key: string; kind: string; topScore: number }[] };
  return {
    generatedAt: r.generatedAt,
    sets: r.sets,
    items: new Map(r.deterministic.map((x) => [x.key, x])),
    rules: new Map(routes.routes.map((x) => [x.key, x.kind === 'refusal' || x.topScore >= routes.threshold])),
    files: r.files,
  };
}

/** What the first-run router produced for an item, rebuilt from its stored call, rescored now (both modes). */
function firstRunScored(item: EvalItem, fr: FirstRun, meta: DataMeta): Scored & { rules: boolean } | null {
  const x = fr.items.get(item.key);
  if (!x) return null;
  const routed: Routed =
    x.kind === 'answer' && x.call ? { kind: 'answer', skill: x.call.skill as never, params: x.call.params, notes: x.call.notes } : x.kind === 'refusal' ? { kind: 'refusal', category: x.got.replace(/^refusal /, '') } : { kind: 'help' };
  const ctx = toAskContext(item.context, meta);
  const scores = scoreBoth(item, routed, ctx, meta, true);
  return { item, preds: x.answerIds.map((id, i) => ({ routed, ...scores, id, ms: x.ms[i] ?? Number.NaN })), rules: fr.rules.get(item.key) ?? true };
}

// ---------- the hybrid router ----------

interface HybridReport {
  /** which router's rules decide: the fixed one, or the first run's */
  rulesFrom: 'current' | 'first run';
  questions: number;
  /** questions the LLM routes (the rules were not sure) */
  viaModel: number;
  /** questions left out because an LLM reply was missing */
  missing: number;
  current: RouterMetrics;
  written: RouterMetrics;
  /** with LLM replies cached by question: every run repeats run 1 */
  cached: { routingAccuracy: Ratio; determinism: Ratio; paraphrase: Ratio };
  rulesMs: { p50: number; p95: number };
  modelMs: { p50: number; p95: number };
  costPerCall: number;
  modelKeys: string[];
}

function hybrid(rulesItems: (Scored & { rules: boolean })[], llm: Map<string, LlmItem>, rulesFrom: HybridReport['rulesFrom']): HybridReport | null {
  const items: (Scored & { viaModel: boolean; calls: LlmCall[] })[] = [];
  let missing = 0;
  for (const x of rulesItems) {
    if (x.rules) {
      items.push({ item: x.item, preds: x.preds, viaModel: false, calls: [] });
      continue;
    }
    const l = llm.get(x.item.key);
    if (!l || l.preds.length !== RUNS) {
      missing++;
      continue;
    }
    items.push({ item: x.item, preds: l.preds, viaModel: true, calls: l.calls });
  }
  if (!items.length) return null;
  const lat = items.flatMap((x) => x.preds.map((p) => p.ms)).filter(Number.isFinite);
  const viaModel = items.filter((x) => x.viaModel);
  const cost = viaModel.flatMap((x) => x.calls.map((c) => c.costUsd ?? Number.NaN)).filter(Number.isFinite);
  const cachedItems = (mode: Mode) => inMode(items, mode).map((x) => ({ ...x, preds: x.preds.map(() => x.preds[0]!) }));
  const cachedM = metrics(cachedItems('current'), RUNS, true, sameId, lat);
  return {
    rulesFrom,
    questions: items.length,
    viaModel: viaModel.length,
    missing,
    current: metrics(inMode(items, 'current'), RUNS, true, sameId, lat),
    written: metrics(inMode(items, 'written'), RUNS, true, sameId, lat),
    cached: { routingAccuracy: cachedM.routingAccuracyRun1, determinism: cachedM.determinism, paraphrase: cachedM.paraphrase.consistent },
    rulesMs: { p50: percentile(items.filter((x) => !x.viaModel).flatMap((x) => x.preds.map((p) => p.ms)), 50), p95: percentile(items.filter((x) => !x.viaModel).flatMap((x) => x.preds.map((p) => p.ms)), 95) },
    modelMs: { p50: percentile(viaModel.flatMap((x) => x.preds.map((p) => p.ms)), 50), p95: percentile(viaModel.flatMap((x) => x.preds.map((p) => p.ms)), 95) },
    costPerCall: cost.length ? cost.reduce((s, c) => s + c, 0) / cost.length : Number.NaN,
    modelKeys: viaModel.map((x) => x.item.key),
  };
}

// ---------- machine load ----------

/** Share of all CPU time that was busy between two os.cpus() samples (this eval included). */
function cpuBusy(a: ReturnType<typeof cpus>, b: ReturnType<typeof cpus>): number {
  let busy = 0;
  let total = 0;
  b.forEach((c, i) => {
    const t0 = a[i]?.times;
    if (!t0) return;
    const d = { user: c.times.user - t0.user, nice: c.times.nice - t0.nice, sys: c.times.sys - t0.sys, idle: c.times.idle - t0.idle, irq: c.times.irq - t0.irq };
    busy += d.user + d.nice + d.sys + d.irq;
    total += d.user + d.nice + d.sys + d.irq + d.idle;
  });
  return total ? busy / total : Number.NaN;
}

/** Load on the machine while the deterministic router ran (other jobs share this laptop). */
let machine = { cores: cpus().length, busyDuringRun: Number.NaN };

// ---------- per set reports ----------

type LlmMetrics = RouterMetrics & { complete: number; missingCalls: number; apiMs: { p50: number; p95: number }; replies: number; sameRawAllRuns: Ratio; costUsd: number; promptVersion: string; written: RouterMetrics };

interface SetReport {
  set: string;
  file: string;
  label: string;
  sha256: string;
  counts: { questions: number; answers: number; refusals: number; help: number; groups: number };
  /** item keys scored against a superseding expectation */
  superseded: string[];
  deterministic: RouterMetrics & {
    grounding: Ratio;
    groundingAll: Ratio;
    routeMs: { p50: number; p95: number };
    coldMs: { p50: number; n: number };
    warmMs: { p50: number; p95: number; n: number };
    written: RouterMetrics;
  };
  llm: LlmMetrics | null;
  hybrid: HybridReport | null;
  /** the first run of this set, before the fix round, when there was one */
  firstRun: { generatedAt: string; sha256: string | null; stored: StoredSet; current: RouterMetrics; hybrid: HybridReport | null; failedKeys: string[] } | null;
}

function counts(items: EvalItem[]): SetReport['counts'] {
  const groups = new Map<string, number>();
  for (const it of items) groups.set(it.group, (groups.get(it.group) ?? 0) + 1);
  return {
    questions: items.length,
    answers: items.filter((i) => expectKind(i.expect) === 'answer').length,
    refusals: items.filter((i) => expectKind(i.expect) === 'refusal').length,
    help: items.filter((i) => expectKind(i.expect) === 'help').length,
    groups: [...groups.values()].filter((n) => n > 1).length,
  };
}

function setReport(set: string, file: string, sha256: string, det: DetItem[], llm: LlmItem[] | null, fr: FirstRun | null, meta: DataMeta): SetReport {
  const ms = det.flatMap((d) => d.preds.map((p) => p.ms));
  const cold = det.flatMap((d) => d.preds.filter((_, i) => d.cold[i]).map((p) => p.ms));
  const warm = det.flatMap((d) => d.preds.filter((_, i) => !d.cold[i]).map((p) => p.ms));
  const answered = det.filter((d) => d.answers[0]!.kind === 'answer');
  const sameDet = (x: DetItem) => x.deterministic;
  const report: SetReport = {
    set,
    file,
    label: SET_LABELS[set] ?? set,
    sha256,
    counts: counts(det.map((d) => d.item)),
    superseded: det.map((d) => d.item.key).filter((k) => SUPERSEDED[k]),
    deterministic: {
      ...metrics(inMode(det, 'current'), RUNS, false, sameDet, ms),
      grounding: ratio(answered.filter((d) => d.grounded).length, answered.length),
      groundingAll: ratio(det.filter((d) => d.grounded).length, det.length),
      routeMs: { p50: percentile(det.map((d) => d.routeMs), 50), p95: percentile(det.map((d) => d.routeMs), 95) },
      coldMs: { p50: percentile(cold, 50), n: cold.length },
      warmMs: { p50: percentile(warm, 50), p95: percentile(warm, 95), n: warm.length },
      written: metrics(inMode(det, 'written'), RUNS, false, sameDet, ms),
    },
    llm: null,
    hybrid: null,
    firstRun: null,
  };
  const llmByKey = new Map((llm ?? []).map((x) => [x.item.key, x]));
  if (llm) {
    const complete = llm.filter((x) => x.preds.length === RUNS);
    if (complete.length) {
      const made = complete.flatMap((x) => x.calls);
      const lat = made.map((c) => c.ms).filter((x) => Number.isFinite(x));
      report.llm = {
        ...metrics(inMode(complete, 'current'), RUNS, true, sameId, lat),
        complete: complete.length,
        missingCalls: llm.reduce((s, x) => s + x.missing, 0),
        apiMs: { p50: percentile(made.map((c) => c.apiMs ?? Number.NaN).filter(Number.isFinite), 50), p95: percentile(made.map((c) => c.apiMs ?? Number.NaN).filter(Number.isFinite), 95) },
        replies: made.length,
        sameRawAllRuns: ratio(complete.filter((x) => new Set(x.calls.map((c) => c.raw.trim())).size === 1).length, complete.length),
        costUsd: made.reduce((s, c) => s + (c.costUsd ?? 0), 0),
        promptVersion: PROMPT_VERSIONS[promptForSet(set)],
        written: metrics(inMode(complete, 'written'), RUNS, true, sameId, lat),
      };
      report.hybrid = hybrid(det, llmByKey, 'current');
    }
  }
  const stored = fr?.sets.find((s) => s.set === set);
  if (fr && stored) {
    const scored = det.map((d) => firstRunScored(d.item, fr, meta)).filter((x): x is NonNullable<typeof x> => !!x);
    report.firstRun = {
      generatedAt: fr.generatedAt,
      sha256: fr.files.find((f) => f.set === set)?.sha256 ?? null,
      stored,
      current: metrics(inMode(scored, 'current'), RUNS, false, (x) => sameId(x), scored.flatMap((x) => x.preds.map((p) => p.ms))),
      hybrid: report.llm ? hybrid(scored, llmByKey, 'first run') : null,
      failedKeys: scored.filter((x) => !x.preds[0]!.check.pass).map((x) => x.item.key),
    };
  }
  return report;
}

// ---------- report ----------

const cell = (r: Ratio | undefined): string => (r ? fmtRatio(r) : 'n/a');

function fieldDiff(c: Check): string {
  const bad = c.fields.filter((f) => !f.ok).map((f) => `${f.field} ${String(f.want)} vs ${f.got === undefined ? 'none' : String(f.got)}`);
  return bad.join('; ');
}

function contextText(it: EvalItem): string {
  return `${it.context.brand}, ${it.context.year}, ${it.context.geo}`;
}

function esc(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function why(c: Check): string {
  return c.targetOk ? fieldDiff(c) : c.kindOk ? 'wrong skill or category' : 'wrong kind';
}

const SET_TITLE: Record<string, string> = { hand: 'hand', blind: 'blind', blind2: 'blind2' };

function writeReport(meta: DataMeta, loaded: LoadedSets, reports: SetReport[], det: DetItem[], llm: LlmItem[] | null, batches: BatchSummary[], when: Date, codeHash: string): string {
  const L: string[] = [];
  const years = `${Math.min(...meta.years)} to ${meta.latestYear}`;
  const bySet = (s: string) => reports.find((r) => r.set === s);
  const hand = bySet('hand');
  const blind = bySet('blind');
  const blind2 = bySet('blind2');
  const frozenOk = codeHash === FROZEN_ROUTER.sha256;

  L.push('# Ask evaluation', '');
  L.push(
    `Generated by \`npm run eval\` on ${when.toISOString().slice(0, 10)}. Data version \`${meta.version}\` (CMS Medicare Part D, GLP-1/GIP class, ${years}). Every question is asked ${RUNS} times through \`ask()\` on the real engine in node (DuckDB 2.0.1 on the shipped Parquet), exactly as the app asks it.`,
    '',
  );
  L.push('| Set | Written by | File (sha256, first 12) | Questions | Answers | Refusals | Help | Paraphrase groups |', '|---|---|---|---|---|---|---|---|');
  for (const r of reports) {
    L.push(`| ${r.set} | ${r.label} | \`${r.file}\` (\`${r.sha256.slice(0, 12)}\`) | ${r.counts.questions} | ${r.counts.answers} | ${r.counts.refusals} | ${r.counts.help} | ${r.counts.groups} |`);
  }
  L.push('');
  L.push(
    `**After the fix round.** The first run of the hand and blind sets is kept as \`results.first-run.json\` and [report.first-run.md](report.first-run.md). Then the router and the narratives were fixed for every issue in [issues.md](issues.md) and for the notes in \`docs/agents/ui-b.md\`, and SPEC 5 gained three decisions (time words count from the year selected in the app; requests to act and data the app does not have get help, not a refusal; between two refusal categories the first cue wins). The router code this report measured has sha256 \`${codeHash.slice(0, 12)}\` (\`src/advisor\` and \`src/engine/narrate.ts\`); ${frozenOk ? `that is the hash recorded when the code was frozen, ${FROZEN_ROUTER.at.replace('T', ' ').slice(0, 16)} UTC, before the second blind set was opened` : `**it differs from the hash recorded when the code was frozen (\`${FROZEN_ROUTER.sha256.slice(0, 12)}\`, ${FROZEN_ROUTER.at}), so this run does not measure the code that was frozen before the second blind set was opened**`}.`,
    '',
  );
  if (blind) {
    L.push(
      '- **blind** is shown twice. Its first run, before the fixes, is the reference. Its rerun after the fixes is **no longer blind**: the fixes were made to answer its failures, so that number says the fixes work, not how Ask does on new phrasings.',
    );
  }
  if (blind2) L.push('- **blind2** was written after the fix round by an agent who never saw the router or its scores. This is its first run: the honest measure of how the fixed router generalizes.');
  if (hand) L.push('- **hand** is the regression set.');
  const nSuper = reports.reduce((s, r) => s + r.superseded.length, 0);
  if (nSuper) {
    L.push(`- ${nSuper} written expectations follow SPEC 5 as it was before the 2026-12-18 decisions. They are scored against the current SPEC; every figure that changes is also shown as written ([Spec changes](#spec-changes-expectations-scored-against-the-current-spec)). The question files are never edited.`);
  }
  L.push('');
  if (loaded.problems.length) L.push(`Lines skipped because they could not be scored: ${loaded.problems.map((p) => `\`${esc(p)}\``).join('; ')}.`, '');

  // ---- summary ----
  L.push('## Summary', '');
  if (blind2) {
    const d = blind2.deterministic;
    const x = blind2.llm;
    const h = blind2.hybrid;
    L.push(
      `- **blind2, first run (honest generalization after the fixes)**: the rules routed ${fmtRatio(d.routingAccuracyRun1)} right${x ? `; the LLM router (prompt \`${x.promptVersion}\`) ${fmtRatio(x.routingAccuracyRun1)} in run 1 and ${fmtRatio(x.routingAccuracy)} of (question, run) pairs` : ''}${h ? `; the hybrid ${fmtRatio(h.current.routingAccuracyRun1)} in run 1, sending ${h.viaModel} of ${h.questions} questions to the model` : ''}. The rules gave the same answer id and narrative in all ${RUNS} runs for ${fmtRatio(d.determinism)} questions and ${fmtRatio(d.grounding)} answers passed the grounding check.`,
    );
  }
  if (blind?.firstRun) {
    const f = blind.firstRun;
    L.push(
      `- **blind, before and after**: the first run routed ${fmtRatio(f.stored.deterministic.routingAccuracyRun1)} right as written (${fmtRatio(f.current.routingAccuracyRun1)} under the current SPEC); after the fixes ${fmtRatio(blind.deterministic.written.routingAccuracyRun1)} as written and ${fmtRatio(blind.deterministic.routingAccuracyRun1)} under the current SPEC. The after-fix number is not a blind measure.`,
    );
  }
  if (hand) {
    const f = hand.firstRun;
    L.push(
      `- **hand (regression)**: ${fmtRatio(hand.deterministic.routingAccuracyRun1)} under the current SPEC (${fmtRatio(hand.deterministic.written.routingAccuracyRun1)} as written)${f ? `; first run ${fmtRatio(f.stored.deterministic.routingAccuracyRun1)}` : ''}; determinism ${fmtRatio(hand.deterministic.determinism)}, grounding ${fmtRatio(hand.deterministic.grounding)}.`,
    );
  }
  for (const r of reports) {
    const d = r.deterministic;
    L.push(`- **${r.set}, latency**: ${fmtMs(d.latencyMs.p50)} p50 and ${fmtMs(d.latencyMs.p95)} p95 per question, SQL included (routing alone ${fmtMs(d.routeMs.p50)} p50).`);
  }
  L.push('', 'Failing items are listed below with expected and actual; [issues.md](issues.md) has a diagnosis for each router miss.', '');

  // ---- blind: first run and after the fix round ----
  if (blind?.firstRun) {
    const f = blind.firstRun;
    const s = f.stored.deterministic;
    const d = blind.deterministic;
    L.push('## Blind set: first run (reference) and the rerun after the fix round', '');
    L.push(
      `The first run (${f.generatedAt.slice(0, 16).replace('T', ' ')} UTC, file sha256 \`${(f.sha256 ?? '?').slice(0, 12)}\`) is the reference: the blind author never saw the router, and the router had not been tuned on these questions. The rerun uses the same file. **The rerun is no longer blind**: every deterministic miss of the first run was diagnosed in issues.md and fixed with a test, so the right column measures the fixes, not generalization. Blind2 below is the honest measure after the fixes.`,
      '',
    );
    L.push('| Metric | First run, before the fixes (reference) | After the fix round (no longer blind) |', '|---|---|---|');
    const row = (name: string, a: string, b: string) => L.push(`| ${name} | ${a} | ${b} |`);
    row('Routing accuracy, as written', cell(s.routingAccuracyRun1), cell(d.written.routingAccuracyRun1));
    row('Routing accuracy, current SPEC', cell(f.current.routingAccuracyRun1), cell(d.routingAccuracyRun1));
    row('Answers: right skill (current SPEC)', cell(f.current.answers.skill), cell(d.answers.skill));
    row('Refusals: right category (current SPEC)', cell(f.current.refusalCategoryAccuracy), cell(d.refusalCategoryAccuracy));
    row('Refusal precision / recall (current SPEC)', `${fmtPct(f.current.refusal.precision)} / ${fmtPct(f.current.refusal.recall)}`, `${fmtPct(d.refusal.precision)} / ${fmtPct(d.refusal.recall)}`);
    row('Help where expected (current SPEC)', cell(f.current.helpAccuracy), cell(d.helpAccuracy));
    row('Paraphrase groups with one answer id', cell(s.paraphrase.consistent), cell(d.paraphrase.consistent));
    row(`Determinism: same answer id and narrative in all ${RUNS} runs`, cell(s.determinism), cell(d.determinism));
    row('Grounding: answers passing groundingCheck', cell(s.grounding), cell(d.grounding));
    if (blind.llm && f.stored.llm) {
      row(`LLM router, run 1 (prompt \`${blind.llm.promptVersion}\`, the same cached replies)`, `${cell(f.stored.llm.routingAccuracyRun1)} as written`, `${cell(blind.llm.written.routingAccuracyRun1)} as written, ${cell(blind.llm.routingAccuracyRun1)} current SPEC`);
    }
    if (f.hybrid && blind.hybrid) {
      row('Hybrid router, run 1 (current SPEC)', `${cell(f.hybrid.current.routingAccuracyRun1)} (first-run rules, ${f.hybrid.viaModel} questions to the model)`, `${cell(blind.hybrid.current.routingAccuracyRun1)} (fixed rules, ${blind.hybrid.viaModel} questions to the model)`);
      row('Hybrid router, run 1, as written', cell(f.hybrid.written.routingAccuracyRun1), cell(blind.hybrid.written.routingAccuracyRun1));
    }
    L.push('');
    const fixedNow = det.filter((x) => x.item.set === 'blind' && x.preds[0]!.check.pass && f.failedKeys.includes(x.item.key));
    if (fixedNow.length) L.push(`Right after the fixes and wrong in the first run (current SPEC): ${fixedNow.map((x) => `\`${x.item.id}\``).join(', ')}.`, '');
  }

  // ---- blind2 ----
  if (blind2) {
    const d = blind2.deterministic;
    const x = blind2.llm;
    const h = blind2.hybrid;
    L.push('## Second blind set (blind2): first run after the fix round', '');
    L.push(
      `\`${blind2.file}\` (sha256 \`${blind2.sha256}\`), ${blind2.counts.questions} questions written by ${blind2.label}; its author's readings and the files they read are in \`eval/BLIND2.md\`. The router was frozen (sha256 \`${FROZEN_ROUTER.sha256.slice(0, 12)}\`, ${FROZEN_ROUTER.at.replace('T', ' ').slice(0, 16)} UTC) before the set was opened, the LLM router's prompt \`${x?.promptVersion ?? PROMPT_VERSIONS.v3}\` was written before its notes were read, and neither was changed after. Rerunning the eval reproduces these figures (the router's hash is checked above and the LLM replies are cached); no question or expectation in the file was edited.`,
      '',
    );
    L.push('| Metric | Rules (deterministic, the app) | LLM router (offline) | Hybrid (rules, else the LLM) |', '|---|---|---|---|');
    const r3 = (name: string, a: string, b: string, c: string) => L.push(`| ${name} | ${a} | ${b} | ${c} |`);
    r3('Routing accuracy, run 1', cell(d.routingAccuracyRun1), x ? cell(x.routingAccuracyRun1) : 'n/a', h ? cell(h.current.routingAccuracyRun1) : 'n/a');
    r3(`(Question, run) pairs right, ${RUNS} runs`, `${cell(d.routingAccuracyRun1)} (identical runs)`, x ? cell(x.routingAccuracy) : 'n/a', h ? cell(h.current.routingAccuracy) : 'n/a');
    r3('Questions right in every run', cell(d.allRunsCorrect), x ? cell(x.allRunsCorrect) : 'n/a', h ? cell(h.current.allRunsCorrect) : 'n/a');
    r3('Answers: right skill', cell(d.answers.skill), x ? cell(x.answers.skill) : 'n/a', h ? cell(h.current.answers.skill) : 'n/a');
    r3('Answers: right skill and every expected field', cell(d.answers.full), x ? cell(x.answers.full) : 'n/a', h ? cell(h.current.answers.full) : 'n/a');
    r3('Refusals: right category', cell(d.refusalCategoryAccuracy), x ? cell(x.refusalCategoryAccuracy) : 'n/a', h ? cell(h.current.refusalCategoryAccuracy) : 'n/a');
    r3('Refusal precision / recall', `${fmtPct(d.refusal.precision)} / ${fmtPct(d.refusal.recall)}`, x ? `${fmtPct(x.refusal.precision)} / ${fmtPct(x.refusal.recall)}` : 'n/a', h ? `${fmtPct(h.current.refusal.precision)} / ${fmtPct(h.current.refusal.recall)}` : 'n/a');
    r3('Help where expected', cell(d.helpAccuracy), x ? cell(x.helpAccuracy) : 'n/a', h ? cell(h.current.helpAccuracy) : 'n/a');
    r3('Help where an answer or refusal was expected', cell(d.help.falseHelp), x ? cell(x.help.falseHelp) : 'n/a', h ? cell(h.current.help.falseHelp) : 'n/a');
    r3('Paraphrase groups with one answer id (run 1)', cell(d.paraphrase.consistent), x ? cell(x.paraphrase.consistent) : 'n/a', h ? cell(h.current.paraphrase.consistent) : 'n/a');
    r3(`Same answer id in all ${RUNS} runs`, cell(d.determinism), x ? cell(x.determinism) : 'n/a', h ? cell(h.current.determinism) : 'n/a');
    r3('Grounding: answers passing groundingCheck', cell(d.grounding), 'does not apply (routes only)', 'rules answers only');
    r3('Latency p50 / p95', `${fmtMs(d.latencyMs.p50)} / ${fmtMs(d.latencyMs.p95)} (whole answer)`, x ? `${fmtMs(x.latencyMs.p50)} / ${fmtMs(x.latencyMs.p95)} (routing only)` : 'n/a', h ? `${fmtMs(h.rulesMs.p50)} when the rules decide, ${fmtMs(h.modelMs.p50)} when the model routes` : 'n/a');
    L.push('');
    // what the misses are: confident ones the hybrid cannot recover, and unsure ones it hands to the model
    const rows = det.filter((y) => y.item.set === 'blind2');
    const misses = rows.filter((y) => !y.preds[0]!.check.pass);
    const confident = misses.filter((y) => y.rules);
    const unsure = misses.filter((y) => !y.rules);
    const llmByKey = new Map((llm ?? []).map((y) => [y.item.key, y]));
    const recovered = unsure.filter((y) => llmByKey.get(y.item.key)?.preds[0]?.check.pass);
    const ref = blind?.firstRun;
    L.push(
      `Reading. These are questions nobody tuned the rules for. The rules routed ${fmtRatio(d.routingAccuracyRun1)} right${ref ? `, against ${fmtRatio(ref.current.routingAccuracyRun1)} on the first blind set's first run (current SPEC)` : ''}; blind2 is harder by design (its author marks about a quarter of the questions as hard and lists them in \`eval/BLIND2.md\`), and it uses jargon, idioms and constructions no cue covers. Of the rules' ${misses.length} misses, ${confident.length} were confident (a refusal or help rule fired, or the top score reached the threshold), which a hybrid cannot recover, and ${unsure.length} were unsure, where the hybrid asks the model${x ? `, which got ${recovered.length} of them right in run 1` : ''}. issues.md diagnoses every rules miss; they are left for the next round, so that this first run stays the reference.`,
      '',
    );
  }

  // ---- deterministic router, every set ----
  L.push('## Deterministic router', '');
  L.push('Scored against the current SPEC; the "as written" row scores the files exactly as written.', '');
  const head = `| Metric | ${reports.map((r) => (r.set === 'blind' ? 'blind (after the fixes, not blind)' : r.set === 'blind2' ? 'blind2 (first run)' : r.set)).join(' | ')} |`;
  const sep = `|---|${reports.map(() => '---').join('|')}|`;
  L.push(head, sep);
  const row = (name: string, f: (r: SetReport) => string) => L.push(`| ${name} | ${reports.map(f).join(' | ')} |`);
  row('Routing accuracy: right kind, skill and every expected field', (r) => cell(r.deterministic.routingAccuracyRun1));
  row('Routing accuracy, as written', (r) => cell(r.deterministic.written.routingAccuracyRun1));
  row('Routing accuracy, first run (before the fixes), as written', (r) => (r.firstRun ? cell(r.firstRun.stored.deterministic.routingAccuracyRun1) : 'n/a'));
  row('Answers: right skill', (r) => cell(r.deterministic.answers.skill));
  row('Answers: right skill and every expected field', (r) => cell(r.deterministic.answers.full));
  row('Refusals: right category', (r) => cell(r.deterministic.refusalCategoryAccuracy));
  row('Refusal precision: refused questions that were out of scope', (r) => cell(r.deterministic.refusal.precision));
  row('Refusal recall: out of scope questions that were refused', (r) => cell(r.deterministic.refusal.recall));
  row('Help: asked instead of guessing, where expected', (r) => cell(r.deterministic.helpAccuracy));
  row('Help given where an answer or refusal was expected', (r) => cell(r.deterministic.help.falseHelp));
  row('Paraphrase groups with one answer id', (r) => cell(r.deterministic.paraphrase.consistent));
  row(`Determinism: same answer id and narrative in all ${RUNS} runs`, (r) => cell(r.deterministic.determinism));
  row('Grounding: answers passing groundingCheck', (r) => cell(r.deterministic.grounding));
  row('Grounding: every card (answers, refusals, help)', (r) => cell(r.deterministic.groundingAll));
  row('Latency per question, p50 / p95', (r) => `${fmtMs(r.deterministic.latencyMs.p50)} / ${fmtMs(r.deterministic.latencyMs.p95)}`);
  row('Routing alone, p50 / p95', (r) => `${fmtMs(r.deterministic.routeMs.p50)} / ${fmtMs(r.deterministic.routeMs.p95)}`);
  L.push('');
  const allMs = det.flatMap((d) => d.preds.map((p) => p.ms));
  const coldN = det.reduce((s, d) => s + d.cold.filter(Boolean).length, 0);
  L.push(
    `Latency covers the whole \`ask()\`: routing, the skill's SQL and the narrative, over ${allMs.length} calls. ${coldN} calls were cold, building a brand and year's feature table first (later answers for that pair reuse it): p50 ${fmtMs(percentile(det.flatMap((d) => d.preds.filter((_, i) => d.cold[i]).map((p) => p.ms)), 50))}. Warm calls: p50 ${fmtMs(percentile(det.flatMap((d) => d.preds.filter((_, i) => !d.cold[i]).map((p) => p.ms)), 50))}, p95 ${fmtMs(percentile(det.flatMap((d) => d.preds.filter((_, i) => !d.cold[i]).map((p) => p.ms)), 95))}. These are node figures; the browser runs single threaded WASM and is slower (the SPEC 4 budget is 1.5 s per answer there). The laptop is shared with other jobs: its ${machine.cores} cores were ${Number.isFinite(machine.busyDuringRun) ? `${Math.round(100 * machine.busyDuringRun)}%` : 'an unknown share'} busy while these questions ran (this eval included), and latency rises with that load.`,
    '',
  );
  L.push('Refusals by category, current SPEC (precision: refusals of that category that were right; recall: questions of that category refused with it). SPEC 5 no longer uses `unknown`; no question expects it now.', '');
  L.push(`| Category | ${reports.map((r) => `${r.set} expected | ${r.set} precision | ${r.set} recall`).join(' | ')} |`, `|---|${reports.map(() => '---|---|---').join('|')}|`);
  for (const c of REFUSAL_CATEGORIES) {
    L.push(`| ${c} | ${reports.map((r) => { const s = r.deterministic.refusal.byCategory[c]!; return `${s.expected} | ${fmtRatio(s.precision)} | ${fmtRatio(s.recall)}`; }).join(' | ')} |`);
  }
  L.push('');

  // ---- failing items ----
  L.push('### Failing items (deterministic router)', '');
  for (const r of reports) {
    const rows = det.filter((d) => d.item.set === r.set);
    const fails = rows.filter((d) => !d.preds.every((p) => p.check.pass) || !d.deterministic || !d.grounded);
    L.push(`**${r.set}**${r.set === 'blind' ? ' (after the fixes)' : ''}: ${fails.length ? `${fails.length} of ${rows.length}` : `none of ${rows.length}`} under the current SPEC`, '');
    if (fails.length) {
      L.push('| Item | Question (context) | Expected | Actual | Difference |', '|---|---|---|---|---|');
      for (const d of fails) {
        const p = d.preds[0]!;
        const w: string[] = [];
        if (!p.check.pass) w.push(why(p.check));
        if (!d.deterministic) w.push(`answers differ across runs: ${[...new Set(d.answers.map((a) => a.answerId))].join(', ')}`);
        if (!d.grounded) w.push(`grounding: ${d.groundingProblems.slice(0, 3).join('; ')}`);
        L.push(`| \`${d.item.id}\` | ${esc(d.item.question)} (${contextText(d.item)}) | ${esc(describeExpect(currentExpect(d.item.key, d.item.expect)))} | ${esc(describeRouted(p.routed, meta))} | ${esc(w.join('; '))} |`);
      }
      L.push('');
    }
    const broken = r.deterministic.paraphrase.broken;
    if (broken.length) {
      L.push(`Paraphrase groups with more than one answer id: ${broken.map((g) => `\`${g.split(':')[1]}\` (${rows.filter((d) => d.item.group === g).map((d) => `${d.item.id} ${d.preds[0]!.id}`).join(', ')})`).join('; ')}.`, '');
    }
    const unchecked = rows.flatMap((d) => d.preds[0]!.check.unchecked.map((u) => `\`${d.item.id}\` ${u.field} (${u.why})`));
    if (unchecked.length) L.push(`Expectation fields not checked because the skill has no such parameter: ${unchecked.join('; ')}.`, '');
  }
  L.push('Router or narrative bugs behind these failures, with a diagnosis, are in [issues.md](issues.md).', '');

  // ---- spec changes ----
  const sup = det.filter((d) => SUPERSEDED[d.item.key]);
  if (sup.length) {
    L.push('## Spec changes: expectations scored against the current SPEC', '');
    L.push(
      'These written expectations follow SPEC 5 as it was when the file was written. The 2026-12-18 decisions changed the right answer, so the eval scores them against the current SPEC (`eval/expect.ts`, SUPERSEDED) and shows every figure as written too. The files are not edited. "Now" is what the fixed router does.',
      '',
    );
    L.push('| Item | Question (context) | As written | Current SPEC | Now | Why |', '|---|---|---|---|---|---|');
    for (const d of sup) {
      const s = SUPERSEDED[d.item.key]!;
      L.push(`| \`${d.item.key}\` | ${esc(d.item.question)} (${contextText(d.item)}) | ${esc(describeExpect(d.item.expect))} | ${esc(describeExpect(s.expect))} | ${esc(describeRouted(d.preds[0]!.routed, meta))} | ${esc(s.why)} |`);
    }
    L.push('');
  }

  // ---- LLM router ----
  L.push('## LLM router comparison', '');
  const withLlm = reports.filter((r) => r.llm);
  if (!llm || !withLlm.length) {
    L.push('Not run yet. `npx tsx eval/llm-router.ts --runs 3` routes every question with the headless Claude CLI 3 times (cached in `eval/.cache/llm/`); `npm run eval` then reads the cache.', '');
  } else {
    const model = llm.flatMap((x) => x.calls).find((c) => c?.model)?.model ?? 'unknown';
    L.push(
      `The same questions, routed by a language model: \`claude -p\` (the Claude Code CLI, headless) at its default settings, model \`${model}\`. The model gets the skill catalog from \`src/advisor/catalog.ts\`, the refusal categories, the semantic vocabulary, the rules SPEC 5 states and the context, and replies with one JSON object. \`expect.ts\` turns the reply into the call the app would run, and the same checks score it. It routes only: it runs no SQL and writes no narrative, so grounding does not apply. Each question is asked ${RUNS} times as separate calls. Two prompt versions: the hand and blind sets keep the first run's cached replies to \`${PROMPT_VERSIONS.v2}\`, which states SPEC 5 as it was then ("this year" is ${meta.latestYear}; requests to act are the unknown refusal), so the current SPEC scores it down on those items; blind2 uses \`${PROMPT_VERSIONS.v3}\`, which states the 2026-12-18 decisions. In the table, LLM accuracy counts every run; the deterministic router counts each question once, since its runs are identical (the determinism row checks that).`,
      '',
    );
    L.push(`| Metric | ${withLlm.map((r) => `${r.set}: deterministic | ${r.set}: LLM`).join(' | ')} |`, `|---|${withLlm.map(() => '---|---').join('|')}|`);
    const both = (name: string, f: (m: RouterMetrics) => string, g?: (r: SetReport) => string) => L.push(`| ${name} | ${withLlm.map((r) => `${f(r.deterministic)} | ${g ? g(r) : f(r.llm!)}`).join(' | ')} |`);
    both('Prompt', () => 'n/a', (r) => `\`${r.llm!.promptVersion}\``);
    both('Questions scored', (m) => String(m.questions));
    both('Routing accuracy (deterministic: per question; LLM: every run counted)', (m) => cell(m.routingAccuracy));
    both('Routing accuracy, run 1 only', (m) => cell(m.routingAccuracyRun1));
    L.push(`| Routing accuracy, run 1, as written | ${withLlm.map((r) => `${cell(r.deterministic.written.routingAccuracyRun1)} | ${cell(r.llm!.written.routingAccuracyRun1)}`).join(' | ')} |`);
    both('Questions right in every run', (m) => cell(m.allRunsCorrect));
    both('Answers: right skill', (m) => cell(m.answers.skill));
    both('Answers: right skill and every expected field', (m) => cell(m.answers.full));
    both('Refusals: right category', (m) => cell(m.refusalCategoryAccuracy));
    both('Refusal precision / recall', (m) => `${fmtPct(m.refusal.precision)} / ${fmtPct(m.refusal.recall)}`);
    both('Help where expected', (m) => cell(m.helpAccuracy));
    both('Help where an answer or refusal was expected', (m) => cell(m.help.falseHelp));
    both('Paraphrase groups with one answer id (run 1)', (m) => cell(m.paraphrase.consistent));
    both(`Paraphrase groups with one answer id across all ${RUNS} runs`, (m) => cell(m.paraphrase.consistentAllRuns));
    both(`Same answer id in all ${RUNS} runs`, (m) => cell(m.determinism));
    both('Latency per question, p50 / p95 (deterministic: whole answer, SQL included; LLM: routing only)', (m) => `${fmtMs(m.latencyMs.p50)} / ${fmtMs(m.latencyMs.p95)}`);
    L.push('');
    for (const r of withLlm) {
      const x = r.llm!;
      L.push(
        `${r.set}: ${x.complete} of ${r.counts.questions} questions have all ${RUNS} LLM runs${x.missingCalls ? ` (${x.missingCalls} calls failed for reasons outside the router and are left out)` : ''}. Identical raw reply text in all runs: ${fmtRatio(x.sameRawAllRuns)}. LLM latency is the CLI wall time per call (start up included); the API time alone was p50 ${fmtMs(x.apiMs.p50)}, p95 ${fmtMs(x.apiMs.p95)}. Cost at list price for these ${x.replies} replies: $${x.costUsd.toFixed(2)}.`,
        '',
      );
    }
    L.push('LLM refusals by category, all runs pooled, current SPEC:', '');
    L.push(`| Category | ${withLlm.map((r) => `${r.set} precision | ${r.set} recall`).join(' | ')} |`, `|---|${withLlm.map(() => '---|---').join('|')}|`);
    for (const c of REFUSAL_CATEGORIES) L.push(`| ${c} | ${withLlm.map((r) => `${fmtRatio(r.llm!.refusal.byCategory[c]!.precision)} | ${fmtRatio(r.llm!.refusal.byCategory[c]!.recall)}`).join(' | ')} |`);
    L.push('');
    const real = batches.filter((b) => b.called > 0);
    if (real.length) {
      L.push('LLM batches that called the model:', '');
      L.push('| Started | Sets | Prompt | Questions x runs | Calls made | From cache | Retries | Failed | Wall time | Call p50 / p95 | Cost | Stopped |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
      for (const b of real) {
        L.push(`| ${b.startedAt.slice(0, 16).replace('T', ' ')} UTC | ${b.sets.join(', ')} | \`${b.promptVersion}\` | ${b.questions} x ${b.runs} | ${b.called} | ${b.cached} | ${b.retries} | ${b.failed} | ${fmtMs(b.wallMs)} | ${fmtMs(b.callMsP50)} / ${fmtMs(b.callMsP95)} | $${b.costUsd.toFixed(2)} | ${b.stopReason ? esc(b.stopReason) : 'no'} |`);
      }
      const total = real.reduce((s, b) => ({ called: s.called + b.called, wallMs: s.wallMs + b.wallMs, costUsd: s.costUsd + b.costUsd, failed: s.failed + b.failed }), { called: 0, wallMs: 0, costUsd: 0, failed: 0 });
      L.push('', `In all: ${total.called} model calls in ${fmtMs(total.wallMs)} of wall time, ${total.failed} failed, $${total.costUsd.toFixed(2)} at list price (the CLI runs on a subscription; this is its own list price estimate). The 3 question batches check that the wiring works; their replies are the first run of those questions.`, '');
    }
    // the same prompt in two sets is one cache entry per run, so those replies are shared
    const seenPrompt = new Map<string, string>();
    const shared: string[] = [];
    for (const x of llm) {
      const p = `${promptForSet(x.item.set)}|${userPrompt(x.item.question, x.ctx, meta)}`;
      const first = seenPrompt.get(p);
      if (first === undefined) seenPrompt.set(p, x.item.key);
      else if (first.split(':')[0] !== x.item.set) shared.push(`\`${x.item.key}\` = \`${first}\``);
    }
    if (shared.length) L.push(`Questions with the same prompt (question, context and prompt version) in two sets share their ${RUNS} cached replies: ${shared.join(', ')}. These are the catalog's example questions, which both set authors used in the same context.`, '');
    L.push('### LLM router: items wrong or inconsistent in any run (current SPEC)', '');
    for (const r of withLlm) {
      const rows = llm.filter((x) => x.item.set === r.set && x.preds.length === RUNS && (!x.preds.every((p) => p.check.pass) || new Set(x.preds.map((p) => p.id)).size > 1));
      L.push(`**${r.set}**: ${rows.length} of ${r.llm!.complete}`, '');
      if (rows.length) {
        L.push('| Item | Question (context) | Expected | LLM runs |', '|---|---|---|---|');
        for (const x of rows) {
          const runs = x.preds.map((p, i) => `${i + 1}: ${p.check.pass ? 'ok' : 'miss'} ${esc(describeRouted(p.routed, meta))}`).join('<br>');
          L.push(`| \`${x.item.id}\` | ${esc(x.item.question)} (${contextText(x.item)}) | ${esc(describeExpect(currentExpect(x.item.key, x.item.expect)))} | ${runs} |`);
        }
        L.push('');
      }
      const broken = r.llm!.paraphrase.broken;
      if (broken.length) L.push(`Paraphrase groups split in run 1: ${broken.map((g) => `\`${g.split(':')[1]}\``).join(', ')}.`, '');
    }
  }

  // ---- hybrid router ----
  const hybrids = reports.flatMap((r) => [
    ...(r.hybrid ? [{ name: r.set === 'blind' ? 'blind, fixed rules (not blind)' : r.set === 'blind2' ? 'blind2 (first run)' : `${r.set}, fixed rules`, r, h: r.hybrid }] : []),
    ...(r.firstRun?.hybrid ? [{ name: `${r.set}, first-run rules${r.set === 'blind' ? ' (blind)' : ''}`, r, h: r.firstRun.hybrid }] : []),
  ]);
  if (hybrids.length) {
    L.push('## Hybrid router', '');
    L.push(
      `A router that uses the rules when they are sure and the LLM otherwise: the deterministic router answers when a rule fires (a refusal, or the help rules for off topic questions, data the app does not have and requests to act) or its top intent score reaches the threshold (${THRESHOLD}); otherwise the LLM's call is used. Computed from the cached LLM replies above, with no new model calls; each LLM-routed question keeps its ${RUNS} separate replies, so a reply that changes between identical calls shows up as a changed answer. "First-run rules" uses the router as it was at the first run (its per question scores are in \`routes.first-run.json\`), which on the blind set gives an honest blind figure for the hybrid; "fixed rules" uses the router after the fix round.`,
      '',
    );
    L.push(`| Metric | ${hybrids.map((x) => x.name).join(' | ')} |`, `|---|${hybrids.map(() => '---').join('|')}|`);
    const hr = (name: string, f: (h: HybridReport) => string) => L.push(`| ${name} | ${hybrids.map((x) => f(x.h)).join(' | ')} |`);
    hr('Questions the LLM routes', (h) => `${h.viaModel} of ${h.questions}${h.missing ? ` (${h.missing} left out: no reply)` : ''}`);
    hr('Routing accuracy, run 1 (current SPEC)', (h) => cell(h.current.routingAccuracyRun1));
    hr('Routing accuracy, run 1, as written', (h) => cell(h.written.routingAccuracyRun1));
    hr(`(Question, run) pairs right, ${RUNS} runs`, (h) => cell(h.current.routingAccuracy));
    hr(`Same answer id in all ${RUNS} runs, as measured`, (h) => cell(h.current.determinism));
    hr('Same answer id, LLM replies cached by question', (h) => `${cell(h.cached.determinism)} (by construction)`);
    hr('Paraphrase groups with one answer id (run 1)', (h) => cell(h.current.paraphrase.consistent));
    hr('Latency p50: rules decide / LLM routes (routing only)', (h) => `${fmtMs(h.rulesMs.p50)} / ${fmtMs(h.modelMs.p50)}`);
    hr('LLM calls per 1,000 questions; cost at list price', (h) => `${Math.round((1000 * h.viaModel) / h.questions)}; $${Number.isFinite(h.costPerCall) ? ((1000 * h.viaModel * h.costPerCall) / h.questions).toFixed(2) : 'n/a'}`);
    L.push('');
    for (const x of hybrids) if (x.h.modelKeys.length) L.push(`- ${x.name}: the LLM routes ${x.h.modelKeys.map((k) => `\`${k.split(':')[1]}\``).join(', ')}.`);
    L.push('');
    const b2 = blind2?.hybrid;
    const fb = blind?.firstRun?.hybrid;
    const allLlm = withLlm.length ? withLlm.reduce((s, r) => s + r.llm!.costUsd, 0) / Math.max(1, withLlm.reduce((s, r) => s + r.llm!.replies, 0)) : Number.NaN;
    const lines = [
      `The trade off. The hybrid keeps the rules' speed and audit trail for the questions they are sure of and lets the model catch the phrasings nobody wrote a cue for${fb && blind?.firstRun ? `: on the blind set with the first-run rules it routed ${fmtRatio(fb.current.routingAccuracyRun1)} right in run 1 against ${fmtRatio(blind.firstRun.current.routingAccuracyRun1)} for the rules alone (current SPEC)` : ''}${b2 && blind2 ? `, and on blind2 ${fmtRatio(b2.current.routingAccuracyRun1)} against ${fmtRatio(blind2.deterministic.routingAccuracyRun1)}` : ''}.`,
      `It pays for that only on the questions the rules are unsure of (${hybrids.map((x) => `${x.h.viaModel} of ${x.h.questions} in ${x.name}`).join('; ')}): each such question waits for a model call, ${fmtMs(percentile(hybrids.map((x) => x.h.modelMs.p50).filter(Number.isFinite), 50))} p50 against ${fmtMs(percentile(hybrids.map((x) => x.h.rulesMs.p50).filter(Number.isFinite), 50))} for a whole rules answer, and about $${Number.isFinite(allLlm) ? allLlm.toFixed(3) : 'n/a'} per call at list price, before its skill runs.`,
      'The same question can come back different when the model changes its call between identical prompts; caching the model\'s reply by the normalized question and context makes a repeat return the same answer id (by construction, as the cached row shows), but a paraphrase that normalizes differently is a new prompt and can still route differently, and the model\'s call has no cue trace to show why.',
      'The model must also be told the current SPEC: the hand and blind replies come from the first run\'s prompt, which states two rules SPEC 5 has since changed, so the hybrid inherits those misses where the model routes.',
    ];
    L.push(lines.join(' '), '');
  }

  // ---- method ----
  L.push('## Method', '');
  L.push(
    '- Question files: `eval/questions.<set>.jsonl`, one JSON object per line: `{ id, question, context: { brand, year, geo }, expect, group }`. `expect` is `{ skill, ...fields }`, `{ refusal: category }` or `{ help: true }` in a semantic vocabulary (`brand`, `geo`, `year`, `baseYear`, `minDecile`, `factor`, `direction`, `pid`) that someone who never saw the router can write; only the fields given are checked. The hand set may also give `note`, a phrase the answer notes must contain (deterministic router only).',
    '- `eval/expect.ts` is the one mapping from that vocabulary to the router\'s canonical params and Answer fields (for example `baseYear` is `params.from` for share_trend, `params.baseYear` for drift and missed, and `year - 1` for the skills that compare a year with the one before). Every router is scored through it. Its SUPERSEDED table lists the written expectations a later SPEC decision changed; they are scored against the current SPEC and also as written.',
    '- Routing accuracy: the answer kind is right; for an answer the skill and every expected field match; for a refusal the category matches. Refusal precision and recall count "refused or not"; the category table splits them by category.',
    '- Paraphrase consistency: every group of two or more questions must get one answer id (`answerId`: FNV-1a 64 of skill, canonical params and data version). For the LLM router the id is computed the same way from the call its reply maps to.',
    `- Determinism: each question is asked ${RUNS} times on one engine; the deterministic router must return the same answer id and the same narrative every time (progress lines and timings are allowed to differ). For the LLM and hybrid routers: the same answer id in every run.`,
    '- Grounding: `groundingCheck(answer, trace)` from `src/advisor/grounding.ts` on every run: every number in the narrative is listed, renders its value, and its source path resolves to that value in the skill result; the text has no NaN, undefined, unfilled slots, dashes or exclamation marks.',
    '- Latency: wall time of `askWithTrace` in node 22; for the LLM router, wall time of one CLI call.',
    `- Hybrid: the rules decide when a refusal or help rule fires, the question is empty, or the top intent score is at least ${THRESHOLD}; otherwise the LLM's call for the same run is used. The first run's rules come from \`routes.first-run.json\`, recorded before the fix round with the first run's code.`,
    `- The first run is read from \`results.first-run.json\` and rescored with today's checks (the same checks as then, plus the current SPEC column). The router code measured is hashed (sha256 over \`src/engine/narrate.ts\` and the sorted \`src/advisor\` .ts files) and compared with the hash recorded when it was frozen before blind2 was opened.`,
    `- The hand set was written by the eval author from the catalog and SPEC 5, after reading the router, so it measures coverage and catches regressions. The blind sets were written by agents who never saw the router; their authors list the readings chosen where the spec leaves room, and every file read, in \`eval/BLIND.md\` and \`eval/BLIND2.md\`.`,
    '',
  );
  return L.join('\n');
}

// ---------- main ----------

async function main(): Promise<void> {
  const when = new Date();
  const t0 = performance.now();
  const { engine, db, meta } = await openNodeEngine();
  const loadMs = performance.now() - t0;
  const loaded = loadSets(meta, 'eval', ONLY);
  for (const p of loaded.problems) console.warn(`skipped ${p}`);
  const items = loaded.items.slice(0, LIMIT);
  const codeHash = routerHash();
  console.log(`Ask eval: ${items.length} questions from ${loaded.files.map((f) => `${f.file} (${f.items})`).join(', ')}, ${RUNS} runs each; data ${meta.version}, loaded in ${Math.round(loadMs)} ms; router ${codeHash.slice(0, 12)}${codeHash === FROZEN_ROUTER.sha256 ? ' (the frozen code)' : ' (NOT the frozen code)'}`);

  const c0 = cpus();
  const det = await runDeterministic(items, meta, engine, db);
  machine = { cores: c0.length, busyDuringRun: cpuBusy(c0, cpus()) };
  await db.close();

  let llm: LlmItem[] | null = null;
  if (!SKIP_LLM) {
    const r = await runLlm(items, meta);
    llm = r.llm;
    if (CALL_LLM && r.summary.called > 0) {
      mkdirSync('eval/.cache/llm', { recursive: true });
      appendFileSync(BATCH_LOG, JSON.stringify(r.summary) + '\n', 'utf8');
    }
    if (!llm.some((x) => x.preds.length === RUNS)) llm = null;
  }
  const batches = readBatches();
  const fr = loadFirstRun();

  const sets = [...new Set(items.map((i) => i.set))];
  const reports = sets.map((set) => {
    const f = loaded.files.find((x) => x.set === set);
    return setReport(set, f?.file ?? `eval/questions.${set}.jsonl`, f?.sha256 ?? '', det.filter((d) => d.item.set === set), llm ? llm.filter((x) => x.item.set === set) : null, fr, meta);
  });

  mkdirSync('docs/evals', { recursive: true });
  const results = {
    generatedAt: when.toISOString(),
    dataVersion: meta.version,
    runs: RUNS,
    routerSha256: codeHash,
    frozenRouter: FROZEN_ROUTER,
    files: loaded.files,
    skipped: loaded.problems,
    dataLoadMs: loadMs,
    machine,
    superseded: SUPERSEDED,
    sets: reports,
    llmBatches: batches,
    deterministic: det.map((d) => ({
      key: d.item.key,
      question: d.item.question,
      context: d.item.context,
      expect: d.item.expect,
      ...(SUPERSEDED[d.item.key] ? { expectCurrent: SUPERSEDED[d.item.key]!.expect } : {}),
      group: d.item.group,
      pass: d.preds.every((p) => p.check.pass),
      passWritten: d.preds.every((p) => p.written.pass),
      got: describeRouted(d.preds[0]!.routed, meta),
      check: d.preds[0]!.check,
      answerIds: d.preds.map((p) => p.id),
      deterministic: d.deterministic,
      grounded: d.grounded,
      groundingProblems: d.groundingProblems,
      kind: d.answers[0]!.kind,
      route: d.routeKind,
      topScore: d.topScore,
      rulesDecide: d.rules,
      call: d.answers[0]!.call,
      narrative: d.answers[0]!.narrative,
      ms: d.preds.map((p) => Math.round(p.ms * 10) / 10),
      cold: d.cold,
    })),
    llm: llm?.map((x) => ({
      key: x.item.key,
      question: x.item.question,
      expect: x.item.expect,
      prompt: PROMPT_VERSIONS[promptForSet(x.item.set)],
      runs: x.calls.map((c, i) => ({
        reply: c?.reply ?? null,
        // the raw text only when it did not parse; every raw reply is in eval/.cache/llm/
        raw: c && !c.reply ? c.raw : undefined,
        got: c ? describeRouted(c.routed, meta) : 'missing',
        pass: x.preds[i]?.check.pass ?? null,
        passWritten: x.preds[i]?.written.pass ?? null,
        id: c && !c.error ? routedId(c.routed, meta) : null,
        ms: c?.ms ?? null,
        apiMs: c?.apiMs ?? null,
        model: c?.model ?? null,
        error: c?.error ?? null,
      })),
    })) ?? null,
  };
  writeFileSync('docs/evals/results.json', JSON.stringify(results, null, 2) + '\n', 'utf8');
  writeFileSync('docs/evals/report.md', writeReport(meta, loaded, reports, det, llm, batches, when, codeHash), 'utf8');

  // ---- the compact summary the app shows on Data & method (shape read by web/src/views/ask/EvalSummary.tsx) ----
  const brief = (m: RouterMetrics) => ({
    /** what the counts below count: questions (run 1) or (question, run) pairs */
    countsPer: m.pooled ? 'question-run' : 'question',
    routingAccuracy: m.routingAccuracyRun1,
    rightInEveryRun: m.allRunsCorrect,
    answerSkillAccuracy: m.answers.skill,
    refusalCategoryAccuracy: m.refusalCategoryAccuracy,
    refusalPrecision: m.refusal.precision,
    refusalRecall: m.refusal.recall,
    refusalByCategory: Object.fromEntries(Object.entries(m.refusal.byCategory).map(([c, s]) => [c, { precision: s.precision.rate, recall: s.recall.rate }])),
    helpAccuracy: m.helpAccuracy,
    paraphraseConsistency: m.paraphrase.consistent,
    determinism: m.determinism,
    latencyMs: { p50: Math.round(m.latencyMs.p50), p95: Math.round(m.latencyMs.p95) },
  });
  const model = llm?.flatMap((x) => x.calls).find((c) => c?.model)?.model ?? null;
  const hybridBrief = (h: HybridReport | null) =>
    h ? { rulesFrom: h.rulesFrom, questionsToModel: h.viaModel, questions: h.questions, routingAccuracy: h.current.routingAccuracyRun1, pairsRight: h.current.routingAccuracy, determinism: h.current.determinism, determinismWithReplyCache: h.cached.determinism, latencyMs: { rulesP50: Math.round(h.rulesMs.p50), modelP50: Math.round(h.modelMs.p50) } } : null;
  // The app's headline (EvalSummary.tsx) reads the entry with id "blind" as the measure on questions nobody tuned
  // the rules for. Once a later blind set exists, that is its first run; the first blind set keeps its first run
  // (the reference, before the fixes) under the id "first blind", and its rerun after the fixes, which is not
  // blind, is nested under afterFixes. `file` always names the question file.
  const hasLaterBlind = reports.some((r) => r.set === 'blind2');
  const appId = (set: string) => (hasLaterBlind && set === 'blind2' ? 'blind' : hasLaterBlind && set === 'blind' ? 'first blind' : set);
  const appOrder = (set: string) => ['hand', 'blind2', 'blind'].indexOf(set);
  const ordered = [...reports].sort((a, b) => appOrder(a.set) - appOrder(b.set));
  const appSets = ordered.flatMap((r): Record<string, unknown>[] => {
    if (r.set === 'blind' && r.firstRun) {
      // the first blind set's first run, the reference; the rerun after the fixes is not blind
      const s = r.firstRun.stored;
      return [
        {
          set: appId(r.set),
          label: `${r.label} (${r.file}). First run, before the fix round, kept as the reference; the rules were then fixed against its misses`,
          file: r.file,
          sha256: r.firstRun.sha256,
          run: 'first',
          counts: r.counts,
          deterministic: { ...brief(s.deterministic), groundingPassRate: s.deterministic.grounding },
          llm: s.llm ? { model: s.llm.model ?? model, questionsScored: s.llm.complete, prompt: PROMPT_VERSIONS.v2, ...brief(s.llm) } : null,
          hybrid: hybridBrief(r.firstRun.hybrid),
          afterFixes: {
            note: 'The same file rerun after the fix round. Not blind: the fixes answer its first-run failures.',
            deterministic: { ...brief(r.deterministic), groundingPassRate: r.deterministic.grounding, routingAccuracyAsWritten: r.deterministic.written.routingAccuracyRun1 },
            hybrid: hybridBrief(r.hybrid),
          },
        },
      ];
    }
    return [
      {
        set: appId(r.set),
        label:
          r.set === 'hand'
            ? `${r.label}. The regression set, rerun after the fix round and scored against the current SPEC`
            : r.set === 'blind2'
              ? `${r.label} (${r.file}, the second blind set). First run: the honest measure of the current rules on new questions`
              : r.label,
        file: r.file,
        sha256: r.sha256,
        run: r.set === 'hand' ? 'after fixes' : 'first',
        counts: r.counts,
        deterministic: { ...brief(r.deterministic), groundingPassRate: r.deterministic.grounding, routingAccuracyAsWritten: r.deterministic.written.routingAccuracyRun1 },
        llm: r.llm ? { model, questionsScored: r.llm.complete, prompt: r.llm.promptVersion, ...brief(r.llm) } : null,
        hybrid: hybridBrief(r.hybrid),
      },
    ];
  });
  const app = {
    runDate: when.toISOString().slice(0, 10),
    generatedAt: when.toISOString(),
    dataVersion: meta.version,
    runs: RUNS,
    routerSha256: codeHash,
    note: 'Ratios are { n, d, rate }; rate is null when d is 0. routingAccuracy is run 1 (right kind, skill and expected fields), scored against the current SPEC; routingAccuracyAsWritten scores the files as written. rightInEveryRun counts questions right in all runs; determinism is the same answer id (and, for the deterministic router, the same narrative) in every run. Other counts are per question for the deterministic router, whose runs are identical, and per (question, run) for the LLM router (see countsPer). Set ids: "blind" is the first run of the latest blind set, the honest measure of the current rules (eval/questions.blind2.jsonl, written after the fix round); "first blind" is the first blind set (eval/questions.blind.jsonl): its first run, before the fix round, is the reference, and its rerun after the fixes, under afterFixes, is not blind. The file field of each entry names its question file. The LLM router routes only, so grounding does not apply to it; hybrid uses the rules when they are sure and the LLM otherwise. Details: docs/evals/report.md.',
    sets: appSets,
  };
  mkdirSync('web/public', { recursive: true });
  writeFileSync('web/public/evals.json', JSON.stringify(app, null, 2) + '\n', 'utf8');

  for (const r of reports) {
    const d = r.deterministic;
    console.log(
      `\n${r.set}: routing ${fmtRatio(d.routingAccuracyRun1)} (as written ${fmtRatio(d.written.routingAccuracyRun1)}), refusal P/R ${fmtPct(d.refusal.precision)}/${fmtPct(d.refusal.recall)}, help ${fmtRatio(d.helpAccuracy)}, paraphrase ${fmtRatio(d.paraphrase.consistent)}, determinism ${fmtRatio(d.determinism)}, grounding ${fmtRatio(d.grounding)}, p50 ${fmtMs(d.latencyMs.p50)}, p95 ${fmtMs(d.latencyMs.p95)}`,
    );
    if (r.llm) console.log(`${r.set} LLM (${r.llm.promptVersion}): run 1 ${fmtRatio(r.llm.routingAccuracyRun1)}, pooled ${fmtRatio(r.llm.routingAccuracy)}, same id in all runs ${fmtRatio(r.llm.determinism)}, p50 ${fmtMs(r.llm.latencyMs.p50)}`);
    if (r.hybrid) console.log(`${r.set} hybrid: run 1 ${fmtRatio(r.hybrid.current.routingAccuracyRun1)}, pooled ${fmtRatio(r.hybrid.current.routingAccuracy)}, to the model ${r.hybrid.viaModel}/${r.hybrid.questions}`);
    if (r.firstRun) console.log(`${r.set} first run: ${fmtRatio(r.firstRun.stored.deterministic.routingAccuracyRun1)} as written, ${fmtRatio(r.firstRun.current.routingAccuracyRun1)} current SPEC${r.firstRun.hybrid ? `; hybrid with first-run rules ${fmtRatio(r.firstRun.hybrid.current.routingAccuracyRun1)}` : ''}`);
  }
  console.log('\nwrote docs/evals/report.md, docs/evals/results.json, web/public/evals.json');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
