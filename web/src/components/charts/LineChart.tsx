/**
 * Multi series line chart with years (or any labels) on x.
 * 2px lines, end markers with a surface ring, direct end labels with leader lines when they would
 * collide, a crosshair that snaps to the nearest x with one readout for every series, and keyboard
 * reading with the arrow keys. One y axis only.
 */
import { type ReactNode, useMemo, useState } from 'react';
import { int } from '../../lib/format';
import { textWidth, useElementSize } from '../../lib/hooks';
import { ChartFrame } from './ChartFrame';
import { ChartTooltip } from './ChartTooltip';
import type { LegendItem } from './Legend';
import { axisFormatter, linear, niceTicks } from './scale';

export interface LineSeries {
  id: string;
  label: string;
  color: string;
  values: (number | null)[];
}

export interface LineChartProps {
  title?: string;
  subtitle?: ReactNode;
  summary: string;
  /** x labels, one per value index */
  x: (string | number)[];
  series: LineSeries[];
  /** total height of plot and axes */
  height?: number;
  /** values in tooltips, end labels and the table */
  format?: (v: number) => string;
  /** y tick labels; defaults to clean numbers */
  axisFormat?: (v: number) => string;
  yDomain?: [number, number];
  zeroBased?: boolean;
  endLabels?: boolean;
  xTitle?: string;
  /** x index to mark with a faint band, e.g. the analysis year */
  highlightIndex?: number;
  /** tooltip title for an index; defaults to the x label */
  tooltipTitle?: (i: number) => string;
  /** first column header of the table view */
  xHeader?: string;
  testId?: string;
  bare?: boolean;
  showSummary?: boolean;
  actions?: ReactNode;
}

const FONT = '12px system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_BOLD = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';

export function LineChart(props: LineChartProps) {
  const {
    title,
    subtitle,
    summary,
    x,
    series,
    format = int,
    xHeader = 'Year',
    testId,
    bare,
    showSummary,
    actions,
  } = props;
  const legend: LegendItem[] = series.map((s) => ({ id: s.id, label: s.label, color: s.color, mark: 'line' }));
  const table = {
    columns: [{ label: xHeader }, ...series.map((s) => ({ label: s.label, align: 'right' as const }))],
    rows: x.map((xl, i) => [String(xl), ...series.map((s) => (s.values[i] === null || s.values[i] === undefined ? 'n/a' : format(s.values[i] as number)))]),
  };
  return (
    <ChartFrame
      title={title}
      subtitle={subtitle}
      summary={summary}
      table={table}
      legend={legend}
      testId={testId}
      bare={bare}
      showSummary={showSummary}
      actions={actions}
    >
      <LinePlot {...props} />
    </ChartFrame>
  );
}

