import type { ReactNode } from 'react';
import { Sparkline } from './charts/Sparkline';
import { Icon } from './Icon';
import { Skeleton } from './Skeleton';

export interface KpiDelta {
  /** formatted, signed, e.g. "+6 pts" */
  text: string;
  direction: 'up' | 'down' | 'flat';
  /** whether this direction is good news; drives the color */
  good?: boolean;
  /** what it compares to, e.g. "vs 2023" */
  versus?: string;
}

export interface KpiTileProps {
  label: string;
  value: string;
  /** unit or qualifier after the value, e.g. "of the list" */
  unit?: string;
  delta?: KpiDelta;
  /** one line of context under the value */
  note?: ReactNode;
  spark?: { values: number[]; labels?: (string | number)[]; label: string };
  loading?: boolean;
  testId?: string;
}

/** Stat tile: label, value, optional delta, note and sparkline (dataviz figure contract). */
export function KpiTile({ label, value, unit, delta, note, spark, loading, testId }: KpiTileProps) {
  const tone = !delta || delta.direction === 'flat' || delta.good === undefined ? 'neutral' : delta.good ? 'good' : 'bad';
  return (
    <section className="kpi" data-testid={testId} aria-busy={loading || undefined}>
      <h3 className="kpi__label">{label}</h3>
      {loading ? (
        <div className="kpi__loading">
          <Skeleton width="60%" height={30} />
          <Skeleton width="80%" height={14} />
        </div>
      ) : (
        <>
          <p className="kpi__value">
            <span className="kpi__number">{value}</span>
            {unit ? <span className="kpi__unit">{unit}</span> : null}
          </p>
          {delta ? (
            <p className={`kpi__delta kpi__delta--${tone}`}>
              {delta.direction !== 'flat' ? (
                <Icon name={delta.direction === 'up' ? 'arrow-up' : 'arrow-down'} size={14} />
              ) : null}
              <span>{delta.text}</span>
              {delta.versus ? <span className="kpi__versus">{delta.versus}</span> : null}
            </p>
          ) : null}
          {note ? <p className="kpi__note">{note}</p> : null}
          {spark ? (
            <div className="kpi__spark">
              <Sparkline values={spark.values} labels={spark.labels} label={spark.label} width={120} height={28} />
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
