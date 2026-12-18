/**
 * The small visual on each answer card. `AnswerVisual.data` has one shape per kind, defined here and
 * nowhere else; the UI switches on `kind` and reads these types. Values are raw numbers (shares and point
 * changes as fractions, claims and HCPs as counts) and the UI formats them with src/engine/format.ts, so a
 * chart and the narrative next to it print the same figures.
 */
import { factorLabel } from '../engine/model';
import { fmtInt, fmtScore, fmtShare, fmtSignedPts } from '../engine/format';
import type { AnswerVisual, FactorKey, SkillName, Tier } from '../engine/types';
import type {
  ConcentrationData,
  DriftData,
  ExplainScoreData,
  GeoSlippageData,
  LostToData,
  MissedData,
  NewWritersData,
  ShareTrendData,
  SkillResult,
  WhatIfData,
} from './skills';
import { CONSTANTS } from './quote';
import { largestRemainder } from './skills/common';

export type ValueUnit = 'share' | 'pts' | 'claims' | 'hcps' | 'score';

/** kind 'line': one x axis (years), one or more series of the same unit. */
export interface LineData {
  x: number[];
  unit: ValueUnit;
  series: { name: string; values: number[]; emphasis?: boolean }[];
}

/**
 * kind 'bar': labelled bars of one unit, in display order. Negative values are allowed (pts). `emphasisLabel`
 * says what the emphasized bars are ("Deciles 6 to 10, the usual target list"); the UI shows it as a legend.
 */
export interface BarData {
  unit: ValueUnit;
  bars: { label: string; value: number; emphasis?: boolean }[];
  emphasisLabel?: string;
}

/** kind 'stacked': bars split into named parts, `values[i]` belongs to `parts[i]`. */
export interface StackedData {
  unit: ValueUnit;
  parts: string[];
  bars: { label: string; values: number[] }[];
}

/** kind 'table': rows keyed by column key; `unit` says how to format a numeric column. */
export interface TableData {
  columns: { key: string; label: string; align: 'left' | 'right'; unit?: ValueUnit }[];
  rows: Record<string, string | number>[];
}

/** kind 'matrix': counts, cells[i][j] for row label i and column label j (tiers before and after). */
export interface MatrixData {
  rowLabel: string;
  colLabel: string;
  rows: string[];
  cols: string[];
  cells: number[][];
}

/** kind 'factors': a score taken apart; weight is a share of the total, value 0..100, contribution in score points. */
export interface FactorsData {
  score: number;
  tier: Tier;
  factors: { key: FactorKey; label: string; weight: number; value: number; contribution: number }[];
}

export type VisualData = LineData | BarData | StackedData | TableData | MatrixData | FactorsData;

const TIERS: Tier[] = ['A', 'B', 'C', 'D'];

function shareTrend(d: ShareTrendData): AnswerVisual {
  const series: LineData['series'] = [{ name: d.brandName, values: d.points.map((p) => p.share), emphasis: true }];
  if (d.vs) series.push({ name: d.vs.name, values: d.vs.shares });
  const data: LineData = { x: d.points.map((p) => p.year), unit: 'share', series };
  const vs = d.vs;
  return {
    kind: 'line',
    // the title names every line the chart draws
    title: `${vs ? `${d.brandName} and ${vs.name}` : d.brandName} share of GLP-1 claims, ${d.place}`,
    data,
    summary:
      `${d.brandName} share by year ${d.place}: ${d.points.map((p) => `${p.year} ${fmtShare(p.share)}`).join(', ')}.` +
      (vs ? ` ${vs.name}: ${d.points.map((p, i) => `${p.year} ${fmtShare(vs.shares[i] ?? 0)}`).join(', ')}.` : ''),
  };
}

/** Competitors shown by name in the lost_to chart; the rest share one "Other competitors" bar. */
const LOST_TO_BARS = 5;

