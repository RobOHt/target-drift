/**
 * npm run eval: the Ask evaluation (SPEC 7).
 *
 * For every question in eval/questions.*.jsonl, on the real engine and data in node:
 *   routing accuracy     right kind, skill and expected params (refusal category, help)
 *   refusal precision and recall
 *   paraphrase consistency   every group of paraphrases gets one answer id
 *   determinism          3 runs give the same answer id and narrative
 *   grounding            every answer passes groundingCheck with its trace
 *   latency              p50 and p95 per answer in node, cold (first use of a brand and year) and warm
 * and, with --llm, the same routing measured for an LLM router (eval/llm-router.ts) over 3 runs each.
 *
 * Writes docs/evals/results.json and docs/evals/report.md.
 *
 *   npm run eval                  deterministic router only
 *   npm run eval -- --llm         also the LLM router (calls the Claude CLI for uncached questions)
 *   npm run eval -- --llm-cached  also the LLM router, cache only (no calls)
 *   options: --runs 3, --limit N, --model claude-sonnet-5-5
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { askWithTrace } from '../src/advisor/ask';
import { groundingCheck } from '../src/advisor/grounding';
import { route } from '../src/advisor/router';
import { createEngine } from '../src/engine/engine';
import { openNodeData } from '../src/engine/node-data';
import type { Answer, DataMeta } from '../src/engine/types';
import { expectedKind, loadItems, matches, pct, percentile, routedKey, toAskContext, type EvalItem, type Routed } from './lib';
import { DEFAULT_MODEL, llmRoute, PROMPT_VERSION } from './llm-router';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const RUNS = Number(arg('runs') ?? 3);
const LIMIT = arg('limit') ? Number(arg('limit')) : Infinity;
const WITH_LLM = flag('llm') || flag('llm-cached');
const LLM_OFFLINE = flag('llm-cached');
const MODEL = arg('model') ?? DEFAULT_MODEL;

interface DetRow {
  id: string;
  set: string;
  group: string;
  question: string;
  expected: EvalItem['expect'];
  got: Routed;
  correct: boolean;
  answerIds: string[];
  deterministic: boolean;
  grounded: boolean;
  groundingProblems: string[];
  ms: number[];
  routeMs: number;
  narrative: string;
}

interface LlmRow {
  id: string;
  runs: Routed[];
  correct: boolean[];
  consistent: boolean;
  ms: number[];
  costUsd: number;
}

function routedOf(a: Answer): Routed {
  if (a.kind === 'answer' && a.call) return { kind: 'answer', skill: a.call.skill, params: a.call.params };
  if (a.kind === 'refusal' && a.refusal) return { kind: 'refusal', category: a.refusal.category };
  return { kind: 'help' };
}

function refusalScores(rows: { expected: EvalItem['expect']; got: Routed }[]) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let categoryRight = 0;
  for (const r of rows) {
    const want = 'refusal' in r.expected;
    const got = r.got.kind === 'refusal';
    if (want && got) {
      tp++;
      if (r.got.kind === 'refusal' && 'refusal' in r.expected && r.got.category === r.expected.refusal) categoryRight++;
    } else if (got) fp++;
    else if (want) fn++;
  }
  return { tp, fp, fn, categoryRight, precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1 };
}

/** Groups with two or more items: consistent when every item got the same answer (by key). */
function groupConsistency(items: EvalItem[], keyOf: (id: string) => string | null) {
  const groups = new Map<string, string[]>();
  for (const it of items) groups.set(it.group, [...(groups.get(it.group) ?? []), it.id]);
  const multi = [...groups.entries()].filter(([, ids]) => ids.length > 1);
  const broken: string[] = [];
  for (const [g, ids] of multi) {
    const keys = new Set(ids.map(keyOf));
    if (keys.size !== 1 || keys.has(null)) broken.push(g);
  }
  return { groups: multi.length, consistent: multi.length - broken.length, broken };
}

function ms(x: number): string {
  return Number.isFinite(x) ? `${Math.round(x)} ms` : 'n/a';
}

