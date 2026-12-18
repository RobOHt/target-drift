/**
 * The chart hover readout. Values lead, labels follow; series are keyed with a short line or a swatch.
 * Positioned inside the plot container and flipped to stay in bounds.
 */
export interface TooltipRow {
  label: string;
  value: string;
  color?: string;
  mark?: 'line' | 'rect';
  /** secondary line under the value */
  note?: string;
}

export function ChartTooltip({
  x,
  y,
  width,
  title,
  rows,
}: {
  x: number;
  y: number;
  /** container width, for flipping */
  width: number;
  title: string;
  rows: TooltipRow[];
}) {
  const flip = x > width * 0.6;
  const style = {
    left: flip ? undefined : x + 14,
    right: flip ? Math.max(0, width - x + 14) : undefined,
    top: Math.max(0, y - 12),
  };
  return (
    <div className="chart-tip" style={style} aria-hidden="true">
      <p className="chart-tip__title">{title}</p>
      <ul className="chart-tip__rows">
        {rows.map((r, i) => (
          <li key={i} className="chart-tip__row">
            {r.color ? (
              <span
                className={r.mark === 'rect' ? 'chart-tip__swatch' : 'chart-tip__key'}
                style={{ background: r.color }}
              />
            ) : null}
            <span className="chart-tip__value num">{r.value}</span>
            <span className="chart-tip__label">{r.label}</span>
            {r.note ? <span className="chart-tip__note">{r.note}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