function lostTo(d: LostToData): AnswerVisual | null {
  if (d.decliners === 0) return null;
  const gainers = d.competitors.filter((c) => c.matched > 0);
  const shown = gainers.slice(0, LOST_TO_BARS);
  const others = gainers.slice(LOST_TO_BARS).reduce((s, c) => s + c.matched, 0);
  const parts = [
    ...shown.map((c, i) => ({ label: c.name, value: c.matched, emphasis: i === 0 })),
    ...(others > 0 ? [{ label: 'Other competitors', value: others }] : []),
    { label: 'Not matched', value: d.unmatched },
  ];
  // matched claims are kept in thousandths; whole claims by largest remainder, so the bars add up to the loss
  const whole = largestRemainder(parts.map((x) => x.value), d.lost);
  const bars: BarData['bars'] = parts.map((x, i) => ({ ...x, value: whole[i]! }));
  return {
    kind: 'bar',
    title: `${d.brandName} claims lost ${d.place} in ${d.year}, matched to competitor gains`,
    data: { unit: 'claims', bars } satisfies BarData,
    summary: `${fmtInt(d.lost)} claims lost: ${bars.map((x) => `${x.label} ${fmtInt(x.value)}`).join(', ')}.`,
  };
}

function geoSlippage(d: GeoSlippageData): AnswerVisual | null {
  if (d.focus) {
    const f = d.focus;
    const data: StackedData = {
      unit: 'claims',
      parts: ['Fell below the floor', 'Wrote less', 'New writers', 'Wrote more'],
      bars: [{ label: f.name, values: [-f.lapsedLost, -f.shrinkLost, f.newGained, f.growGained] }],
    };
    return {
      kind: 'stacked',
      title: `Where ${d.brandName} claims went in ${f.name}, ${d.prior} to ${d.year}`,
      data,
      summary: `${f.name}: ${fmtInt(f.lapsedLost)} claims lost at prescribers who fell below the floor, ${fmtInt(f.shrinkLost)} at prescribers who wrote less, ${fmtInt(f.newGained)} gained from new writers and ${fmtInt(f.growGained)} from prescribers who wrote more.`,
    };
  }
  if (!d.ranking.length) return null;
  const worst = d.ranking.slice(0, 10);
  const data: BarData = {
    unit: 'pts',
    bars: worst.map((s, i) => ({ label: s.name, value: s.ds, emphasis: i < d.worst.length })),
    ...(d.worst.length ? { emphasisLabel: d.worst.length === 1 ? 'The state the answer explains' : 'The states the answer names' } : {}),
  };
  return {
    kind: 'bar',
    title: `${d.brandName} share change by state, ${d.year} against ${d.prior}`,
    data,
    summary: worst.map((s) => `${s.name} ${fmtSignedPts(s.ds)}`).join(', ') + '.',
  };
}

function explainScore(d: ExplainScoreData): AnswerVisual {
  const data: FactorsData = {
    score: d.score,
    tier: d.tier,
    factors: d.factors.map((f) => ({ key: f.key, label: factorLabel(f.key, d.brandName), weight: f.weight, value: f.value, contribution: f.contribution })),
  };
  return {
    kind: 'factors',
    title: `HCP ${d.pid}: ${d.brandName} score ${fmtScore(d.score)}, tier ${d.tier}`,
    data,
    summary: data.factors.map((f) => `${f.label} adds ${fmtScore(f.contribution)}`).join(', ') + '.',
  };
}

function whatIf(d: WhatIfData): AnswerVisual {
  const data: MatrixData = { rowLabel: 'Tier now', colLabel: 'Tier with new weights', rows: TIERS, cols: TIERS, cells: d.matrix };
  return {
    kind: 'matrix',
    title: `Tier changes with ${d.factorPhrase} weighted ${d.direction === 'up' ? 'up' : 'down'}`,
    data,
    summary: `${fmtInt(d.up)} HCPs move up a tier, ${fmtInt(d.down)} move down and ${fmtInt(d.same)} stay.`,
  };
}

