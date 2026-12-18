/**
 * An LLM router, for comparison only: a language model reads the skill catalog, the refusal categories, the
 * semantic vocabulary (eval/expect.ts), the context and the question, and replies with one JSON object in that
 * vocabulary. It is never used by the app. The eval scores it with the same checks as the deterministic router,
 * after expect.ts semanticToRouted() turns its reply into the call the app would run.
 *
 * Each call runs the headless Claude Code CLI at its default settings (default model, no temperature control):
 *
 *   claude -p "<context and question>" --output-format json --system-prompt-file <router instructions>
 *          --max-turns 1 --safe-mode --strict-mcp-config --no-session-persistence --tools ""
 *
 * from an empty temporary folder, so no CLAUDE.md, hooks, skills, tools or MCP servers reach the model.
 * At most 4 calls run at once; each has a timeout; a reply with no usable routing JSON is retried once.
 * Every reply is cached in eval/.cache/llm/<prompt hash>-r<run>.json (the hash covers model, instructions and
 * prompt), so reruns are free and run i of a question is its own call. A rate limit or auth error stops the
 * batch; the summary says how many calls completed.
 *
 * Two prompt versions. v2 (llm-router-v2-semantic) states SPEC 5 as it was at the first eval run ("this year"
 * is the latest data year; requests to act are the unknown refusal); the hand and blind sets keep its cached
 * replies, so their comparison stays the first run's. v3 (llm-router-v3-spec-2026-12-18) states SPEC 5 as decided
 * on 2026-12-18 (relative years and periods from the year selected in the app; requests to act, data the app
 * does not have and off topic questions get help; no unknown category; the first cue wins between two refusal
 * categories) and is used for sets written after that decision. PROMPT_FOR_SET picks one per set.
 *
 *   npx tsx eval/llm-router.ts --limit 3 --runs 1       prove the wiring on 3 questions
 *   npx tsx eval/llm-router.ts --runs 3                 every question in every set, 3 runs (cached ones skipped)
 *   options: --sets hand,blind  --model <id>  --concurrency 4  --timeout 120000  --prompt v2|v3
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fnv1a64 } from '../src/advisor/answerId';
import { fillExample, SKILLS } from '../src/advisor/catalog';
import type { AskContext, DataMeta } from '../src/engine/types';
import { check, describeRouted, REFUSAL_CATEGORIES, semanticToRouted, SKILL_NAMES, toAskContext, type Routed, type SemanticReply } from './expect';
import { loadSets, mapPool, percentile, type EvalItem } from './lib';

export type PromptKey = 'v2' | 'v3';
export const PROMPT_VERSIONS: Record<PromptKey, string> = { v2: 'llm-router-v2-semantic', v3: 'llm-router-v3-spec-2026-12-18' };
/** the first run's prompt; the hand and blind sets are scored from its cached replies */
export const PROMPT_VERSION = PROMPT_VERSIONS.v2;
/** v2 for the sets of the first run, v3 (SPEC 5 as decided on 2026-12-18) for every later set */
export function promptForSet(set: string): PromptKey {
  return set === 'hand' || set === 'blind' ? 'v2' : 'v3';
}
export const CACHE_DIR = join('eval', '.cache', 'llm');
export const BATCH_LOG = join(CACHE_DIR, 'batches.jsonl');
const CLAUDE_BIN = process.env.CLAUDE_BIN ?? 'claude';
/** undefined: the CLI's default model */
export const DEFAULT_MODEL: string | undefined = process.env.LLM_ROUTER_MODEL || undefined;

// ---------- the prompt ----------

