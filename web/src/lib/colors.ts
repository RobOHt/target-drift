/**
 * Chart colors that follow the entity, never its rank (dataviz rules).
 *
 * Products: eight products own a fixed hue from the reference palette; the rest share the "Other" gray.
 * The five biggest products by 2019 to 2024 claims (Ozempic, Trulicity, Mounjaro, Victoza, Rybelsus)
 * use the hue set {aqua, blue, red, yellow, green}, which passes the palette validator on all pairs
 * (CVD and normal vision), so any mix of them stays distinguishable. In the canonical order below,
 * all eight pass the adjacent-pair checks (worst adjacent CVD dE 15.4, normal vision 21.8).
 * Four of the hues sit under 3:1 on white, so every chart that uses them ships direct labels or a table view.
 */
import { SEGMENT_KIND } from '../../../src/engine/model';
import type { ReasonKind, Tier } from '../../../src/engine/types';

export const CAT = {
  blue: '#257de0',
  orange: '#f47230',
  aqua: '#00b894',
  yellow: '#f2a600',
  magenta: '#ee7fac',
  green: '#008a17',
  violet: '#6a4ce2',
  red: '#ec4647',
} as const;

export const OTHER_COLOR = '#a1a7b1';
export const EMPHASIS_COLOR = '#3f4652';

/** product_id -> hue. Products not listed fold into "Other". */
export const PRODUCT_COLOR: Readonly<Record<number, string>> = {
  0: CAT.aqua, // Ozempic
  2: CAT.blue, // Trulicity
  1: CAT.red, // Mounjaro
  4: CAT.yellow, // Victoza
  3: CAT.green, // Rybelsus
  6: CAT.magenta, // Bydureon
  8: CAT.violet, // Soliqua
  9: CAT.orange, // Xultophy
};

/** Canonical series order for stacks and legends; it is the validated adjacency order. */
export const PRODUCT_ORDER: readonly number[] = [0, 2, 1, 4, 3, 6, 8, 9];

export function hasOwnColor(productId: number): boolean {
  return PRODUCT_COLOR[productId] !== undefined;
}

/**
 * The color of a product in a chart. The selected brand always gets a distinct mark: its own hue,
 * or the charcoal emphasis ink when it has none. Other products without a hue are "Other" gray.
 */
export function productColor(productId: number, brand?: number): string {
  const own = PRODUCT_COLOR[productId];
  if (own) return own;
  return productId === brand ? EMPHASIS_COLOR : OTHER_COLOR;
}

/** Sort product ids into the canonical order (products without a hue last, by id). */
export function sortProducts(ids: readonly number[]): number[] {
  const rank = (id: number) => {
    const i = PRODUCT_ORDER.indexOf(id);
    return i === -1 ? 100 + id : i;
  };
  return [...ids].sort((a, b) => rank(a) - rank(b));
}

// ---------- Segments, kinds and tiers ----------

export const KIND_VAR: Record<ReasonKind, string> = {
  risk: 'risk',
  new: 'new',
  growth: 'growth',
  opportunity: 'opportunity',
  watch: 'watch',
  none: 'none',
};

/** Segment kinds come from the engine model. */
export { SEGMENT_KIND };

/** Solid kind colors for chart marks (match the --kind-* tokens). */
export const KIND_COLOR: Record<ReasonKind, string> = {
  risk: '#dc3c3d',
  new: '#257de0',
  growth: '#0aac23',
  opportunity: '#6a4ce2',
  watch: '#6b7c93',
  none: '#a1a7b1',
};

export const TIERS: readonly Tier[] = ['A', 'B', 'C', 'D'];

/** Ordinal ramp, validated with --ordinal (A darkest). Text on A and B is white, on C and D ink. */
export const TIER_COLOR: Record<Tier, { fill: string; text: string }> = {
  A: { fill: '#0f4a96', text: '#ffffff' },
  B: { fill: '#2370cd', text: '#ffffff' },
  C: { fill: '#84b9f3', text: '#1a1d21' },
  D: { fill: '#dfe4ea', text: '#1a1d21' },
};

/** Diverging steps for up (blue) and down (red) moves, gray midpoint. Index 0 is the lightest. */
export const DIVERGING = {
  up: ['#cce3fd', '#84b9f3', '#2370cd'],
  down: ['#fbd9d6', '#f29b93', '#c9302c'],
  mid: '#efefef',
} as const;

/** Text color for a label set inside a fill: white on dark fills, near-black on light ones. */
export function inkOn(fill: string): string {
  const h = fill.replace('#', '');
  if (h.length !== 6) return '#1a1d21';
  const lin = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
  // Contrast with white vs near-black; pick the larger.
  const withWhite = 1.05 / (lum + 0.05);
  const withInk = (lum + 0.05) / 0.0545;
  return withWhite >= withInk ? '#ffffff' : '#0b0b0b';
}
