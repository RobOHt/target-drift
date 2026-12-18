/**
 * The small visual on an answer card, by kind (src/advisor/visuals.ts), drawn with the phase 1 charts.
 * Colors follow the entity: a series or bar named after a product gets that product's color
 * (productColor), anything else is neutral (slate when emphasized, gray otherwise). Values are formatted
 * with src/engine/format.ts, the same functions the narrative uses, so chart and text print the same figures.
 */
import { useState } from 'react';
import type { BarData, FactorsData, LineData, MatrixData, StackedData, TableData, ValueUnit } from '../../../../src/advisor';
import { fmtInt, fmtScore, fmtShare, fmtSignedPts } from '../../../../src/engine/format';
import { FACTOR_GROUPS, type AnswerVisual as Visual, type DataMeta, type Scope } from '../../../../src/engine/types';
import { useApp } from '../../app-context';
import { BAR_COLOR, BarChart } from '../../components/charts/BarChart';
import { FactorBars } from '../../components/charts/FactorBars';
import { Legend } from '../../components/charts/Legend';
import { LineChart } from '../../components/charts/LineChart';
import { StackedBar } from '../../components/charts/StackedBar';
import { TierMatrix } from '../../components/charts/TierMatrix';
import { hrefFor } from '../../lib/actions';
import { DIVERGING, OTHER_COLOR, productColor } from '../../lib/colors';
import { compact, signedInt } from '../../lib/format';

export function formatFor(unit: ValueUnit): (v: number) => string {
  switch (unit) {
    case 'share':
      return fmtShare;
    case 'pts':
      return fmtSignedPts;
    case 'score':
      return fmtScore;
    case 'claims':
    case 'hcps':
      return fmtInt;
  }
}

function axisFor(unit: ValueUnit): ((v: number) => string) | undefined {
  if (unit === 'share') return (v) => fmtShare(v);
  if (unit === 'pts') return (v) => fmtSignedPts(v);
  if (unit === 'claims' || unit === 'hcps') return (v) => compact(v);
  return undefined;
}

/** product_id for a series or bar label that is exactly a product name, else null. */
export function productIdByName(meta: DataMeta, name: string): number | null {
  const p = meta.products.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  return p ? p.id : null;
}

function neutral(emphasis: boolean | undefined): string {
  return emphasis === false ? OTHER_COLOR : BAR_COLOR;
}

/**
 * A bar that is not a product inside a chart of products ("Not matched"): lighter than the "Other" gray
 * that small products share, so a remainder never reads as a product. Its label and value carry it.
 */
const REMAINDER_COLOR = '#c9cfd8';

/** Neutral steps for parts that are not products (a list's members, for example), darkest first. */
const PART_STEPS = ['#2370cd', '#84b9f3', OTHER_COLOR, '#dfe4ea'];

export function AnswerVisualView({ visual, brand, scope }: { visual: Visual; brand: number; scope: Scope }) {
  return (
    <div className="answer__visual" data-testid="answer-visual" data-kind={visual.kind}>
      <VisualBody visual={visual} brand={brand} scope={scope} />
    </div>
  );
}

