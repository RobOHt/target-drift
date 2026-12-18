/** Minimal scales and tick helpers for the SVG charts. */
import { compact, int } from '../../lib/format';

export type Scale = ((v: number) => number) & { domain: [number, number]; range: [number, number] };

export function linear(domain: [number, number], range: [number, number]): Scale {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0 || 1;
  const f = ((v: number) => r0 + ((v - d0) / span) * (r1 - r0)) as Scale;
  f.domain = domain;
  f.range = range;
  return f;
}

/** Round step: 1, 2 or 5 times a power of ten. */
export function niceStep(span: number, count: number): number {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const m = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return m * mag;
}

/** Clean ticks covering [min, max]; the domain is widened to the outer ticks. */
export function niceTicks(min: number, max: number, count = 4): { ticks: number[]; domain: [number, number] } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { ticks: [0, 1], domain: [0, 1] };
  if (min === max) {
    if (min === 0) return { ticks: [0, 1], domain: [0, 1] };
    const pad = Math.abs(min) * 0.5;
    min -= pad;
    max += pad;
  }
  const step = niceStep(max - min, count);
  const start = Math.floor(min / step + 1e-9) * step;
  const end = Math.ceil(max / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step * 1e-6; v += step) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
  return { ticks, domain: [start, end] };
}

/** One tick style per axis: full numbers below 10,000, compact once the axis reaches it. */
export function axisFormatter(ticks: number[]): (v: number) => string {
  const maxAbs = Math.max(...ticks.map((t) => Math.abs(t)));
  if (maxAbs >= 10_000) return (v) => compact(v);
  const fractional = ticks.some((t) => !Number.isInteger(t));
  if (fractional) {
    const decimals = Math.min(2, Math.max(1, ...ticks.map((t) => (String(t).split('.')[1] ?? '').length)));
    return (v) => v.toFixed(decimals);
  }
  return (v) => int(v);
}

export const percentAxis = (v: number) => `${Math.round(v * 100)}%`;

/** Path of a horizontal bar with a 4px rounded data end and a square baseline end. */
export function hBarPath(x0: number, x1: number, y: number, h: number, r = 4): string {
  const w = Math.abs(x1 - x0);
  if (w < 0.5) return '';
  const rr = Math.min(r, w, h / 2);
  if (x1 >= x0) {
    return `M${x0},${y}H${x1 - rr}Q${x1},${y} ${x1},${y + rr}V${y + h - rr}Q${x1},${y + h} ${x1 - rr},${y + h}H${x0}Z`;
  }
  return `M${x0},${y}H${x1 + rr}Q${x1},${y} ${x1},${y + rr}V${y + h - rr}Q${x1},${y + h} ${x1 + rr},${y + h}H${x0}Z`;
}

/** A rectangle with all four corners rounded (segments of a free-standing segmented bar). */
export function roundedRect(x: number, y: number, w: number, h: number, r = 4): string {
  if (w < 0.5) return '';
  const rr = Math.min(r, w / 2, h / 2);
  return `M${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h - rr}Q${x + w},${y + h} ${x + w - rr},${y + h}H${x + rr}Q${x},${y + h} ${x},${y + h - rr}V${y + rr}Q${x},${y} ${x + rr},${y}Z`;
}
