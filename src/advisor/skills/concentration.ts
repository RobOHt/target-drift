/**
 * concentration: how few prescribers write most of the brand's claims. Cumulative volume deciles come from
 * engine.deciles (recomputed among the brand's writers in the territory, SPEC 3.5); the share written by the
 * top 1% and 10% of writers comes from sql.ts.
 *
 * The verdict word is a fixed rule on the share of writers behind half the volume (deciles 6 to 10):
 * under 10% "highly concentrated", under 20% "concentrated", otherwise "broadly spread".
 */
import type { AskContext, Engine } from '../../engine/types';
import type { Params } from '../params';
import { topWritersSql } from '../sql';
import { engineScope, n, placeText, productName, ratio, scopeFilter } from './common';
import { captureSql, type SkillResult } from './types';

export const HIGHLY_CONCENTRATED = 0.1;
export const CONCENTRATED = 0.2;
/** the busiest writers topWritersSql counts as the top tenth: ceil(10% of writers) */
export const TOP_WRITERS_CUT = 0.1;

export interface DecileRow {
  decile: number;
  hcps: number;
  claims: number;
  share: number;
  minClaims: number;
  maxClaims: number;
}

export interface ConcentrationData {
  brand: number;
  brandName: string;
  year: number;
  place: string;
  writers: number;
  claims: number;
  /** writers behind the first half of volume (deciles 6 to 10) */
  halfHcps: number;
  halfShare: number;
  top: DecileRow;
  bottom: DecileRow;
  topShare: number;
  bottomShare: number;
  top1Count: number;
  top1Share: number;
  /** the cut behind top10Count, as a fraction of writers (0.1) */
  top10Cut: number;
  top10Count: number;
  top10Share: number;
  verdict: 'highly concentrated' | 'concentrated' | 'broadly spread';
  deciles: DecileRow[];
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillResult<ConcentrationData>> {
  const meta = engine.meta;
  const scope = engineScope(params);
  const { value, sql } = await captureSql(engine, async () => {
    const deciles = await engine.deciles(scope);
    const [t] = await engine.sql(topWritersSql(scope.brand, scope.year, scopeFilter(params)), 'concentration top writers');
    return { deciles, t: t ?? {} };
  });
  const deciles: DecileRow[] = [...value.deciles].sort((a, b) => b.decile - a.decile);
  const writers = deciles.reduce((s, d) => s + d.hcps, 0);
  const claims = deciles.reduce((s, d) => s + d.claims, 0);
  const halfHcps = deciles.filter((d) => d.decile >= 6).reduce((s, d) => s + d.hcps, 0);
  const empty: DecileRow = { decile: 0, hcps: 0, claims: 0, share: 0, minClaims: 0, maxClaims: 0 };
  const top = deciles.find((d) => d.decile === 10) ?? deciles[0] ?? empty;
  const bottom = deciles.find((d) => d.decile === 1) ?? deciles[deciles.length - 1] ?? empty;
  const halfShare = ratio(halfHcps, writers);
  const tClaims = n(value.t.claims);
  const data: ConcentrationData = {
    brand: scope.brand,
    brandName: productName(meta, scope.brand),
    year: scope.year,
    place: placeText(params, meta),
    writers,
    claims,
    halfHcps,
    halfShare,
    top,
    bottom,
    topShare: ratio(top.hcps, writers),
    bottomShare: ratio(bottom.hcps, writers),
    top1Count: n(value.t.top1_n),
    top1Share: ratio(n(value.t.top1_claims), tClaims),
    top10Cut: TOP_WRITERS_CUT,
    top10Count: n(value.t.top10_n),
    top10Share: ratio(n(value.t.top10_claims), tClaims),
    verdict: halfShare < HIGHLY_CONCENTRATED ? 'highly concentrated' : halfShare < CONCENTRATED ? 'concentrated' : 'broadly spread',
    deciles,
  };
  return { skill: 'concentration', data, sql, notes: [] };
}
