/**
 * Skill parameters: one canonical form, so that every paraphrase of a question builds the identical SkillCall
 * and therefore the identical answer id.
 *
 * Canonical means: keys sorted, absent values dropped (never undefined, never empty strings), numbers as
 * numbers (product ids, years), states as two letter codes, regions and specialties as the names in meta.json,
 * pids in upper case, factors as FactorKey, weights as one string in factor order ("25,20,15,20,12,8").
 * Everything that changes the result is a parameter, including context defaults (brand, year, territory,
 * weights), so the call alone determines the answer for a given data version.
 */
import type { FactorKey, SkillCall, Weights } from '../engine/types';

export type ParamValue = string | number | boolean | null;
export type Params = SkillCall['params'];

/** Factor order of SPEC 3.2, used for the weights string and every factor table. */
export const FACTOR_ORDER: readonly FactorKey[] = ['brandVolume', 'brandTrend', 'brandShare', 'classVolume', 'switchOpportunity', 'classGrowth'];

export function weightsKey(w: Weights): string {
  return FACTOR_ORDER.map((k) => w[k]).join(',');
}

export function parseWeightsKey(s: string): Weights {
  const parts = s.split(',').map(Number);
  if (parts.length !== FACTOR_ORDER.length || parts.some((x) => !Number.isInteger(x) || x < 0)) {
    throw new Error(`bad weights "${s}"`);
  }
  const w = {} as Weights;
  FACTOR_ORDER.forEach((k, i) => {
    w[k] = parts[i]!;
  });
  return w;
}

/** Sorted keys, undefined and empty strings dropped. */
export function canonicalParams(p: Record<string, ParamValue | undefined>): Params {
  const out: Params = {};
  for (const k of Object.keys(p).sort()) {
    const v = p[k];
    if (v === undefined || v === '') continue;
    out[k] = v;
  }
  return out;
}

export function num(p: Params, key: string): number {
  const v = p[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`param ${key} must be a number, got ${String(v)}`);
  return v;
}

export function optNum(p: Params, key: string): number | undefined {
  const v = p[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function optStr(p: Params, key: string): string | undefined {
  const v = p[key];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

export function str(p: Params, key: string): string {
  const v = optStr(p, key);
  if (v === undefined) throw new Error(`param ${key} is required`);
  return v;
}

/** Territory params shared by the HCP level skills. */
export interface Territory {
  state?: string;
  region?: string;
  city?: string;
  specialty?: string;
}

export function territoryOf(p: Params): Territory {
  const t: Territory = {};
  const state = optStr(p, 'state');
  const region = optStr(p, 'region');
  const city = optStr(p, 'city');
  const specialty = optStr(p, 'specialty');
  if (state) t.state = state;
  if (region) t.region = region;
  if (city) t.city = city;
  if (specialty) t.specialty = specialty;
  return t;
}
