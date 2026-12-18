/**
 * Score breakdown as a factor list: each factor with its weight, its value on a 0 to 100 meter, and what it
 * adds to the 0 to 10 score, grouped into Current value and Potential. A semantic table, so it reads well
 * without the bars; the bars are a meter on a lighter step of the same hue.
 */
import { type ReactNode, useId, useState } from 'react';
import type { Tier } from '../../../../src/engine/types';
import { score as fmtScore } from '../../lib/format';
import { TierBadge } from '../Tag';

export interface FactorRow {
  key: string;
  label: string;
  weight: number;
  /** 0..100 */
  value: number;
  /** points added to the 0..10 score */
  contribution: number;
  /** the raw quantity, e.g. "412 claims" */
  raw?: string;
  how?: string;
}

export interface FactorGroupRow {
  group: string;
  weight: number;
  factors: FactorRow[];
}

export interface FactorBarsProps {
  score: number;
  tier: Tier;
  groups: FactorGroupRow[];
  title?: string;
  subtitle?: ReactNode;
  /** note under the total, e.g. the rank explanation */
  note?: ReactNode;
  testId?: string;
}

function signed(n: number): string {
  const v = Math.round(n * 10) / 10;
  if (v === 0) return '0.0';
  return `+${v.toFixed(1)}`;
}

export function FactorBars({ score, tier, groups, title = 'Score breakdown', subtitle, note, testId }: FactorBarsProps) {
  const [showHow, setShowHow] = useState(false);
  const id = useId();
  const totalWeight = groups.reduce((a, g) => a + g.factors.reduce((b, f) => b + f.weight, 0), 0);
  const hasHow = groups.some((g) => g.factors.some((f) => f.how));
  return (
    <section className="factors" aria-labelledby={`${id}-t`} data-testid={testId}>
      <div className="factors__header">
        <div>
          <h3 id={`${id}-t`} className="chart__title">
            {title}
          </h3>
          {subtitle ? <div className="chart__subtitle">{subtitle}</div> : null}
        </div>
        {hasHow ? (
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={showHow} onClick={() => setShowHow((v) => !v)}>
            <span className="btn__label">{showHow ? 'Hide how each factor works' : 'How each factor works'}</span>
          </button>
        ) : null}
      </div>
      <table className="factors__table">
        <caption className="visually-hidden">
          {title}: each factor's weight, value from 0 to 100, and points added to the score.
        </caption>
        <thead>
          <tr>
            <th scope="col">Factor</th>
            <th scope="col" className="num">
              Weight
            </th>
            <th scope="col">Value (0 to 100)</th>
            <th scope="col" className="num">
              Adds
            </th>
          </tr>
        </thead>
        {groups.map((g) => {
          const gContribution = g.factors.reduce((a, f) => a + f.contribution, 0);
          const gWeight = g.factors.reduce((a, f) => a + f.weight, 0);
          return (
            <tbody key={g.group}>
              <tr className="factors__group">
                <th scope="rowgroup" colSpan={1}>
                  {g.group}
                </th>
                <td className="num">{totalWeight > 0 ? `${Math.round((gWeight / totalWeight) * 100)}%` : '0%'}</td>
                <td />
                <td className="num">{signed(gContribution)}</td>
              </tr>
              {g.factors.map((f) => (
                <tr key={f.key} className="factors__row">
                  <th scope="row">
                    <span className="factors__label">{f.label}</span>
                    {f.raw ? <span className="factors__raw">{f.raw}</span> : null}
                    {f.how ? <span className={showHow ? 'factors__how' : 'visually-hidden'}>{f.how}</span> : null}
                  </th>
                  <td className="num">{totalWeight > 0 ? `${Math.round((f.weight / totalWeight) * 100)}%` : '0%'}</td>
                  <td>
                    <span className="meter" aria-hidden="true">
                      <span className="meter__fill" style={{ width: `${Math.max(0, Math.min(100, f.value))}%` }} />
                    </span>
                    <span className="factors__value num">{Math.round(f.value)}</span>
                  </td>
                  <td className="num factors__adds">{signed(f.contribution)}</td>
                </tr>
              ))}
            </tbody>
          );
        })}
        <tfoot>
          <tr>
            <th scope="row">Score</th>
            <td className="num">{`${Math.round(totalWeight)}%`}</td>
            <td />
            <td className="num">
              <TierBadge tier={tier} score={fmtScore(score)} />
            </td>
          </tr>
        </tfoot>
      </table>
      {note ? <p className="factors__note">{note}</p> : null}
    </section>
  );
}
