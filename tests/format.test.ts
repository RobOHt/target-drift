import { describe, expect, it } from 'vitest';
import {
  digitGroups,
  fmtChanged,
  fmtClaims,
  fmtInt,
  fmtOrdinal,
  fmtPts,
  fmtRelChange,
  fmtScore,
  fmtShare,
  fmtSignedPts,
  fmtSignedRelChange,
  fmtSignedScore,
  isFlat,
  relChange,
  roundHalfAway,
} from '../src/engine/format';

describe('roundHalfAway', () => {
  it('rounds halves away from zero and never returns -0', () => {
    expect(roundHalfAway(2.5)).toBe(3);
    expect(roundHalfAway(-2.5)).toBe(-3);
    expect(roundHalfAway(0.25, 1)).toBe(0.3);
    expect(Object.is(roundHalfAway(-0.4), 0)).toBe(true);
    expect(Object.is(roundHalfAway(-0.04, 1), 0)).toBe(true);
    expect(Object.is(roundHalfAway(-0), 0)).toBe(true);
  });
});

describe('fmtInt', () => {
  it('groups thousands', () => {
    expect(fmtInt(0)).toBe('0');
    expect(fmtInt(7)).toBe('7');
    expect(fmtInt(999)).toBe('999');
    expect(fmtInt(1000)).toBe('1,000');
    expect(fmtInt(4851616)).toBe('4,851,616');
    expect(fmtInt(-1234)).toBe('-1,234');
  });
  it('rounds, without -0', () => {
    expect(fmtInt(1234.5)).toBe('1,235');
    expect(fmtInt(-1234.5)).toBe('-1,235');
    expect(fmtInt(-0.4)).toBe('0');
    expect(fmtInt(-0)).toBe('0');
  });
  it('prints huge numbers in full', () => {
    expect(fmtInt(2 ** 53)).toBe('9,007,199,254,740,992');
    expect(fmtInt(1e21)).toBe('1,000,000,000,000,000,000,000');
    expect(fmtInt(-1e22)).toBe('-10,000,000,000,000,000,000,000');
  });
  it('prints n/a for non-finite input', () => {
    expect(fmtInt(Number.NaN)).toBe('n/a');
    expect(fmtInt(Number.POSITIVE_INFINITY)).toBe('n/a');
  });
  it('claims with a unit', () => {
    expect(fmtClaims(1)).toBe('1 claim');
    expect(fmtClaims(0)).toBe('0 claims');
    expect(fmtClaims(12345)).toBe('12,345 claims');
  });
});

describe('fmtShare', () => {
  it('whole percent at or above 1%', () => {
    expect(fmtShare(0.41)).toBe('41%');
    expect(fmtShare(0.414)).toBe('41%');
    expect(fmtShare(0.415)).toBe('42%');
    expect(fmtShare(1)).toBe('100%');
    expect(fmtShare(0.01)).toBe('1%');
    expect(fmtShare(0.0996)).toBe('10%');
  });
  it('one decimal under 1%', () => {
    expect(fmtShare(0.006)).toBe('0.6%');
    expect(fmtShare(0.0094)).toBe('0.9%');
    expect(fmtShare(0.001)).toBe('0.1%');
    // 0.996% rounds to 1.0, which is printed by the whole percent rule
    expect(fmtShare(0.00996)).toBe('1%');
  });
  it('zero and tiny shares', () => {
    expect(fmtShare(0)).toBe('0%');
    expect(fmtShare(-0)).toBe('0%');
    expect(fmtShare(0.0004)).toBe('<0.1%');
    expect(fmtShare(1e-12)).toBe('<0.1%');
  });
  it('negative and huge values keep their sign and separators', () => {
    expect(fmtShare(-0.25)).toBe('-25%');
    expect(fmtShare(-0.006)).toBe('-0.6%');
    expect(fmtShare(12.5)).toBe('1,250%');
  });
  it('n/a for non-finite', () => {
    expect(fmtShare(Number.NaN)).toBe('n/a');
    expect(fmtShare(Number.NEGATIVE_INFINITY)).toBe('n/a');
  });
});