const REFUSALS: Record<string, string> = {
  new_rx: 'NBRx, NRx, new to brand, new prescriptions, new patients or patient starts, refills: the data counts claims per prescriber per year only',
  payer: 'commercial, Medicaid, cash, payer mix, formulary, insurance or plan level questions: the data is Medicare Part D only',
  future_year: `years after the latest data year, forecasts, predictions, what will happen`,
  identity: 'prescriber names, NPI lookups, contact details, anything that identifies a prescriber (HCPs are shown by a pseudonymous pid)',
  patient: 'anything at patient level: age, gender, diagnosis, dose, adherence, persistence, outcomes',
  other_class: 'drugs outside the GLP-1/GIP class: insulin alone, SGLT2, DPP-4, metformin, statins and every other class',
  price: 'price, cost, spend, rebates, discounts, revenue, cost effectiveness: the app loads claim counts only',
  unknown: 'off topic questions, and requests to take an action (send, email, add, approve, export, schedule)',
};

/** Catalog params, in the semantic vocabulary the model answers in. */
const PARAM_FIELD: Record<string, string> = {
  brand: 'brand',
  year: 'year',
  state: 'geo',
  region: 'geo',
  from: 'baseYear',
  baseYear: 'baseYear',
  minDecile: 'minDecile',
  factor: 'factor',
  direction: 'direction',
  pid: 'pid',
};

const FACTORS: [string, string][] = [
  ['brandVolume', 'brand volume: the HCP\'s claims of the brand'],
  ['brandTrend', 'share trend: the change in the brand\'s share at the HCP ("trend", "momentum")'],
  ['brandShare', 'brand share: the brand\'s share of the HCP\'s GLP-1 claims'],
  ['classVolume', 'GLP-1 volume: the HCP\'s claims of the whole class ("potential", "market volume")'],
  ['switchOpportunity', 'competitor volume: the HCP\'s claims of competing products ("conquest", "switch opportunity")'],
  ['classGrowth', 'GLP-1 growth: growth of the HCP\'s class claims ("class growth", "market growth")'],
];

