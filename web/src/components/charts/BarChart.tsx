/**
 * Horizontal bar chart with category labels, values at the bar tips, and signed values around a zero line.
 * Bars are at most 24px thick with a 4px rounded data end and a square baseline end.
 * One series takes one color; pass `color` per bar only when bars are entities with their own hue (products).
 */
import { type ReactNode, useMemo, useState } from 'react';
import { int } from '../../lib/format';
import { textWidth, useElementSize } from '../../lib/hooks';
import { ChartFrame } from './ChartFrame';
import { ChartTooltip } from './ChartTooltip';
import { hBarPath, linear } from './scale';

export interface BarDatum {
  id: string;
  label: string;
  value: number;
  /** entity color (e.g. a product); defaults to the chart color */
  color?: string;
  /** extra line in the tooltip and the table */
  note?: string;
}

export interface BarChartProps {
  title?: string;
  subtitle?: ReactNode;
  summary: string;
  data: BarDatum[];
  format?: (v: number) => string;
  /** single series color */
  color?: string;
  barHeight?: number;
  gap?: number;
  labelHeader?: string;
  valueHeader?: string;
  noteHeader?: string;
  testId?: string;
  bare?: boolean;
  showSummary?: boolean;
  actions?: ReactNode;
}

const FONT = '12px system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_BOLD = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
export const BAR_COLOR = '#4f6382';

export function BarChart(props: BarChartProps) {
  const { title, subtitle, summary, data, format = int, labelHeader = 'Item', valueHeader = 'Value', noteHeader, testId, bare, showSummary, actions } = props;
  const hasNotes = data.some((d) => d.note);
  const table = {
    columns: [
      { label: labelHeader },
      { label: valueHeader, align: 'right' as const },
      ...(hasNotes ? [{ label: noteHeader ?? 'Note' }] : []),
    ],
    rows: data.map((d) => [d.label, format(d.value), ...(hasNotes ? [d.note ?? ''] : [])]),
  };
  return (
    <ChartFrame title={title} subtitle={subtitle} summary={summary} table={table} testId={testId} bare={bare} showSummary={showSummary} actions={actions}>
      <BarPlot {...props} />
    </ChartFrame>
  );
}

function BarPlot({ title, data, format = int, color = BAR_COLOR, barHeight = 16, gap = 12 }: BarChartProps) {
  const [ref, size] = useElementSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [announce, setAnnounce] = useState('');
  const width = size.width;
  const bh = Math.min(24, barHeight);
  const rowH = bh + gap;
  const top = 4;
  const height = top + data.length * rowH;

  const layout = useMemo(() => {
    if (width <= 0) return null;
    const values = data.map((d) => d.value);
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values);
    const labelW = Math.min(width * 0.4, Math.max(...data.map((d) => textWidth(d.label, FONT)), 40) + 14);
    const posW = max > 0 ? Math.max(...data.filter((d) => d.value >= 0).map((d) => textWidth(format(d.value), FONT_BOLD)), 0) + 10 : 0;
    const negW = min < 0 ? Math.max(...data.filter((d) => d.value < 0).map((d) => textWidth(format(d.value), FONT_BOLD)), 0) + 10 : 0;
    const x0 = labelW + negW;
    const x1 = Math.max(x0 + 20, width - posW - 2);
    const xs = linear([min, max === min ? min + 1 : max], [x0, x1]);
    return { labelW, xs, zero: xs(0) };
  }, [width, data, format]);

  const say = (i: number | null) => {
    setHover(i);
    const d = i === null ? null : data[i];
    if (d) setAnnounce(`${d.label}: ${format(d.value)}${d.note ? `, ${d.note}` : ''}.`);
  };

  return (
    <div
      ref={ref}
      className="chart__plot"
      style={{ height }}
      tabIndex={0}
      role="group"
      aria-label={`${title ? `${title}. ` : ''}Use the up and down arrow keys to read values.`}
      onPointerLeave={() => setHover(null)}
      onBlur={() => setHover(null)}
      onKeyDown={(e) => {
        const n = data.length;
        if (n === 0) return;
        if (e.key === 'ArrowDown') say(hover === null ? 0 : Math.min(n - 1, hover + 1));
        else if (e.key === 'ArrowUp') say(hover === null ? n - 1 : Math.max(0, hover - 1));
        else if (e.key === 'Home') say(0);
        else if (e.key === 'End') say(n - 1);
        else if (e.key === 'Escape') say(null);
        else return;
        e.preventDefault();
      }}
    >
      {layout ? (
        <svg width={width} height={height} aria-hidden="true" className="chart__svg">
          {data.map((d, i) => {
            const y = top + i * rowH;
            const xEnd = layout.xs(d.value);
            const neg = d.value < 0;
            const label = clip(d.label, layout.labelW - 14);
            return (
              <g key={d.id} onPointerEnter={() => setHover(i)}>
                <rect x={0} y={y - gap / 2} width={width} height={rowH} fill={hover === i ? 'var(--chart-hover)' : 'transparent'} />
                <text x={0} y={y + bh / 2} dy="0.32em" className="chart__label">
                  {label}
                </text>
                <path d={hBarPath(layout.zero, xEnd, y, bh)} fill={d.color ?? color} />
                <text
                  x={neg ? xEnd - 6 : xEnd + 6}
                  y={y + bh / 2}
                  dy="0.32em"
                  textAnchor={neg ? 'end' : 'start'}
                  className="chart__value"
                >
                  {format(d.value)}
                </text>
              </g>
            );
          })}
          <line
            x1={Math.round(layout.zero) + 0.5}
            x2={Math.round(layout.zero) + 0.5}
            y1={0}
            y2={height}
            stroke="var(--chart-axis)"
            strokeWidth="1"
          />
        </svg>
      ) : null}
      {layout && hover !== null && data[hover] ? (
        <ChartTooltip
          x={Math.max(layout.xs(data[hover]!.value), layout.zero)}
          y={top + hover * rowH}
          width={width}
          title={data[hover]!.label}
          rows={[
            {
              label: data[hover]!.note ?? '',
              value: format(data[hover]!.value),
              color: data[hover]!.color ?? color,
              mark: 'rect',
            },
          ]}
        />
      ) : null}
      <div className="visually-hidden" aria-live="polite">
        {announce}
      </div>
    </div>
  );
}

/** Trim a label with an ellipsis so it fits; the full text stays in the tooltip and the table. */
function clip(label: string, maxW: number): string {
  if (textWidth(label, FONT) <= maxW) return label;
  let s = label;
  while (s.length > 1 && textWidth(`${s}…`, FONT) > maxW) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}
