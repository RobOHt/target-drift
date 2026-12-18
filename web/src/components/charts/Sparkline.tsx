/**
 * Sparkline: a de-emphasized line with the current period marked in the accent color.
 * Cheap enough for every row of a virtualized table; the label is its text alternative.
 */
import { int } from '../../lib/format';

export interface SparklineProps {
  values: number[];
  labels?: (string | number)[];
  /** text alternative prefix, e.g. "Trulicity claims" */
  label: string;
  width?: number;
  height?: number;
  /** index of the point to mark (defaults to the last) */
  highlight?: number;
  color?: string;
  accent?: string;
  format?: (v: number) => string;
}

export function Sparkline({
  values,
  labels,
  label,
  width = 96,
  height = 24,
  highlight,
  color = '#7b8494',
  accent = '#1f63c6',
  format = int,
}: SparklineProps) {
  const n = values.length;
  const hi = highlight ?? n - 1;
  const max = Math.max(0, ...values.filter((v) => Number.isFinite(v)));
  const pad = 3;
  const x = (i: number) => (n <= 1 ? width / 2 : pad + (i / (n - 1)) * (width - pad * 2));
  const y = (v: number) => (max <= 0 ? height - pad : height - pad - (v / max) * (height - pad * 2));
  const d = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(Number.isFinite(v) ? v : 0).toFixed(1)}`).join('');
  const first = labels?.[0];
  const last = labels?.[n - 1];
  const text = `${label}${first !== undefined && last !== undefined ? ` ${first} to ${last}` : ''}: ${values
    .map((v) => format(v))
    .join(', ')}`;
  const hv = values[hi];
  return (
    <svg className="sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={text}>
      <title>{text}</title>
      <line x1={pad} x2={width - pad} y1={height - pad + 0.5} y2={height - pad + 0.5} stroke="#e7e7e7" strokeWidth="1" />
      {n > 1 ? <path d={d} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" /> : null}
      {hv !== undefined && hi >= 0 && hi < n ? (
        <circle cx={x(hi)} cy={y(hv)} r="3" fill={accent} stroke="#ffffff" strokeWidth="1.5" />
      ) : null}
    </svg>
  );
}
