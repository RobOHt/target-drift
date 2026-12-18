/**
 * 100% stacked bars. One row renders as a tall segmented bar (28px, each part its own block with its share
 * printed inside where it fits). Several rows render as a stacked bar chart with a 0 to 100% axis.
 * Parts are separated by a 2px surface gap; labels inside fills use white or near-black by contrast.
 */
import { type ReactNode, useMemo, useState } from 'react';
import { inkOn } from '../../lib/colors';
import { int, pct } from '../../lib/format';
import { textWidth, useElementSize } from '../../lib/hooks';
import { ChartFrame } from './ChartFrame';
import { ChartTooltip } from './ChartTooltip';
import type { LegendItem } from './Legend';
import { roundedRect } from './scale';

export interface StackKey {
  key: string;
  label: string;
  color: string;
}

export interface StackRow {
  id: string;
  label: string;
  values: Record<string, number>;
}

export interface StackedBarProps {
  title?: string;
  subtitle?: ReactNode;
  summary: string;
  keys: StackKey[];
  rows: StackRow[];
  /** absolute values in tooltips and the table */
  format?: (v: number) => string;
  rowHeader?: string;
  testId?: string;
  bare?: boolean;
  showSummary?: boolean;
  actions?: ReactNode;
}

const FONT = '12px system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_BOLD = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
const GAP = 2;

export function StackedBar(props: StackedBarProps) {
  const { title, subtitle, summary, keys, rows, format = int, rowHeader = 'Row', testId, bare, showSummary, actions } = props;
  const legend: LegendItem[] = keys.map((k) => ({ id: k.key, label: k.label, color: k.color, mark: 'rect' }));
  const table = {
    columns: [{ label: rowHeader }, ...keys.flatMap((k) => [{ label: k.label, align: 'right' as const }, { label: `${k.label} share`, align: 'right' as const }])],
    rows: rows.map((r) => {
      const total = keys.reduce((a, k) => a + (r.values[k.key] ?? 0), 0);
      return [r.label, ...keys.flatMap((k) => [format(r.values[k.key] ?? 0), pct(total > 0 ? (r.values[k.key] ?? 0) / total : 0)])];
    }),
  };
  return (
    <ChartFrame
      title={title}
      subtitle={subtitle}
      summary={summary}
      table={table}
      legend={legend.length > 1 ? legend : undefined}
      testId={testId}
      bare={bare}
      showSummary={showSummary}
      actions={actions}
    >
      <StackPlot {...props} />
    </ChartFrame>
  );
}

interface Seg {
  row: number;
  key: StackKey;
  value: number;
  share: number;
  x: number;
  w: number;
  y: number;
  h: number;
}

