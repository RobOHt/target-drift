/**
 * groundingCheck(answer, trace?): proves an answer's narrative says no number it cannot trace.
 *
 *  1. Every number in the narrative (bold or not, years and ordinals included) is listed in answer.numbers,
 *     and every listed number appears in the narrative.
 *  2. Each listed text is a correct rendering of its value: "31%" for 0.31, "7 pts" for -0.07, "1,204" for
 *     1204, "99th" for 98.6, within the rounding the text shows.
 *  3. With the trace (the skill result and call), each source path resolves to exactly the listed value, so
 *     the number is a field of the skill result, a call parameter or a named constant.
 *  4. The text is clean: no NaN, undefined, unfilled slots or unit mixups (format.ts textProblems), no em or
 *     en dashes, no exclamation marks.
 *
 * Not numbers: the "1" in GLP-1, and pids ("HCP 7F3A2C"), which are ids.
 */
import { textProblems } from '../engine/format';
import type { Answer, DataMeta, SkillCall } from '../engine/types';
import { CONSTANTS, readPath } from './quote';

export interface GroundingTrace {
  call: SkillCall | null;
  data: unknown;
  meta: DataMeta;
}

export interface GroundingReport {
  ok: boolean;
  /** number texts found in the narrative, in order */
  found: string[];
  problems: string[];
}

/** A number as text: optional "<", sign, digits with thousands commas, decimals, then %, pts, or an ordinal suffix. */
const NUMBER_RE = /(?<![\w.,])<?[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:%| pts?\b|st\b|nd\b|rd\b|th\b)?(?![\w])|(?<![\w.,])<?[+-]?\d+(?:\.\d+)?(?:%| pts?\b|st\b|nd\b|rd\b|th\b)?(?![\w])/g;

/** Plain text of a narrative with ids and class names taken out. */
export function numberFreeOfIds(narrative: string): string {
  return narrative
    .replace(/\*\*/g, '')
    .replace(/\bHCP [0-9A-Z]{6}\b/g, 'HCP')
    .replace(/GLP-1/g, 'GLP');
}

export function numbersIn(narrative: string): string[] {
  return numberFreeOfIds(narrative).match(NUMBER_RE) ?? [];
}

/** True when `text` is how `value` prints: % and pts are value * 100, others the value itself. */
export function rendersAs(text: string, value: number): boolean {
  const m = /^(<)?([+-])?([\d,]+(?:\.\d+)?)(%| pts?|st|nd|rd|th)?$/.exec(text);
  if (!m || !Number.isFinite(value)) return false;
  const digits = m[3]!.replace(/,/g, '');
  const shown = Number(digits);
  const decimals = (digits.split('.')[1] ?? '').length;
  const unit = (m[4] ?? '').trim();
  const actual = unit === '%' || unit.startsWith('pt') ? value * 100 : value;
  if (m[1]) return Math.abs(actual) > 0 && Math.abs(actual) < shown;
  if (m[2] === '-' && actual > 0) return false;
  if (m[2] === '+' && actual < 0) return false;
  return Math.abs(Math.abs(actual) - shown) <= 0.5 * 10 ** -decimals + 1e-9;
}

function resolve(source: string, trace: GroundingTrace): unknown {
  const years = [...trace.meta.years].sort((a, b) => a - b);
  const root = {
    data: trace.data,
    params: trace.call?.params ?? {},
    const: CONSTANTS,
    meta: { latestYear: trace.meta.latestYear, firstYear: years[0], years },
  };
  return readPath(root, source);
}

export function groundingCheck(answer: Answer, trace?: GroundingTrace): GroundingReport {
  const problems: string[] = [];
  const found = numbersIn(answer.narrative);
  const listed = new Set(answer.numbers.map((x) => x.text));
  for (const f of found) if (!listed.has(f)) problems.push(`"${f}" is in the narrative but not in numbers`);
  const foundSet = new Set(found);
  for (const x of answer.numbers) {
    if (!foundSet.has(x.text)) problems.push(`"${x.text}" (${x.source}) is listed but not in the narrative`);
    if (!rendersAs(x.text, x.value)) problems.push(`"${x.text}" does not render ${x.value} (${x.source})`);
    if (trace) {
      const v = resolve(x.source, trace);
      if (typeof v !== 'number' || (v !== x.value && Math.abs(v - x.value) > 1e-12)) {
        problems.push(`${x.source} resolves to ${String(v)}, not ${x.value}`);
      }
    }
  }
  for (const t of [answer.narrative, ...answer.followUps, answer.nextStep?.label ?? '']) {
    for (const p of textProblems(t.replace(/\*\*/g, ''))) problems.push(`${p}: "${t}"`);
    if (/[–—]/.test(t)) problems.push(`en or em dash: "${t}"`);
    if (t.includes('!')) problems.push(`exclamation mark: "${t}"`);
  }
  return { ok: problems.length === 0, found, problems };
}
