/**
 * Territories for the picker: National, Census regions, states and cities.
 * Cities come from the hcp table at boot (state, city, HCP count); everything else from meta.json.
 */
import type { Db } from '../../../src/engine/db';
import type { DataMeta, Scope } from '../../../src/engine/types';
import { int } from './format';

export interface Place {
  state: string;
  city: string;
  hcps: number;
}

export type TerritoryLevel = 'national' | 'region' | 'state' | 'city';

export interface Territory {
  level: TerritoryLevel;
  region?: string;
  state?: string;
  city?: string;
}

export interface TerritoryOption {
  id: string;
  level: TerritoryLevel;
  label: string;
  /** secondary line, e.g. "South · 7,512 HCPs" */
  detail: string;
  hcps: number;
  territory: Territory;
  /** lowercase text to match against */
  haystack: string;
}

export interface TerritoryIndex {
  national: TerritoryOption;
  regions: TerritoryOption[];
  states: TerritoryOption[];
  cities: TerritoryOption[];
  /** false until the city list has loaded (it loads after the app is ready) */
  citiesReady: boolean;
  byId: Map<string, TerritoryOption>;
  stateName: Map<string, string>;
}

const placesCache = new WeakMap<Db, Promise<{ places: Place[]; ms: number }>>();

/** Cities with their HCP counts, for the picker. One query per Db, run off the critical path. */
export function loadPlaces(db: Db): Promise<{ places: Place[]; ms: number }> {
  let p = placesCache.get(db);
  if (!p) {
    const t0 = performance.now();
    p = db
      .query<Place & Record<string, unknown>>(
        'SELECT state, city, count(*)::INTEGER AS hcps FROM hcp GROUP BY state, city',
        'territory index',
      )
      .then((rows) => ({ places: rows, ms: performance.now() - t0 }));
    placesCache.set(db, p);
  }
  return p;
}

export const NATIONAL: Territory = { level: 'national' };

const REGION_ORDER = ['Northeast', 'Midwest', 'South', 'West', 'Other'];

export function regionLabel(region: string): string {
  return region === 'Other' ? 'Territories and other' : region;
}

export function territoryId(t: Territory): string {
  switch (t.level) {
    case 'region':
      return `region:${t.region ?? ''}`;
    case 'state':
      return `state:${t.state ?? ''}`;
    case 'city':
      return `city:${t.state ?? ''}:${t.city ?? ''}`;
    default:
      return 'national';
  }
}

function hcpsLabel(n: number): string {
  return `${int(n)} ${n === 1 ? 'HCP' : 'HCPs'}`;
}

export function buildTerritoryIndex(meta: DataMeta, places: Place[] | null): TerritoryIndex {
  const stateName = new Map(meta.states.map((s) => [s.code, s.name]));
  const total = meta.states.reduce((a, s) => a + s.hcps, 0);
  const national: TerritoryOption = {
    id: 'national',
    level: 'national',
    label: 'National',
    detail: `All states · ${hcpsLabel(total || meta.hcps)}`,
    hcps: total || meta.hcps,
    territory: NATIONAL,
    haystack: 'national united states us usa all',
  };

  const regionTotals = new Map<string, { hcps: number; states: number }>();
  for (const s of meta.states) {
    const r = regionTotals.get(s.region) ?? { hcps: 0, states: 0 };
    r.hcps += s.hcps;
    r.states += 1;
    regionTotals.set(s.region, r);
  }
  const regions: TerritoryOption[] = [...regionTotals.entries()]
    .sort((a, b) => {
      const ia = REGION_ORDER.indexOf(a[0]);
      const ib = REGION_ORDER.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a[0].localeCompare(b[0]);
    })
    .map(([region, r]) => {
      const t: Territory = { level: 'region', region };
      return {
        id: territoryId(t),
        level: 'region' as const,
        label: regionLabel(region),
        detail: `Region · ${r.states} ${r.states === 1 ? 'state' : 'states'} · ${hcpsLabel(r.hcps)}`,
        hcps: r.hcps,
        territory: t,
        haystack: `${region} ${regionLabel(region)} region`.toLowerCase(),
      };
    });

  const states: TerritoryOption[] = [...meta.states]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => {
      const t: Territory = { level: 'state', state: s.code };
      return {
        id: territoryId(t),
        level: 'state' as const,
        label: s.name,
        detail: `${s.code} · ${regionLabel(s.region)} · ${hcpsLabel(s.hcps)}`,
        hcps: s.hcps,
        territory: t,
        haystack: `${s.name} ${s.code}`.toLowerCase(),
      };
    });

  const cities: TerritoryOption[] = (places ?? [])
    .filter((p) => p.city && p.state)
    .map((p) => {
      const t: Territory = { level: 'city', state: p.state, city: p.city };
      return {
        id: territoryId(t),
        level: 'city' as const,
        label: `${p.city}, ${p.state}`,
        detail: `${stateName.get(p.state) ?? p.state} · ${hcpsLabel(p.hcps)}`,
        hcps: p.hcps,
        territory: t,
        haystack: `${p.city} ${p.state} ${stateName.get(p.state) ?? ''}`.toLowerCase(),
      };
    })
    .sort((a, b) => b.hcps - a.hcps || a.label.localeCompare(b.label));

  const byId = new Map<string, TerritoryOption>();
  for (const o of [national, ...regions, ...states, ...cities]) byId.set(o.id, o);
  return { national, regions, states, cities, citiesReady: places !== null, byId, stateName };
}