export function systemPrompt(meta: DataMeta, key: PromptKey = 'v2'): string {
  const first = Math.min(...meta.years);
  const latest = meta.latestYear;
  const v3 = key === 'v3';
  // v3: SPEC 5 retired the unknown category; actions, missing data and off topic questions get help
  const categories = v3 ? REFUSAL_CATEGORIES.filter((c) => c !== 'unknown') : REFUSAL_CATEGORIES;
  const slots = { brand: 'Trulicity', state: 'Ohio', listYear: latest - 2, pid: '7F3A2C' };
  const skills = SKILLS.map((s) => {
    const fields: string[] = [];
    for (const p of s.params) {
      const f = PARAM_FIELD[p.name];
      if (!f) continue;
      // the catalog says up/down; the reply vocabulary says more/less
      const doc = p.name === 'direction' ? '"more" doubles the weight, "less" halves it; default "more"' : p.doc;
      const line = `${f}${f === 'geo' ? ` (${p.name})` : ''}: ${doc}`;
      if (!fields.includes(line)) fields.push(line);
    }
    return [`- ${s.skill} (${s.title}): ${s.description}`, `  Example: "${fillExample(s.example, slots)}"`, `  Fields: ${fields.join('; ')}.`].join('\n');
  }).join('\n');
  const products = meta.products.map((p) => `${p.name} (${p.molecule})`).join(', ');
  return [
    `You are the router for "Ask", a question panel in a pharma analytics app. Ask answers questions about Medicare Part D prescribing of the GLP-1/GIP class (14 products) from ${first} to ${latest} with nine fixed, tested analyses called skills.`,
    'You do not answer the question. You decide which skill answers it and with which inputs, or that it is out of scope (a refusal), or that Ask should ask the user for more (help).',
    'Reply with exactly one JSON object and nothing else: no prose, no code fence.',
    '',
    '## Skills',
    skills,
    '',
    '## Out of scope: refusal categories',
    ...categories.map((c) => `- ${c}: ${REFUSALS[c]}`),
    '',
    '## Help',
    v3
      ? 'Reply {"help": true} when the question is about Ask itself ("what can you do?"), when it is too vague to pick one skill, when a skill lacks a required input (explain_score needs a pid; what_if needs a factor; drift and missed need a list year earlier than the analysis year), when it asks Ask to take an action (send, email, add, approve, export, schedule), when it asks about data the app does not have (rep activity, calls, CRM, territories by rep), or when it is off topic.'
      : 'Reply {"help": true} when the question is about Ask itself ("what can you do?"), when it is too vague to pick one skill, or when a skill lacks a required input: explain_score needs a pid; what_if needs a factor; drift and missed need a list year earlier than the analysis year.',
    '',
    '## Rules',
    '- The context gives the user\'s brand, year and territory (geo), set in the app\'s pickers. Use them for whatever the question does not name; the question wins over the context.',
    v3
      ? `- Relative time words count from the context year, the year selected in the app: "this year" is the context year, "last year" the year before it, "N years ago" counts back from it. "This month", "this week", "this quarter" and similar are answered with the context year (the data is annual). "The latest year" is ${latest}. "Versus last year" is the normal comparison and changes nothing.`
      : `- "this year" is ${latest}, the latest year of data; "last year" is ${latest - 1}; "N years ago" counts back from ${latest}. "This month", "this week", "this quarter" and similar are answered with ${latest} (the data is annual). "Versus last year" is the normal comparison and changes nothing.`,
    ...(v3 ? ['- When a question matches two refusal categories, use the one whose words come first in the question.'] : []),
    '- A molecule alone means its main brand: semaglutide = Ozempic, tirzepatide = Mounjaro, dulaglutide = Trulicity, liraglutide = Victoza, exenatide = Byetta, lixisenatide = Adlyxin.',
    '- "nationally", "the US", "all states" mean geo "US".',
    '',
    '## Reply vocabulary',
    'A skill: {"skill": "<skill>", "brand": "<product>", "geo": "<geo>", "year": <year>, ...the fields below that apply}',
    '- skill: one of ' + SKILL_NAMES.join(', '),
    `- brand: a product name from this list: ${products}`,
    '- geo: "US", a two letter state code (e.g. "OH"), or a Census region: Northeast, Midwest, South, West',
    '- year: the analysis year (for share_trend, the last year of the trend)',
    `- baseYear: drift and missed: the year the target list was built (default year - 1); share_trend: the first year of the trend (default ${first}); other skills always compare year with year - 1, so omit it`,
    '- minDecile: drift and missed: the list keeps volume deciles minDecile to 10 (default 6, the writers behind the top half of volume; "top decile" is 10)',
    '- factor: what_if only, one of:',
    ...FACTORS.map(([k, v]) => `  - ${k}: ${v}`),
    '- direction: what_if only, "more" (double the factor\'s weight) or "less" (halve it)',
    '- pid: explain_score only, the 6 character HCP id in upper case',
    'Out of scope: {"refusal": "<category>"}',
    'Ask for more: {"help": true}',
  ].join('\n');
}

export function userPrompt(question: string, ctx: AskContext, meta: DataMeta): string {
  const s = ctx.scope;
  const brand = meta.products.find((p) => p.id === s.brand)?.name ?? String(s.brand);
  const geo = s.state ? `${s.state} (${meta.states.find((x) => x.code === s.state)?.name ?? s.state})` : s.region ? `${s.region} (Census region)` : 'US (national)';
  return [`Context: brand ${brand}, year ${s.year}, geo ${geo}.`, `Question: ${question}`].join('\n');
}


// ---------- replies ----------

/** Every top level JSON object in a text (models sometimes answer twice, or wrap the JSON in prose). */
export function jsonObjects(text: string): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (ch === '\\') j++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          out.push(JSON.parse(text.slice(i, j + 1)));
          i = j;
        } catch {
          // not JSON; keep scanning
        }
        break;
      }
    }
  }
  return out;
}

