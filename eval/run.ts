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
 * and the same routing metrics for the LLM router (eval/llm-router.ts), read from its cache.
 *
 * Writes docs/evals/report.md, docs/evals/results.json and web/public/evals.json (the summary the app shows).
 *
 *   npm run eval                      deterministic router; LLM router from the cache only (no model calls)
 *   npm run eval -- --llm             also call the model for (question, run) pairs not in the cache
 *   npm run eval -- --no-llm          skip the LLM router
 *   options: --runs 3, --sets hand,blind, --limit N
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { askWithTrace } from '../src/advisor/ask';
import { groundingCheck } from '../src/advisor/grounding';
import { route } from '../src/advisor/router';
import { openNodeEngine } from '../src/engine/node-data';
import type { Answer, AskContext, DataMeta } from '../src/engine/types';
import { check, describeExpect, describeRouted, expectKind, REFUSAL_CATEGORIES, routedFromAnswer, routedId, toAskContext, type Check, type Routed } from './expect';
import { fmtMs, fmtPct, fmtRatio, loadSets, percentile, ratio, type EvalItem, type LoadedSets, type Ratio } from './lib';
import { BATCH_LOG, DEFAULT_MODEL, PROMPT_VERSION, routeBatch, userPrompt, type BatchSummary, type LlmCall } from './llm-router';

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

const SET_LABELS: Record<string, string> = {
  hand: 'the eval author, from the catalog and SPEC 5, after reading the router',
  blind: 'another agent, who never saw the router',
};

// ---------- per question results ----------

