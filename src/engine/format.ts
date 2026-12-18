/**
 * Number formatting for every number the app shows in text (SPEC 3.4).
 *
 * Pure functions with no Intl, so the browser, node tests and evals print the same strings.
 * Rounding is half away from zero, applied to the magnitude, so a value that rounds to zero is
 * printed without a sign ("0 pts", never "-0 pts"). Non-finite input prints "n/a" instead of
 * NaN or Infinity; generated text is tested to never contain it.
 *
 * Units, matching `Reason['facts']`:
 *  - claims, rank: integers with thousands separators ("1,234")
 *  - share: a fraction 0..1 printed as whole percent, one decimal under 1% ("41%", "0.6%")
 *  - pts: a difference of two shares (a fraction) printed in points ("6 pts", "0.4 pts")
 *  - pct: a relative change (a fraction) printed in percent, one decimal under 10% ("4.2%", "38%")
 *  - year: printed as is ("2024")
 */

const NA = 'n/a';

/** Round half away from zero to `decimals` places. Never returns -0. */
export function roundHalfAway(x: number, decimals = 0): number {
  const f = 10 ** decimals;
  const r = Math.round(Math.abs(x) * f) / f;
  return r === 0 ? 0 : Math.sign(x) * r;
}

/** Digits of a non-negative integer with thousands separators. Exact above 2^53 via BigInt. */
function groupDigits(n: number): string {
  const digits = n >= 1e21 ? BigInt(n).toString() : String(n);
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Whole number below 10 (or 1) with one decimal, else whole with separators: the share and change rule. */
function percentMagnitude(p: number, oneDecimalBelow: number): string {
  const tenth = roundHalfAway(p, 1);
  if (tenth < oneDecimalBelow) return tenth === 0 ? '0' : tenth.toFixed(1);
  return groupDigits(roundHalfAway(p));
}

/** Integers with thousands separators: 1234 -> "1,234", -1234.6 -> "-1,235". */
export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return NA;
  const r = roundHalfAway(n);
  return (r < 0 ? '-' : '') + groupDigits(Math.abs(r));
}

/** A count of claims with its unit: "1 claim", "1,234 claims". */
export function fmtClaims(n: number): string {
  if (!Number.isFinite(n)) return NA;
  return `${fmtInt(n)} ${roundHalfAway(n) === 1 ? 'claim' : 'claims'}`;
}

/**
 * A share (fraction 0..1) as whole percent, one decimal under 1%: 0.41 -> "41%", 0.006 -> "0.6%".
 * A share that is not zero but rounds to 0.0% prints "<0.1%", so a real share never reads as none.
 */
export function fmtShare(x: number): string {
  if (!Number.isFinite(x)) return NA;
  if (x === 0) return '0%';
  const p = Math.abs(x) * 100;
  if (roundHalfAway(p, 1) === 0) return '<0.1%';
  return (x < 0 ? '-' : '') + percentMagnitude(p, 1) + '%';
}

/** Size of a share change (fraction) in points, no sign: 0.062 -> "6 pts", -0.004 -> "0.4 pts", 0.01 -> "1 pt". */
export function fmtPts(d: number): string {
  if (!Number.isFinite(d)) return NA;
  const text = percentMagnitude(Math.abs(d) * 100, 1);
  return `${text} ${text === '1' ? 'pt' : 'pts'}`;
}

/** Signed share change in points: "+6 pts", "-0.4 pts", "0 pts". */
export function fmtSignedPts(d: number): string {
  if (!Number.isFinite(d)) return NA;
  const text = fmtPts(d);
  if (text.startsWith('0 ')) return text;
  return (d > 0 ? '+' : '-') + text;
}

/** Size of a relative change (fraction), no sign, one decimal under 10%: 0.042 -> "4.2%", -0.38 -> "38%". */
export function fmtRelChange(r: number): string {
  if (!Number.isFinite(r)) return NA;
  return percentMagnitude(Math.abs(r) * 100, 10) + '%';
}

/** Signed relative change: "+4.2%", "-38%", "0%". */
export function fmtSignedRelChange(r: number): string {
  if (!Number.isFinite(r)) return NA;
  const text = fmtRelChange(r);
  if (text === '0%') return text;
  return (r > 0 ? '+' : '-') + text;
}

