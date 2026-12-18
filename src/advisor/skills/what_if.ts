/**
 * what_if: double (or halve) one factor's weight, scale the other weights in proportion so the integers still
 * add up to the same total (100 in the UI), and run engine.scenario from the current weights to the new ones.
 * The answer offers "Send for approval"; nothing changes until a person approves it.
 */
import { factorPhrase } from '../../engine/narrate';
import type { AskContext, Engine, FactorKey, Tier, Weights } from '../../engine/types';
import { FACTOR_ORDER, parseWeightsKey, str, type Params } from '../params';
import { tierMoversSql, tierOfRank } from '../sql';
import { engineScope, n, placeText, productName, ratio, scopeFilter } from './common';
import { captureSql, type SkillOutcome } from './types';

/** Weight given to a factor that had none when the question asks for more of it. */
export const FROM_ZERO_WEIGHT = 10;

/**
 * The new weights: the named factor doubled (or halved, rounding half up), the others scaled to fill the rest
 * of the same total, rounded with largest remainders (ties go to the factor earlier in SPEC 3.2 order).
 * A factor at 0 that should count more gets FROM_ZERO_WEIGHT. Returns null when there is nothing to change.
 */
export function reweight(from: Weights, factor: FactorKey, direction: 'up' | 'down'): Weights | null {
  const total = FACTOR_ORDER.reduce((s, k) => s + from[k], 0);
  const cur = from[factor];
  let target = direction === 'up' ? (cur === 0 ? FROM_ZERO_WEIGHT : cur * 2) : Math.round(cur / 2);
  target = Math.min(target, total);
  if (target === cur) return null;
  const others = FACTOR_ORDER.filter((k) => k !== factor);
  const rest = total - target;
  const otherSum = others.reduce((s, k) => s + from[k], 0);
  const quotas = others.map((k) => {
    const q = otherSum > 0 ? (from[k] * rest) / otherSum : rest / others.length;
    return { k, floor: Math.floor(q), frac: q - Math.floor(q) };
  });
  const left = rest - quotas.reduce((s, x) => s + x.floor, 0);
  const bonus = new Set(
    [...quotas]
      .sort((a, b) => b.frac - a.frac || FACTOR_ORDER.indexOf(a.k) - FACTOR_ORDER.indexOf(b.k))
      .slice(0, left)
      .map((x) => x.k),
  );
  const to = { ...from, [factor]: target } as Weights;
  for (const x of quotas) to[x.k] = x.floor + (bonus.has(x.k) ? 1 : 0);
  return to;
}

export interface Mover {
  pid: string;
  specialty: string;
  city: string;
  state: string;
  scoreFrom: number;
  scoreTo: number;
  change: number;
  tierFrom: Tier;
  tierTo: Tier;
}

export interface WhatIfData {
  brand: number;
  brandName: string;
  year: number;
  place: string;
  factor: FactorKey;
  factorPhrase: string;
  direction: 'up' | 'down';
  /** weights as shares of the total (0..1) */
  fromWeight: number;
  toWeight: number;
  from: Weights;
  to: Weights;
  changes: { key: FactorKey; phrase: string; from: number; to: number }[];
  total: number;
  up: number;
  down: number;
  same: number;
  sameShare: number;
  tierABefore: number;
  tierAAfter: number;
  /** matrix[from][to], tiers A, B, C, D */
  matrix: number[][];
  /** the biggest score gain and loss among HCPs that change tier */
  riser: Mover | null;
  faller: Mover | null;
}

function mover(r: Record<string, unknown> | undefined): Mover | null {
  if (!r) return null;
  const scoreFrom = n(r.score_from);
  const scoreTo = n(r.score_to);
  return {
    pid: String(r.pid),
    specialty: String(r.specialty),
    city: String(r.city),
    state: String(r.state),
    scoreFrom,
    scoreTo,
    change: Math.round((scoreTo - scoreFrom) * 10) / 10,
    tierFrom: tierOfRank(n(r.rank_from)),
    tierTo: tierOfRank(n(r.rank_to)),
  };
}

export async function run(engine: Engine, params: Params, _ctx: AskContext): Promise<SkillOutcome<WhatIfData>> {
  const meta = engine.meta;
  const scope = engineScope(params);
  const factor = str(params, 'factor') as FactorKey;
  const direction = str(params, 'direction') === 'down' ? 'down' : 'up';
  const from = parseWeightsKey(str(params, 'weights'));
  const brandName = productName(meta, scope.brand);
  const phrase = factorPhrase(factor, brandName);
  const to = reweight(from, factor, direction);
  if (!to) {
    return {
      skill: 'what_if',
      sql: [],
      problem: {
        code: 'no_change',
        message: direction === 'down' ? `${phrase} already has no weight, so it cannot count for less. Try asking for more weight on another factor.` : `${phrase} already carries all the weight.`,
      },
    };
  }

  const { value, sql } = await captureSql(
    engine,
    async () => {
      const sc = await engine.scenario({ scope, from, to });
      const movers = await engine.sql(tierMoversSql(scope.brand, scope.year, scopeFilter(params), from, to), 'what_if tier movers');
      return { sc, movers };
    },
    [`feat_b${scope.brand}_y${scope.year}`],
  );
  const sc = value.sc;
  const total = FACTOR_ORDER.reduce((s, k) => s + from[k], 0);
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const data: WhatIfData = {
    brand: scope.brand,
    brandName,
    year: scope.year,
    place: placeText(params, meta),
    factor,
    factorPhrase: phrase,
    direction,
    fromWeight: ratio(from[factor], total),
    toWeight: ratio(to[factor], total),
    from,
    to,
    changes: FACTOR_ORDER.filter((k) => from[k] !== to[k]).map((k) => ({ key: k, phrase: factorPhrase(k, brandName), from: ratio(from[k], total), to: ratio(to[k], total) })),
    total: sc.total,
    up: sc.up,
    down: sc.down,
    same: sc.same,
    sameShare: ratio(sc.same, sc.total),
    tierABefore: sum(sc.matrix[0] ?? []),
    tierAAfter: sum(sc.matrix.map((row) => row[0] ?? 0)),
    matrix: sc.matrix,
    riser: mover(value.movers.find((r) => r.direction === 'up')),
    faller: mover(value.movers.find((r) => r.direction === 'down')),
  };
  return { skill: 'what_if', data, sql, notes: [] };
}