function StackPlot({ title, keys, rows, format = int }: StackedBarProps) {
  const [ref, size] = useElementSize<HTMLDivElement>();
  const [hover, setHover] = useState<{ r: number; k: number } | null>(null);
  const [announce, setAnnounce] = useState('');
  const width = size.width;
  const tall = rows.length === 1;
  const barH = tall ? 28 : 18;
  const rowH = tall ? barH : barH + 14;
  const axisH = tall ? 0 : 22;
  const height = rows.length * rowH + axisH + (tall ? 0 : 4);

  const layout = useMemo(() => {
    if (width <= 0) return null;
    const labelW = tall ? 0 : Math.min(width * 0.3, Math.max(...rows.map((r) => textWidth(r.label, FONT)), 30) + 14);
    const x0 = labelW;
    const plotW = Math.max(40, width - x0 - (tall ? 0 : 8));
    const segs: Seg[][] = rows.map((r, ri) => {
      const total = keys.reduce((a, k) => a + Math.max(0, r.values[k.key] ?? 0), 0);
      let acc = 0;
      const y = (tall ? 0 : 4) + ri * rowH;
      return keys.map((k) => {
        const v = Math.max(0, r.values[k.key] ?? 0);
        const share = total > 0 ? v / total : 0;
        const x = x0 + acc * plotW;
        acc += share;
        return { row: ri, key: k, value: v, share, x, w: share * plotW, y, h: barH };
      });
    });
    return { x0, plotW, segs, labelW };
  }, [width, rows, keys, tall, rowH, barH]);

  const flatIndex = (r: number, k: number) => ({ r, k });
  const say = (h: { r: number; k: number } | null) => {
    setHover(h);
    if (!h || !layout) return;
    const s = layout.segs[h.r]?.[h.k];
    const row = rows[h.r];
    if (s && row) setAnnounce(`${row.label}, ${s.key.label}: ${pct(s.share)}, ${format(s.value)}.`);
  };

  return (
    <div
      ref={ref}
      className="chart__plot"
      style={{ height }}
      tabIndex={0}
      role="group"
      aria-label={`${title ? `${title}. ` : ''}Use the arrow keys to read each part.`}
      onPointerLeave={() => setHover(null)}
      onBlur={() => setHover(null)}
      onKeyDown={(e) => {
        const nk = keys.length;
        const nr = rows.length;
        if (!nk || !nr) return;
        const cur = hover ?? { r: 0, k: -1 };
        if (e.key === 'ArrowRight') say(flatIndex(cur.r, Math.min(nk - 1, cur.k + 1)));
        else if (e.key === 'ArrowLeft') say(flatIndex(cur.r, Math.max(0, cur.k - 1)));
        else if (e.key === 'ArrowDown') say(flatIndex(Math.min(nr - 1, hover ? cur.r + 1 : 0), Math.max(0, cur.k)));
        else if (e.key === 'ArrowUp') say(flatIndex(Math.max(0, cur.r - 1), Math.max(0, cur.k)));
        else if (e.key === 'Escape') say(null);
        else return;
        e.preventDefault();
      }}
    >
      {layout ? (
        <svg width={width} height={height} aria-hidden="true" className="chart__svg">
          {!tall
            ? [0, 0.25, 0.5, 0.75, 1].map((t) => {
                const x = Math.round(layout.x0 + t * layout.plotW) + 0.5;
                return (
                  <g key={t}>
                    <line x1={x} x2={x} y1={0} y2={height - axisH} stroke="var(--chart-grid)" strokeWidth="1" />
                    <text x={x} y={height - 6} textAnchor={t === 0 ? 'start' : t === 1 ? 'end' : 'middle'} className="chart__tick">
                      {`${t * 100}%`}
                    </text>
                  </g>
                );
              })
            : null}
          {rows.map((r, ri) => {
            const segs = layout.segs[ri] ?? [];
            const y = segs[0]?.y ?? 0;
            return (
              <g key={r.id}>
                {!tall ? (
                  <text x={0} y={y + barH / 2} dy="0.32em" className="chart__label">
                    {r.label}
                  </text>
                ) : null}
                {segs.map((s, ki) => {
                  if (s.w < 0.5) return null;
                  const isLast = segs.slice(ki + 1).every((n) => n.w < 0.5);
                  const w = Math.max(0.5, s.w - (isLast ? 0 : GAP));
                  const active = hover?.r === ri && hover.k === ki;
                  const labelText = pct(s.share);
                  const fits = textWidth(labelText, FONT_BOLD) + 12 <= w;
                  return (
                    <g key={s.key.key} onPointerEnter={() => setHover({ r: ri, k: ki })}>
                      <path
                        d={roundedRect(s.x, s.y, w, s.h, 4)}
                        fill={s.key.color}
                        opacity={hover && !active ? 0.55 : 1}
                      />
                      {fits ? (
                        <text x={s.x + 6} y={s.y + s.h / 2} dy="0.32em" className="chart__inside" fill={inkOn(s.key.color)}>
                          {labelText}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      ) : null}
      {layout && hover && layout.segs[hover.r]?.[hover.k] ? (
        (() => {
          const s = layout.segs[hover.r]![hover.k]!;
          return (
            <ChartTooltip
              x={s.x + s.w / 2}
              y={s.y}
              width={width}
              title={rows.length > 1 ? `${rows[hover.r]?.label ?? ''}` : s.key.label}
              rows={[
                {
                  label: rows.length > 1 ? s.key.label : 'share',
                  value: pct(s.share),
                  color: s.key.color,
                  mark: 'rect',
                  note: format(s.value),
                },
              ]}
            />
          );
        })()
      ) : null}
      <div className="visually-hidden" aria-live="polite">
        {announce}
      </div>
    </div>
  );
}
