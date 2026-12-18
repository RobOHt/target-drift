/**
 * lost_to: prescribers who wrote less of the brand in Y than in Y - 1 (b1 < b0, from the feature table), and
 * which competitors grew at those same prescribers. Each competitor's gains are matched against the brand's
 * loss HCP by HCP (sql.ts lostToSql), so the shares add up: what Mounjaro's gains match, what Ozempic's
 * match, and what no competitor gain matches. Matching is co-movement at the same prescribers, not proof
 * that a patient switched; the narrative says "matched", not "switched".
 */
import { REPORTING_FLOOR } from '../../engine/model';
import type { AskContext, Engine } from '../../engine/types';
import { optNum, type Params } from '../params';
import { declinersSql, lostToSql } from '../sql';
import { engineScope, largestRemainder, n, placeText, productName, ratio, scopeFilter } from './common';
import { captureSql, type SkillResult } from './types';

export interface CompetitorAtDecliners {
  id: number;
  name: string;
  /** net claim change at the decliners, Y - 1 to Y */
  change: number;
  /** decliners where this competitor grew */
  hcpsGained: number;
  /** claims of the brand's loss matched by this competitor's gains */
  matched: number;
  /** matched / lost */
  matchedShare: number;
}

export interface LostToData {
  brand: number;
  brandName: string;
  year: number;
  prior: number;
  place: string;
  specialty: string | null;
  /** HCPs who wrote the brand in the prior year */
  priorWriters: number;
  decliners: number;
  declinerShare: number;
  lost: number;
  lapsedHcps: number;
  lapsedLost: number;
  shrinkHcps: number;
  shrinkLost: number;
  switchOuts: number;
  /** competitors sorted by matched claims, most first */
  competitors: CompetitorAtDecliners[];
  top: CompetitorAtDecliners | null;
  second: CompetitorAtDecliners | null;
  /** loss matched by no competitor gain at the same HCPs */
  unmatched: number;
  unmatchedShare: number;
  /** loss matched by the competitors after the top two */
  othersMatched: number;
  /**
   * The parts of the drop a sentence names, as whole percents (fractions) that add up to exactly 100%
   * (largest remainder): the top competitor, the second (0 when none), the other competitors, unmatched.
   */
  shown: { top: number; second: number; others: number; unmatched: number };
  vs: CompetitorAtDecliners | null;
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillResult<LostToData>> {
  const meta = engine.meta;
  const scope = engineScope(params);
  const filter = scopeFilter(params);
  const brand = scope.brand;
  const year = scope.year;
  const { value, sql } = await captureSql(
    engine,
    async () => {
      await engine.ensureFeatures(brand, year);
      const [s] = await engine.sql(declinersSql(brand, year, filter), 'lost_to decliners');
      const comp = await engine.sql(lostToSql(brand, year, filter), 'lost_to competitors');
      return { s: s ?? {}, comp };
    },
    [`feat_b${brand}_y${year}`],
  );
  const lost = n(value.s.lost);
  const competitors: CompetitorAtDecliners[] = value.comp.map((r) => {
    const matched = n(r.matched);
    return {
      id: n(r.product_id),
      name: productName(meta, n(r.product_id)),
      change: n(r.change),
      hcpsGained: n(r.hcps_gained),
      matched,
      matchedShare: ratio(matched, lost),
    };
  });
  const gainers = competitors.filter((c) => c.matched > 0);
  const matchedTotal = gainers.reduce((sum, c) => sum + c.matched, 0);
  const vsId = optNum(params, 'vs');
  const priorWriters = n(value.s.prior_writers);
  const decliners = n(value.s.decliners);
  const unmatched = Math.max(0, lost - matchedTotal);
  const othersMatched = gainers.slice(2).reduce((sum, c) => sum + c.matched, 0);
  const [pTop, pSecond, pOthers, pUnmatched] = largestRemainder([gainers[0]?.matched ?? 0, gainers[1]?.matched ?? 0, othersMatched, unmatched], 100).map((x) => x / 100);
  const data: LostToData = {
    brand,
    brandName: productName(meta, brand),
    year,
    prior: year - 1,
    place: placeText(params, meta),
    specialty: typeof params.specialty === 'string' ? params.specialty : null,
    priorWriters,
    decliners,
    declinerShare: ratio(decliners, priorWriters),
    lost,
    lapsedHcps: n(value.s.lapsed_hcps),
    lapsedLost: n(value.s.lapsed_lost),
    shrinkHcps: n(value.s.shrink_hcps),
    shrinkLost: n(value.s.shrink_lost),
    switchOuts: n(value.s.switch_outs),
    competitors,
    top: gainers[0] ?? null,
    second: gainers[1] ?? null,
    unmatched,
    unmatchedShare: ratio(unmatched, lost),
    othersMatched,
    shown: { top: pTop!, second: pSecond!, others: pOthers!, unmatched: pUnmatched! },
    vs: vsId === undefined ? null : competitors.find((c) => c.id === vsId) ?? { id: vsId, name: productName(meta, vsId), change: 0, hcpsGained: 0, matched: 0, matchedShare: 0 },
  };
  return {
    skill: 'lost_to',
    data,
    sql,
    notes: [`CMS does not report a prescriber's drug below ${REPORTING_FLOOR} claims, so a prescriber who fell under that floor counts as writing none.`],
  };
}
