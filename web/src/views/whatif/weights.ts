/**
 * Weight editing for What if (SPEC 3.2, 3.7): six integer weights that always add up to 100.
 * Moving one weight rescales the other five in proportion, with the largest remainder method, so the
 * total stays exactly 100 and zero weights stay zero. Also the presets and the plain meaning of each factor.
 */
import { FACTOR_KEYS } from '../../../../src/engine/model';
import { DEFAULT_WEIGHTS, FACTOR_GROUPS, type FactorKey, type Weights } from '../../../../src/engine/types';

export const WEIGHT_TOTAL = 100;

export type FactorGroupName = (typeof FACTOR_GROUPS)[number]['group'];

/**
 * Set `key` to `value` (clamped to 0..100, rounded) and share the rest among the other factors in proportion
 * to their weights in `base`. Remainders go to the largest fractional parts, ties to the earlier factor
 * (SPEC order). When the others are all zero, the rest is split evenly. Integer arithmetic only.
 */
export function rebalance(base: Weights, key: FactorKey, value: number): Weights {
  const v = Math.max(0, Math.min(WEIGHT_TOTAL, Math.round(Number.isFinite(value) ? value : 0)));
  const others = FACTOR_KEYS.filter((k) => k !== key);
  const rest = WEIGHT_TOTAL - v;
  const otherSum = others.reduce((s, k) => s + Math.max(0, base[k]), 0);
  const parts = others.map((k, order) => {
    const num = otherSum > 0 ? Math.max(0, base[k]) * rest : rest;
    const den = otherSum > 0 ? otherSum : others.length;
    return { k, order, floor: Math.floor(num / den), rem: num % den };
  });
  let left = rest - parts.reduce((s, p) => s + p.floor, 0);
  const out = { ...base, [key]: v } as Weights;
  for (const p of parts) out[p.k] = p.floor;
  for (const p of [...parts].sort((a, b) => b.rem - a.rem || a.order - b.order)) {
    if (left <= 0) break;
    out[p.k] += 1;
    left -= 1;
  }
  return out;
}

export function weightTotal(w: Weights): number {
  return FACTOR_KEYS.reduce((s, k) => s + w[k], 0);
}

export function groupTotal(w: Weights, group: FactorGroupName): number {
  const g = FACTOR_GROUPS.find((x) => x.group === group);
  return g ? g.factors.reduce((s, k) => s + w[k], 0) : 0;
}

/** Factors whose weight differs, largest change first (ties in SPEC order). */
export function changedFactors(from: Weights, to: Weights): { key: FactorKey; from: number; to: number; delta: number }[] {
  return FACTOR_KEYS.filter((k) => from[k] !== to[k])
    .map((key) => ({ key, from: from[key], to: to[key], delta: to[key] - from[key] }))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || FACTOR_KEYS.indexOf(a.key) - FACTOR_KEYS.indexOf(b.key));
}

export interface Preset {
  id: 'default' | 'defend' | 'switchers' | 'class-growth';
  label: string;
  /** one line; {B} is the brand name */
  rationale: string;
  weights: Weights;
}

export const PRESETS: readonly Preset[] = [
  {
    id: 'default',
    label: 'Default',
    rationale: 'The method as published: brand value today, GLP-1 potential next.',
    weights: DEFAULT_WEIGHTS,
  },
  {
    id: 'defend',
    label: 'Defend the base',
    rationale: 'Large and loyal {B} writers first.',
    weights: { brandVolume: 40, brandTrend: 10, brandShare: 25, classVolume: 15, switchOpportunity: 5, classGrowth: 5 },
  },
  {
    id: 'switchers',
    label: 'Win switchers',
    rationale: 'HCPs who write the most competitor GLP-1 claims.',
    weights: { brandVolume: 10, brandTrend: 15, brandShare: 5, classVolume: 20, switchOpportunity: 40, classGrowth: 10 },
  },
  {
    id: 'class-growth',
    label: 'Grow with the class',
    rationale: 'HCPs whose GLP-1 writing grows fastest.',
    weights: { brandVolume: 10, brandTrend: 10, brandShare: 5, classVolume: 25, switchOpportunity: 15, classGrowth: 35 },
  },
];

/** What each factor rewards, in plain words; {B} is the brand name. The computation is on Data & method. */
export const PLAIN_MEANING: Record<FactorKey, string> = {
  brandVolume: 'How much {B} the HCP writes, against other {B} writers.',
  brandTrend: "Whether {B} gained share of the HCP's GLP-1 claims since last year.",
  brandShare: "How much of the HCP's GLP-1 writing is already {B}.",
  classVolume: 'How many GLP-1 claims the HCP writes in total.',
  switchOpportunity: 'GLP-1 claims the HCP writes for other brands: share {B} could win.',
  classGrowth: "How fast the HCP's GLP-1 writing grew since last year.",
};

export function fillBrand(text: string, brand: string): string {
  return text.replaceAll('{B}', brand);
}
