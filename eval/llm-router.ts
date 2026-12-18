/**
 * An LLM router for comparison only: a language model reads the question, the context and the skill catalog
 * and writes the same SkillCall JSON the deterministic router builds. It is never used by the app; the eval
 * compares the two on accuracy and on consistency across repeated runs.
 *
 * It calls the headless Claude Code CLI, one question at a time:
 *   claude -p --model <model> --output-format json --max-turns 1 --tools "" --system-prompt-file <f>
 *          --safe-mode --strict-mcp-config --no-session-persistence      (question on stdin)
 * from an empty temporary folder, so no project instructions, tools or MCP servers reach the model.
 * Every result is cached in eval/.cache/llm/ by (model, prompt version, question, context, run), so a report
 * can be rebuilt without calling the model again; run i of a question is a separate call and cache entry.
 *
 * Try it:  npx tsx eval/llm-router.ts --limit 3 [--model claude-haiku-5-5] [--runs 1]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fnv1a64 } from '../src/advisor/answerId';
import { SKILLS } from '../src/advisor/catalog';
import { FACTOR_ORDER, weightsKey } from '../src/advisor/params';
import type { AskContext, DataMeta, SkillName } from '../src/engine/types';
import { loadItems, matches, routedKey, toAskContext, type Routed } from './lib';

export const PROMPT_VERSION = 'llm-router-v1';
export const DEFAULT_MODEL = process.env.LLM_ROUTER_MODEL ?? 'claude-sonnet-5-5';
export const CACHE_DIR = join('eval', '.cache', 'llm');
const CLAUDE_BIN = process.env.CLAUDE_BIN ?? 'claude';

const REFUSALS: [string, string][] = [
  ['new_rx', 'NBRx, NRx, new to brand, new patients, refills: the data counts claims only'],
  ['payer', 'commercial, Medicaid, cash, payer mix, formulary, insurance: the data is Medicare Part D only'],
  ['future_year', 'years after the latest data year, forecasts, predictions'],
  ['identity', 'prescriber names, NPIs, contact details, identifying a prescriber'],
  ['patient', 'anything at patient level: age, diagnosis, adherence, persistence, dose'],
  ['other_class', 'drugs outside the GLP-1/GIP class (insulin alone, SGLT2, DPP-4, metformin, statins...)'],
  ['price', 'price, cost, spend, rebates, revenue, cost effectiveness'],
  ['unknown', 'off topic questions, and requests to take an action (send, approve, add, export)'],
];

export function systemPrompt(meta: DataMeta): string {
  const products = meta.products.map((p) => `${p.id} ${p.name} (${p.molecule})`).join('; ');
  const regions = [...new Set(meta.states.map((s) => s.region))].filter((r) => r !== 'Other').join(', ');
  const specialties = meta.specialtyGroups.map((g) => g.name).join(', ');
  const skills = SKILLS.map((s) => `- ${s.skill}: ${s.description} Params: ${s.params.map((p) => `${p.name} (${p.type}${p.doc ? `; ${p.doc}` : ''})`).join(', ')}.`).join('\n');
  return [
    `You route questions for "Ask", a question panel over public Medicare Part D prescribing data for the GLP-1/GIP class, ${Math.min(...meta.years)} to ${meta.latestYear}.`,
    'Pick exactly one: a skill call, a refusal, or help. Reply with one JSON object and nothing else.',
    '',
    'Skills:',
    skills,
    '',
    'Refusal categories (out of scope, checked before skills):',
    ...REFUSALS.map(([k, v]) => `- ${k}: ${v}`),
    '',
    'Answer help when no skill clearly fits, or a required param is missing (explain_score needs a pid; what_if needs a factor), or a list year leaves nothing to compare.',
    '',
    `Products (product_id name (molecule)): ${products}. A molecule alone means its first brand (semaglutide = Ozempic, tirzepatide = Mounjaro, liraglutide = Victoza, exenatide = Byetta).`,
    `Regions: ${regions}. Specialties: ${specialties}.`,
    `Score factors: ${FACTOR_ORDER.join(', ')} ("growth" = classGrowth, "volume" = brandVolume, "GLP-1 volume" or "potential" = classVolume, "competitor volume" = switchOpportunity, "trend" = brandTrend, "share" = brandShare). direction: up for more weight, down for less.`,
    '',
    'Param rules:',
    '- Use the context for brand, year, territory, specialty and weights when the question does not name them; the question wins over the context.',
    '- A place named in the question replaces the context territory; "nationally" removes it. Cities come only from the context.',
    `- "this year" = ${meta.latestYear}; "last year" = ${meta.latestYear - 1}; "this quarter", "this month", "this week" = ${meta.latestYear}.`,
    '- share_trend: from = first year of the trend (default the first data year); year = last year.',
    '- missed and drift: baseYear = the year the list was built (default year - 1); minDecile default 6.',
    '- brand and vs are product_id integers; state is a two letter code; pid is upper case; weights is the context weights string.',
    '',
    'Output, one of:',
    '{"skill": "<skill name>", "params": {"<name>": <value>, ...}}',
    '{"refusal": "<category>"}',
    '{"help": true}',
  ].join('\n');
}

export function userPrompt(question: string, ctx: AskContext, meta: DataMeta): string {
  const s = ctx.scope;
  const brand = meta.products.find((p) => p.id === s.brand)?.name ?? String(s.brand);
  const territory = s.city ? `${s.city}, ${s.state}` : s.state ? `${s.state}` : s.region ? `${s.region} region` : 'national';
  return [
    `Context: brand ${brand} (product_id ${s.brand}), year ${s.year}, territory ${territory}${s.state ? ` (state ${s.state})` : ''}${s.region ? `, region ${s.region}` : ''}${s.city ? `, city ${s.city}` : ''}, specialty ${s.specialtyGroup ?? 'all'}, weights "${weightsKey(ctx.weights)}".`,
    `Question: ${question}`,
  ].join('\n');
}

// ---------- parsing ----------

/** Every top level JSON object in a text (models sometimes answer twice). */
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

