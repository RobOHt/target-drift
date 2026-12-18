/**
 * Shared pieces of the Ask evaluation: question files, validation, a concurrency pool, percentiles.
 * The semantic vocabulary and its mapping to Ask's params live in expect.ts.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DataMeta } from '../src/engine/types';
import { FACTOR_KEYS, REFUSAL_CATEGORIES, SKILL_NAMES, normalizeGeo, productId, type ContextSpec, type Expect } from './expect';

export interface EvalItem {
  /** "<set>:<id>", unique across files */
  key: string;
  id: string;
  /** the file it came from: eval/questions.<set>.jsonl */
  set: string;
  question: string;
  context: ContextSpec;
  expect: Expect;
  /** paraphrase group, scoped to the set: "<set>:<group>" */
  group: string;
  line: number;
}

export interface LoadedSets {
  items: EvalItem[];
  /** each file read, with its sha256 and modification time, so a report names the exact version it scored */
  files: { set: string; file: string; lines: number; items: number; sha256: string; modified: string }[];
  /** lines that could not be used, with the reason */
  problems: string[];
}

const FIELD_TYPES: Record<string, 'string' | 'number'> = {
  brand: 'string',
  geo: 'string',
  year: 'number',
  baseYear: 'number',
  minDecile: 'number',
  factor: 'string',
  direction: 'string',
  pid: 'string',
  note: 'string',
};

/** Why an item cannot be scored, or null. Unknown expectation fields are allowed (they are reported unchecked). */
function invalid(x: Record<string, unknown>, meta: DataMeta): string | null {
  if (typeof x.id !== 'string' || !x.id) return 'missing id';
  if (typeof x.question !== 'string') return 'missing question';
  const c = x.context as Record<string, unknown> | undefined;
  if (!c || typeof c !== 'object') return 'missing context';
  if (productId(c.brand as string | number, meta) === null) return `unknown context brand ${JSON.stringify(c.brand)}`;
  if (typeof c.year !== 'number' || !meta.years.includes(c.year)) return `context year ${JSON.stringify(c.year)} is not a data year`;
  if (c.geo !== undefined && normalizeGeo(c.geo, meta) === null) return `unknown context geo ${JSON.stringify(c.geo)}`;
  const e = x.expect as Record<string, unknown> | undefined;
  if (!e || typeof e !== 'object') return 'missing expect';
  if ('refusal' in e) return (REFUSAL_CATEGORIES as readonly unknown[]).includes(e.refusal) ? null : `unknown refusal category ${JSON.stringify(e.refusal)}`;
  if ('help' in e) return e.help === true ? null : 'help must be true';
  if (!(SKILL_NAMES as readonly unknown[]).includes(e.skill)) return `unknown skill ${JSON.stringify(e.skill)}`;
  for (const [k, t] of Object.entries(FIELD_TYPES)) {
    if (e[k] !== undefined && typeof e[k] !== t) return `${k} must be a ${t}`;
  }
  if (e.factor !== undefined && !(FACTOR_KEYS as readonly unknown[]).includes(e.factor)) return `unknown factor ${JSON.stringify(e.factor)}`;
  if (e.direction !== undefined && e.direction !== 'more' && e.direction !== 'less') return 'direction must be "more" or "less"';
  return null;
}

/** Every eval/questions.<set>.jsonl file, validated. Bad lines are skipped and reported, never fatal. */
export function loadSets(meta: DataMeta, dir = 'eval', only?: string[]): LoadedSets {
  const out: LoadedSets = { items: [], files: [], problems: [] };
  const files = readdirSync(dir)
    .filter((f) => /^questions\.[\w-]+\.jsonl$/.test(f))
    .sort((a, b) => (a === 'questions.hand.jsonl' ? -1 : b === 'questions.hand.jsonl' ? 1 : a.localeCompare(b)));
  for (const file of files) {
    const set = file.split('.')[1]!;
    if (only && !only.includes(set)) continue;
    const bytes = readFileSync(join(dir, file));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const modified = statSync(join(dir, file)).mtime.toISOString();
    const lines = bytes.toString('utf8').split(/\r?\n/);
    const seen = new Set<string>();
    let count = 0;
    let used = 0;
    lines.forEach((text, i) => {
      if (!text.trim()) return;
      count++;
      let x: Record<string, unknown>;
      try {
        x = JSON.parse(text) as Record<string, unknown>;
      } catch {
        out.problems.push(`${file}:${i + 1} is not JSON`);
        return;
      }
      const why = invalid(x, meta);
      if (why) {
        out.problems.push(`${file}:${i + 1} (${String(x.id ?? '?')}): ${why}`);
        return;
      }
      const id = x.id as string;
      if (seen.has(id)) {
        out.problems.push(`${file}:${i + 1}: duplicate id ${id}`);
        return;
      }
      seen.add(id);
      const c = x.context as ContextSpec;
      out.items.push({
        key: `${set}:${id}`,
        id,
        set,
        question: x.question as string,
        context: { brand: c.brand, year: c.year, geo: c.geo ?? 'US' },
        expect: x.expect as Expect,
        group: `${set}:${typeof x.group === 'string' && x.group ? x.group : id}`,
        line: i + 1,
      });
      used++;
    });
    out.files.push({ set, file: `eval/${file}`, lines: count, items: used, sha256, modified });
  }
  return out;
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Nearest rank percentile. */
export function percentile(xs: readonly number[], p: number): number {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i]!;
}

/** A ratio with its parts, so reports can show "41/42 (97.6%)" and the app can show either. */
export interface Ratio {
  n: number;
  d: number;
  /** n / d, or null when d is 0 */
  rate: number | null;
}

export function ratio(n: number, d: number): Ratio {
  return { n, d, rate: d ? n / d : null };
}

export function fmtRatio(r: Ratio): string {
  return r.d ? `${r.n}/${r.d} (${((100 * r.n) / r.d).toFixed(1)}%)` : 'n/a';
}

export function fmtPct(r: Ratio): string {
  return r.rate === null ? 'n/a' : `${(100 * r.rate).toFixed(1)}%`;
}

export function fmtMs(x: number): string {
  if (!Number.isFinite(x)) return 'n/a';
  return x >= 1000 ? `${(x / 1000).toFixed(1)} s` : x >= 100 ? `${Math.round(x)} ms` : `${x.toFixed(1)} ms`;
}
