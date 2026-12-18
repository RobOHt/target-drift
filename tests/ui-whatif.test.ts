/** What if weight editing (web/src/views/whatif/weights.ts): the total stays 100, integers only, zeros stay zero. */
import { describe, expect, it } from 'vitest';
import { FACTOR_KEYS } from '../src/engine/model';
import { DEFAULT_WEIGHTS, type Weights } from '../src/engine/types';
import { changedFactors, groupTotal, PRESETS, rebalance, weightTotal } from '../web/src/views/whatif/weights';

function check(w: Weights) {
  expect(weightTotal(w)).toBe(100);
  for (const k of FACTOR_KEYS) {
    expect(Number.isInteger(w[k])).toBe(true);
    expect(w[k]).toBeGreaterThanOrEqual(0);
  }
}

describe('rebalance', () => {
  it('sets the moved weight and keeps the total at 100', () => {
    const w = rebalance(DEFAULT_WEIGHTS, 'classGrowth', 20);
    expect(w.classGrowth).toBe(20);
    check(w);
  });

  it('scales the others in proportion with the largest remainder', () => {
    // others 25,20,15,20,12 (sum 92) share 80: 21.74, 17.39, 13.04, 17.39, 10.43 -> floors 21,17,13,17,10 (78);
    // the 2 left go to the largest remainders, brand volume (.74) and competitor volume (.43)
    const w = rebalance(DEFAULT_WEIGHTS, 'classGrowth', 20);
    expect(w).toEqual({ brandVolume: 22, brandTrend: 17, brandShare: 13, classVolume: 17, switchOpportunity: 11, classGrowth: 20 });
  });

  it('is exact and reversible while one slider moves from the same base', () => {
    for (const k of FACTOR_KEYS) {
      for (let v = 0; v <= 100; v++) check(rebalance(DEFAULT_WEIGHTS, k, v));
      expect(rebalance(DEFAULT_WEIGHTS, k, DEFAULT_WEIGHTS[k])).toEqual(DEFAULT_WEIGHTS);
    }
  });

  it('keeps zero weights at zero and splits evenly when the others are all zero', () => {
    const base: Weights = { brandVolume: 100, brandTrend: 0, brandShare: 0, classVolume: 0, switchOpportunity: 0, classGrowth: 0 };
    expect(rebalance(base, 'brandVolume', 52)).toEqual({ brandVolume: 52, brandTrend: 10, brandShare: 10, classVolume: 10, switchOpportunity: 9, classGrowth: 9 });
    const some: Weights = { brandVolume: 50, brandTrend: 0, brandShare: 50, classVolume: 0, switchOpportunity: 0, classGrowth: 0 };
    expect(rebalance(some, 'brandVolume', 30)).toEqual({ brandVolume: 30, brandTrend: 0, brandShare: 70, classVolume: 0, switchOpportunity: 0, classGrowth: 0 });
  });

  it('clamps and rounds out of range input', () => {
    check(rebalance(DEFAULT_WEIGHTS, 'brandShare', 140));
    expect(rebalance(DEFAULT_WEIGHTS, 'brandShare', 140).brandShare).toBe(100);
    expect(rebalance(DEFAULT_WEIGHTS, 'brandShare', -3).brandShare).toBe(0);
    expect(rebalance(DEFAULT_WEIGHTS, 'brandShare', 12.6).brandShare).toBe(13);
    check(rebalance(DEFAULT_WEIGHTS, 'brandShare', Number.NaN));
  });
});

describe('presets and helpers', () => {
  it('every preset adds up to 100', () => {
    for (const p of PRESETS) check(p.weights);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
  });

  it('group totals and changed factors', () => {
    expect(groupTotal(DEFAULT_WEIGHTS, 'Current value')).toBe(60);
    expect(groupTotal(DEFAULT_WEIGHTS, 'Potential')).toBe(40);
    const to = rebalance(DEFAULT_WEIGHTS, 'switchOpportunity', 24);
    const changes = changedFactors(DEFAULT_WEIGHTS, to);
    expect(changes[0]).toEqual({ key: 'switchOpportunity', from: 12, to: 24, delta: 12 });
    expect(changes.reduce((s, c) => s + c.delta, 0)).toBe(0);
    expect(changedFactors(DEFAULT_WEIGHTS, DEFAULT_WEIGHTS)).toEqual([]);
  });
});
