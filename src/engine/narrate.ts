/**
 * Sentences built from engine numbers: rank notes, factor lines, drift headline and stories, scenario
 * movers. Pure functions; every number they print is an argument. Tests run them over real results and
 * check the text with textProblems().
 */
import { fmtClaims, fmtInt, fmtOrdinal, fmtScore, fmtShare, fmtSignedPts, fmtSignedRelChange } from './format';
import { BOOST_REASON, REPORTING_FLOOR } from './model';
import type { DataMeta, FactorKey, HcpFeatures, Scope, Segment } from './types';

const plural = (n: number, one: string, many = `${one}s`) => `${fmtInt(n)} ${n === 1 ? one : many}`;

// ---------- Scope ----------

/** "nationally", "in Ohio", "in the Midwest", "in Columbus, OH", "among Endocrinology HCPs in Ohio". */
export function scopeLabel(scope: Partial<Pick<Scope, 'region' | 'state' | 'city' | 'specialtyGroup'>>, meta: DataMeta): string {
  const stateName = scope.state ? (meta.states.find((s) => s.code === scope.state)?.name ?? scope.state) : '';
  let place = 'nationally';
  if (scope.city) place = `in ${scope.city}${scope.state ? `, ${scope.state}` : ''}`;
  else if (scope.state) place = `in ${stateName}`;
  else if (scope.region) place = scope.region === 'Other' ? 'in territories outside the four Census regions' : `in the ${scope.region}`;
  return scope.specialtyGroup ? `among ${scope.specialtyGroup} HCPs ${place}` : place;
}

// ---------- HCP panel ----------

/** Factor names inside a sentence: "Trulicity volume", "competitor volume", "GLP-1 growth". */
export function factorPhrase(key: FactorKey, brandName: string): string {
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
      return 'competitor volume';
    case 'classGrowth':
      return 'GLP-1 growth';
  }
}

/** GLP-1 growth as the factor measures it: change over the larger of last year's claims and 11. */
export function classGrowthRate(row: Pick<HcpFeatures, 'c0' | 'c1'>): number {
  return (row.c1 - row.c0) / Math.max(row.c0, REPORTING_FLOOR);
}

/** The raw quantity behind a factor, formatted: "412 claims", "+6 pts", "41%", "+38%". */
export function factorRaw(key: FactorKey, row: HcpFeatures, brandName: string): string {
  switch (key) {
    case 'brandVolume':
      return fmtClaims(row.b1);
    case 'brandTrend':
      return row.b0 > 0 || row.b1 > 0 ? fmtSignedPts(row.ds) : `no ${brandName} claims`;
    case 'brandShare':
      return fmtShare(row.s1);
    case 'classVolume':
      return fmtClaims(row.c1);
    case 'switchOpportunity':
      return fmtClaims(row.c1 - row.b1);
    case 'classGrowth':
      return row.c1 > 0 ? fmtSignedRelChange(classGrowthRate(row)) : 'no GLP-1 claims';
  }
}

export interface HowContext {
  brandName: string;
  year: number;
  /** current GLP-1 writers nationally */
  writers: number;
  /** HCPs with B claims in the year */
  brandWriters: number;
}

/** One line on how a factor is computed. */
export function factorHow(key: FactorKey, c: HowContext): string {
  const B = c.brandName;
  const P = c.year - 1;
  switch (key) {
    case 'brandVolume':
      return `Percentile of ${B} claims in ${c.year} among the ${fmtInt(c.brandWriters)} HCPs who wrote ${B}; 0 without ${B} claims.`;
    case 'brandTrend':
      return `Percentile of the change in ${B}'s share of the HCP's GLP-1 claims from ${P} to ${c.year}, among current writers with ${B} claims in either year.`;
    case 'brandShare':
      return `${B} claims as a share of the HCP's GLP-1 claims in ${c.year}, on a 0 to 100 scale.`;
    case 'classVolume':
      return `Percentile of GLP-1 claims in ${c.year} among the ${fmtInt(c.writers)} current GLP-1 writers.`;
    case 'switchOpportunity':
      return `Percentile of GLP-1 claims that are not ${B} in ${c.year}, among current GLP-1 writers.`;
    case 'classGrowth':
      return `Percentile of GLP-1 claim growth from ${P} to ${c.year}, measured against the larger of the ${P} claims and 11.`;
  }
}

export type RankStanding =
  | { kind: 'ranked'; rank: number; scoreRank: number; boost: number }
  | { kind: 'no_claims' }
  | { kind: 'non_writer' }
  | { kind: 'outside_scope' };

/** "Ranked 3rd in Ohio with score 6.9: switch out risk adds 1.5." and the cases where an HCP is not ranked. */
export function rankNote(
  st: RankStanding,
  ctx: { score: number; segment: Segment; brandName: string; year: number; scopeText: string; city: string; state: string },
): string {
  switch (st.kind) {
    case 'no_claims':
      return `Not ranked: no reported GLP-1 claims in ${ctx.year}.`;
    case 'non_writer':
      return `Not ranked: no ${ctx.brandName} claims and GLP-1 volume below the top quarter of writers.`;
    case 'outside_scope':
      return `Not ranked ${ctx.scopeText}: this HCP is in ${ctx.city}, ${ctx.state}.`;
    case 'ranked': {
      const head = `Ranked ${fmtOrdinal(st.rank)} ${ctx.scopeText} with score ${fmtScore(ctx.score)}`;
      if (st.boost > 0) return `${head}: ${BOOST_REASON[ctx.segment]} adds ${st.boost}.`;
      if (st.rank > st.scoreRank) {
        return `${head}; ${plural(st.rank - st.scoreRank, 'HCP')} with a lower score but a segment boost rank above it.`;
      }
      return `${head}, the same as its place by score.`;
    }
  }
}

