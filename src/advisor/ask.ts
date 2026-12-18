/**
 * ask(engine, question, context) -> Answer (SPEC 5).
 *
 *   route (normalize, entities, refusals, intents, slots)   pure, no engine
 *   run the skill                                           engine queries, SQL captured
 *   compose narrative, visual, next step, follow-ups        pure, numbers through the Quoter
 *
 * No language model anywhere: the same question and context give the same call, the same answer id and the
 * same narrative. Only `progress` (it shows timing) and `ms` change between runs.
 */
import { fmtScore } from '../engine/format';
import type { Answer, AskContext, DataMeta, Engine, SkillCall } from '../engine/types';
import { answerId } from './answerId';
import { type GroundingTrace, numbersIn } from './grounding';
import { compose } from './narrative';
import { CONSTANTS, type Num } from './quote';
import { route, type Route, type RouteHelp } from './router';
import { isProblem, RUNNERS, type SkillOutcome, type SkillResult } from './skills';
import { captureSql } from './skills/types';
import { visualFor } from './visuals';

export interface AskTrace {
  route: Route;
  /** the skill outcome, when a skill ran */
  outcome: SkillOutcome<unknown> | null;
  /** what groundingCheck needs to resolve every number's source */
  grounding: GroundingTrace;
}

const now = () => performance.now();

function dedupe<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Numbers in fixed copy (refusal reasons, help messages) can only be named constants or data years.
 * Anything else is listed with an unknown source and fails the grounding check, on purpose.
 */
function knownNumbers(text: string, meta: DataMeta): Num[] {
  const years = [...meta.years].sort((a, b) => a - b);
  const known: Record<string, { value: number; source: string }> = {
    [String(meta.latestYear)]: { value: meta.latestYear, source: 'meta.latestYear' },
    [String(years[0])]: { value: years[0]!, source: 'meta.firstYear' },
    [String(CONSTANTS.floor)]: { value: CONSTANTS.floor, source: 'const.floor' },
    [String(CONSTANTS.weightTotal)]: { value: CONSTANTS.weightTotal, source: 'const.weightTotal' },
    [String(CONSTANTS.pidLength)]: { value: CONSTANTS.pidLength, source: 'const.pidLength' },
    [String(CONSTANTS.products)]: { value: CONSTANTS.products, source: 'const.products' },
    [String(CONSTANTS.topDecile)]: { value: CONSTANTS.topDecile, source: 'const.topDecile' },
    [`${CONSTANTS.partDShare * 100}%`]: { value: CONSTANTS.partDShare, source: 'const.partDShare' },
  };
  years.forEach((y, i) => {
    known[String(y)] ??= { value: y, source: `meta.years[${i}]` };
  });
  const out: Num[] = [];
  for (const t of dedupe(numbersIn(text))) {
    const k = known[t];
    out.push(k ? { text: t, value: k.value, source: k.source } : { text: t, value: Number.NaN, source: 'unknown' });
  }
  return out;
}

/** A real pid for help answers: the top of the call plan in the context, or the first HCP. */
async function examplePid(engine: Engine, ctx: AskContext): Promise<string> {
  try {
    const plan = await engine.callPlan({ scope: ctx.scope, weights: ctx.weights, limit: 1 });
    if (plan.rows[0]) return plan.rows[0].pid;
  } catch {
    // fall through to any HCP
  }
  const [r] = await engine.sql<{ pid: string }>('SELECT pid FROM hcp ORDER BY hcp_id LIMIT 1', 'example pid');
  return r?.pid ?? '';
}

function baseAnswer(question: string): Pick<Answer, 'question' | 'visual' | 'sql'> {
  return { question, visual: null, sql: [] };
}

function helpAnswer(question: string, help: RouteHelp, meta: DataMeta, ms: number, sql: string[], call: SkillCall | null): Answer {
  const narrative = help.message;
  return {
    ...baseAnswer(question),
    kind: 'help',
    call,
    progress: `Asked for what the question needs instead of guessing (${Math.round(ms)} ms)`,
    narrative,
    sources: 'No data was queried for this answer.',
    answerId: answerId(`help:${help.reason}`, { message: help.message, suggestions: help.suggestions.join(' | ') }, meta.version),
    sql,
    nextStep: null,
    followUps: help.suggestions.slice(0, 3),
    numbers: knownNumbers(narrative, meta),
    ms,
  };
}

/** Products whose main use, weight loss, Part D does not cover (SPEC 2 caveats). */
const WEIGHT_LOSS_PRODUCTS = ['Wegovy', 'Zepbound', 'Saxenda'];

function caveatNotes(call: SkillCall, meta: DataMeta): string[] {
  const name = meta.products.find((p) => p.id === call.params.brand)?.name;
  if (!name || !WEIGHT_LOSS_PRODUCTS.includes(name)) return [];
  return [`Medicare Part D excludes weight loss drugs, so ${name} claims here reflect other covered uses and understate its market.`];
}