/** The routing object in a reply (the most complete one, the later one on ties), or why there is none. */
export function parseReply(text: string): { reply: SemanticReply } | { malformed: string } {
  const objects = jsonObjects(text).filter((o): o is SemanticReply => !!o && typeof o === 'object' && !Array.isArray(o));
  const routing = objects.filter((o) => typeof o.skill === 'string' || typeof o.refusal === 'string' || o.help === true);
  if (!routing.length) return { malformed: `no routing JSON in ${JSON.stringify(text.slice(0, 160))}` };
  const best = routing.reduce((a, b) => (Object.keys(b).length >= Object.keys(a).length ? b : a));
  if (typeof best.skill === 'string' && !(SKILL_NAMES as readonly string[]).includes(best.skill)) return { malformed: `unknown skill ${best.skill}` };
  if (typeof best.refusal === 'string' && !(REFUSAL_CATEGORIES as readonly string[]).includes(best.refusal)) return { malformed: `unknown refusal category ${best.refusal}` };
  return { reply: best };
}

// ---------- calling the CLI ----------

export interface LlmCall {
  routed: Routed;
  reply: SemanticReply | null;
  raw: string;
  /** wall time of the CLI process, spawn to exit (includes CLI start up) */
  ms: number;
  /** the CLI's own API time */
  apiMs: number | null;
  costUsd: number | null;
  model: string | null;
  cached: boolean;
  attempts: number;
  error?: string;
}

interface CacheEntry {
  promptVersion: string;
  promptHash: string;
  run: number;
  modelFlag: string | null;
  model: string | null;
  question: string;
  prompt: string;
  raw: string;
  reply: SemanticReply | null;
  malformed: string | null;
  ms: number;
  apiMs: number | null;
  costUsd: number | null;
  /** every model the CLI used for the last attempt (it makes a small auxiliary call besides the router's) */
  usage: { name: string; outputTokens: number; costUsd: number }[];
  attempts: number;
  errors: string[];
  at: string;
}

/** The JSON `claude -p --output-format json` prints (the fields used here). */
interface CliEnvelope {
  result?: unknown;
  is_error?: boolean;
  subtype?: string;
  api_error_status?: unknown;
  total_cost_usd?: number;
  duration_api_ms?: number;
  modelUsage?: Record<string, unknown>;
}

interface CliResult {
  text: string;
  ms: number;
  apiMs: number | null;
  costUsd: number | null;
  /** the model that wrote the reply */
  model: string | null;
  /** every model the CLI used for this call */
  usage: { name: string; outputTokens: number; costUsd: number }[];
}

/** Errors that will not go away by retrying now: stop the batch and report them. */
export function isFatal(message: string): boolean {
  return /rate.?limit|429|usage limit|quota|overloaded|credit balance|authenticat|unauthori[sz]ed|401|403|login|not logged in|api key/i.test(message);
}

let workDir: string | null = null;
let systemFile: string | null = null;

function ensureWorkDir(system: string): string {
  if (!workDir) {
    workDir = mkdtempSync(join(tmpdir(), 'ask-llm-router-'));
    process.on('exit', () => {
      if (workDir) rmSync(workDir, { recursive: true, force: true });
    });
  }
  const f = join(workDir, 'router-instructions.txt');
  if (systemFile !== f || !existsSync(f) || readFileSync(f, 'utf8') !== system) writeFileSync(f, system, 'utf8');
  systemFile = f;
  return f;
}