async function main(): Promise<void> {
  const items = loadItems().slice(0, LIMIT);
  const t0 = performance.now();
  const { db, meta } = await openNodeData();
  const engine = createEngine(db, meta);
  const loadMs = performance.now() - t0;

  // ---------- deterministic router, RUNS times per question ----------
  const det: DetRow[] = [];
  // cold: the answer had to build a feature table first (seen in the query log); warm: everything else
  const cold: number[] = [];
  const warm: number[] = [];
  const warmBySkill = new Map<string, number[]>();
  for (const it of items) {
    const ctx = toAskContext(it.context);
    const r0 = performance.now();
    route(it.question, ctx, meta);
    const routeMs = performance.now() - r0;
    const answers: Answer[] = [];
    const times: number[] = [];
    let grounding = { ok: true, problems: [] as string[] };
    for (let run = 0; run < RUNS; run++) {
      const mark = db.log[db.log.length - 1];
      const { answer, trace } = await askWithTrace(engine, it.question, ctx);
      const ran = mark ? db.log.slice(db.log.lastIndexOf(mark) + 1) : db.log.slice();
      answers.push(answer);
      times.push(answer.ms);
      if (ran.some((e) => e.label.startsWith('features '))) cold.push(answer.ms);
      else {
        warm.push(answer.ms);
        const k = answer.call?.skill ?? answer.kind;
        warmBySkill.set(k, [...(warmBySkill.get(k) ?? []), answer.ms]);
      }
      if (run === 0) {
        const g = groundingCheck(answer, trace.grounding);
        grounding = { ok: g.ok, problems: g.problems };
      }
    }
    const first = answers[0]!;
    const got = routedOf(first);
    det.push({
      id: it.id,
      set: it.set,
      group: it.group,
      question: it.question,
      expected: it.expect,
      got,
      correct: matches(it.expect, got),
      answerIds: answers.map((a) => a.answerId),
      deterministic: answers.every((a) => a.answerId === first.answerId && a.narrative === first.narrative),
      grounded: grounding.ok,
      groundingProblems: grounding.problems,
      ms: times,
      routeMs,
      narrative: first.narrative,
    });
    process.stdout.write(`${it.id} ${det[det.length - 1]!.correct ? 'ok ' : 'MISS'} ${routedKey(got)}\n`);
  }
  await db.close();

  // ---------- LLM router ----------
  let llm: LlmRow[] | null = null;
  if (WITH_LLM) {
    llm = [];
    for (const it of items) {
      const ctx = toAskContext(it.context);
      const runs: Routed[] = [];
      const times: number[] = [];
      let cost = 0;
      for (let run = 0; run < RUNS; run++) {
        try {
          const r = await llmRoute(it.question, ctx, meta, run, { model: MODEL, offline: LLM_OFFLINE });
          runs.push(r.routed);
          if (!r.cached || r.ms) times.push(r.ms);
          cost += r.costUsd ?? 0;
        } catch (e) {
          runs.push({ kind: 'error', message: String((e as Error).message) });
        }
      }
      llm.push({ id: it.id, runs, correct: runs.map((r) => matches(it.expect, r)), consistent: new Set(runs.map(routedKey)).size === 1, ms: times, costUsd: cost });
      process.stdout.write(`llm ${it.id} ${runs.map((r) => (matches(it.expect, r) ? 'ok' : 'miss')).join(' ')}\n`);
    }
  }

  // ---------- metrics ----------
  const answerItems = det.filter((r) => 'skill' in r.expected);
  const answered = det.filter((r) => r.got.kind === 'answer');
  const refusal = refusalScores(det);
  const detGroups = groupConsistency(items, (id) => det.find((r) => r.id === id)?.answerIds[0] ?? null);
  const allMs = det.flatMap((r) => r.ms);
  const routeMs = det.map((r) => r.routeMs);
  const byKind = (kind: string) => det.filter((r) => expectedKind(r.expected) === kind);
  const bySkill = new Map<string, DetRow[]>();
  for (const r of det) {
    const k = 'skill' in r.expected ? r.expected.skill : 'refusal' in r.expected ? `refusal: ${r.expected.refusal}` : 'help';
    bySkill.set(k, [...(bySkill.get(k) ?? []), r]);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    dataVersion: meta.version,
    questions: det.length,
    sets: [...new Set(items.map((i) => i.set))],
    runs: RUNS,
    deterministic: {
      routingAccuracy: det.filter((r) => r.correct).length / det.length,
      correct: det.filter((r) => r.correct).length,
      answerAccuracy: answerItems.filter((r) => r.correct).length / Math.max(1, answerItems.length),
      refusal,
      paraphraseGroups: detGroups,
      determinism: det.filter((r) => r.deterministic).length / det.length,
      groundingPassRate: answered.filter((r) => r.grounded).length / Math.max(1, answered.length),
      groundingAll: det.filter((r) => r.grounded).length / det.length,
      latencyMs: {
        p50: percentile(allMs, 50),
        p95: percentile(allMs, 95),
        max: Math.max(...allMs),
        coldP50: percentile(cold, 50),
        warmP50: percentile(warm, 50),
        warmP95: percentile(warm, 95),
        routeP50: percentile(routeMs, 50),
        routeP95: percentile(routeMs, 95),
        dataLoad: loadMs,
        coldCount: cold.length,
      },
      warmBySkill: Object.fromEntries(
        [...warmBySkill.entries()].sort().map(([k, v]) => [k, { n: v.length, p50: percentile(v, 50), p95: percentile(v, 95) }]),
      ),
    },
    llm: llm
      ? {
          model: MODEL,
          promptVersion: PROMPT_VERSION,
          offline: LLM_OFFLINE,
          routingAccuracyRun1: llm.filter((r) => r.correct[0]).length / llm.length,
          routingAccuracyAllRuns: llm.flatMap((r) => r.correct).filter(Boolean).length / (llm.length * RUNS),
          allRunsCorrect: llm.filter((r) => r.correct.every(Boolean)).length / llm.length,
          consistencyAcrossRuns: llm.filter((r) => r.consistent).length / llm.length,
          refusal: refusalScores(llm.map((r) => ({ expected: items.find((i) => i.id === r.id)!.expect, got: r.runs[0]! }))),
          paraphraseGroups: groupConsistency(items, (id) => {
            const r = llm!.find((x) => x.id === id)?.runs[0];
            return r ? routedKey(r) : null;
          }),
          errors: llm.flatMap((r) => r.runs).filter((r) => r.kind === 'error').length,
          latencyMs: { p50: percentile(llm.flatMap((r) => r.ms), 50), p95: percentile(llm.flatMap((r) => r.ms), 95) },
          costUsd: llm.reduce((s, r) => s + r.costUsd, 0),
        }
      : null,
  };

  mkdirSync('docs/evals', { recursive: true });
  writeFileSync('docs/evals/results.json', JSON.stringify({ summary, deterministic: det, llm }, null, 2) + '\n');
  writeFileSync('docs/evals/report.md', report(summary, det, llm, bySkill, byKind, meta));
  console.log(`\nrouting ${pct(summary.deterministic.correct, det.length)}, determinism ${(summary.deterministic.determinism * 100).toFixed(1)}%, grounding ${(summary.deterministic.groundingPassRate * 100).toFixed(1)}%, p50 ${ms(summary.deterministic.latencyMs.p50)}, p95 ${ms(summary.deterministic.latencyMs.p95)}`);
  console.log('wrote docs/evals/report.md and docs/evals/results.json');
}

