/**
 * drift: how a decile list built on a past year holds up in Y (engine.drift). The list is national deciles
 * >= minDecile in the base year, filtered to the territory (SPEC 3.6). The retention curve over every base
 * year lives on the Drift page; Ask answers about one list, which keeps the answer well inside its time budget.
 */
import type { AskContext, Engine } from '../../engine/types';
import { num, parseWeightsKey, str, type Params } from '../params';
import { engineScope, placeText, productName, ratio } from './common';
import { captureSql, type SkillResult } from './types';

export interface DriftData {
  brand: number;
  brandName: string;
  year: number;
  baseYear: number;
  minDecile: number;
  place: string;
  listSize: number;
  currentSize: number;
  kept: number;
  keptShare: number;
  fellOut: number;
  lapsed: number;
  listCapture: number;
  currentCapture: number;
  missingCurrent: number;
  missingTierA: number;
  decliners: number;
  lostClaims: number;
  /** the competitor that grew most at list members whose brand claims fell */
  topWentTo: { id: number; name: string; change: number; hcps: number } | null;
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillResult<DriftData>> {
  const meta = engine.meta;
  const scope = engineScope(params);
  const baseYear = num(params, 'baseYear');
  const minDecile = num(params, 'minDecile');
  const weights = parseWeightsKey(str(params, 'weights'));
  const { value: r, sql } = await captureSql(
    engine,
    () => engine.drift({ scope, list: { kind: 'deciles', baseYear, minDecile }, minDecile, weights }),
    [`feat_b${scope.brand}_y${scope.year}`],
  );
  const top = r.wentTo.find((w) => w.change > 0);
  const data: DriftData = {
    brand: scope.brand,
    brandName: productName(meta, scope.brand),
    year: scope.year,
    baseYear,
    minDecile,
    place: placeText(params, meta),
    listSize: r.listSize,
    currentSize: r.currentSize,
    kept: r.kept,
    keptShare: ratio(r.kept, r.listSize),
    fellOut: r.fellOut,
    lapsed: r.lapsed,
    listCapture: r.listCapture,
    currentCapture: r.currentCapture,
    missingCurrent: r.missingCurrent,
    missingTierA: r.missingTierA,
    decliners: r.decliners,
    lostClaims: r.lostClaims,
    topWentTo: top ? { id: top.productId, name: productName(meta, top.productId), change: top.change, hcps: top.hcps } : null,
  };
  return { skill: 'drift', data, sql, notes: [] };
}
