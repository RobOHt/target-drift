/**
 * The Drift view's link parameters (web/src/lib/actions.ts): `base` (the year the list was built), `cut`
 * (the lowest decile on the list) and `list=upload` (a list matched in this tab, kept in sessionStorage).
 */
import { decileText } from '../../../../src/engine/narrate';
import type { DataMeta } from '../../../../src/engine/types';

/** Decile cuts the controls offer, widest list first. */
export const CUT_OPTIONS = [5, 6, 7, 8, 9, 10] as const;
export const DEFAULT_CUT = 6;

/** Does the brand have any reported writer (a cell of 11 or more claims) in the year? From meta.json. */
export function hasWriters(meta: DataMeta, brand: number, year: number): boolean {
  const p = meta.products.find((x) => x.id === brand);
  return (p?.byYear[String(year)]?.claims ?? 0) > 0;
}

/** Years a list can be built in for analysis year `year`: every data year before it. */
export function baseYears(meta: DataMeta, year: number): number[] {
  return meta.years.filter((y) => y < year).sort((a, b) => a - b);
}

/**
 * Default base year: two years back (a list built for last year's plan, checked a year later), or the
 * first earlier year with writers when that one has none, or the year before.
 */
export function defaultBase(meta: DataMeta, brand: number, year: number): number {
  const years = baseYears(meta, year);
  const preferred = year - 2;
  if (years.includes(preferred) && hasWriters(meta, brand, preferred)) return preferred;
  const withWriters = years.filter((y) => hasWriters(meta, brand, y) && y <= preferred);
  if (withWriters.length) return withWriters[withWriters.length - 1]!;
  const later = years.filter((y) => hasWriters(meta, brand, y));
  if (later.length) return later[0]!;
  return years[years.length - 1] ?? year - 1;
}

export function parseBase(raw: string | undefined, meta: DataMeta, year: number): number | null {
  if (!raw || !/^\d{4}$/.test(raw)) return null;
  const y = Number(raw);
  return baseYears(meta, year).includes(y) ? y : null;
}

export function parseCut(raw: string | undefined): number | null {
  if (!raw || !/^\d{1,2}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= 10 ? n : null;
}

/** "Deciles 6 to 10", "Decile 10": the engine's wording (narrate.ts), so labels match its headline. */
export function decileName(cut: number): string {
  const t = decileText(cut);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** "the top half of volume", "the top 30% of volume" */
export function volumeShare(cut: number): string {
  const p = (11 - cut) * 10;
  return p === 50 ? 'the top half of volume' : `the top ${p}% of volume`;
}

/** "Deciles 6 to 10: the writers behind the top half of volume" */
export function cutLabel(cut: number): string {
  return `${decileName(cut)}: the writers behind ${volumeShare(cut)}`;
}
