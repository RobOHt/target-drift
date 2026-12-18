/**
 * explain_score: one HCP's opportunity score taken apart (engine.findByPid, engine.hcpDetail) and where it
 * ranks in the call plan of the question's territory. Factor contributions are the engine's breakdown
 * (w_i * F_i / sum(w) / 10, SPEC 3.2), so they add up to the score before rounding.
 */
import { BOOST_REASON } from '../../engine/model';
import { factorPhrase } from '../../engine/narrate';
import type { AskContext, Engine, FactorKey, Segment, Tier } from '../../engine/types';
import { parseWeightsKey, str, type Params } from '../params';
import { planSizeSql } from '../sql';
import { engineScope, n, placeText, productName, scopeFilter } from './common';
import { captureSql, type SkillOutcome } from './types';

export interface FactorPart {
  key: FactorKey;
  /** "Trulicity volume", "GLP-1 growth" */
  phrase: string;
  /** weight as a share of the total (0..1) */
  weight: number;
  /** factor value 0..100; a percentile for every factor except the brand share */
  value: number;
  /** points of the 0..10 score */
  contribution: number;
  /** true when value is a percentile (all factors except brandShare, which is 100 * s1) */
  percentile: boolean;
}

export interface ExplainScoreData {
  pid: string;
  hcpId: number;
  brand: number;
  brandName: string;
  year: number;
  specialty: string;
  city: string;
  state: string;
  place: string;
  score: number;
  tier: Tier;
  segment: Segment;
  /** plan rank in the territory, 0 when the HCP is not in that plan */
  rank: number;
  planSize: number;
  priority: number;
  /** priority - score: the segment boost (SPEC 3.3) */
  boost: number;
  boostReason: string;
  /** factors by contribution, largest first */
  factors: FactorPart[];
  b1: number;
  b0: number;
  c1: number;
  s1: number;
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillOutcome<ExplainScoreData>> {
  const meta = engine.meta;
  const pid = str(params, 'pid');
  const scope = engineScope(params);
  const weights = parseWeightsKey(str(params, 'weights'));
  const brandName = productName(meta, scope.brand);

  const { value, sql } = await captureSql(
    engine,
    async () => {
      const hcpId = await engine.findByPid(pid);
      if (hcpId === null) return null;
      const detail = await engine.hcpDetail(scope, hcpId, weights);
      const [size] = await engine.sql(planSizeSql(scope.brand, scope.year, scopeFilter(params)), 'explain_score plan size');
      return { hcpId, detail, planSize: n(size?.n) };
    },
    [`feat_b${scope.brand}_y${scope.year}`],
  );

  if (!value) {
    return {
      skill: 'explain_score',
      sql,
      problem: { code: 'pid_not_found', message: `No HCP in the data has the pid ${pid}. Pids are the ids shown in the call plan, for example the one below.` },
    };
  }

  const { detail, hcpId, planSize } = value;
  const row = detail.row;
  const total = Object.values(weights).reduce((s, w) => s + w, 0);
  const factors: FactorPart[] = detail.breakdown.groups
    .flatMap((g) => g.factors)
    .map((f) => ({
      key: f.key,
      phrase: factorPhrase(f.key, brandName),
      weight: total > 0 ? f.weight / total : 0,
      value: f.value,
      contribution: f.contribution,
      percentile: f.key !== 'brandShare',
    }))
    .sort((a, b) => b.contribution - a.contribution || a.key.localeCompare(b.key));

  const data: ExplainScoreData = {
    pid: row.pid,
    hcpId,
    brand: scope.brand,
    brandName,
    year: scope.year,
    specialty: row.specialty,
    city: row.city,
    state: row.state,
    place: placeText(params, meta),
    score: row.score,
    tier: row.tier,
    segment: row.segment,
    rank: row.rank,
    planSize,
    priority: row.priority,
    boost: Math.round((row.priority - row.score) * 100) / 100,
    boostReason: BOOST_REASON[row.segment],
    factors,
    b1: row.b1,
    b0: row.b0,
    c1: row.c1,
    s1: row.s1,
  };
  return { skill: 'explain_score', data, sql, notes: [] };
}
