/** Helpers shared by the skills: params to engine scopes, names, safe ratios, figures that add up. */
import { roundHalfAway } from '../../engine/format';
import type { ScopeFilter } from '../../engine/sql';
import type { DataMeta, Scope } from '../../engine/types';
import { num, optStr, type Params } from '../params';

export const n = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));

/** a / b, or 0 when b is 0 (shares of an empty set are shown as 0, never NaN) */
export const ratio = (a: number, b: number): number => (b > 0 ? a / b : 0);

/** relative change from a to b, or 0 when a is 0 */
export const rel = (a: number, b: number): number => (a > 0 ? (b - a) / a : 0);

/**
 * Whole numbers proportional to `values` that add up to exactly `total` (largest remainder; ties go to the
 * earlier value). Used so the parts an answer shows (claims in bars, percents in a sentence) add up to the
 * whole it states.
 */
export function largestRemainder(values: readonly number[], total: number): number[] {
  const sum = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (sum <= 0 || total <= 0) return values.map(() => 0);
  const quotas = values.map((v) => (Math.max(0, v) * total) / sum);
  const out = quotas.map((q) => Math.floor(q));
  const left = Math.round(total - out.reduce((s, v) => s + v, 0));
  const order = quotas.map((q, i) => ({ i, frac: q - Math.floor(q) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; k < left && k < order.length; k++) out[order[k]!.i]! += 1;
  return out;
}

/**
 * A share before and after, and the change between them, rounded the way a sentence prints them (shares as
 * fractions, `decimals` places in percent) so that the printed change is exactly the difference of the printed
 * shares: "from 57% to 37%, down 20 pts". Whole percents when they subtract to the rounded change; otherwise
 * one decimal, with the change taken from the printed shares ("from 28.4% to 14.8%, down 13.6 pts").
 */
export interface ShareMove {
  s0: number;
  s1: number;
  ds: number;
  /** percent decimals the sentence prints; null for a share under 0.1%, printed "<0.1%" with the exact change */
  decimals: 0 | 1 | null;
}

export function shareMove(s0: number, s1: number): ShareMove {
  const at = (x: number, d: number) => roundHalfAway(x * 100, d) / 100;
  const w0 = at(s0, 0);
  const w1 = at(s1, 0);
  const wd = at(s1 - s0, 0);
  // whole percents only when both print as whole percents (1% or more) and subtract to the rounded change
  if (w0 >= 0.01 && w1 >= 0.01 && Math.abs(w1 - w0 - wd) < 1e-9) return { s0: w0, s1: w1, ds: wd, decimals: 0 };
  const t0 = at(s0, 1);
  const t1 = at(s1, 1);
  // a real share never prints as 0.0% (format.ts): too small to subtract, so the usual formatting
  if ((t0 === 0 && s0 !== 0) || (t1 === 0 && s1 !== 0)) return { s0, s1, ds: s1 - s0, decimals: null };
  return { s0: t0, s1: t1, ds: roundHalfAway((t1 - t0) * 1000) / 1000, decimals: 1 };
}

/** Territory params as the engine's SQL scope filter. */
export function scopeFilter(p: Params): ScopeFilter {
  const f: ScopeFilter = {};
  const state = optStr(p, 'state');
  const region = optStr(p, 'region');
  const city = optStr(p, 'city');
  const specialty = optStr(p, 'specialty');
  if (state) f.state = state;
  if (region) f.region = region;
  if (city) f.city = city;
  if (specialty) f.specialtyGroup = specialty;
  return f;
}

/** Brand, year and territory params as an engine Scope. */
export function engineScope(p: Params): Scope {
  return { brand: num(p, 'brand'), year: num(p, 'year'), ...scopeFilter(p) };
}

export function productName(meta: DataMeta, id: number): string {
  return meta.products.find((p) => p.id === id)?.name ?? `product ${id}`;
}

export function stateName(meta: DataMeta, code: string): string {
  return meta.states.find((s) => s.code === code)?.name ?? code;
}

/** " in Ohio", " in the Midwest", " in Columbus, OH", or "" nationally. */
export function placeSuffix(p: Params, meta: DataMeta): string {
  const state = optStr(p, 'state');
  const city = optStr(p, 'city');
  const region = optStr(p, 'region');
  if (city && state) return ` in ${city}, ${state}`;
  if (state) return ` in ${stateName(meta, state)}`;
  if (region) return ` in the ${region}`;
  return '';
}

/** "nationally", "in Ohio", "in the Midwest" */
export function placeText(p: Params, meta: DataMeta): string {
  return placeSuffix(p, meta).trim() || 'nationally';
}

/** "Endocrinology HCPs in Ohio", "HCPs nationally": who a count is about. */
export function whoText(p: Params, meta: DataMeta): string {
  return `${hcpNoun(p)} ${placeText(p, meta)}`;
}

/** "HCPs", or "Endocrinology HCPs" when the call filters a specialty. */
export function hcpNoun(p: Params): string {
  const specialty = optStr(p, 'specialty');
  return `${specialty ? `${specialty} ` : ''}HCPs`;
}

/** The 50 states and DC: the rows a state ranking compares (territories swing on tiny volumes). */
export function rankedStates(meta: DataMeta, region?: string): string[] {
  return meta.states
    .filter((s) => s.region !== 'Other' && (!region || s.region === region))
    .map((s) => s.code)
    .sort();
}
