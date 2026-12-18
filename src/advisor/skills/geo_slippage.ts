/**
 * geo_slippage: which states lost share, and why. Share change by state comes from geography totals
 * (engine.stateShares), over the 50 states and DC (territories swing on a few hundred claims). For the three
 * worst states, or the one state the question names, the prescriber rows of the feature table split the
 * brand's loss into prescribers who fell under the reporting floor ("lapsed") and prescribers who still write
 * it but less ("shrinking"), next to the competitor claims gained at those same prescribers; the competitor
 * whose share rose most in the state comes from the geography totals.
 */
import type { AskContext, Engine } from '../../engine/types';
import { num, optStr, type Params } from '../params';
import { slippageSql, stateGainersSql } from '../sql';
import { n, productName, rankedStates, ratio, rel, shareMove, stateName, type ShareMove } from './common';
import { captureSql, type SkillResult } from './types';

export interface StateSlip {
  code: string;
  name: string;
  s0: number;
  s1: number;
  ds: number;
  /** s0, s1 and ds rounded as the sentence prints them, so the change is the difference of the shares shown */
  move: ShareMove;
  b0: number;
  b1: number;
  c0: number;
  c1: number;
  /** relative change of brand and class claims in the state */
  brandGrowth: number;
  classGrowth: number;
  /** position in the ranking, 1 = largest drop */
  rank: number;
  lapsedHcps: number;
  lapsedLost: number;
  shrinkHcps: number;
  shrinkLost: number;
  /** lapsedLost + shrinkLost */
  lost: number;
  newHcps: number;
  newGained: number;
  growGained: number;
  /** competitor claims gained at the prescribers who wrote less of the brand */
  competitorChange: number;
  /** the larger of the two sources of loss */
  driver: 'shrinking' | 'lapsed';
  topGainer: { id: number; name: string; s1: number; ds: number } | null;
}

export interface GeoSlippageData {
  brand: number;
  brandName: string;
  year: number;
  prior: number;
  region: string | null;
  compared: number;
  slipped: number;
  gained: number;
  national: { s0: number; s1: number; ds: number };
  /** states whose share fell more than the national share did */
  worseThanNational: number;
  /** the state the question named, if any */
  focus: StateSlip | null;
  /** up to three states that lost share, largest drop first */
  worst: StateSlip[];
  /** every compared state, largest drop first */
  ranking: { code: string; name: string; s0: number; s1: number; ds: number }[];
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillResult<GeoSlippageData>> {
  const meta = engine.meta;
  const brand = num(params, 'brand');
  const year = num(params, 'year');
  const region = optStr(params, 'region') ?? null;
  const focusCode = optStr(params, 'state') ?? null;
  const compared = new Set(rankedStates(meta, focusCode ? undefined : region ?? undefined));

  const { value, sql } = await captureSql(
    engine,
    async () => {
      const shares = (await engine.stateShares(brand, year)).filter((s) => compared.has(s.state) || s.state === focusCode);
      const us = await engine.geoTrend(brand, null);
      const ranking = shares
        .filter((s) => compared.has(s.state))
        .sort((a, b) => a.ds - b.ds || a.state.localeCompare(b.state));
      const picked = focusCode ? shares.filter((s) => s.state === focusCode) : ranking.filter((s) => s.ds < 0).slice(0, 3);
      const codes = picked.map((s) => s.state);
      let parts: Record<string, unknown>[] = [];
      let gainers: Record<string, unknown>[] = [];
      if (codes.length) {
        await engine.ensureFeatures(brand, year);
        parts = await engine.sql(slippageSql(brand, year, codes), 'geo_slippage breakdown');
        gainers = await engine.sql(stateGainersSql(brand, year, codes), 'geo_slippage top gainer');
      }
      return { ranking, picked, parts, gainers, us };
    },
    [`feat_b${brand}_y${year}`],
  );

  const usY = value.us.find((r) => r.year === year);
  const usP = value.us.find((r) => r.year === year - 1);
  const national = { s0: ratio(usP?.brand ?? 0, usP?.cls ?? 0), s1: ratio(usY?.brand ?? 0, usY?.cls ?? 0), ds: 0 };
  national.ds = national.s1 - national.s0;

  const rankOf = new Map(value.ranking.map((s, i) => [s.state, i + 1]));
  const slip = (s: (typeof value.picked)[number]): StateSlip => {
    const part = value.parts.find((r) => r.state === s.state) ?? {};
    const g = value.gainers.find((r) => r.state === s.state);
    const lapsedLost = n(part.lapsed_lost);
    const shrinkLost = n(part.shrink_lost);
    return {
      code: s.state,
      name: stateName(meta, s.state),
      s0: s.s0,
      s1: s.s1,
      ds: s.ds,
      move: shareMove(s.s0, s.s1),
      b0: s.b0,
      b1: s.b1,
      c0: s.c0,
      c1: s.c1,
      brandGrowth: rel(s.b0, s.b1),
      classGrowth: rel(s.c0, s.c1),
      rank: rankOf.get(s.state) ?? 0,
      lapsedHcps: n(part.lapsed_hcps),
      lapsedLost,
      shrinkHcps: n(part.shrink_hcps),
      shrinkLost,
      lost: lapsedLost + shrinkLost,
      newHcps: n(part.new_hcps),
      newGained: n(part.new_gained),
      growGained: n(part.grow_gained),
      competitorChange: n(part.competitor_change),
      driver: shrinkLost >= lapsedLost ? 'shrinking' : 'lapsed',
      topGainer: g ? { id: n(g.product_id), name: productName(meta, n(g.product_id)), s1: n(g.s1), ds: n(g.ds) } : null,
    };
  };
  const picked = value.picked.map(slip);
  const data: GeoSlippageData = {
    brand,
    brandName: productName(meta, brand),
    year,
    prior: year - 1,
    region: focusCode ? null : region,
    compared: value.ranking.length,
    slipped: value.ranking.filter((s) => s.ds < 0).length,
    gained: value.ranking.filter((s) => s.ds > 0).length,
    national,
    worseThanNational: value.ranking.filter((s) => s.ds < national.ds).length,
    focus: focusCode ? picked[0] ?? null : null,
    worst: focusCode ? [] : picked,
    ranking: value.ranking.map((s) => ({ code: s.state, name: stateName(meta, s.state), s0: s.s0, s1: s.s1, ds: s.ds })),
  };
  return { skill: 'geo_slippage', data, sql, notes: [] };
}