type Summary = {
  generatedAt: string;
  dataVersion: string;
  questions: number;
  sets: string[];
  runs: number;
  deterministic: {
    routingAccuracy: number;
    correct: number;
    answerAccuracy: number;
    refusal: ReturnType<typeof refusalScores>;
    paraphraseGroups: ReturnType<typeof groupConsistency>;
    determinism: number;
    groundingPassRate: number;
    groundingAll: number;
    latencyMs: Record<string, number>;
    warmBySkill: Record<string, { n: number; p50: number; p95: number }>;
  };
  llm: null | {
    model: string;
    promptVersion: string;
    offline: boolean;
    routingAccuracyRun1: number;
    routingAccuracyAllRuns: number;
    allRunsCorrect: number;
    consistencyAcrossRuns: number;
    refusal: ReturnType<typeof refusalScores>;
    paraphraseGroups: ReturnType<typeof groupConsistency>;
    errors: number;
    latencyMs: { p50: number; p95: number };
    costUsd: number;
  };
};

function p100(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

function describeExpect(e: EvalItem['expect']): string {
  if ('skill' in e) return `${e.skill} ${JSON.stringify(e.params)}`;
  if ('refusal' in e) return `refusal ${e.refusal}`;
  return 'help';
}

function report(s: Summary, det: DetRow[], llm: LlmRow[] | null, bySkill: Map<string, DetRow[]>, byKind: (k: string) => DetRow[], meta: DataMeta): string {
  const d = s.deterministic;
  const l = s.llm;
  const L = d.latencyMs;
  const lines: string[] = [];
  lines.push('# Ask evaluation');
  lines.push('');
  lines.push(
    `Generated by \`npm run eval\` on ${s.generatedAt.slice(0, 10)}, data version \`${s.dataVersion}\` (CMS Medicare Part D, ${Math.min(...meta.years)} to ${meta.latestYear}), ${s.questions} questions from ${s.sets.map((x) => `\`eval/questions.${x}.jsonl\``).join(', ')}, ${s.runs} runs each, node DuckDB on the shipped Parquet.`,
  );
  lines.push('');
  lines.push(
    'The hand set was written by the author of the router, so it measures coverage and catches regressions; it does not measure how the router generalizes to questions it was not tuned on. A blind set, written without seeing the cue table, goes in `eval/questions.blind.jsonl` and is picked up automatically.',
  );
  lines.push('');
  lines.push('## Summary');
  lines.push('');
  lines.push(`| Metric | Deterministic router | ${l ? `LLM router (\`${l.model}\`)` : 'LLM router'} |`);
  lines.push('|---|---|---|');
  const llmCell = (f: (x: NonNullable<Summary['llm']>) => string) => (l ? f(l) : 'not run');
  lines.push(`| Routing accuracy (kind, skill, expected params) | ${d.correct}/${s.questions} (${p100(d.routingAccuracy)}) | ${llmCell((x) => `run 1: ${p100(x.routingAccuracyRun1)}; all runs: ${p100(x.routingAccuracyAllRuns)}`)} |`);
  lines.push(`| Refusal precision / recall | ${p100(d.refusal.precision)} / ${p100(d.refusal.recall)} (category right ${d.refusal.categoryRight}/${d.refusal.tp}) | ${llmCell((x) => `${p100(x.refusal.precision)} / ${p100(x.refusal.recall)} (category right ${x.refusal.categoryRight}/${x.refusal.tp})`)} |`);
  lines.push(`| Paraphrase groups with one answer | ${d.paraphraseGroups.consistent}/${d.paraphraseGroups.groups} | ${llmCell((x) => `${x.paraphraseGroups.consistent}/${x.paraphraseGroups.groups} (same call)`)} |`);
  lines.push(`| Same output on ${s.runs === 1 ? "the one run" : `all ${s.runs} runs`} | ${p100(d.determinism)} (answer id and narrative) | ${llmCell((x) => `${p100(x.consistencyAcrossRuns)} (same call)`)} |`);
  lines.push(`| Grounding pass rate (answers) | ${p100(d.groundingPassRate)} | not applicable: the LLM router only routes |`);
  lines.push(`| Latency per answer, node, p50 / p95 | ${ms(L.p50!)} / ${ms(L.p95!)} | ${llmCell((x) => `${ms(x.latencyMs.p50)} / ${ms(x.latencyMs.p95)} to route alone`)} |`);
  if (l) lines.push(`| Cost | none | $${l.costUsd.toFixed(2)} at list price for ${s.questions * s.runs} calls |`);
  lines.push('');
  lines.push(
    `Latency detail: routing alone takes ${L.routeP50!.toFixed(2)} ms p50 (${L.routeP95!.toFixed(2)} ms p95). ${L.coldCount} answers were cold, building a brand and year's feature table first (shared by every later answer for that pair): p50 ${ms(L.coldP50!)}. Warm answers: p50 ${ms(L.warmP50!)}, p95 ${ms(L.warmP95!)}; slowest answer ${ms(L.max!)}. Loading the data took ${ms(L.dataLoad!)}. The browser runs single threaded WASM, so expect it to be slower than these node figures; the budget in SPEC 4 is 1.5 s per answer in the browser.`,
  );
  lines.push('');
  lines.push('| Skill (warm) | Answers | p50 | p95 |');
  lines.push('|---|---|---|---|');
  for (const [k, v] of Object.entries(d.warmBySkill)) lines.push(`| ${k} | ${v.n} | ${ms(v.p50)} | ${ms(v.p95)} |`);
  lines.push('');
  lines.push('## By expected outcome');
  lines.push('');
  lines.push('| Expected | Questions | Routed right | Grounded |');
  lines.push('|---|---|---|---|');
  for (const [k, rows] of [...bySkill.entries()].sort()) {
    const answers = rows.filter((r) => r.got.kind === 'answer');
    lines.push(`| ${k} | ${rows.length} | ${rows.filter((r) => r.correct).length} | ${answers.length ? `${answers.filter((r) => r.grounded).length}/${answers.length}` : '-'} |`);
  }
  lines.push('');
  lines.push(`Answers ${byKind('answer').length}, refusals ${byKind('refusal').length}, help ${byKind('help').length}.`);
  lines.push('');
  const misses = det.filter((r) => !r.correct);
  lines.push('## Deterministic router: misses');
  lines.push('');
  if (!misses.length) lines.push('None.');
  for (const r of misses) lines.push(`- \`${r.id}\` "${r.question}": expected ${describeExpect(r.expected)}, got \`${routedKey(r.got)}\``);
  if (d.paraphraseGroups.broken.length) lines.push(`- paraphrase groups with more than one answer: ${d.paraphraseGroups.broken.join(', ')}`);
  const ungrounded = det.filter((r) => !r.grounded);
  for (const r of ungrounded) lines.push(`- grounding \`${r.id}\`: ${r.groundingProblems.join('; ')}`);
  lines.push('');
  if (llm && l) {
    lines.push(`## LLM router (\`${l.model}\`, prompt \`${l.promptVersion}\`)`);
    lines.push('');
    lines.push(
      `The LLM router gets the same skill catalog, refusal categories, products and param rules as text (eval/llm-router.ts), and the same context. It routes only; it never runs a skill. ${l.errors} of ${s.questions * s.runs} calls gave no usable JSON.`,
    );
    lines.push('');
    const llmMisses = llm.filter((r) => !r.correct.every(Boolean) || !r.consistent);
    lines.push('| Question | Expected | Runs |');
    lines.push('|---|---|---|');
    for (const r of llmMisses) {
      const it = det.find((x) => x.id === r.id)!;
      lines.push(`| \`${r.id}\` ${it.question} | ${describeExpect(it.expected)} | ${r.runs.map((x, i) => `${r.correct[i] ? 'ok' : 'miss'} \`${routedKey(x)}\``).join('<br>')} |`);
    }
    if (!llmMisses.length) lines.push('| none | | |');
    lines.push('');
  } else {
    lines.push('## LLM router');
    lines.push('');
    lines.push('Not run in this report. Run `npm run eval -- --llm` to route every question with the headless Claude CLI 3 times each (cached in `eval/.cache/llm/`), or `--llm-cached` to rebuild from the cache.');
    lines.push('');
  }
  lines.push('## Method');
  lines.push('');
  lines.push('- Routing accuracy: the answer kind matches; for answers the skill matches and every param the question pins down (brand, year, place, pid, factor, list year) has the expected value; extra params, such as the context weights, are not judged.');
  lines.push('- Refusal precision and recall treat "refused, any category" as the positive class; the category column counts refusals with the right category.');
  lines.push('- Paraphrase groups: questions marked as paraphrases must get one answer id (deterministic router) or one identical call (LLM router).');
  lines.push(`- Determinism: each question is asked ${s.runs} times on one engine; the answer id and narrative must be identical every time. Progress lines and timings are excluded by design.`);
  lines.push('- Grounding: `groundingCheck(answer, trace)` in src/advisor/grounding.ts. Every number in the narrative is listed in `numbers`, renders its value, and its source path resolves to that value in the skill result.');
  lines.push('- Latency: wall time of `askWithTrace` in node 22 with @duckdb/node-api 2.0.1 on the build machine.');
  lines.push('');
  return lines.join('\n');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