interface Pred {
  routed: Routed;
  check: Check;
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

// ---------- metrics, the same for both routers ----------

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

/**
 * Routing metrics. `pooled` scores every run (the LLM router, whose runs differ); otherwise run 1 stands for
 * the question (the deterministic router, whose runs are checked to be identical by `determinism`).
 */
function metrics(items: { item: EvalItem; preds: Pred[] }[], runs: number, pooled: boolean, sameAcrossRuns: (x: { item: EvalItem; preds: Pred[] }) => boolean, latencies: number[]): RouterMetrics {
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
  const groups = new Map<string, { item: EvalItem; preds: Pred[] }[]>();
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

// ---------- the deterministic router ----------

async function runDeterministic(items: EvalItem[], meta: DataMeta, engine: Parameters<typeof askWithTrace>[0], db: { log: { label: string }[] }): Promise<DetItem[]> {
  const out: DetItem[] = [];
  for (const item of items) {
    const ctx = toAskContext(item.context, meta);
    const r0 = performance.now();
    route(item.question, ctx, meta);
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
      preds.push({ routed, check: check(item.expect, routed, ctx, meta, true), id: answer.answerId, ms });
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
      preds.push({ routed: c.routed, check: check(item.expect, c.routed, ctx, meta, false), id: routedId(c.routed, meta), ms: c.ms });
    }
    return { item, ctx, preds, calls: list, missing };
  });
  return { llm, summary };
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

// ---------- report ----------

interface SetReport {
  set: string;
  file: string;
  label: string;
  counts: { questions: number; answers: number; refusals: number; help: number; groups: number };
  deterministic: RouterMetrics & {
    grounding: Ratio;
    groundingAll: Ratio;
    routeMs: { p50: number; p95: number };
    coldMs: { p50: number; n: number };
    warmMs: { p50: number; p95: number; n: number };
  };
  llm: (RouterMetrics & { complete: number; missingCalls: number; apiMs: { p50: number; p95: number }; replies: number; sameRawAllRuns: Ratio; costUsd: number }) | null;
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

function setReport(set: string, file: string, det: DetItem[], llm: LlmItem[] | null): SetReport {
  const ms = det.flatMap((d) => d.preds.map((p) => p.ms));
  const cold = det.flatMap((d) => d.preds.filter((_, i) => d.cold[i]).map((p) => p.ms));
  const warm = det.flatMap((d) => d.preds.filter((_, i) => !d.cold[i]).map((p) => p.ms));
  const answered = det.filter((d) => d.answers[0]!.kind === 'answer');
  const base = metrics(det, RUNS, false, (x) => (x as DetItem).deterministic, ms);
  const report: SetReport = {
    set,
    file,
    label: SET_LABELS[set] ?? set,
    counts: counts(det.map((d) => d.item)),
    deterministic: {
      ...base,
      grounding: ratio(answered.filter((d) => d.grounded).length, answered.length),
      groundingAll: ratio(det.filter((d) => d.grounded).length, det.length),
      routeMs: { p50: percentile(det.map((d) => d.routeMs), 50), p95: percentile(det.map((d) => d.routeMs), 95) },
      coldMs: { p50: percentile(cold, 50), n: cold.length },
      warmMs: { p50: percentile(warm, 50), p95: percentile(warm, 95), n: warm.length },
    },
    llm: null,
  };
  if (llm) {
    const complete = llm.filter((x) => x.preds.length === RUNS);
    if (complete.length) {
      const made = complete.flatMap((x) => x.calls);
      const lat = made.map((c) => c.ms).filter((x) => Number.isFinite(x));
      const m = metrics(complete, RUNS, true, (x) => new Set(x.preds.map((p) => p.id)).size === 1, lat);
      report.llm = {
        ...m,
        complete: complete.length,
        missingCalls: llm.reduce((s, x) => s + x.missing, 0),
        apiMs: { p50: percentile(made.map((c) => c.apiMs ?? Number.NaN).filter(Number.isFinite), 50), p95: percentile(made.map((c) => c.apiMs ?? Number.NaN).filter(Number.isFinite), 95) },
        replies: made.length,
        sameRawAllRuns: ratio(complete.filter((x) => new Set(x.calls.map((c) => c.raw.trim())).size === 1).length, complete.length),
        costUsd: made.reduce((s, c) => s + (c.costUsd ?? 0), 0),
      };
    }
  }
  return report;
}

function cell(r: Ratio): string {
  return fmtRatio(r);
}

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

function writeReport(meta: DataMeta, loaded: LoadedSets, reports: SetReport[], det: DetItem[], llm: LlmItem[] | null, batches: BatchSummary[], when: Date): string {
  const L: string[] = [];
  const years = `${Math.min(...meta.years)} to ${meta.latestYear}`;
  L.push('# Ask evaluation', '');
  L.push(
    `Generated by \`npm run eval\` on ${when.toISOString().slice(0, 10)}. Data version \`${meta.version}\` (CMS Medicare Part D, GLP-1/GIP class, ${years}). Every question is asked ${RUNS} times through \`ask()\` on the real engine in node (DuckDB 2.0.1 on the shipped Parquet), exactly as the app asks it.`,
    '',
  );
  L.push('| Set | Written by | File (sha256, first 12) | Questions | Answers | Refusals | Help | Paraphrase groups |', '|---|---|---|---|---|---|---|---|');
  for (const r of reports) {
    const f = loaded.files.find((x) => x.set === r.set);
    L.push(`| ${r.set} | ${r.label} | \`${r.file}\` (\`${f?.sha256.slice(0, 12) ?? '?'}\`) | ${r.counts.questions} | ${r.counts.answers} | ${r.counts.refusals} | ${r.counts.help} | ${r.counts.groups} |`);
  }
  L.push('');
  if (reports.some((r) => r.set === 'blind')) {
    L.push(
      'The blind set is reported as its first run, unchanged: its author never saw the router, and no question or expectation in it was edited after these results were seen. The hash above names the exact file scored.',
      '',
    );
  }
  if (loaded.problems.length) {
    L.push(`Lines skipped because they could not be scored: ${loaded.problems.map((p) => `\`${esc(p)}\``).join('; ')}.`, '');
  }

  // ---- summary: every figure below comes from this run ----
  L.push('## Summary', '');
  for (const r of reports) {
    const d = r.deterministic;
    L.push(
      `- **${r.set}, deterministic router**: ${fmtRatio(d.routingAccuracyRun1)} routed right; the same answer id and narrative in all ${RUNS} runs for ${fmtRatio(d.determinism)} questions; ${fmtRatio(d.paraphrase.consistent)} paraphrase groups got one answer id; ${fmtRatio(d.grounding)} answers passed the grounding check; ${fmtMs(d.latencyMs.p50)} p50 and ${fmtMs(d.latencyMs.p95)} p95 per question, SQL included (routing alone ${fmtMs(d.routeMs.p50)} p50).`,
    );
    if (r.llm) {
      const x = r.llm;
      const changed = x.questions - x.determinism.n;
      L.push(
        `- **${r.set}, LLM router**: ${fmtRatio(x.routingAccuracy)} (question, run) pairs routed right; the same answer id in all ${RUNS} runs for ${fmtRatio(x.determinism)} questions${changed ? `, so ${changed} ${changed === 1 ? 'question' : 'questions'} got a different call on a repeat of the identical prompt` : ''}; ${fmtRatio(x.paraphrase.consistent)} paraphrase groups got one answer id in run 1; ${fmtMs(x.latencyMs.p50)} p50 and ${fmtMs(x.latencyMs.p95)} p95 to route alone.`,
      );
    }
  }
  L.push(
    '',
    'Failing items are listed below with expected and actual; [issues.md](issues.md) has a diagnosis for each router miss.',
    '',
  );

  // ---- deterministic router ----
  L.push('## Deterministic router', '');
  const head = `| Metric | ${reports.map((r) => r.set).join(' | ')} |`;
  const sep = `|---|${reports.map(() => '---').join('|')}|`;
  L.push(head, sep);
  const row = (name: string, f: (r: SetReport) => string) => L.push(`| ${name} | ${reports.map(f).join(' | ')} |`);
  row('Routing accuracy: right kind, skill and every expected field', (r) => cell(r.deterministic.routingAccuracyRun1));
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
  L.push('Refusals by category (precision: refusals of that category that were right; recall: questions of that category refused with it):', '');
  L.push(`| Category | ${reports.map((r) => `${r.set} expected | ${r.set} precision | ${r.set} recall`).join(' | ')} |`, `|---|${reports.map(() => '---|---|---').join('|')}|`);
  for (const c of REFUSAL_CATEGORIES) {
    L.push(`| ${c} | ${reports.map((r) => { const s = r.deterministic.refusal.byCategory[c]!; return `${s.expected} | ${fmtRatio(s.precision)} | ${fmtRatio(s.recall)}`; }).join(' | ')} |`);
  }
  L.push('');

  // ---- failing items ----
  L.push('### Failing items', '');
  for (const r of reports) {
    const rows = det.filter((d) => d.item.set === r.set);
    const fails = rows.filter((d) => !d.preds.every((p) => p.check.pass) || !d.deterministic || !d.grounded);
    L.push(`**${r.set}**: ${fails.length ? `${fails.length} of ${rows.length}` : `none of ${rows.length}`}`, '');
    if (fails.length) {
      L.push('| Item | Question (context) | Expected | Actual | Difference |', '|---|---|---|---|---|');
      for (const d of fails) {
        const p = d.preds[0]!;
        const why: string[] = [];
        if (!p.check.pass) why.push(p.check.targetOk ? fieldDiff(p.check) : p.check.kindOk ? 'wrong skill or category' : 'wrong kind');
        if (!d.deterministic) why.push(`answers differ across runs: ${[...new Set(d.answers.map((a) => a.answerId))].join(', ')}`);
        if (!d.grounded) why.push(`grounding: ${d.groundingProblems.slice(0, 3).join('; ')}`);
        L.push(`| \`${d.item.id}\` | ${esc(d.item.question)} (${contextText(d.item)}) | ${esc(describeExpect(d.item.expect))} | ${esc(describeRouted(p.routed, meta))} | ${esc(why.join('; '))} |`);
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

