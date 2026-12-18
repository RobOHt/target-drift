/**
 * The constants of the model (SPEC 3) in one place: factor order and labels, segment kinds,
 * rank boosts, tier cuts. sql.ts builds its SQL from these, and text builders read the same
 * values, so the score and its explanation cannot drift apart.
 */
import type { FactorKey, ReasonKind, Segment, Tier } from './types';

/** CMS suppresses prescriber x drug cells under 11 claims (SPEC 2). */
export const REPORTING_FLOOR = 11;

/** A share change of 5 points marks a grower, shrinker or switcher (SPEC 3.1). */
export const SHARE_MOVE = 0.05;

/** Factor order of SPEC 3.2. Scores add terms in this order everywhere. */
export const FACTOR_KEYS: readonly FactorKey[] = [
  'brandVolume',
  'brandTrend',
  'brandShare',
  'classVolume',
  'switchOpportunity',
  'classGrowth',
];

export const FACTOR_COLUMN: Record<FactorKey, string> = {
  brandVolume: 'f_brand_volume',
  brandTrend: 'f_brand_trend',
  brandShare: 'f_brand_share',
  classVolume: 'f_class_volume',
  switchOpportunity: 'f_switch_opportunity',
  classGrowth: 'f_class_growth',
};

/** Labels of SPEC 3.2; "B" is replaced by the brand name. */
export function factorLabel(key: FactorKey, brandName: string): string {
  switch (key) {
    case 'brandVolume':
      return `${brandName} volume`;
    case 'brandTrend':
      return `${brandName} share trend`;
    case 'brandShare':
      return `${brandName} share of GLP-1`;
    case 'classVolume':
      return 'GLP-1 volume';
    case 'switchOpportunity':
      return 'Competitor volume';
    case 'classGrowth':
      return 'GLP-1 growth';
  }
}

export const SEGMENTS: readonly Segment[] = [
  'lapsed',
  'new_writer',
  'switch_out',
  'switch_in',
  'grower',
  'shrinker',
  'steady',
  'untapped',
  'non_writer',
];

export const SEGMENT_KIND: Record<Segment, ReasonKind> = {
  lapsed: 'risk',
  new_writer: 'new',
  switch_out: 'risk',
  switch_in: 'growth',
  grower: 'growth',
  shrinker: 'risk',
  steady: 'watch',
  untapped: 'opportunity',
  non_writer: 'none',
};

export const RISK_SEGMENTS: readonly Segment[] = SEGMENTS.filter((s) => SEGMENT_KIND[s] === 'risk');

/** Rank boosts of SPEC 3.3. `lapsed` gets its boost only when c1 is at or above the national median. */
export const BOOSTS: Record<Segment, number> = {
  switch_out: 1.5,
  new_writer: 1,
  untapped: 1,
  shrinker: 0.75,
  lapsed: 0.5,
  switch_in: 0.25,
  grower: 0.25,
  steady: 0,
  non_writer: 0,
};

/** The boost an HCP actually gets: BOOSTS, with the lapsed median condition applied. */
export function boostFor(segment: Segment, c1: number, c1Median: number): number {
  if (segment === 'lapsed') return c1 >= c1Median ? BOOSTS.lapsed : 0;
  return BOOSTS[segment];
}

/** How the rank note names each boost ("switch out risk adds 1.5"). */
export const BOOST_REASON: Record<Segment, string> = {
  switch_out: 'switch out risk',
  new_writer: 'a new writer',
  untapped: 'untapped GLP-1 volume',
  shrinker: 'share loss',
  lapsed: 'a lapse at high GLP-1 volume',
  switch_in: 'share won from a competitor',
  grower: 'share growth',
  steady: 'steady writing',
  non_writer: 'no brand claims',
};

/** Tier cuts on the rounded score (SPEC 3.2), best first. */
export const TIER_CUTS: readonly { tier: Tier; min: number }[] = [
  { tier: 'A', min: 7.5 },
  { tier: 'B', min: 5.5 },
  { tier: 'C', min: 3.5 },
];

export const TIERS: readonly Tier[] = ['A', 'B', 'C', 'D'];

export function tierOf(score: number): Tier {
  for (const c of TIER_CUTS) if (score >= c.min) return c.tier;
  return 'D';
}
