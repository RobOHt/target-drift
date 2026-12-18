/**
 * Plain-word definitions shown in the UI (Data & method, tooltips, legends).
 * The numbers (reporting floor, share move, boosts, tier cuts, segment kinds, factor labels) come from
 * src/engine/model.ts, the same constants the SQL is built from, so the explanation cannot drift from the score.
 */
import {
  BOOSTS,
  factorLabel,
  REPORTING_FLOOR,
  SEGMENT_KIND,
  SEGMENTS as SEGMENT_ORDER,
  SHARE_MOVE,
  TIER_CUTS as ENGINE_TIER_CUTS,
} from '../../../src/engine/model';
import type { FactorKey, ReasonKind, Segment, Tier } from '../../../src/engine/types';

export { REPORTING_FLOOR };
/** Share change that counts as a real move (SPEC 3.1). */
export const SHARE_STEP = SHARE_MOVE;
/** Percentile of GLP-1 claims that makes a non writer "untapped" (SPEC 3.1). */
export const UNTAPPED_PERCENTILE = 75;

export const YEARS_FIRST_ANALYSIS = 2020;

export interface SegmentDef {
  key: Segment;
  label: string;
  kind: ReasonKind;
  /** Rule in plain words; {B} is replaced with the brand name. */
  rule: string;
}

const pts = Math.round(SHARE_STEP * 100);

const SEGMENT_TEXT: readonly Omit<SegmentDef, 'kind'>[] = [
  {
    key: 'lapsed',
    label: 'Lapsed',
    rule: `Wrote {B} last year and fell under the ${REPORTING_FLOOR} claim reporting floor this year.`,
  },
  {
    key: 'new_writer',
    label: 'New writer',
    rule: `No visible {B} claims last year, ${REPORTING_FLOOR} or more this year.`,
  },
  {
    key: 'switch_out',
    label: 'Switching out',
    rule: `{B} claims fell, {B} share of the HCP's GLP-1 claims fell ${pts} points or more, and one competitor gained at least ${REPORTING_FLOOR} claims and at least half of what {B} lost.`,
  },
  {
    key: 'switch_in',
    label: 'Switching in',
    rule: `{B} claims rose, {B} share rose ${pts} points or more, and one competitor lost at least ${REPORTING_FLOOR} claims and at least half of what {B} gained.`,
  },
  {
    key: 'grower',
    label: 'Gaining share',
    rule: `Wrote {B} both years and {B} share rose ${pts} points or more.`,
  },
  {
    key: 'shrinker',
    label: 'Losing share',
    rule: `Wrote {B} both years and {B} share fell ${pts} points or more.`,
  },
  {
    key: 'steady',
    label: 'Steady',
    rule: `Wrote {B} both years with share within ${pts} points of last year.`,
  },
  {
    key: 'untapped',
    label: 'Untapped',
    rule: `No visible {B} claims either year, and GLP-1 claims at or above the ${UNTAPPED_PERCENTILE}th percentile of current writers nationally.`,
  },
  {
    key: 'non_writer',
    label: 'Not a target',
    rule: 'Everyone else. Not ranked in call plans.',
  },
];

/** Segments in the engine's order (first match wins), with kinds from the engine. */
export const SEGMENTS: readonly SegmentDef[] = SEGMENT_ORDER.map((key) => {
  const text = SEGMENT_TEXT.find((t) => t.key === key);
  return { key, label: text?.label ?? key, rule: text?.rule ?? '', kind: SEGMENT_KIND[key] };
});

export const SEGMENT_BY_KEY: Record<Segment, SegmentDef> = Object.fromEntries(
  SEGMENTS.map((s) => [s.key, s]),
) as Record<Segment, SegmentDef>;

export const KIND_LABEL: Record<ReasonKind, string> = {
  risk: 'Risk',
  new: 'New',
  growth: 'Growth',
  opportunity: 'Opportunity',
  watch: 'Watch',
  none: 'None',
};

export interface FactorDef {
  key: FactorKey;
  /** Label with {B} for the brand name. */
  label: string;
  how: string;
}

export const FACTORS: Record<FactorKey, FactorDef> = {
  brandVolume: {
    key: 'brandVolume',
    label: factorLabel('brandVolume', '{B}'),
    how: '{B} claims as a percentile among {B} writers. 0 when the HCP wrote no visible {B}.',
  },
  brandTrend: {
    key: 'brandTrend',
    label: factorLabel('brandTrend', '{B}'),
    how: 'Change in {B} share since last year, as a percentile among HCPs who wrote {B} in either year.',
  },
  brandShare: {
    key: 'brandShare',
    label: factorLabel('brandShare', '{B}'),
    how: "{B} share of the HCP's own GLP-1 claims, on a 0 to 100 scale.",
  },
  classVolume: {
    key: 'classVolume',
    label: factorLabel('classVolume', '{B}'),
    how: 'GLP-1 claims as a percentile among current GLP-1 writers.',
  },
  switchOpportunity: {
    key: 'switchOpportunity',
    label: factorLabel('switchOpportunity', '{B}'),
    how: 'GLP-1 claims that are not {B}, as a percentile among current GLP-1 writers.',
  },
  classGrowth: {
    key: 'classGrowth',
    label: factorLabel('classGrowth', '{B}'),
    how: `GLP-1 claim growth since last year (change over last year's claims, with a floor of ${REPORTING_FLOOR}), as a percentile.`,
  },
};

/** Lower bound of each tier on the 0 to 10 score (SPEC 3.2). D is everything below C. */
export const TIER_CUTS = Object.fromEntries(ENGINE_TIER_CUTS.map((c) => [c.tier, c.min])) as Record<
  Exclude<Tier, 'D'>,
  number
>;

/** Rank boosts added to the score for call plan order (SPEC 3.3), largest first. */
export const RANK_BOOSTS: { segment: Segment; boost: number; note?: string }[] = SEGMENT_ORDER.filter(
  (s) => s !== 'non_writer',
)
  .map((segment) => ({
    segment,
    boost: BOOSTS[segment],
    note:
      segment === 'lapsed'
        ? 'Only when the HCP still writes at least the median GLP-1 volume; otherwise 0.'
        : undefined,
  }))
  .sort((a, b) => b.boost - a.boost);

export function withBrand(text: string, brand: string): string {
  return text.replaceAll('{B}', brand);
}

/**
 * Release facts about the CMS prescriber file that meta.json does not carry yet.
 * Shown only when the year matches meta.latestYear, so a data refresh cannot leave a stale date on screen.
 */
export const LATEST_RELEASE: { year: number; published: string } = { year: 2024, published: '2026-05' };

/** Whole months from the end of `year` to a "YYYY-MM" publication month. */
export function monthsAfterYearEnd(year: number, published: string): number | null {
  const m = /^(\d{4})-(\d{2})$/.exec(published);
  if (!m) return null;
  return (Number(m[1]) - year - 1) * 12 + Number(m[2]);
}