export function LinePlot({
  title,
  x,
  series,
  height = 260,
  format = int,
  axisFormat,
  yDomain,
  zeroBased = true,
  endLabels = true,
  xTitle,
  highlightIndex,
  tooltipTitle,
}: LineChartProps) {
  const [ref, size] = useElementSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [announce, setAnnounce] = useState('');
  const width = size.width;
  const n = x.length;

  const layout = useMemo(() => {
    if (width <= 0 || n === 0) return null;
    const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
    let lo = all.length ? Math.min(...all) : 0;
    let hi = all.length ? Math.max(...all) : 1;
    if (zeroBased) lo = Math.min(0, lo);
    if (yDomain) [lo, hi] = yDomain;
    const { ticks, domain } = yDomain ? { ticks: niceTicks(lo, hi, 4).ticks.filter((t) => t >= lo && t <= hi), domain: yDomain } : niceTicks(lo, hi, 4);
    const fmtAxis = axisFormat ?? axisFormatter(ticks);
    const left = Math.ceil(Math.max(...ticks.map((t) => textWidth(fmtAxis(t), FONT)))) + 12;
    const showEnd = endLabels && width >= 420 && series.length > 0;
    const endTexts = series.map((s) => {
      const lastIdx = lastIndex(s.values);
      const v = lastIdx >= 0 ? (s.values[lastIdx] as number) : null;
      return { s, lastIdx, v, label: s.label, value: v === null ? '' : format(v) };
    });
    const endW = showEnd
      ? Math.min(width * 0.38, Math.max(...endTexts.map((e) => textWidth(e.label, FONT) + 6 + textWidth(e.value, FONT_BOLD))) + 22)
      : 12;
    const top = 12;
    const bottom = 26 + (xTitle ? 18 : 0);
    const plotW = Math.max(40, width - left - endW);
    const plotH = Math.max(40, height - top - bottom);
    const xs = (i: number) => (n <= 1 ? left + plotW / 2 : left + (i / (n - 1)) * plotW);
    const ys = linear(domain, [top + plotH, top]);
    // End labels: start at their points, then push apart so none overlap.
    const GAP = 15;
    const placed = showEnd
      ? endTexts
          .filter((e) => e.lastIdx >= 0 && e.v !== null)
          .map((e) => ({ ...e, py: ys(e.v as number), px: xs(e.lastIdx), y: ys(e.v as number) }))
          .sort((a, b) => a.py - b.py)
      : [];
    for (let k = 1; k < placed.length; k++) {
      const prev = placed[k - 1]!;
      const cur = placed[k]!;
      if (cur.y - prev.y < GAP) cur.y = prev.y + GAP;
    }
    const maxY = top + plotH + 4;
    for (let k = placed.length - 1; k >= 0; k--) {
      const cur = placed[k]!;
      const next = placed[k + 1];
      const limit = next ? next.y - GAP : maxY;
      if (cur.y > limit) cur.y = limit;
    }
    return { left, top, plotW, plotH, xs, ys, ticks, fmtAxis, placed, showEnd };
  }, [width, n, series, zeroBased, yDomain, axisFormat, endLabels, format, height, xTitle]);

  const readout = (i: number) => {
    const head = tooltipTitle ? tooltipTitle(i) : String(x[i]);
    const parts = series
      .map((s) => ({ s, v: s.values[i] }))
      .filter((p) => p.v !== null && p.v !== undefined)
      .map((p) => `${p.s.label} ${format(p.v as number)}`);
    return `${head}: ${parts.join(', ') || 'no data'}.`;
  };

  const setIndex = (i: number | null) => {
    setHover(i);
    if (i !== null) setAnnounce(readout(i));
  };

  const onPointer = (clientX: number, rect: DOMRect) => {
    if (!layout || n === 0) return;
    const px = clientX - rect.left;
    const i = n <= 1 ? 0 : Math.round(((px - layout.left) / layout.plotW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  return (
    <div
      ref={ref}
      className="chart__plot"
      style={{ height }}
      tabIndex={0}
      role="group"
      aria-label={`${title ? `${title}. ` : ''}Use the left and right arrow keys to read values.`}
      onPointerMove={(e) => onPointer(e.clientX, e.currentTarget.getBoundingClientRect())}
      onPointerLeave={() => setHover(null)}
      onBlur={() => setHover(null)}
      onKeyDown={(e) => {
        if (n === 0) return;
        if (e.key === 'ArrowRight') setIndex(hover === null ? 0 : Math.min(n - 1, hover + 1));
        else if (e.key === 'ArrowLeft') setIndex(hover === null ? n - 1 : Math.max(0, hover - 1));
        else if (e.key === 'Home') setIndex(0);
        else if (e.key === 'End') setIndex(n - 1);
        else if (e.key === 'Escape') setIndex(null);
        else return;
        e.preventDefault();
      }}
    >
      {layout ? (
        <svg width={width} height={height} aria-hidden="true" className="chart__svg">
          {highlightIndex !== undefined && highlightIndex >= 0 && highlightIndex < n && n > 1
            ? (() => {
                const half = layout.plotW / (n - 1) / 2;
                const x0 = Math.max(layout.left, layout.xs(highlightIndex) - half);
                const x1 = Math.min(layout.left + layout.plotW, layout.xs(highlightIndex) + half);
                return <rect x={x0} y={layout.top} width={Math.max(0, x1 - x0)} height={layout.plotH} fill="#f3f5f8" />;
              })()
            : null}
          {layout.ticks.map((t) => (
            <g key={t}>
              <line
                x1={layout.left}
                x2={layout.left + layout.plotW}
                y1={Math.round(layout.ys(t)) + 0.5}
                y2={Math.round(layout.ys(t)) + 0.5}
                stroke={t === 0 ? 'var(--chart-axis)' : 'var(--chart-grid)'}
                strokeWidth="1"
              />
              <text x={layout.left - 8} y={layout.ys(t)} dy="0.32em" textAnchor="end" className="chart__tick">
                {layout.fmtAxis(t)}
              </text>
            </g>
          ))}
          {x.map((xl, i) => (
            <text key={i} x={layout.xs(i)} y={layout.top + layout.plotH + 18} textAnchor="middle" className="chart__tick">
              {xl}
            </text>
          ))}
          {xTitle ? (
            <text x={layout.left + layout.plotW / 2} y={layout.top + layout.plotH + 38} textAnchor="middle" className="chart__axis-title">
              {xTitle}
            </text>
          ) : null}
          {hover !== null ? (
            <line
              x1={Math.round(layout.xs(hover)) + 0.5}
              x2={Math.round(layout.xs(hover)) + 0.5}
              y1={layout.top}
              y2={layout.top + layout.plotH}
              stroke="var(--chart-axis)"
              strokeWidth="1"
            />
          ) : null}
          {series.map((s) => (
            <path
              key={s.id}
              d={linePath(s.values, layout.xs, layout.ys)}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {series.map((s) => {
            const li = lastIndex(s.values);
            if (li < 0) return null;
            return (
              <circle
                key={s.id}
                cx={layout.xs(li)}
                cy={layout.ys(s.values[li] as number)}
                r="4"
                fill={s.color}
                stroke="var(--chart-surface)"
                strokeWidth="2"
              />
            );
          })}
          {hover !== null
            ? series.map((s) => {
                const v = s.values[hover];
                if (v === null || v === undefined) return null;
                return (
                  <circle
                    key={`h-${s.id}`}
                    cx={layout.xs(hover)}
                    cy={layout.ys(v)}
                    r="4.5"
                    fill={s.color}
                    stroke="var(--chart-surface)"
                    strokeWidth="2"
                  />
                );
              })
            : null}
          {layout.placed.map((p) => {
            const lx = layout.left + layout.plotW + 10;
            const moved = Math.abs(p.y - p.py) > 3;
            return (
              <g key={p.s.id}>
                {moved ? (
                  <polyline
                    points={`${p.px + 5},${p.py} ${lx - 3},${p.y}`}
                    fill="none"
                    stroke="var(--chart-axis)"
                    strokeWidth="1"
                  />
                ) : null}
                <text x={lx} y={p.y} dy="0.32em" className="chart__end-label">
                  <tspan className="chart__end-name">{p.label}</tspan>
                  <tspan dx="6" className="chart__end-value">
                    {p.value}
                  </tspan>
                </text>
              </g>
            );
          })}
        </svg>
      ) : null}
      {layout && hover !== null ? (
        <ChartTooltip
          x={layout.xs(hover)}
          y={Math.min(
            ...series.map((s) => {
              const v = s.values[hover];
              return v === null || v === undefined ? layout.top + layout.plotH : layout.ys(v);
            }),
          )}
          width={width}
          title={tooltipTitle ? tooltipTitle(hover) : String(x[hover])}
          rows={series
            .map((s) => ({ s, v: s.values[hover] }))
            .filter((r) => r.v !== null && r.v !== undefined)
            .sort((a, b) => (b.v as number) - (a.v as number))
            .map((r) => ({ label: r.s.label, value: format(r.v as number), color: r.s.color, mark: 'line' as const }))}
        />
      ) : null}
      <div className="visually-hidden" aria-live="polite">
        {announce}
      </div>
    </div>
  );
}

function lastIndex(values: (number | null)[]): number {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) return i;
  }
  return -1;
}

function linePath(values: (number | null)[], xs: (i: number) => number, ys: (v: number) => number): string {
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v === null || v === undefined || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${xs(i).toFixed(1)},${ys(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}
