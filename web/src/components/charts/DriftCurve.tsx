/**
 * Drift curve: how much of a target list still holds by list age. Two shares on one percent axis
 * (HCPs still on the list, and the volume the list captures); never two axes.
 */
import type { ReactNode } from 'react';
import type { DriftCurvePoint } from '../../../../src/engine/types';
import { EMPHASIS_COLOR, OTHER_COLOR } from '../../lib/colors';
import { int, pct } from '../../lib/format';
import { LineChart } from './LineChart';
import { percentAxis } from './scale';

export interface DriftCurveProps {
  points: DriftCurvePoint[];
  /** analysis year Y (age 0) */
  year: number;
  /** color for retention: the brand's color ties the curve to its list */
  color?: string;
  title?: string;
  subtitle?: ReactNode;
  testId?: string;
  height?: number;
}

export function DriftCurve({
  points,
  year,
  color = EMPHASIS_COLOR,
  title = 'How fast the list goes stale',
  subtitle,
  testId,
  height = 260,
}: DriftCurveProps) {
  const sorted = [...points].sort((a, b) => b.baseYear - a.baseYear); // newest first = age 0 on the left
  const ages = sorted.map((p) => year - p.baseYear);
  const x = ages.map((a) => (a === 0 ? 'Now' : `${a} ${a === 1 ? 'yr' : 'yrs'}`));
  const oldest = sorted[sorted.length - 1];
  const summary =
    oldest && sorted.length > 1
      ? `A list built in ${oldest.baseYear} still holds ${pct(oldest.retention)} of its HCPs in ${year} and captures ${pct(oldest.capture)} of ${year} volume. Each point is a list built in an earlier year, checked against ${year}.`
      : 'Not enough years to draw a drift curve.';
  return (
    <LineChart
      title={title}
      subtitle={subtitle}
      summary={summary}
      x={x}
      xHeader="List age"
      xTitle="List age (years before the analysis year)"
      series={[
        { id: 'retention', label: 'HCPs still on the list', color, values: sorted.map((p) => p.retention) },
        { id: 'capture', label: 'Volume captured', color: OTHER_COLOR, values: sorted.map((p) => p.capture) },
      ]}
      format={pct}
      axisFormat={percentAxis}
      yDomain={[0, 1]}
      height={height}
      tooltipTitle={(i) => {
        const p = sorted[i];
        if (!p) return '';
        const age = year - p.baseYear;
        return age === 0 ? `Built in ${p.baseYear} (now), ${int(p.listSize)} HCPs` : `Built in ${p.baseYear}, ${age} ${age === 1 ? 'year' : 'years'} old, ${int(p.listSize)} HCPs`;
      }}
      testId={testId}
    />
  );
}
