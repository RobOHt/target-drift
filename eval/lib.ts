/**
 * Shared pieces of the Ask evaluation: question files, contexts, the routed shape both routers produce,
 * scoring, percentiles.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseWeightsKey } from '../src/advisor/params';
import { DEFAULT_WEIGHTS, type AskContext, type RefusalCategory, type SkillName } from '../src/engine/types';

export interface EvalContext {
  brand: number;
  year: number;
  region?: string;
  state?: string;
  city?: string;
  specialtyGroup?: string;
  /** "25,20,15,20,12,8" */
  weights?: string;
}

export type Expect = { skill: SkillName; params: Record<string, string | number> } | { refusal: RefusalCategory } | { help: true };

export interface EvalItem {
  id: string;
  question: string;
  context: EvalContext;
  expect: Expect;
  /** questions in one group are paraphrases and must get the same answer */
  group: string;
  /** file the item came from: "hand", "blind", ... */
  set: string;
}

/** What a router produced, in one shape for the deterministic router and the LLM router. */
export type Routed =
  | { kind: 'answer'; skill: SkillName; params: Record<string, unknown> }
  | { kind: 'refusal'; category: string }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

/** Every eval/questions.<set>.jsonl file. */
export function loadItems(dir = 'eval'): EvalItem[] {
  const files = readdirSync(dir).filter((f) => /^questions\.[\w-]+\.jsonl$/.test(f)).sort();
  const items: EvalItem[] = [];
  for (const f of files) {
    const set = f.split('.')[1]!;
    const lines = readFileSync(join(dir, f), 'utf8').split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines) items.push({ ...(JSON.parse(line) as Omit<EvalItem, 'set'>), set });
  }
  const ids = new Set<string>();
  for (const it of items) {
    if (ids.has(it.id)) throw new Error(`duplicate eval id ${it.id}`);
    ids.add(it.id);
  }
  return items;
}

export function toAskContext(c: EvalContext): AskContext {
  const scope: AskContext['scope'] = { brand: c.brand, year: c.year };
  if (c.region) scope.region = c.region;
  if (c.state) scope.state = c.state;
  if (c.city) scope.city = c.city;
  if (c.specialtyGroup) scope.specialtyGroup = c.specialtyGroup;
  return { scope, weights: c.weights ? parseWeightsKey(c.weights) : DEFAULT_WEIGHTS };
}

export function expectedKind(e: Expect): 'answer' | 'refusal' | 'help' {
  return 'skill' in e ? 'answer' : 'refusal' in e ? 'refusal' : 'help';
}

function sameValue(want: string | number, got: unknown): boolean {
  if (typeof want === 'number') return typeof got === 'number' ? got === want : Number(got) === want;
  return typeof got === 'string' && got.toLowerCase() === want.toLowerCase();
}

/** Right kind; for answers the right skill and every expected param (extra params are allowed). */
export function matches(e: Expect, got: Routed): boolean {
  if ('skill' in e) {
    if (got.kind !== 'answer' || got.skill !== e.skill) return false;
    return Object.entries(e.params).every(([k, v]) => sameValue(v, got.params[k]));
  }
  if ('refusal' in e) return got.kind === 'refusal' && got.category === e.refusal;
  return got.kind === 'help';
}

/** A canonical string of a routed result, for consistency across runs and paraphrases. */
export function routedKey(r: Routed): string {
  if (r.kind === 'answer') {
    const params = Object.fromEntries(Object.keys(r.params).sort().map((k) => [k, r.params[k]]));
    return `answer:${r.skill}:${JSON.stringify(params)}`;
  }
  if (r.kind === 'refusal') return `refusal:${r.category}`;
  if (r.kind === 'help') return 'help';
  return `error:${r.message}`;
}

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i]!;
}

export function pct(n: number, d: number): string {
  return d === 0 ? 'n/a' : `${((100 * n) / d).toFixed(1)}%`;
}