// ---------- Drift ----------

/** "deciles 6 to 10" or "decile 10". */
export function decileText(minDecile: number): string {
  return minDecile >= 10 ? 'decile 10' : `deciles ${minDecile} to 10`;
}

const claimsOrFloor = (n: number) => (n > 0 ? fmtInt(n) : `under ${REPORTING_FLOOR}`);

export interface StoryNumbers {
  bBase: number;
  bNow: number;
  topGainerName: string | null;
  topGainerChange: number;
}

/** A list member whose B claims fell. */
export function lostStoryText(s: StoryNumbers, c: { brandName: string; compareYear: number; year: number }): string {
  const rival = s.topGainerName && s.topGainerChange > 0 ? `, while ${s.topGainerName} rose by ${fmtInt(s.topGainerChange)}` : '';
  return `${c.brandName} fell from ${fmtInt(s.bBase)} claims in ${c.compareYear} to ${claimsOrFloor(s.bNow)} in ${c.year}${rival}.`;
}

/** A current top writer the list misses. */
export function missingStoryText(s: StoryNumbers, c: { brandName: string; compareYear: number; year: number; listName: string }): string {
  return `Wrote ${fmtInt(s.bNow)} ${c.brandName} claims in ${c.year} (${claimsOrFloor(s.bBase)} in ${c.compareYear}) and is not on the ${c.listName}.`;
}

export interface HeadlineNumbers {
  baseYear: number | null;
  year: number;
  minDecile: number;
  listSize: number;
  kept: number;
  listCapture: number;
  currentCapture: number;
  missingCurrent: number;
}

/** The drift headline sentence, from the report's numbers. */
export function driftHeadline(n: HeadlineNumbers, c: { brandName: string; scopeText: string }): string {
  const B = c.brandName;
  const where = c.scopeText === 'nationally' ? '' : ` ${c.scopeText}`;
  const rebuilt = `${B}'s ${decileText(n.minDecile)} list for ${n.year}`;
  if (n.baseYear === null) {
    if (n.listSize === 0) return `None of the uploaded HCPs are${where} in the data, so there is nothing to compare.`;
    return (
      `Of the ${plural(n.listSize, 'uploaded HCP')}${where}, ${fmtInt(n.kept)} (${fmtShare(n.kept / n.listSize)}) are on ${rebuilt}. ` +
      `They hold ${fmtShare(n.listCapture)} of ${B} volume in ${n.year}; the full list holds ${fmtShare(n.currentCapture)} ` +
      `and has ${plural(n.missingCurrent, 'HCP')} that were not uploaded.`
    );
  }
  if (n.listSize === 0) return `${B} had no reported writers${where} in ${n.baseYear}, so there is no ${n.baseYear} list to compare.`;
  return (
    `Of the ${plural(n.listSize, 'HCP')}${where} on the ${n.baseYear} ${B} list (${decileText(n.minDecile)}), ` +
    `${fmtInt(n.kept)} (${fmtShare(n.kept / n.listSize)}) are still on it in ${n.year}. ` +
    `The old list holds ${fmtShare(n.listCapture)} of ${B} volume in ${n.year}, against ${fmtShare(n.currentCapture)} for the list rebuilt in ${n.year}, ` +
    `which has ${plural(n.missingCurrent, 'HCP')} the old list misses.`
  );
}

// ---------- Scenario ----------

/** Where the HCP stands on a factor, for the mover sentence. */
export function factorStanding(key: FactorKey, row: HcpFeatures, brandName: string, year: number): string {
  const value = row.factors[key];
  if (key === 'brandShare') return `${brandName} is ${fmtShare(row.s1)} of this HCP's GLP-1 claims`;
  if (key === 'brandVolume' && value === 0) return `this HCP writes no ${brandName}`;
  if (key === 'brandTrend' && value === 0) return `this HCP has no ${brandName} claims in ${year - 1} or ${year}`;
  const percentile = Math.min(100, Math.max(1, Math.round(value)));
  // the top value's cume_dist is 1, which would print "100th": it is the top percentile
  if (percentile === 100) return `this HCP is in the top percentile for ${factorPhrase(key, brandName)}`;
  return `this HCP is at the ${fmtOrdinal(percentile)} percentile for ${factorPhrase(key, brandName)}`;
}

/** "Up 1.8: GLP-1 growth weight 8% to 25%, and this HCP is at the 97th percentile for GLP-1 growth." */
export function moverText(m: {
  change: number;
  driver: FactorKey;
  fromShare: number;
  toShare: number;
  row: HcpFeatures;
  brandName: string;
  year: number;
}): string {
  const direction = m.change >= 0 ? 'Up' : 'Down';
  const label = factorPhrase(m.driver, m.brandName);
  const capitalized = label.charAt(0).toUpperCase() + label.slice(1);
  return (
    `${direction} ${fmtScore(Math.abs(m.change))}: ${capitalized} weight ${fmtShare(m.fromShare)} to ${fmtShare(m.toShare)}, ` +
    `and ${factorStanding(m.driver, m.row, m.brandName, m.year)}.`
  );
}