const SKILL_NAMES = new Set<string>(SKILLS.map((s) => s.skill));

/** Light normalization so equal calls compare equal: numeric strings to numbers, codes upper case. */
function normalizeParams(params: Record<string, unknown>, meta: DataMeta): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === null || v === undefined || v === '') continue;
    let x: unknown = v;
    if ((k === 'brand' || k === 'vs') && typeof v === 'string') x = meta.products.find((p) => p.name.toLowerCase() === v.toLowerCase())?.id ?? (Number.isFinite(Number(v)) ? Number(v) : v);
    else if (typeof v === 'string' && /^\d+$/.test(v) && k !== 'pid' && k !== 'weights') x = Number(v);
    else if ((k === 'state' || k === 'pid') && typeof v === 'string') x = v.toUpperCase();
    out[k] = x;
  }
  return out;
}

export function toRouted(text: string, meta: DataMeta): Routed {
  const objects = jsonObjects(text).filter((o): o is Record<string, unknown> => !!o && typeof o === 'object');
  const recognised = objects.filter((o) => typeof o.skill === 'string' || typeof o.refusal === 'string' || o.help === true);
  if (!recognised.length) return { kind: 'error', message: `no routing JSON in: ${text.slice(0, 120)}` };
  // the most complete answer: the one with the most params, latest on ties
  const best = recognised.reduce((a, b) => (Object.keys((b.params as object) ?? {}).length >= Object.keys((a.params as object) ?? {}).length ? b : a));
  if (typeof best.skill === 'string') {
    if (!SKILL_NAMES.has(best.skill)) return { kind: 'error', message: `unknown skill ${best.skill}` };
    return { kind: 'answer', skill: best.skill as SkillName, params: normalizeParams((best.params as Record<string, unknown>) ?? {}, meta) };
  }
  if (typeof best.refusal === 'string') return { kind: 'refusal', category: best.refusal };
  return { kind: 'help' };
}

