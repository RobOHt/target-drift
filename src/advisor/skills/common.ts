/** Helpers shared by the skills: params to engine scopes, names, safe ratios. */
import type { ScopeFilter } from '../../engine/sql';
import type { DataMeta, Scope } from '../../engine/types';
import { num, optStr, type Params } from '../params';

export const n = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));

/** a / b, or 0 when b is 0 (shares of an empty set are shown as 0, never NaN) */
export const ratio = (a: number, b: number): number => (b > 0 ? a / b : 0);

/** relative change from a to b, or 0 when a is 0 */
export const rel = (a: number, b: number): number => (a > 0 ? (b - a) / a : 0);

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
