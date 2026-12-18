/**
 * The container every chart mounts in: title, chart or table view toggle, legend, the plot, and a text summary.
 * The table view is the accessible twin of the chart (dataviz rule: every chart has one).
 */
import { type ReactNode, useId, useState } from 'react';
import { Icon } from '../Icon';
import { Legend, type LegendItem } from './Legend';

export interface ChartTable {
  columns: { label: string; align?: 'left' | 'right' }[];
  rows: (string | number)[][];
}

export interface ChartFrameProps {
  title?: string;
  subtitle?: ReactNode;
  /** text alternative: what the chart shows, in one or two sentences */
  summary: string;
  table: ChartTable;
  legend?: LegendItem[];
  children: ReactNode;
  actions?: ReactNode;
  /** show the summary under the chart (otherwise it is for screen readers only) */
  showSummary?: boolean;
  /** no card border and padding, for charts inside another card */
  bare?: boolean;
  testId?: string;
  headingLevel?: 2 | 3 | 4;
}

export function ChartFrame({
  title,
  subtitle,
  summary,
  table,
  legend,
  children,
  actions,
  showSummary = false,
  bare,
  testId,
  headingLevel = 3,
}: ChartFrameProps) {
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  const titleId = `${id}-title`;
  const summaryId = `${id}-summary`;
  const H = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  return (
    <figure
      className={bare ? 'chart chart--bare' : 'chart'}
      aria-labelledby={title ? titleId : undefined}
      aria-describedby={summaryId}
      data-testid={testId}
    >
      <div className="chart__header">
        <div className="chart__titles">
          {title ? (
            <H id={titleId} className="chart__title">
              {title}
            </H>
          ) : null}
          {subtitle ? <div className="chart__subtitle">{subtitle}</div> : null}
        </div>
        <div className="chart__actions">
          {actions}
          <button
            type="button"
            className="btn btn--ghost btn--sm chart__toggle"
            aria-pressed={asTable}
            onClick={() => setAsTable((v) => !v)}
          >
            <Icon name={asTable ? 'chart' : 'table'} size={14} />
            <span className="btn__label">{asTable ? 'Chart' : 'Table'}</span>
          </button>
        </div>
      </div>
      {legend && legend.length > 1 && !asTable ? <Legend items={legend} /> : null}
      <div className="chart__body">{asTable ? <DataTable table={table} caption={title ?? summary} /> : children}</div>
      <figcaption id={summaryId} className={showSummary ? 'chart__summary' : 'visually-hidden'}>
        {summary}
      </figcaption>
    </figure>
  );
}

export function DataTable({ table, caption }: { table: ChartTable; caption?: string }) {
  return (
    <div className="chart-table-wrap">
      <table className="chart-table">
        {caption ? <caption className="visually-hidden">{caption}</caption> : null}
        <thead>
          <tr>
            {table.columns.map((c, i) => (
              <th key={i} scope="col" className={c.align === 'right' ? 'num' : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((v, ci) =>
                ci === 0 ? (
                  <th key={ci} scope="row">
                    {v}
                  </th>
                ) : (
                  <td key={ci} className={table.columns[ci]?.align === 'right' ? 'num' : undefined}>
                    {v}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