// ---------- calling the CLI ----------

export interface LlmResult {
  routed: Routed;
  raw: string;
  ms: number;
  costUsd: number | null;
  cached: boolean;
}

function runClaude(system: string, prompt: string, model: string, timeoutMs: number): Promise<{ text: string; ms: number; costUsd: number | null }> {
  const dir = mkdtempSync(join(tmpdir(), 'ask-llm-router-'));
  const systemFile = join(dir, 'system.txt');
  writeFileSync(systemFile, system, 'utf8');
  const args = ['-p', '--model', model, '--output-format', 'json', '--max-turns', '1', '--tools', '', '--system-prompt-file', systemFile, '--safe-mode', '--strict-mcp-config', '--no-session-persistence'];
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, args, { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`claude timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      rmSync(dir, { recursive: true, force: true });
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${err.slice(0, 300)}`));
      try {
        const env = JSON.parse(out) as { result?: string; is_error?: boolean; total_cost_usd?: number };
        if (env.is_error) return reject(new Error(`claude error: ${String(env.result).slice(0, 300)}`));
        resolve({ text: String(env.result ?? ''), ms: performance.now() - t0, costUsd: env.total_cost_usd ?? null });
      } catch {
        reject(new Error(`unreadable claude output: ${out.slice(0, 300)}`));
      }
    });
    child.stdin.end(prompt, 'utf8');
  });
}

export interface LlmOptions {
  model?: string;
  timeoutMs?: number;
  /** only read the cache; a missing entry is an error result */
  offline?: boolean;
}

/** Route one question with the LLM (run i is its own cached call). */
export async function llmRoute(question: string, ctx: AskContext, meta: DataMeta, run: number, opts: LlmOptions = {}): Promise<LlmResult> {
  const model = opts.model ?? DEFAULT_MODEL;
  const system = systemPrompt(meta);
  const prompt = userPrompt(question, ctx, meta);
  const key = fnv1a64(JSON.stringify({ model, PROMPT_VERSION, system, prompt, run })).toString(16).padStart(16, '0');
  const file = join(CACHE_DIR, `${key}.json`);
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8')) as { raw: string; ms: number; costUsd: number | null };
    return { routed: toRouted(c.raw, meta), raw: c.raw, ms: c.ms, costUsd: c.costUsd, cached: true };
  }
  if (opts.offline) return { routed: { kind: 'error', message: 'not in cache' }, raw: '', ms: 0, costUsd: null, cached: false };
  const { text, ms, costUsd } = await runClaude(system, prompt, model, opts.timeoutMs ?? 120_000);
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify({ model, promptVersion: PROMPT_VERSION, question, prompt, run, raw: text, ms, costUsd, at: new Date().toISOString() }, null, 2));
  return { routed: toRouted(text, meta), raw: text, ms, costUsd, cached: false };
}

// ---------- CLI: a few questions, to prove the wiring ----------

async function main(): Promise<void> {
  const arg = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const limit = Number(arg('limit') ?? 3);
  const runs = Number(arg('runs') ?? 1);
  const model = arg('model') ?? DEFAULT_MODEL;
  const meta = JSON.parse(readFileSync('web/public/data/meta.json', 'utf8')) as DataMeta;
  const items = loadItems().slice(0, limit);
  for (const it of items) {
    for (let run = 0; run < runs; run++) {
      const r = await llmRoute(it.question, toAskContext(it.context), meta, run, { model });
      const ok = matches(it.expect, r.routed);
      console.log(`${it.id} run ${run} ${ok ? 'MATCH' : 'MISS '} ${r.cached ? 'cached' : `${Math.round(r.ms)} ms`} ${routedKey(r.routed)}  <- ${it.question}`);
    }
  }
}

if (process.argv[1] && /llm-router\.ts$/.test(process.argv[1].replace(/\\/g, '/'))) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
