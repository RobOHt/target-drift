/** Small statistics helpers for the diagnostics and performance readouts. */

/** Percentile with linear interpolation between closest ranks; p in 0..100. Returns null for no data. */
export function percentile(values: readonly number[], p: number): number | null {
  const xs = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (xs.length === 0) return null;
  if (xs.length === 1) return xs[0] ?? null;
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (xs.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const a = xs[lo] ?? 0;
  const b = xs[hi] ?? a;
  return a + (b - a) * (rank - lo);
}

export interface LatencySummary {
  count: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
  total: number;
}

export function summarize(ms: readonly number[]): LatencySummary {
  const finite = ms.filter((v) => Number.isFinite(v));
  return {
    count: finite.length,
    p50: percentile(finite, 50),
    p95: percentile(finite, 95),
    max: finite.length ? Math.max(...finite) : null,
    total: finite.reduce((a, b) => a + b, 0),
  };
}