export interface TerritoryGroup {
  id: 'national' | 'regions' | 'states' | 'cities';
  label: string;
  hideLabel?: boolean;
  options: TerritoryOption[];
  /** matches beyond the ones shown */
  more: number;
  note?: string;
}

function score(o: TerritoryOption, q: string): number {
  // Lower is better: exact code or name, then prefix of a word, then substring.
  const label = o.label.toLowerCase();
  if (label === q) return 0;
  if (o.level === 'state' && o.territory.state?.toLowerCase() === q) return 0;
  if (label.startsWith(q)) return 1;
  if (o.haystack.split(/[\s,]+/).some((w) => w.startsWith(q))) return 2;
  if (o.haystack.includes(q)) return 3;
  return -1;
}

/**
 * Grouped matches for the combobox. With no query: National, all regions, all states, the largest cities,
 * plus the current city when it is not among them (so the list always shows the current value).
 */
export function searchTerritories(index: TerritoryIndex, query: string, cityLimit = 8, currentId?: string): TerritoryGroup[] {
  const q = query.trim().toLowerCase();
  const pick = (opts: TerritoryOption[], limit: number) => {
    if (!q) return { options: opts.slice(0, limit), more: Math.max(0, opts.length - limit) };
    const scored = opts
      .map((o) => ({ o, s: score(o, q) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => a.s - b.s || b.o.hcps - a.o.hcps);
    return { options: scored.slice(0, limit).map((x) => x.o), more: Math.max(0, scored.length - limit) };
  };
  const groups: TerritoryGroup[] = [];
  const nat = pick([index.national], 1);
  if (nat.options.length) groups.push({ id: 'national', label: 'National', hideLabel: true, ...nat });
  const reg = pick(index.regions, index.regions.length);
  if (reg.options.length) groups.push({ id: 'regions', label: 'Regions', ...reg });
  const st = pick(index.states, q ? 12 : index.states.length);
  if (st.options.length) groups.push({ id: 'states', label: 'States', ...st });
  const ci = pick(index.cities, q ? Math.max(cityLimit, 20) : cityLimit);
  const current = !q && currentId?.startsWith('city:') ? index.byId.get(currentId) : undefined;
  if (current && !ci.options.some((o) => o.id === current.id)) {
    ci.options = [current, ...ci.options];
    ci.more = Math.max(0, ci.more - 1);
  }
  if (ci.options.length) groups.push({ id: 'cities', label: q ? 'Cities' : 'Largest cities', ...ci });
  else if (!index.citiesReady) groups.push({ id: 'cities', label: 'Cities', options: [], more: 0, note: 'Cities are still loading.' });
  return groups;
}

export function territoryFromScope(scope: Pick<Scope, 'region' | 'state' | 'city'>): Territory {
  if (scope.state && scope.city) return { level: 'city', state: scope.state, city: scope.city };
  if (scope.state) return { level: 'state', state: scope.state };
  if (scope.region) return { level: 'region', region: scope.region };
  return NATIONAL;
}

export function scopeFromTerritory(t: Territory): Pick<Scope, 'region' | 'state' | 'city'> {
  switch (t.level) {
    case 'region':
      return { region: t.region };
    case 'state':
      return { state: t.state };
    case 'city':
      return { state: t.state, city: t.city };
    default:
      return {};
  }
}

/** "National", "South", "Ohio", "Columbus, OH" */
export function territoryLabel(t: Territory, stateName?: Map<string, string>): string {
  switch (t.level) {
    case 'region':
      return regionLabel(t.region ?? '');
    case 'state':
      return stateName?.get(t.state ?? '') ?? t.state ?? '';
    case 'city':
      return `${t.city ?? ''}, ${t.state ?? ''}`;
    default:
      return 'National';
  }
}

/**
 * Is this territory known to the index? Used to validate links. Before the city list has loaded, a city in a
 * known state is accepted for now and checked again when the list arrives.
 */
export function isKnownTerritory(index: TerritoryIndex, t: Territory): boolean {
  if (t.level === 'city' && !index.citiesReady) return index.byId.has(territoryId({ level: 'state', state: t.state }));
  return index.byId.has(territoryId(t));
}
