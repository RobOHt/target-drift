/**
 * Mapping from SQL rows (snake case, as in the feature table of SPEC 4) to the typed objects of types.ts.
 * The adapters already turn bigints into numbers; these functions only rename and narrow.
 */
import type { Row } from './db';
import type { HcpFeatures, Segment, Tier } from './types';

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** A feature table row as HcpFeatures. */
export function toFeatures(r: Row): HcpFeatures {
  const level = r.new_writer_level;
  return {
    hcpId: num(r.hcp_id),
    pid: str(r.pid),
    specialty: str(r.specialty),
    specialtyGroup: str(r.specialty_group),
    city: str(r.city),
    state: str(r.state),
    region: str(r.region),
    b1: num(r.b1),
    b0: num(r.b0),
    c1: num(r.c1),
    c0: num(r.c0),
    s1: num(r.s1),
    s0: num(r.s0),
    ds: num(r.ds),
    topGainer: intOrNull(r.top_gainer),
    topGainerK0: num(r.top_gainer_k0),
    topGainerK1: num(r.top_gainer_k1),
    topLoser: intOrNull(r.top_loser),
    topLoserK0: num(r.top_loser_k0),
    topLoserK1: num(r.top_loser_k1),
    leadProduct: intOrNull(r.lead_product),
    leadShare: num(r.lead_share),
    segment: str(r.segment) as Segment,
    factors: {
      brandVolume: num(r.f_brand_volume),
      brandTrend: num(r.f_brand_trend),
      brandShare: num(r.f_brand_share),
      classVolume: num(r.f_class_volume),
      switchOpportunity: num(r.f_switch_opportunity),
      classGrowth: num(r.f_class_growth),
    },
    classVolumePct: num(r.class_volume_pct),
    newWriterLevel: level === 'High' || level === 'Moderate' || level === 'Low' ? level : null,
  };
}

/** Score, tier and priority columns added by the plan queries. */
export function toScored(r: Row): { score: number; tier: Tier; priority: number } {
  return { score: num(r.score), tier: str(r.tier || 'D') as Tier, priority: num(r.priority) };
}