function newWriters(d: NewWritersData): AnswerVisual | null {
  if (!d.top.length) return null;
  const data: TableData = {
    columns: [
      { key: 'pid', label: 'HCP', align: 'left' },
      { key: 'specialty', label: 'Specialty', align: 'left' },
      { key: 'place', label: 'City', align: 'left' },
      { key: 'claims', label: `${d.brandName} claims`, align: 'right', unit: 'claims' },
      { key: 'level', label: 'Level in state', align: 'left' },
    ],
    rows: d.top.map((w) => ({ pid: w.pid, specialty: w.specialty, place: `${w.city}, ${w.state}`, claims: w.b1, level: w.level })),
  };
  return { kind: 'table', title: `Largest new ${d.brandName} writers, ${d.year}`, data, summary: `${d.top.length} largest new writers by ${d.brandName} claims.` };
}

function missed(d: MissedData): AnswerVisual | null {
  if (!d.top.length) return null;
  const data: TableData = {
    columns: [
      { key: 'pid', label: 'HCP', align: 'left' },
      { key: 'specialty', label: 'Specialty', align: 'left' },
      { key: 'place', label: 'City', align: 'left' },
      { key: 'score', label: 'Score', align: 'right', unit: 'score' },
      { key: 'claims', label: `${d.brandName} claims ${d.year}`, align: 'right', unit: 'claims' },
      { key: 'base', label: `${d.baseYear} claims`, align: 'right', unit: 'claims' },
    ],
    rows: d.top.map((h) => ({ pid: h.pid, specialty: h.specialty, place: `${h.city}, ${h.state}`, score: h.score, claims: h.b1, base: h.baseClaims })),
  };
  return { kind: 'table', title: `Tier A HCPs not on the ${d.baseYear} list`, data, summary: `${d.top.length} highest scoring tier A HCPs missing from the ${d.baseYear} list.` };
}

function concentration(d: ConcentrationData): AnswerVisual | null {
  if (!d.deciles.length) return null;
  const data: BarData = {
    unit: 'hcps',
    bars: d.deciles.map((x) => ({ label: `D${x.decile}`, value: x.hcps, emphasis: x.decile >= CONSTANTS.targetMinDecile })),
    emphasisLabel: `Deciles ${CONSTANTS.targetMinDecile} to ${CONSTANTS.topDecile}: the writers behind half the claims, the usual target list`,
  };
  return {
    kind: 'bar',
    title: `${d.brandName} writers per tenth of ${d.year} claims, ${d.place}`,
    data,
    summary: d.deciles.map((x) => `decile ${x.decile}: ${fmtInt(x.hcps)} HCPs`).join(', ') + '.',
  };
}

function drift(d: DriftData): AnswerVisual {
  const data: StackedData = {
    unit: 'hcps',
    parts: ['Still on the list', 'Fell out', 'Fell below the floor'],
    bars: [{ label: `${d.baseYear} list`, values: [d.kept, d.fellOut, d.lapsed] }],
  };
  return {
    kind: 'stacked',
    title: `What became of the ${d.baseYear} ${d.brandName} list by ${d.year}`,
    data,
    summary: `${fmtInt(d.kept)} HCPs still on the list (${fmtShare(d.keptShare)}), ${fmtInt(d.fellOut)} fell out, ${fmtInt(d.lapsed)} fell below the reporting floor.`,
  };
}

const BUILDERS: Record<SkillName, (d: never) => AnswerVisual | null> = {
  share_trend: shareTrend,
  lost_to: lostTo,
  geo_slippage: geoSlippage,
  explain_score: explainScore,
  what_if: whatIf,
  new_writers: newWriters,
  missed,
  concentration,
  drift,
};

export function visualFor(skill: SkillName, result: SkillResult<unknown>): AnswerVisual | null {
  return BUILDERS[skill](result.data as never);
}