/** "The question mentions a score of 8.4; ..." when a stated score is not the computed one. */
function claimedScoreNote(question: string, outcome: SkillResult<unknown>): string[] {
  if (outcome.skill !== 'explain_score') return [];
  const m = /score\s+(?:of\s+|is\s+|at\s+)?(\d+(?:\.\d+)?)/i.exec(question);
  const d = outcome.data as { score: number; pid: string };
  if (!m || Math.abs(Number(m[1]) - d.score) < 0.05) return [];
  return [`The question mentions a score of ${m[1]}; with the current weights HCP ${d.pid} scores ${fmtScore(d.score)}.`];
}

/** Answer a question and return the trace (route, skill outcome) used by tests, the eval and "how was this answered". */
export async function askWithTrace(engine: Engine, question: string, ctx: AskContext): Promise<{ answer: Answer; trace: AskTrace }> {
  const t0 = now();
  const meta = engine.meta;
  const r = route(question, ctx, meta);
  const grounding = (call: SkillCall | null, data: unknown): GroundingTrace => ({ call, data, meta });

  if (r.kind === 'refusal') {
    const { category, reason, alternative } = r.refusal;
    const narrative = `${reason} Ask can answer this instead: ${alternative}`;
    const ms = now() - t0;
    const answer: Answer = {
      ...baseAnswer(question),
      kind: 'refusal',
      call: null,
      refusal: { category, reason, alternative },
      progress: `Checked the question against the out of scope rules (${Math.round(ms)} ms)`,
      narrative,
      sources: 'No data was queried for this answer.',
      answerId: answerId(`refusal:${category}`, { alternative }, meta.version),
      nextStep: null,
      followUps: [alternative],
      numbers: knownNumbers(narrative, meta),
      ms,
    };
    return { answer, trace: { route: r, outcome: null, grounding: grounding(null, null) } };
  }

  if (r.kind === 'help') {
    let help = r.help;
    let sql: string[] = [];
    if (help.suggestions.some((s) => s.includes('{pid}'))) {
      const { value: pid, sql: ran } = await captureSql(engine, () => examplePid(engine, ctx));
      help = { ...help, suggestions: help.suggestions.map((s) => s.replace('{pid}', pid)) };
      sql = ran;
    }
    const answer = helpAnswer(question, help, meta, now() - t0, sql, null);
    return { answer, trace: { route: r, outcome: null, grounding: grounding(null, null) } };
  }

  const outcome = await RUNNERS[r.call.skill](engine, r.call.params, ctx);
  if (isProblem(outcome)) {
    const { value: pid, sql: ran } = await captureSql(engine, () => examplePid(engine, ctx));
    const suggestions =
      outcome.problem.code === 'pid_not_found'
        ? [`Why does HCP ${pid} have the score it has?`, 'Which high value HCPs are we missing?', 'Who started writing ' + (meta.products.find((p) => p.id === ctx.scope.brand)?.name ?? 'Trulicity') + '?']
        : ['What if we weight GLP-1 growth more heavily?', 'What if competitor volume counted for more?', 'What if brand share mattered less?'];
    const help: RouteHelp = { reason: r.call.skill === 'explain_score' ? 'missing_pid' : 'missing_factor', skill: r.call.skill, message: outcome.problem.message, suggestions };
    const answer = helpAnswer(question, help, meta, now() - t0, [...outcome.sql, ...ran], r.call);
    return { answer, trace: { route: r, outcome, grounding: grounding(r.call, null) } };
  }

  const composed = compose(r.call, outcome, meta);
  const call: SkillCall = { ...r.call, notes: dedupe([...r.call.notes, ...outcome.notes, ...caveatNotes(r.call, meta), ...claimedScoreNote(question, outcome)]) };
  const queries = outcome.sql.filter((s) => !s.startsWith('-- reads ')).length;
  const ms = now() - t0;
  const answer: Answer = {
    ...baseAnswer(question),
    kind: 'answer',
    call,
    progress: `${composed.progress} (${plural(queries, 'query', 'queries')}, ${Math.round(ms)} ms)`,
    narrative: composed.narrative,
    visual: visualFor(call.skill, outcome),
    sources: composed.sources,
    answerId: answerId(call.skill, call.params, meta.version),
    sql: outcome.sql,
    nextStep: composed.nextStep,
    followUps: composed.followUps.slice(0, 3),
    numbers: composed.numbers,
    ms,
  };
  return { answer, trace: { route: r, outcome, grounding: grounding(call, outcome.data) } };
}

/** Answer a question (SPEC 5). */
export async function ask(engine: Engine, question: string, ctx: AskContext): Promise<Answer> {
  return (await askWithTrace(engine, question, ctx)).answer;
}
