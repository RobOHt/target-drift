/**
 * share_trend: the brand's share of GLP-1 claims by year, nationally (engine.geoTrend), in a state
 * (engine.geoTrend) or in a Census region (sum of its states, sql.ts). Geography totals are unsuppressed,
 * so shares here are exact for Medicare Part D, unlike prescriber rows.
 *
 * Direction is read on the last year only: gaining or losing when the share moved half a point or more
 * from the year before, holding otherwise.
 */
import type { AskContext, Engine } from '../../engine/types';
import { num, optNum, optStr, type Params } from '../params';
import { regionTrendSql } from '../sql';
import { n, placeText, productName, rankedStates, ratio, rel } from './common';
import { captureSql, type SkillResult } from './types';

export interface SharePoint {
  year: number;
  brandClaims: number;
  classClaims: number;
  share: number;
}

export interface ShareTrendData {
  brand: number;
  brandName: string;
  place: string;
  from: number;
  year: number;
  prior: number;
  points: SharePoint[];
  /** true when the trend starts at the brand's first year with claims rather than at `from` */
  launched: boolean;
  /** the brand has claims in no year of the range */
  none: boolean;
  first: SharePoint;
  prev: SharePoint;
  last: SharePoint;
  peak: SharePoint;
  /** share change from the first to the last year (fraction) */
  change: number;
  /** share change in the last year (fraction) */
  lastChange: number;
  direction: 'gaining' | 'losing' | 'holding';
  /** relative change of brand and class claims in the last year */
  brandGrowth: number;
  classGrowth: number;
  /** the brand's rank by share among the 14 products in the last year */
  rank: number;
  /** the other product whose share rose most in the last year, if any rose */
  topGainer: { id: number; name: string; share: number; prevShare: number; change: number } | null;
  /** the competitor named in the question */
  vs: { id: number; name: string; first: number; prev: number; last: number; change: number; lastChange: number; shares: number[] } | null;
}

/** Half a point: smaller moves read as holding. */
export const SHARE_FLAT = 0.005;

type YearRows = { year: number; byProduct: Record<number, number>; cls: number }[];

async function totals(engine: Engine, params: Params): Promise<YearRows> {
  const state = optStr(params, 'state');
  const region = optStr(params, 'region');
  if (region && !state) {
    const rows = await engine.sql(regionTrendSql(rankedStates(engine.meta, region)), `geo trend ${region}`);
    return engine.meta.years.map((year) => {
      const byProduct: Record<number, number> = Object.fromEntries(engine.meta.products.map((p) => [p.id, 0]));
      for (const r of rows) if (n(r.year) === year) byProduct[n(r.product_id)] = n(r.claims);
      return { year, byProduct, cls: Object.values(byProduct).reduce((s, v) => s + v, 0) };
    });
  }
  const rows = await engine.geoTrend(num(params, 'brand'), state ?? null);
  return rows.map((r) => ({ year: r.year, byProduct: r.byProduct, cls: r.cls }));
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillResult<ShareTrendData>> {
  const meta = engine.meta;
  const brand = num(params, 'brand');
  const year = num(params, 'year');
  const from = num(params, 'from');
  const vsId = optNum(params, 'vs');
  const { value: rows, sql } = await captureSql(engine, () => totals(engine, params));

  // a brand launched after `from` (Mounjaro, 2022) starts at its first year with claims, not at "0% in 2019"
  const sorted = rows.filter((r) => r.year >= from && r.year <= year).sort((a, b) => a.year - b.year);
  const firstSold = sorted.findIndex((r) => (r.byProduct[brand] ?? 0) > 0);
  const inRange = firstSold > 0 ? sorted.slice(firstSold) : sorted;
  const launched = firstSold > 0;
  const shareOf = (r: YearRows[number], id: number) => ratio(r.byProduct[id] ?? 0, r.cls);
  const points: SharePoint[] = inRange.map((r) => ({ year: r.year, brandClaims: r.byProduct[brand] ?? 0, classClaims: r.cls, share: shareOf(r, brand) }));
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const prev = points[points.length - 2] ?? first;
  const peak = points.reduce((best, p) => (p.share > best.share ? p : best), first);
  const lastChange = last.share - prev.share;
  const lastRow = inRange[inRange.length - 1]!;
  const prevRow = inRange[inRange.length - 2] ?? lastRow;

  const others = meta.products.filter((p) => p.id !== brand);
  const gains = others
    .map((p) => ({ id: p.id, name: p.name, share: shareOf(lastRow, p.id), prevShare: shareOf(prevRow, p.id) }))
    .map((g) => ({ ...g, change: g.share - g.prevShare }))
    .sort((a, b) => b.change - a.change || a.id - b.id);
  const topGainer = gains[0] && gains[0].change > 0 ? gains[0] : null;
  const rank = 1 + meta.products.filter((p) => p.id !== brand && shareOf(lastRow, p.id) > last.share).length;

  let vs: ShareTrendData['vs'] = null;
  if (vsId !== undefined && vsId !== brand) {
    const shares = inRange.map((r) => shareOf(r, vsId));
    const vFirst = shares[0] ?? 0;
    const vLast = shares[shares.length - 1] ?? 0;
    const vPrev = shares[shares.length - 2] ?? vFirst;
    vs = { id: vsId, name: productName(meta, vsId), first: vFirst, prev: vPrev, last: vLast, change: vLast - vFirst, lastChange: vLast - vPrev, shares };
  }

  const data: ShareTrendData = {
    brand,
    brandName: productName(meta, brand),
    place: placeText(params, meta),
    from: first.year,
    year: last.year,
    prior: prev.year,
    points,
    launched,
    none: firstSold < 0,
    first,
    prev,
    last,
    peak,
    change: last.share - first.share,
    lastChange,
    direction: lastChange >= SHARE_FLAT ? 'gaining' : lastChange <= -SHARE_FLAT ? 'losing' : 'holding',
    brandGrowth: rel(prev.brandClaims, last.brandClaims),
    classGrowth: rel(prev.classClaims, last.classClaims),
    rank,
    topGainer,
    vs,
  };
  return { skill: 'share_trend', data, sql, notes: [] };
}
