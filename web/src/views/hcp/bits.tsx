/** Small pieces shared by the HCP panel, the call plan and drift: signed changes, claim counts, places. */
import type { ReactNode } from 'react';
import { useApp } from '../../app-context';
import { EmptyState } from '../../components/EmptyState';
import { REPORTING_FLOOR } from '../../lib/definitions';
import { int, signedInt } from '../../lib/format';

/** Claims as shown in the app: a count, or "under 11" when CMS reports nothing (cells under the floor). */
export function claimsText(n: number): string {
  return n > 0 ? int(n) : `under ${REPORTING_FLOOR}`;
}

/** "Columbus, OH" (or just the state when the city is missing). */
export function placeText(row: { city: string; state: string }): string {
  return row.city ? `${row.city}, ${row.state}` : row.state;
}

/** A signed change with its direction as a class (color) and a sign (so color is never the only cue). */
export function Delta({
  value,
  format = signedInt,
  label,
  className,
}: {
  value: number;
  format?: (n: number) => string;
  /** words for screen readers after the number, e.g. "since 2023" */
  label?: string;
  className?: string;
}) {
  const text = format(value);
  const dir = /^\+/.test(text) ? 'up' : /^-/.test(text) ? 'down' : 'flat';
  return (
    <span className={['delta', `delta--${dir}`, className ?? ''].filter(Boolean).join(' ')}>
      {text}
      {label ? <span className="visually-hidden"> {label}</span> : null}
    </span>
  );
}

/** Shown in place of a view when the analytics engine did not start. */
export function NoEngine({ title, testId }: { title: string; testId: string }): ReactNode {
  const app = useApp();
  return (
    <div className="card" data-testid={testId}>
      <EmptyState icon="alert" title={`${title} needs the analytics engine`}>
        {app.engineReason ?? 'The analytics engine did not start in this browser.'} The data is loaded: {int(app.meta.rows)} rows for{' '}
        {int(app.meta.hcps)} prescribers.
      </EmptyState>
    </div>
  );
}