/** Relative change from `from` to `to`, or null when `from` is 0 (no base to compare with). */
export function relChange(from: number, to: number): number | null {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === 0) return null;
  return (to - from) / from;
}

/** True when a relative change counts as flat: within 1% either way (SPEC 3.4). */
export function isFlat(r: number): boolean {
  return Math.abs(r) <= 0.01;
}

/**
 * The `{changed}` phrase for a quantity going from `from` to `to`:
 * "grew 12%", "fell 4.2%" or "held flat" (within 1%). From zero it reads "grew from none".
 */
export function fmtChanged(from: number, to: number): string {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return NA;
  const r = relChange(from, to);
  if (r === null) return to === 0 ? 'held flat' : to > 0 ? 'grew from none' : 'fell from none';
  if (isFlat(r)) return 'held flat';
  return `${r > 0 ? 'grew' : 'fell'} ${fmtRelChange(r)}`;
}

/** A 0..10 score with one decimal: 6.94 -> "6.9", 7 -> "7.0". */
export function fmtScore(s: number): string {
  if (!Number.isFinite(s)) return NA;
  const r = roundHalfAway(s, 1);
  return (r < 0 ? '-' : '') + Math.abs(r).toFixed(1);
}

/** A signed score change with one decimal: "+1.8", "-0.4", "0.0". */
export function fmtSignedScore(d: number): string {
  if (!Number.isFinite(d)) return NA;
  const r = roundHalfAway(d, 1);
  return (r > 0 ? '+' : r < 0 ? '-' : '') + Math.abs(r).toFixed(1);
}

/** English ordinal of an integer: 1 -> "1st", 12 -> "12th", 23 -> "23rd", 1001 -> "1,001st". */
export function fmtOrdinal(n: number): string {
  if (!Number.isFinite(n)) return NA;
  const r = roundHalfAway(n);
  const abs = Math.abs(r);
  const lastTwo = abs % 100;
  const suffix = lastTwo >= 11 && lastTwo <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][abs % 10] ?? 'th';
  return fmtInt(r) + suffix;
}

export type FactUnit = 'claims' | 'share' | 'pts' | 'pct' | 'year' | 'rank';

/** How a fact of each unit is printed in text (sizes only; signs and verbs come from the sentence). */
export function fmtFact(unit: FactUnit, value: number): string {
  switch (unit) {
    case 'claims':
    case 'rank':
      return fmtInt(value);
    case 'share':
      return fmtShare(value);
    case 'pts':
      return fmtPts(value);
    case 'pct':
      return fmtRelChange(value);
    case 'year':
      return Number.isSafeInteger(value) ? String(value) : NA;
  }
}

/**
 * The digit groups of a text ("1,234", "0.6", "2024"), used by tests and the Ask grounding check to
 * prove every number in generated text comes from a fact. "GLP-1" is a class name, not a number.
 */
export function digitGroups(text: string): string[] {
  return text.replace(/GLP-1/g, 'GLP').match(/\d+(?:[.,]\d+)*/g) ?? [];
}

/**
 * Problems in generated text, empty when clean: NaN, undefined, null, Infinity, n/a, a negative zero,
 * an unfilled {slot} or [slot], doubled or stray spaces, and unit mixups ("% pts", "claims claims").
 * Used by the reason, drift and scenario tests, and by the Ask grounding check.
 */
export function textProblems(text: string): string[] {
  const checks: [RegExp, string][] = [
    [/NaN|undefined|null|Infinity|n\/a/, 'non-number leaked into text'],
    [/-0(?:\.0+)?(?![\d.])/, 'negative zero'],
    [/\{[^}]*\}|\[[^\]]*\]/, 'unfilled slot'],
    [/ {2}/, 'doubled space'],
    [/\s[.,;:)]/, 'space before punctuation'],
    [/^\s|\s$/, 'leading or trailing space'],
    [/%\s*pts?\b|\bpts?\s*%|\bclaims\s+claims\b|%%/, 'unit mixup'],
  ];
  return checks.filter(([re]) => re.test(text)).map(([, what]) => what);
}
