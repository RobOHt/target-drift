/**
 * new_writers: HCPs in the new_writer segment (b0 = 0 and b1 > 0, SPEC 3.1) in the territory. Because CMS
 * hides cells under 11 claims, "new" means newly visible at 11 or more claims; the answer says so.
 */
import { REPORTING_FLOOR } from '../../engine/model';
import type { AskContext, Engine } from '../../engine/types';
import type { Params } from '../params';
import { newWritersBySpecialtySql, newWritersSummarySql, newWritersTopSql } from '../sql';
import { engineScope, n, placeText, productName, ratio, scopeFilter, whoText } from './common';
import { captureSql, type SkillResult } from './types';

export interface NewWriter {
  hcpId: number;
  pid: string;
  specialty: string;
  city: string;
  state: string;
  b1: number;
  c1: number;
  s1: number;
  level: string;
}

export interface NewWritersData {
  brand: number;
  brandName: string;
  year: number;
  prior: number;
  place: string;
  /** "Endocrinology HCPs in Ohio" */
  who: string;
  count: number;
  claims: number;
  /** HCPs with brand claims in Y in the territory, and their claims */
  writers: number;
  brandClaims: number;
  writerShare: number;
  claimShare: number;
  high: number;
  bySpecialty: { group: string; hcps: number; claims: number; share: number }[];
  topSpecialty: { group: string; hcps: number; claims: number; share: number } | null;
  /** the 10 largest new writers by claims */
  top: NewWriter[];
  first: NewWriter | null;
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillResult<NewWritersData>> {
  const meta = engine.meta;
  const { brand, year } = engineScope(params);
  const filter = scopeFilter(params);
  const { value, sql } = await captureSql(
    engine,
    async () => {
      await engine.ensureFeatures(brand, year);
      const [s] = await engine.sql(newWritersSummarySql(brand, year, filter), 'new_writers summary');
      const bySpecialty = await engine.sql(newWritersBySpecialtySql(brand, year, filter), 'new_writers by specialty');
      const top = await engine.sql(newWritersTopSql(brand, year, filter), 'new_writers top');
      return { s: s ?? {}, bySpecialty, top };
    },
    [`feat_b${brand}_y${year}`],
  );
  const count = n(value.s.new_hcps);
  const claims = n(value.s.new_claims);
  const writers = n(value.s.writers);
  const brandClaims = n(value.s.brand_claims);
  const bySpecialty = value.bySpecialty.map((r) => ({ group: String(r.specialty_group), hcps: n(r.hcps), claims: n(r.claims), share: ratio(n(r.hcps), count) }));
  const top: NewWriter[] = value.top.map((r) => ({
    hcpId: n(r.hcp_id),
    pid: String(r.pid),
    specialty: String(r.specialty),
    city: String(r.city),
    state: String(r.state),
    b1: n(r.b1),
    c1: n(r.c1),
    s1: n(r.s1),
    level: String(r.new_writer_level ?? ''),
  }));
  const data: NewWritersData = {
    brand,
    brandName: productName(meta, brand),
    year,
    prior: year - 1,
    place: placeText(params, meta),
    who: whoText(params, meta),
    count,
    claims,
    writers,
    brandClaims,
    writerShare: ratio(count, writers),
    claimShare: ratio(claims, brandClaims),
    high: n(value.s.high),
    bySpecialty,
    topSpecialty: bySpecialty[0] ?? null,
    top,
    first: top[0] ?? null,
  };
  return {
    skill: 'new_writers',
    data,
    sql,
    notes: [
      `New means ${REPORTING_FLOOR} or more claims in ${year} and none visible in ${year - 1}. CMS hides counts under ${REPORTING_FLOOR}, so some of these HCPs were already writing ${data.brandName} below that floor.`,
    ],
  };
}