function VisualBody({ visual, brand, scope }: { visual: Visual; brand: number; scope: Scope }) {
  const { meta } = useApp();
  switch (visual.kind) {
    case 'line': {
      const d = visual.data as LineData;
      const anyEmphasis = d.series.some((s) => s.emphasis);
      const series = d.series.map((s, i) => {
        const pid = productIdByName(meta, s.name);
        return {
          id: `s${i}`,
          label: s.name,
          color: pid !== null ? productColor(pid, brand) : neutral(anyEmphasis ? !!s.emphasis : undefined),
          values: s.values,
        };
      });
      return (
        <LineChart
          title={visual.title}
          summary={visual.summary}
          x={d.x}
          series={series}
          format={formatFor(d.unit)}
          axisFormat={axisFor(d.unit)}
          height={240}
          bare
        />
      );
    }
    case 'bar': {
      const d = visual.data as BarData;
      const anyEmphasis = d.bars.some((b) => b.emphasis);
      const ids = d.bars.map((b) => productIdByName(meta, b.label));
      const anyProduct = ids.some((x) => x !== null);
      const data = d.bars.map((b, i) => {
        const pid = ids[i] ?? null;
        return {
          id: `b${i}`,
          label: b.label,
          value: b.value,
          color: pid !== null ? productColor(pid, brand) : anyProduct ? REMAINDER_COLOR : neutral(anyEmphasis ? !!b.emphasis : undefined),
        };
      });
      // what the emphasized bars are ("Deciles 6 to 10, the usual target list"), in their own color
      const legend =
        d.emphasisLabel && anyEmphasis && !anyProduct ? <Legend items={[{ id: 'emphasis', label: d.emphasisLabel, color: neutral(true), mark: 'rect' }]} /> : undefined;
      return (
        <BarChart
          title={visual.title}
          subtitle={legend}
          summary={visual.summary}
          data={data}
          format={formatFor(d.unit)}
          labelHeader="Item"
          valueHeader={unitHeader(d.unit)}
          bare
        />
      );
    }
    case 'stacked': {
      const d = visual.data as StackedData;
      const signed = d.bars.some((b) => b.values.some((v) => v < 0));
      if (signed && d.bars.length === 1) {
        // Gains and losses do not stack into a whole: show each part as a bar around zero, losses in red,
        // gains in blue (the diverging pair the tier matrix uses).
        const row = d.bars[0]!;
        const fmt = d.unit === 'claims' || d.unit === 'hcps' ? signedInt : formatFor(d.unit);
        return (
          <BarChart
            title={visual.title}
            summary={visual.summary}
            data={d.parts.map((p, i) => {
              const v = row.values[i] ?? 0;
              return { id: `p${i}`, label: p, value: v, color: v < 0 ? DIVERGING.down[2] : DIVERGING.up[2] };
            })}
            format={fmt}
            labelHeader="Part"
            valueHeader={unitHeader(d.unit)}
            bare
          />
        );
      }
      if (signed) return <PlainTable data={stackedAsTable(d)} scope={scope} caption={visual.title} />;
      const keys = d.parts.map((p, i) => {
        const pid = productIdByName(meta, p);
        return { key: `k${i}`, label: p, color: pid !== null ? productColor(pid, brand) : (PART_STEPS[i] ?? OTHER_COLOR) };
      });
      const rows = d.bars.map((b, r) => ({
        id: `r${r}`,
        label: b.label,
        values: Object.fromEntries(keys.map((k, i) => [k.key, b.values[i] ?? 0])),
      }));
      return (
        <StackedBar
          title={visual.title}
          summary={visual.summary}
          keys={keys}
          rows={rows}
          format={formatFor(d.unit)}
          rowHeader="Row"
          bare
        />
      );
    }
    case 'table':
      return (
        <figure className="chart chart--bare answer__table" aria-label={visual.title}>
          <h3 className="chart__title">{visual.title}</h3>
          <PlainTable data={visual.data as TableData} scope={scope} caption={visual.summary} />
        </figure>
      );
    case 'matrix': {
      const d = visual.data as MatrixData;
      return <TierMatrix matrix={d.cells} title={visual.title} fromLabel={d.rowLabel} toLabel={d.colLabel} />;
    }
    case 'factors': {
      const d = visual.data as FactorsData;
      const groups = FACTOR_GROUPS.map((g) => {
        const factors = g.factors
          .map((k) => d.factors.find((f) => f.key === k))
          .filter((f): f is FactorsData['factors'][number] => !!f)
          .map((f) => ({ key: f.key, label: f.label, weight: f.weight * 100, value: f.value, contribution: f.contribution }));
        return { group: g.group, weight: factors.reduce((s, f) => s + f.weight, 0), factors };
      });
      return <FactorBars score={d.score} tier={d.tier} groups={groups} title={visual.title} />;
    }
  }
}

function unitHeader(unit: ValueUnit): string {
  switch (unit) {
    case 'share':
      return 'Share';
    case 'pts':
      return 'Change';
    case 'claims':
      return 'Claims';
    case 'hcps':
      return 'HCPs';
    case 'score':
      return 'Score';
  }
}

function stackedAsTable(d: StackedData): TableData {
  return {
    columns: [{ key: 'label', label: 'Row', align: 'left' }, ...d.parts.map((p, i) => ({ key: `p${i}`, label: p, align: 'right' as const, unit: d.unit }))],
    rows: d.bars.map((b) => ({ label: b.label, ...Object.fromEntries(b.values.map((v, i) => [`p${i}`, v])) })),
  };
}

/** A table visual; an HCP id cell opens that HCP in the call plan. */
function PlainTable({ data, scope, caption }: { data: TableData; scope: Scope; caption: string }) {
  return (
    <div className="table-scroll">
      <table className="stable answer__grid">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {data.columns.map((c) => (
              <th key={c.key} scope="col" className={c.align === 'right' ? 'num' : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r, i) => (
            <tr key={i}>
              {data.columns.map((c, j) => {
                const raw = r[c.key];
                const text = typeof raw === 'number' ? (c.unit ? formatFor(c.unit)(raw) : fmtInt(raw)) : (raw ?? '');
                const content = c.key === 'pid' && typeof raw === 'string' ? <PidLink pid={raw} scope={scope} /> : text;
                return j === 0 ? (
                  <th key={c.key} scope="row" className={c.align === 'right' ? 'num' : undefined}>
                    {content}
                  </th>
                ) : (
                  <td key={c.key} className={c.align === 'right' ? 'num' : undefined}>
                    {content}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Opens an HCP by its 6 character id: the call plan link needs the internal id, looked up on click. */
function PidLink({ pid, scope }: { pid: string; scope: Scope }) {
  const { engine } = useApp();
  const [state, setState] = useState<'idle' | 'busy' | 'missing'>('idle');
  if (!engine) return <span className="answer__pid">{pid}</span>;
  return (
    <button
      type="button"
      className="linkbutton answer__pid"
      aria-busy={state === 'busy'}
      title={state === 'missing' ? `HCP ${pid} was not found` : `Open HCP ${pid} in the call plan`}
      onClick={() => {
        setState('busy');
        engine.findByPid(pid).then(
          (id) => {
            if (id === null) {
              setState('missing');
              return;
            }
            setState('idle');
            window.location.hash = hrefFor('call-plan', scope, { hcp: String(id) });
          },
          () => setState('missing'),
        );
      }}
    >
      {pid}
    </button>
  );
}
