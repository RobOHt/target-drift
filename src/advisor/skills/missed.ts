/**
 * missed: tier A HCPs in Y (score with the active weights) who are not on the decile list built on the base
 * year (default Y - 1, deciles 6 to 10). The list is national deciles filtered to the territory, exactly as
 * the engine's drift report builds it, so the count equals DriftReport.missingTierA (a test checks).
 */
import type { AskContext, Engine, Segment } from '../../engine/types';
import { num, parseWeightsKey, str, type Params } from '../params';
import { missedSql } from '../sql';
import { engineScope, n, placeText, productName, ratio, scopeFilter, whoText } from './common';
import { captureSql, type SkillResult } from './types';

export interface MissedHcp {
  hcpId: number;
  pid: string;
  specialty: string;
  city: string;
  state: string;
  segment: Segment;
  b1: number;
  c1: number;
  score: number;
  /** brand claims in the base year (0 when under the reporting floor) */
  baseClaims: number;
}

export interface MissedData {
  brand: number;
  brandName: string;
  year: number;
  baseYear: number;
  minDecile: number;
  place: string;
  who: string;
  tierA: number;
  missing: number;
  missingShare: number;
  missingClaims: number;
  brandClaims: number;
  missingClaimShare: number;
  /** missing HCPs with no visible brand claims in the base year */
  noBaseClaims: number;
  newWriters: number;
  top: MissedHcp[];
  first: MissedHcp | null;
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillResult<MissedData>> {
  const meta = engine.meta;
  const { brand, year } = engineScope(params);
  const baseYear = num(params, 'baseYear');
  const minDecile = num(params, 'minDecile');
  const weights = parseWeightsKey(str(params, 'weights'));
  const filter = scopeFilter(params);
  const { value, sql } = await captureSql(
    engine,
    async () => {
      await engine.ensureFeatures(brand, year);
      const rows = await engine.sql(missedSql(brand, year, baseYear, minDecile, weights, filter), 'missed');
      return { s: rows[0] ?? {}, top: rows.filter((r) => r.pid !== null && r.pid !== undefined) };
    },
    [`feat_b${brand}_y${year}`],
  );
  const tierA = n(value.s.tier_a);
  const missing = n(value.s.missing);
  const missingClaims = n(value.s.missing_claims);
  const brandClaims = n(value.s.brand_claims);
  const top: MissedHcp[] = value.top.map((r) => ({
    hcpId: n(r.hcp_id),
    pid: String(r.pid),
    specialty: String(r.specialty),
    city: String(r.city),
    state: String(r.state),
    segment: String(r.segment) as Segment,
    b1: n(r.b1),
    c1: n(r.c1),
    score: n(r.score),
    baseClaims: n(r.base_claims),
  }));
  const data: MissedData = {
    brand,
    brandName: productName(meta, brand),
    year,
    baseYear,
    minDecile,
    place: placeText(params, meta),
    who: whoText(params, meta),
    tierA,
    missing,
    missingShare: ratio(missing, tierA),
    missingClaims,
    brandClaims,
    missingClaimShare: ratio(missingClaims, brandClaims),
    noBaseClaims: n(value.s.no_base_claims),
    newWriters: n(value.s.new_writers),
    top,
    first: top[0] ?? null,
  };
  return { skill: 'missed', data, sql, notes: [] };
}