  // ---- LLM router ----
  L.push('## LLM router comparison', '');
  const withLlm = reports.filter((r) => r.llm);
  if (!llm || !withLlm.length) {
    L.push('Not run yet. `npx tsx eval/llm-router.ts --runs 3` routes every question with the headless Claude CLI 3 times (cached in `eval/.cache/llm/`); `npm run eval` then reads the cache.', '');
  } else {
    const model = llm.flatMap((x) => x.calls).find((c) => c?.model)?.model ?? 'unknown';
    L.push(
      `The same questions, routed by a language model: \`claude -p\` (the Claude Code CLI, headless) at its default settings, model \`${model}\`, prompt \`${PROMPT_VERSION}\`. The model gets the skill catalog from \`src/advisor/catalog.ts\`, the refusal categories, the semantic vocabulary, the rules SPEC 5 states (context defaults, "this year" is ${meta.latestYear}, molecules to brands) and the context, and replies with one JSON object. \`expect.ts\` turns the reply into the call the app would run, and the same checks score it. It routes only: it runs no SQL and writes no narrative, so grounding does not apply. Each question is asked ${RUNS} times as separate calls (no caching between runs). In the table, LLM accuracy counts every run; the deterministic router counts each question once, since its runs are identical (the determinism row checks that).`,
      '',
    );
    L.push(`| Metric | ${withLlm.map((r) => `${r.set}: deterministic | ${r.set}: LLM`).join(' | ')} |`, `|---|${withLlm.map(() => '---|---').join('|')}|`);
    const both = (name: string, f: (m: RouterMetrics) => string, g?: (r: SetReport) => string) => L.push(`| ${name} | ${withLlm.map((r) => `${f(r.deterministic)} | ${g ? g(r) : f(r.llm!)}`).join(' | ')} |`);
    both('Questions scored', (m) => String(m.questions));
    both('Routing accuracy (deterministic: per question; LLM: every run counted)', (m) => cell(m.routingAccuracy));
    both('Routing accuracy, run 1 only', (m) => cell(m.routingAccuracyRun1));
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
    // reading the comparison: totals over the sets both routers ran on, every figure computed
    {
      const sum = (f: (r: SetReport) => Ratio) => withLlm.reduce((s, r) => ({ n: s.n + f(r).n, d: s.d + f(r).d }), { n: 0, d: 0 });
      const detRight = sum((r) => r.deterministic.routingAccuracyRun1);
      const detSame = sum((r) => r.deterministic.determinism);
      const llmPairs = sum((r) => r.llm!.routingAccuracy);
      const llmRun1 = sum((r) => r.llm!.routingAccuracyRun1);
      const llmSame = sum((r) => r.llm!.determinism);
      const llmCost = withLlm.reduce((s, r) => s + r.llm!.costUsd, 0);
      const llmReplies = withLlm.reduce((s, r) => s + r.llm!.replies, 0);
      const flips = llmSame.d - llmSame.n;
      const blind = withLlm.find((r) => r.set === 'blind');
      const lines = [
        `Reading the comparison. Over ${withLlm.map((r) => r.set).join(' and ')}, the deterministic router routed ${fmtRatio(ratio(detRight.n, detRight.d))} questions right and gave the same answer id and narrative in every run for ${fmtRatio(ratio(detSame.n, detSame.d))}, by construction and as measured. The LLM router routed ${fmtRatio(ratio(llmPairs.n, llmPairs.d))} (question, run) pairs right (${fmtRatio(ratio(llmRun1.n, llmRun1.d))} in run 1) and gave the same call in all ${RUNS} runs for ${fmtRatio(ratio(llmSame.n, llmSame.d))} questions${flips ? `: ${flips} ${flips === 1 ? 'question' : 'questions'} got a different answer when the identical prompt was sent again` : ''}.`,
      ];
      if (blind) {
        const d = blind.deterministic.routingAccuracyRun1;
        const l = blind.llm!.routingAccuracyRun1;
        lines.push(
          `On the blind set, the better test of new phrasings, the LLM router got ${l.n} of ${l.d} right in run 1 against ${d.n} of ${d.d} for the deterministic router; issues.md diagnoses each deterministic miss.`,
        );
      }
      const detRoute = withLlm.map((r) => r.deterministic.routeMs.p50);
      lines.push(
        `Routing one question costs the deterministic router ${fmtMs(Math.max(...detRoute))} p50 and nothing; the LLM router ${fmtMs(percentile(withLlm.flatMap((r) => [r.llm!.latencyMs.p50]), 50))} p50 and about $${(llmCost / Math.max(1, llmReplies)).toFixed(4)} per call at list price, before any SQL runs.`,
      );
      L.push(lines.join(' '), '');
    }
    L.push('LLM refusals by category, all runs pooled:', '');
    L.push(`| Category | ${withLlm.map((r) => `${r.set} precision | ${r.set} recall`).join(' | ')} |`, `|---|${withLlm.map(() => '---|---').join('|')}|`);
    for (const c of REFUSAL_CATEGORIES) L.push(`| ${c} | ${withLlm.map((r) => `${fmtRatio(r.llm!.refusal.byCategory[c]!.precision)} | ${fmtRatio(r.llm!.refusal.byCategory[c]!.recall)}`).join(' | ')} |`);
    L.push('');
    const real = batches.filter((b) => b.called > 0);
    if (real.length) {
      L.push('LLM batches that called the model:', '');
      L.push('| Started | Sets | Questions x runs | Calls made | From cache | Retries | Failed | Wall time | Call p50 / p95 | Cost | Stopped |', '|---|---|---|---|---|---|---|---|---|---|---|');
      for (const b of real) {
        L.push(`| ${b.startedAt.slice(0, 16).replace('T', ' ')} UTC | ${b.sets.join(', ')} | ${b.questions} x ${b.runs} | ${b.called} | ${b.cached} | ${b.retries} | ${b.failed} | ${fmtMs(b.wallMs)} | ${fmtMs(b.callMsP50)} / ${fmtMs(b.callMsP95)} | $${b.costUsd.toFixed(2)} | ${b.stopReason ? esc(b.stopReason) : 'no'} |`);
      }
      const total = real.reduce((s, b) => ({ called: s.called + b.called, wallMs: s.wallMs + b.wallMs, costUsd: s.costUsd + b.costUsd, failed: s.failed + b.failed }), { called: 0, wallMs: 0, costUsd: 0, failed: 0 });
      L.push('', `In all: ${total.called} model calls in ${fmtMs(total.wallMs)} of wall time at 4 at a time, ${total.failed} failed, $${total.costUsd.toFixed(2)} at list price (the CLI runs on a subscription; this is its own list price estimate). The first batch is the 3 question check that the wiring works.`, '');
    }
    // the same prompt in two sets is one cache entry per run, so those replies are shared
    const seenPrompt = new Map<string, string>();
    for (const x of llm) {
      const p = userPrompt(x.item.question, x.ctx, meta);
      const first = seenPrompt.get(p);
      if (first === undefined) seenPrompt.set(p, x.item.key);
      else if (first.split(':')[0] !== x.item.set) L.push(`- \`${x.item.key}\` has the same prompt as \`${first}\` (question and context), so the two share their ${RUNS} cached replies.`);
    }
    if (L[L.length - 1]!.startsWith('- `')) L.push('', 'These are the catalog\'s example questions, which both set authors used in the same context; a "From cache" count above is these shared replies.', '');
    L.push('### LLM router: items wrong or inconsistent in any run', '');
    for (const r of withLlm) {
      const rows = llm.filter((x) => x.item.set === r.set && x.preds.length === RUNS && (!x.preds.every((p) => p.check.pass) || new Set(x.preds.map((p) => p.id)).size > 1));
      L.push(`**${r.set}**: ${rows.length} of ${r.llm!.complete}`, '');
      if (rows.length) {
        L.push('| Item | Question (context) | Expected | LLM runs |', '|---|---|---|---|');
        for (const x of rows) {
          const runs = x.preds.map((p, i) => `${i + 1}: ${p.check.pass ? 'ok' : 'miss'} ${esc(describeRouted(p.routed, meta))}`).join('<br>');
          L.push(`| \`${x.item.id}\` | ${esc(x.item.question)} (${contextText(x.item)}) | ${esc(describeExpect(x.item.expect))} | ${runs} |`);
        }
        L.push('');
      }
      const broken = r.llm!.paraphrase.broken;
      if (broken.length) L.push(`Paraphrase groups split in run 1: ${broken.map((g) => `\`${g.split(':')[1]}\``).join(', ')}.`, '');
    }
  }

  // ---- method ----
  L.push('## Method', '');
  L.push(
    '- Question files: `eval/questions.<set>.jsonl`, one JSON object per line: `{ id, question, context: { brand, year, geo }, expect, group }`. `expect` is `{ skill, ...fields }`, `{ refusal: category }` or `{ help: true }` in a semantic vocabulary (`brand`, `geo`, `year`, `baseYear`, `minDecile`, `factor`, `direction`, `pid`) that someone who never saw the router can write; only the fields given are checked. The hand set may also give `note`, a phrase the answer notes must contain (deterministic router only).',
    '- `eval/expect.ts` is the one mapping from that vocabulary to the router\'s canonical params and Answer fields (for example `baseYear` is `params.from` for share_trend, `params.baseYear` for drift and missed, and `year - 1` for the skills that compare a year with the one before). Both routers are scored through it.',
    '- Routing accuracy: the answer kind is right; for an answer the skill and every expected field match; for a refusal the category matches. Refusal precision and recall count "refused or not"; the category table splits them by category.',
    '- Paraphrase consistency: every group of two or more questions must get one answer id (`answerId`: FNV-1a 64 of skill, canonical params and data version). For the LLM router the id is computed the same way from the call its reply maps to.',
    `- Determinism: each question is asked ${RUNS} times on one engine; the deterministic router must return the same answer id and the same narrative every time (progress lines and timings are allowed to differ). For the LLM router: the same answer id in every run.`,
    '- Grounding: `groundingCheck(answer, trace)` from `src/advisor/grounding.ts` on every run: every number in the narrative is listed, renders its value, and its source path resolves to that value in the skill result; the text has no NaN, undefined, unfilled slots, dashes or exclamation marks.',
    '- Latency: wall time of `askWithTrace` in node 22; for the LLM router, wall time of one CLI call.',
    `- The hand set was written by the eval author from the catalog and SPEC 5, after reading the router, so it measures coverage and catches regressions. The blind set was written by another agent who never saw the router, and is the better estimate of how Ask does on new phrasings${existsSync('eval/BLIND.md') ? '; its author lists the readings chosen where the spec leaves room, and every file read, in `eval/BLIND.md`' : ''}.`,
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
  console.log(`Ask eval: ${items.length} questions from ${loaded.files.map((f) => `${f.file} (${f.items})`).join(', ')}, ${RUNS} runs each; data ${meta.version}, loaded in ${Math.round(loadMs)} ms`);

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

  const sets = [...new Set(items.map((i) => i.set))];
  const reports = sets.map((set) =>
    setReport(
      set,
      loaded.files.find((f) => f.set === set)?.file ?? `eval/questions.${set}.jsonl`,
      det.filter((d) => d.item.set === set),
      llm ? llm.filter((x) => x.item.set === set) : null,
    ),
  );

  mkdirSync('docs/evals', { recursive: true });
  const results = {
    generatedAt: when.toISOString(),
    dataVersion: meta.version,
    runs: RUNS,
    files: loaded.files,
    skipped: loaded.problems,
    dataLoadMs: loadMs,
    machine,
    sets: reports,
    llmBatches: batches,
    deterministic: det.map((d) => ({
      key: d.item.key,
      question: d.item.question,
      context: d.item.context,
      expect: d.item.expect,
      group: d.item.group,
      pass: d.preds.every((p) => p.check.pass),
      got: describeRouted(d.preds[0]!.routed, meta),
      check: d.preds[0]!.check,
      answerIds: d.preds.map((p) => p.id),
      deterministic: d.deterministic,
      grounded: d.grounded,
      groundingProblems: d.groundingProblems,
      kind: d.answers[0]!.kind,
      call: d.answers[0]!.call,
      narrative: d.answers[0]!.narrative,
      ms: d.preds.map((p) => Math.round(p.ms * 10) / 10),
      cold: d.cold,
    })),
    llm: llm?.map((x) => ({
      key: x.item.key,
      question: x.item.question,
      expect: x.item.expect,
      runs: x.calls.map((c, i) => ({
        reply: c?.reply ?? null,
        // the raw text only when it did not parse; every raw reply is in eval/.cache/llm/
        raw: c && !c.reply ? c.raw : undefined,
        got: c ? describeRouted(c.routed, meta) : 'missing',
        pass: x.preds[i]?.check.pass ?? null,
        id: c && !c.error ? routedId(c.routed, meta) : null,
        ms: c?.ms ?? null,
        apiMs: c?.apiMs ?? null,
        model: c?.model ?? null,
        error: c?.error ?? null,
      })),
    })) ?? null,
  };
  writeFileSync('docs/evals/results.json', JSON.stringify(results, null, 2) + '\n', 'utf8');
  writeFileSync('docs/evals/report.md', writeReport(meta, loaded, reports, det, llm, batches, when), 'utf8');

  // the compact summary the app shows on Data & method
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
  const app = {
    runDate: when.toISOString().slice(0, 10),
    generatedAt: when.toISOString(),
    dataVersion: meta.version,
    runs: RUNS,
    note: 'Ratios are { n, d, rate }; rate is null when d is 0. routingAccuracy is run 1 (right kind, skill and expected fields); rightInEveryRun counts questions right in all runs; determinism is the same answer id (and, for the deterministic router, the same narrative) in every run. Other counts are per question for the deterministic router, whose runs are identical, and per (question, run) for the LLM router (see countsPer). The LLM router routes only, so grounding does not apply to it. Details: docs/evals/report.md.',
    sets: reports.map((r) => ({
      set: r.set,
      label: r.label,
      file: r.file,
      sha256: loaded.files.find((f) => f.set === r.set)?.sha256 ?? null,
      counts: r.counts,
      deterministic: { ...brief(r.deterministic), groundingPassRate: r.deterministic.grounding },
      llm: r.llm ? { model: llm?.flatMap((x) => x.calls).find((c) => c?.model)?.model ?? null, questionsScored: r.llm.complete, ...brief(r.llm) } : null,
    })),
  };
  mkdirSync('web/public', { recursive: true });
  writeFileSync('web/public/evals.json', JSON.stringify(app, null, 2) + '\n', 'utf8');

  for (const r of reports) {
    const d = r.deterministic;
    console.log(
      `\n${r.set}: routing ${fmtRatio(d.routingAccuracyRun1)}, refusal P/R ${fmtPct(d.refusal.precision)}/${fmtPct(d.refusal.recall)}, help ${fmtRatio(d.helpAccuracy)}, paraphrase ${fmtRatio(d.paraphrase.consistent)}, determinism ${fmtRatio(d.determinism)}, grounding ${fmtRatio(d.grounding)}, p50 ${fmtMs(d.latencyMs.p50)}, p95 ${fmtMs(d.latencyMs.p95)}`,
    );
    if (r.llm) console.log(`${r.set} LLM: routing (pooled) ${fmtRatio(r.llm.routingAccuracy)}, same id in all runs ${fmtRatio(r.llm.determinism)}, paraphrase ${fmtRatio(r.llm.paraphrase.consistent)}, p50 ${fmtMs(r.llm.latencyMs.p50)}`);
  }
  console.log('\nwrote docs/evals/report.md, docs/evals/results.json, web/public/evals.json');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