describe('points', () => {
  it('unsigned size in points', () => {
    expect(fmtPts(0.062)).toBe('6 pts');
    expect(fmtPts(-0.062)).toBe('6 pts');
    expect(fmtPts(0.01)).toBe('1 pt');
    expect(fmtPts(0.0096)).toBe('1 pt');
    expect(fmtPts(0.004)).toBe('0.4 pts');
    expect(fmtPts(0)).toBe('0 pts');
    expect(fmtPts(0.0004)).toBe('0 pts');
    expect(fmtPts(12.34)).toBe('1,234 pts');
  });
  it('signed points never print -0', () => {
    expect(fmtSignedPts(0.062)).toBe('+6 pts');
    expect(fmtSignedPts(-0.062)).toBe('-6 pts');
    expect(fmtSignedPts(-0.004)).toBe('-0.4 pts');
    expect(fmtSignedPts(-0.0004)).toBe('0 pts');
    expect(fmtSignedPts(0)).toBe('0 pts');
    expect(fmtSignedPts(-0)).toBe('0 pts');
    expect(fmtSignedPts(Number.NaN)).toBe('n/a');
  });
});

describe('relative change', () => {
  it('one decimal under 10%, whole above', () => {
    expect(fmtRelChange(0.042)).toBe('4.2%');
    expect(fmtRelChange(-0.042)).toBe('4.2%');
    expect(fmtRelChange(0.38)).toBe('38%');
    expect(fmtRelChange(0.0996)).toBe('10%');
    expect(fmtRelChange(0.0994)).toBe('9.9%');
    expect(fmtRelChange(0.1)).toBe('10%');
    expect(fmtRelChange(0)).toBe('0%');
    expect(fmtRelChange(-0.0001)).toBe('0%');
    expect(fmtRelChange(24.6)).toBe('2,460%');
  });
  it('signed', () => {
    expect(fmtSignedRelChange(0.12)).toBe('+12%');
    expect(fmtSignedRelChange(-0.042)).toBe('-4.2%');
    expect(fmtSignedRelChange(-0.0001)).toBe('0%');
    expect(fmtSignedRelChange(0)).toBe('0%');
  });
  it('relChange has no value without a base', () => {
    expect(relChange(100, 112)).toBeCloseTo(0.12, 12);
    expect(relChange(0, 5)).toBeNull();
    expect(relChange(Number.NaN, 5)).toBeNull();
  });
});

describe('changed phrase', () => {
  it('reads grew, fell or held flat', () => {
    expect(fmtChanged(100, 112)).toBe('grew 12%');
    expect(fmtChanged(1000, 958)).toBe('fell 4.2%');
    expect(fmtChanged(100, 101)).toBe('held flat');
    expect(fmtChanged(100, 99)).toBe('held flat');
    expect(fmtChanged(1000, 1011)).toBe('grew 1.1%');
    expect(fmtChanged(100, 100)).toBe('held flat');
    expect(fmtChanged(20, 520)).toBe('grew 2,500%');
  });
  it('handles a zero base without dividing by zero', () => {
    expect(fmtChanged(0, 0)).toBe('held flat');
    expect(fmtChanged(0, 40)).toBe('grew from none');
    expect(fmtChanged(Number.NaN, 40)).toBe('n/a');
  });
  it('isFlat is within 1% either way', () => {
    expect(isFlat(0.01)).toBe(true);
    expect(isFlat(-0.01)).toBe(true);
    expect(isFlat(0.0101)).toBe(false);
  });
});

describe('scores and ordinals', () => {
  it('scores have one decimal', () => {
    expect(fmtScore(6.94)).toBe('6.9');
    expect(fmtScore(7)).toBe('7.0');
    expect(fmtScore(0)).toBe('0.0');
    expect(fmtScore(-0.04)).toBe('0.0');
    expect(fmtScore(9.95)).toBe('10.0');
    expect(fmtSignedScore(1.8)).toBe('+1.8');
    expect(fmtSignedScore(-0.44)).toBe('-0.4');
    expect(fmtSignedScore(-0.04)).toBe('0.0');
  });
  it('ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112, 1001].map(fmtOrdinal)).toEqual([
      '1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '112th', '1,001st',
    ]);
    expect(fmtOrdinal(0)).toBe('0th');
  });
});

describe('digitGroups', () => {
  it('finds numbers and skips the class name', () => {
    expect(digitGroups("Trulicity fell from 1,204 to 310 claims, 41% of this HCP's GLP-1 claims (0.6%) in 2024."))
      .toEqual(['1,204', '310', '41', '0.6', '2024']);
    expect(digitGroups('No numbers here.')).toEqual([]);
  });
});
