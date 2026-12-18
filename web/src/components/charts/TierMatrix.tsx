/**
 * 4x4 tier movement matrix (rows: tier before, columns: tier after). A semantic table; cells are shaded on
 * a diverging scale: blue for moves up a tier, red for moves down, gray for no change, darker for more HCPs.
 */
import { type ReactNode, useId } from 'react';
import type { Tier } from '../../../../src/engine/types';
import { DIVERGING, inkOn, TIERS } from '../../lib/colors';
import { int } from '../../lib/format';
import { LegendMark } from './Legend';

export interface TierMatrixProps {
  /** matrix[from][to], tiers in order A, B, C, D */
  matrix: number[][];
  title?: string;
  subtitle?: ReactNode;
  fromLabel?: string;
  toLabel?: string;
  testId?: string;
}

export function tierMoves(matrix: number[][]): { up: number; down: number; same: number; total: number } {
  let up = 0;
  let down = 0;
  let same = 0;
  matrix.forEach((row, r) =>
    row.forEach((v, c) => {
      if (c < r) up += v;
      else if (c > r) down += v;
      else same += v;
    }),
  );
  return { up, down, same, total: up + down + same };
}

export function TierMatrix({
  matrix,
  title = 'Tier movement',
  subtitle,
  fromLabel = 'Current weights',
  toLabel = 'New weights',
  testId,
}: TierMatrixProps) {
  const id = useId();
  const moves = tierMoves(matrix);
  const offMax = Math.max(1, ...matrix.flatMap((row, r) => row.filter((_, c) => c !== r)));
  const fill = (r: number, c: number, v: number): string => {
    if (r === c) return DIVERGING.mid;
    if (v === 0) return '#ffffff';
    const ramp = c < r ? DIVERGING.up : DIVERGING.down;
    const step = v / offMax > 0.66 ? 2 : v / offMax > 0.25 ? 1 : 0;
    return ramp[step] ?? ramp[0];
  };
  return (
    <section className="tiermatrix" aria-labelledby={`${id}-t`} data-testid={testId}>
      <h3 id={`${id}-t`} className="chart__title">
        {title}
      </h3>
      {subtitle ? <div className="chart__subtitle">{subtitle}</div> : null}
      <p className="tiermatrix__summary">
        <strong>{int(moves.up)}</strong> {moves.up === 1 ? 'HCP moves' : 'HCPs move'} up a tier,{' '}
        <strong>{int(moves.down)}</strong> down, <strong>{int(moves.same)}</strong> stay.
      </p>
      <table className="tiermatrix__table">
        <caption className="visually-hidden">
          HCP counts by tier under {fromLabel.toLowerCase()} (rows) and {toLabel.toLowerCase()} (columns).
        </caption>
        <colgroup>
          <col className="tiermatrix__col-axis" />
          <col className="tiermatrix__col-head" />
          {TIERS.map((t) => (
            <col key={t} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <td colSpan={2} />
            <th scope="colgroup" colSpan={TIERS.length} className="tiermatrix__axis-title">
              {toLabel}
            </th>
          </tr>
          <tr>
            <td colSpan={2} />
            {TIERS.map((t) => (
              <th key={t} scope="col">
                {t}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {TIERS.map((from: Tier, r) => (
            <tr key={from}>
              {r === 0 ? (
                <th scope="rowgroup" rowSpan={TIERS.length} className="tiermatrix__axis-title tiermatrix__axis-title--rows">
                  <span>{fromLabel}</span>
                </th>
              ) : null}
              <th scope="row">{from}</th>
              {TIERS.map((to, c) => {
                const v = matrix[r]?.[c] ?? 0;
                const bg = fill(r, c, v);
                const dir = c < r ? 'up' : c > r ? 'down' : 'same';
                return (
                  <td
                    key={to}
                    className={`tiermatrix__cell tiermatrix__cell--${dir}`}
                    style={{ background: bg, color: inkOn(bg) }}
                    title={`${from} to ${to}: ${int(v)} ${v === 1 ? 'HCP' : 'HCPs'}`}
                  >
                    <span className="num">{int(v)}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="legend" aria-label="Legend">
        <li className="legend__item">
          <LegendMark color={DIVERGING.up[1]} mark="rect" />
          <span>Moves up</span>
        </li>
        <li className="legend__item">
          <LegendMark color={DIVERGING.down[1]} mark="rect" />
          <span>Moves down</span>
        </li>
        <li className="legend__item">
          <LegendMark color="#d9dde3" mark="rect" />
          <span>No change</span>
        </li>
      </ul>
    </section>
  );
}