function runClaude(system: string, prompt: string, model: string | undefined, timeoutMs: number): Promise<CliResult> {
  const sysFile = ensureWorkDir(system);
  // the prompt follows -p directly; --tools is variadic, so it goes last
  const args = ['-p', prompt, '--output-format', 'json', '--system-prompt-file', sysFile, '--max-turns', '1', '--safe-mode', '--strict-mcp-config', '--no-session-persistence'];
  if (model) args.push('--model', model);
  args.push('--tools', '');
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, args, { cwd: workDir!, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill();
      reject(new Error(`timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const ms = performance.now() - t0;
      let env: CliEnvelope | null;
      try {
        env = JSON.parse(out) as CliEnvelope;
      } catch {
        env = null;
      }
      if (!env) return reject(new Error(`claude exited ${String(code)} without JSON: ${(err || out).trim().slice(0, 300)}`));
      if (env.is_error || code !== 0) {
        return reject(new Error(`claude error (exit ${String(code)}, ${String(env.subtype)}, api status ${String(env.api_error_status)}): ${String(env.result ?? err).slice(0, 300)}`));
      }
      // the CLI also makes a small auxiliary call with another model; the router is the one that wrote the most
      const usage = Object.entries(env.modelUsage ?? {}).map(([name, u]) => ({ name, outputTokens: Number((u as { outputTokens?: number }).outputTokens ?? 0), costUsd: Number((u as { costUSD?: number }).costUSD ?? 0) }));
      const main = usage.reduce<(typeof usage)[number] | null>((a, b) => (!a || b.outputTokens > a.outputTokens ? b : a), null);
      resolve({ text: String(env.result ?? ''), ms, apiMs: env.duration_api_ms ?? null, costUsd: env.total_cost_usd ?? null, model: main?.name ?? null, usage });
    });
  });
}

export interface LlmOptions {
  model?: string | undefined;
  timeoutMs?: number;
  /** read the cache only; a missing entry is reported, not called */
  offline?: boolean;
  /** the prompt version for an item's set (default: promptForSet) */
  prompt?: PromptKey;
}

/** The cache key: model, prompt version, instructions and question (v2 keys are the first run's, unchanged). */
export function promptHash(system: string, prompt: string, model: string | undefined, key: PromptKey = 'v2'): string {
  return fnv1a64(JSON.stringify({ v: PROMPT_VERSIONS[key], model: model ?? 'default', system, prompt })).toString(16).padStart(16, '0');
}

export function cacheFile(hash: string, run: number): string {
  return join(CACHE_DIR, `${hash}-r${run}.json`);
}

/** Set when a call fails in a way retrying will not fix; later calls in this process are not made. */
export let stopReason: string | null = null;

/** Route one question with the LLM. Run i is its own call and cache entry. */
export async function llmRoute(question: string, ctx: AskContext, meta: DataMeta, run: number, opts: LlmOptions = {}): Promise<LlmCall> {
  const model = opts.model ?? DEFAULT_MODEL;
  const key = opts.prompt ?? 'v2';
  const system = systemPrompt(meta, key);
  const prompt = userPrompt(question, ctx, meta);
  const hash = promptHash(system, prompt, model, key);
  const file = cacheFile(hash, run);
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8')) as CacheEntry;
    const routed: Routed = c.reply ? semanticToRouted(c.reply, ctx, meta) : { kind: 'error', message: c.malformed ?? 'no reply' };
    return { routed, reply: c.reply, raw: c.raw, ms: c.ms, apiMs: c.apiMs, costUsd: c.costUsd, model: c.model, cached: true, attempts: c.attempts };
  }
  const missing = (error: string): LlmCall => ({ routed: { kind: 'error', message: error }, reply: null, raw: '', ms: Number.NaN, apiMs: null, costUsd: null, model: null, cached: false, attempts: 0, error });
  if (opts.offline) return missing('not in cache');
  if (stopReason) return missing(`not called: ${stopReason}`);

  const errors: string[] = [];
  let last: CliResult | null = null;
  let parsed: ReturnType<typeof parseReply> | null = null;
  let cost = 0;
  let attempts = 0;
  for (attempts = 1; attempts <= 2; attempts++) {
    try {
      last = await runClaude(system, prompt, model, opts.timeoutMs ?? 120_000);
      cost += last.costUsd ?? 0;
      parsed = parseReply(last.text);
      if ('reply' in parsed) break;
      errors.push(`malformed: ${parsed.malformed}`);
    } catch (e) {
      const m = (e as Error).message;
      errors.push(m);
      if (isFatal(m)) {
        stopReason = m.slice(0, 200);
        return { ...missing(m), attempts };
      }
    }
  }
  attempts = Math.min(attempts, 2);
  if (!last || !parsed) return { ...missing(errors.join(' | ')), attempts };
  const reply = 'reply' in parsed ? parsed.reply : null;
  const entry: CacheEntry = {
    promptVersion: PROMPT_VERSIONS[key],
    promptHash: hash,
    run,
    modelFlag: model ?? null,
    model: last.model,
    question,
    prompt,
    raw: last.text,
    reply,
    malformed: 'malformed' in parsed ? parsed.malformed : null,
    ms: last.ms,
    apiMs: last.apiMs,
    costUsd: cost,
    usage: last.usage,
    attempts,
    errors,
    at: new Date().toISOString(),
  };
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(entry, null, 2) + '\n', 'utf8');
  const routed: Routed = reply ? semanticToRouted(reply, ctx, meta) : { kind: 'error', message: entry.malformed ?? 'no reply' };
  return { routed, reply, raw: last.text, ms: last.ms, apiMs: last.apiMs, costUsd: cost, model: last.model, cached: false, attempts };
}

// ---------- batch runs ----------

export interface BatchSummary {
  startedAt: string;
  finishedAt: string;
  wallMs: number;
  sets: string[];
  questions: number;
  runs: number;
  concurrency: number;
  model: string | null;
  modelFlag: string | null;
  /** the prompt versions used, comma separated when sets differ */
  promptVersion: string;
  /** calls answered from the cache */
  cached: number;
  /** calls made to the CLI in this batch (each may have had a retry) */
  called: number;
  /** extra attempts after a malformed reply or a failed call */
  retries: number;
  /** calls with no usable reply after retries, or not made */
  failed: number;
  costUsd: number;
  callMsP50: number;
  callMsP95: number;
  stopReason: string | null;
  errors: string[];
}

/** Route every (item, run) pair, cached pairs first-free, at most `concurrency` CLI calls at once. */
export async function routeBatch(items: EvalItem[], meta: DataMeta, runs: number, opts: LlmOptions & { concurrency?: number; log?: (s: string) => void } = {}): Promise<{ calls: Map<string, LlmCall[]>; summary: BatchSummary }> {
  const started = new Date();
  const t0 = performance.now();
  const pairs = items.flatMap((it) => Array.from({ length: runs }, (_, run) => ({ it, run })));
  const concurrency = opts.concurrency ?? 4;
  let doneCount = 0;
  const results = await mapPool(pairs, concurrency, async ({ it, run }) => {
    const ctx = toAskContext(it.context, meta);
    const r = await llmRoute(it.question, ctx, meta, run, { ...opts, prompt: opts.prompt ?? promptForSet(it.set) });
    doneCount++;
    if (opts.log && !r.cached) {
      const ok = check(it.expect, r.routed, ctx, meta, false).pass;
      opts.log(`[${doneCount}/${pairs.length}] ${it.key} run ${run} ${r.error ? 'ERROR' : ok ? 'ok  ' : 'miss'} ${Number.isFinite(r.ms) ? `${(r.ms / 1000).toFixed(1)} s` : ''} ${r.error ? r.error.slice(0, 160) : describeRouted(r.routed, meta)}`);
    }
    return { key: it.key, run, r };
  });
  const calls = new Map<string, LlmCall[]>();
  for (const { key, run, r } of results) {
    const list = calls.get(key) ?? [];
    list[run] = r;
    calls.set(key, list);
  }
  const all = results.map((x) => x.r);
  const made = all.filter((r) => !r.cached && r.attempts > 0);
  const summary: BatchSummary = {
    startedAt: started.toISOString(),
    finishedAt: new Date().toISOString(),
    wallMs: performance.now() - t0,
    sets: [...new Set(items.map((i) => i.set))],
    questions: items.length,
    runs,
    concurrency,
    model: all.find((r) => r.model)?.model ?? null,
    modelFlag: opts.model ?? DEFAULT_MODEL ?? null,
    promptVersion: [...new Set(items.map((i) => PROMPT_VERSIONS[opts.prompt ?? promptForSet(i.set)]))].join(','),
    cached: all.filter((r) => r.cached).length,
    called: made.length,
    retries: made.reduce((s, r) => s + Math.max(0, r.attempts - 1), 0),
    failed: all.filter((r) => r.routed.kind === 'error').length,
    costUsd: made.reduce((s, r) => s + (r.costUsd ?? 0), 0),
    callMsP50: percentile(made.filter((r) => Number.isFinite(r.ms)).map((r) => r.ms), 50),
    callMsP95: percentile(made.filter((r) => Number.isFinite(r.ms)).map((r) => r.ms), 95),
    stopReason,
    errors: [...new Set(all.filter((r) => r.error).map((r) => r.error!.slice(0, 200)))].slice(0, 20),
  };
  return { calls, summary };
}

// ---------- CLI ----------

async function main(): Promise<void> {
  const arg = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const limit = arg('limit') ? Number(arg('limit')) : Infinity;
  const runs = Number(arg('runs') ?? 3);
  const concurrency = Number(arg('concurrency') ?? 4);
  const timeoutMs = Number(arg('timeout') ?? 120_000);
  const model = arg('model') ?? DEFAULT_MODEL;
  const only = arg('sets')?.split(',');
  const promptArg = arg('prompt');
  const prompt = promptArg === 'v2' || promptArg === 'v3' ? promptArg : undefined;
  const meta = JSON.parse(readFileSync('web/public/data/meta.json', 'utf8')) as DataMeta;
  const loaded = loadSets(meta, 'eval', only);
  for (const p of loaded.problems) console.warn(`skipped ${p}`);
  const items = loaded.items.slice(0, limit);
  const versions = [...new Set(items.map((i) => PROMPT_VERSIONS[prompt ?? promptForSet(i.set)]))].join(', ');
  console.log(`LLM router: ${items.length} questions x ${runs} runs, concurrency ${concurrency}, model ${model ?? 'CLI default'}, prompt ${versions}`);
  const { calls, summary } = await routeBatch(items, meta, runs, { model, timeoutMs, concurrency, ...(prompt ? { prompt } : {}), log: (s) => console.log(s) });
  if (summary.called > 0 || summary.failed > 0) {
    mkdirSync(CACHE_DIR, { recursive: true });
    appendFileSync(BATCH_LOG, JSON.stringify(summary) + '\n', 'utf8');
  }
  let pass = 0;
  let total = 0;
  for (const it of items) {
    const ctx = toAskContext(it.context, meta);
    for (const r of calls.get(it.key) ?? []) {
      if (!r || r.routed.kind === 'error') continue;
      total++;
      if (check(it.expect, r.routed, ctx, meta, false).pass) pass++;
    }
  }
  console.log(
    `\n${summary.called} calls made, ${summary.cached} from cache, ${summary.retries} retries, ${summary.failed} failed; ${(summary.wallMs / 1000).toFixed(1)} s wall; ` +
      `call p50 ${(summary.callMsP50 / 1000).toFixed(1)} s, p95 ${(summary.callMsP95 / 1000).toFixed(1)} s; $${summary.costUsd.toFixed(2)} at list price; model ${summary.model ?? 'n/a'}.`,
  );
  console.log(`${pass}/${total} usable replies match the expectation.`);
  if (summary.stopReason) console.log(`Stopped early: ${summary.stopReason}`);
}

if (process.argv[1] && /llm-router\.ts$/.test(process.argv[1].replace(/\\/g, '/'))) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
