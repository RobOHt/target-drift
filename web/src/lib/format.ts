/**
 * Display formatting for the UI chrome (sizes, timings, counts, shares).
 * Rules follow docs/SPEC.md 3.4: thousands separators, shares as whole percent (one decimal under 1%),
 * share changes in points, and never NaN, Infinity or -0 on screen.
 */

const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const oneDecFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Remove the sign from values that round to zero, so -0 never shows. */
function clean(n: number, digits: number): number {
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) || r === 0 ? 0 : r;
}

function finite(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

/** Placeholder for a missing value. Plain text on purpose: the copy style allows no dashes. */
const DASH = 'n/a';

/** 1,234,567 */
export function int(n: number | null | undefined): string {
  if (!finite(n)) return DASH;
  return intFmt.format(clean(n, 0));
}

/** 1.4M, 12.9K, 950 */
export function compact(n: number | null | undefined): string {
  if (!finite(n)) return DASH;
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 1e9) return `${sign}${trim(a / 1e9)}B`;
  if (a >= 1e6) return `${sign}${trim(a / 1e6)}M`;
  if (a >= 1e4) return `${sign}${trim(a / 1e3)}K`;
  return int(n);
}

function trim(x: number): string {
  // 12.0 -> 12, 1.44 -> 1.4, 120.4 -> 120
  if (x >= 100) return intFmt.format(Math.round(x));
  const r = Math.round(x * 10) / 10;
  return Number.isInteger(r) ? String(r) : oneDecFmt.format(r);
}

/** A ratio 0..1 as percent: 41%, 0.6% under 1%, 0% for zero. */
export function pct(ratio: number | null | undefined): string {
  if (!finite(ratio)) return DASH;
  const p = ratio * 100;
  if (p === 0) return '0%';
  if (Math.abs(p) < 1) return `${oneDecFmt.format(clean(p, 1))}%`;
  return `${intFmt.format(clean(p, 0))}%`;
}

/** A ratio 0..1 as percent with one decimal: 89.4% */
export function pct1(ratio: number | null | undefined): string {
  if (!finite(ratio)) return DASH;
  return `${oneDecFmt.format(clean(ratio * 100, 1))}%`;
}

/** A share change (ratio difference) as points: +6 pts, -0.4 pts, 0 pts. */
export function pts(delta: number | null | undefined, signed = true): string {
  if (!finite(delta)) return DASH;
  const p = delta * 100;
  const v = Math.abs(p) < 1 ? clean(p, 1) : clean(p, 0);
  const s = Math.abs(v) < 1 && v !== 0 ? oneDecFmt.format(Math.abs(v)) : intFmt.format(Math.abs(v));
  const sign = signed ? (v > 0 ? '+' : v < 0 ? '-' : '') : v < 0 ? '-' : '';
  return `${sign}${s} pts`;
}

/** Signed integer: +1,234 or -56 or 0 */
export function signedInt(n: number | null | undefined): string {
  if (!finite(n)) return DASH;
  const v = clean(n, 0);
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}${intFmt.format(Math.abs(v))}`;
}

/** Bytes as KB or MB with one decimal: 5.2 MB, 15.2 KB */
export function bytes(n: number | null | undefined): string {
  if (!finite(n)) return DASH;
  if (n >= 1e9) return `${oneDecFmt.format(n / 1e9)} GB`;
  if (n >= 1e6) return `${oneDecFmt.format(n / 1e6)} MB`;
  if (n >= 1e3) return `${oneDecFmt.format(n / 1e3)} KB`;
  return `${intFmt.format(n)} B`;
}

/** Milliseconds: 84 ms, 1.2 s */
export function ms(n: number | null | undefined): string {
  if (!finite(n)) return DASH;
  if (n >= 1000) return `${oneDecFmt.format(n / 1000)} s`;
  if (n >= 10) return `${intFmt.format(Math.round(n))} ms`;
  return `${oneDecFmt.format(clean(n, 1))} ms`;
}

/** Score 0..10 with one decimal. */
export function score(n: number | null | undefined): string {
  if (!finite(n)) return DASH;
  return oneDecFmt.format(clean(n, 1));
}

/** 2026-12-17 to "Dec 17, 2026" */
export function date(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

/** "Dec 17, 2026, 3:04 PM" */
export function dateTime(iso: string | number | null | undefined): string {
  if (iso === null || iso === undefined) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** "3:04:05 PM" for log rows */
export function time(at: number): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return DASH;
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

/** 1st, 2nd, 3rd, 11th */
export function ordinal(n: number): string {
  const v = Math.abs(Math.round(n));
  const t = v % 100;
  if (t >= 11 && t <= 13) return `${int(n)}th`;
  switch (v % 10) {
    case 1:
      return `${int(n)}st`;
    case 2:
      return `${int(n)}nd`;
    case 3:
      return `${int(n)}rd`;
    default:
      return `${int(n)}th`;
  }
}

/** "1 HCP", "2 HCPs" */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${int(n)} ${n === 1 ? one : many}`;
}
