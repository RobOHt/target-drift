/**
 * App state: the view, the scope (brand, year, territory) and view specific parameters.
 * A context + reducer, mirrored in the URL hash both ways, so every view is a link and back/forward work.
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import type { DataMeta, Scope } from '../../../src/engine/types';
import { YEARS_FIRST_ANALYSIS } from '../lib/definitions';
import {
  isKnownTerritory,
  scopeFromTerritory,
  type Territory,
  type TerritoryIndex,
  territoryFromScope,
} from '../lib/territory';
import { buildHash, parseHash, pathForView, type RawRoute, SCOPE_KEYS, type ViewId, viewForPath } from './route';

export interface AppState {
  view: ViewId;
  /** the path as typed, kept for the not found view */
  path: string;
  scope: Scope;
  /** view specific parameters, for example hcp, seg, base, q */
  params: Record<string, string>;
}

type HistoryMode = 'push' | 'replace';

type Action =
  | { type: 'sync'; state: AppState }
  | { type: 'navigate'; view: ViewId; params?: Record<string, string> }
  | { type: 'setBrand'; brand: number }
  | { type: 'setYear'; year: number }
  | { type: 'setTerritory'; territory: Territory }
  | { type: 'setSpecialty'; specialtyGroup: string | null }
  | { type: 'setParams'; params: Record<string, string | null> };

/** Trulicity: the brand whose list drifts most visibly in 2023 to 2024, so it is the default story. */
export const PREFERRED_DEFAULT_BRAND = 2;

export interface StoreContextValue {
  meta: DataMeta;
  territories: TerritoryIndex;
  years: number[];
  defaultBrand: number;
}

export function analysisYears(meta: DataMeta): number[] {
  const first = Math.max(YEARS_FIRST_ANALYSIS, Math.min(...meta.years) + 1);
  return meta.years.filter((y) => y >= first && y <= meta.latestYear).sort((a, b) => a - b);
}

export function defaultBrandFor(meta: DataMeta): number {
  if (meta.products.some((p) => p.id === PREFERRED_DEFAULT_BRAND)) return PREFERRED_DEFAULT_BRAND;
  const latest = String(meta.latestYear);
  const top = [...meta.products].sort((a, b) => (b.byYear[latest]?.claims ?? 0) - (a.byYear[latest]?.claims ?? 0))[0];
  return top?.id ?? 0;
}

/** Turn a raw route into a valid state. `changed` is true when the link needed fixing. */
export function normalizeRoute(raw: RawRoute, ctx: StoreContextValue): { state: AppState; changed: boolean } {
  const { meta, territories, years, defaultBrand } = ctx;
  let changed = false;
  const view = viewForPath(raw.path);
  if (raw.path === '') changed = true;
  const p = raw.params;

  let brand = Number.parseInt(p.brand ?? '', 10);
  if (!meta.products.some((x) => x.id === brand)) {
    brand = defaultBrand;
    changed = true;
  }
  let year = Number.parseInt(p.year ?? '', 10);
  if (!years.includes(year)) {
    year = meta.latestYear;
    changed = true;
  }
  let territory = territoryFromScope({ region: p.region, state: p.state, city: p.city });
  if (territory.level !== 'national' && !isKnownTerritory(territories, territory)) {
    // Fall back one level: an unknown city to its state, anything else to National.
    const parent: Territory | null = territory.level === 'city' ? { level: 'state', state: territory.state } : null;
    territory = parent && isKnownTerritory(territories, parent) ? parent : { level: 'national' };
    changed = true;
  }
  // A link with both a region and a state keeps the more specific one.
  const scopePart = scopeFromTerritory(territory);
  if ((p.region && !scopePart.region) || (p.city && !scopePart.city) || (p.state && !scopePart.state)) changed = true;

  let specialtyGroup: string | undefined = p.spec;
  if (specialtyGroup !== undefined && !meta.specialtyGroups.some((g) => g.name === specialtyGroup)) {
    specialtyGroup = undefined;
    changed = true;
  }

  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) {
    if ((SCOPE_KEYS as readonly string[]).includes(k)) continue;
    if (k === 'ff') {
      changed = true;
      continue;
    }
    params[k] = v;
  }

  const scope: Scope = { brand, year, ...scopePart };
  if (specialtyGroup) scope.specialtyGroup = specialtyGroup;
  return { state: { view, path: raw.path, scope, params }, changed };
}

export function hashFor(state: AppState): string {
  const path = state.view === 'not-found' ? state.path : pathForView(state.view);
  const s = state.scope;
  return buildHash(path, {
    brand: String(s.brand),
    year: String(s.year),
    region: s.region,
    state: s.state,
    city: s.city,
    spec: s.specialtyGroup,
    ...state.params,
  });
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'sync':
      return action.state;
    case 'navigate':
      return { ...state, view: action.view, path: pathForView(action.view), params: action.params ?? {} };
    case 'setBrand':
      return state.scope.brand === action.brand ? state : { ...state, scope: { ...state.scope, brand: action.brand } };
    case 'setYear':
      return state.scope.year === action.year ? state : { ...state, scope: { ...state.scope, year: action.year } };
    case 'setTerritory': {
      const { region: _r, state: _s, city: _c, ...rest } = state.scope;
      return { ...state, scope: { ...rest, ...scopeFromTerritory(action.territory) } };
    }
    case 'setSpecialty': {
      const { specialtyGroup: _g, ...rest } = state.scope;
      return { ...state, scope: action.specialtyGroup ? { ...rest, specialtyGroup: action.specialtyGroup } : rest };
    }
    case 'setParams': {
      const params = { ...state.params };
      for (const [k, v] of Object.entries(action.params)) {
        if (v === null || v === '') delete params[k];
        else params[k] = v;
      }
      return { ...state, params };
    }
    default:
      return state;
  }
}

export interface Store extends StoreContextValue {
  state: AppState;
  navigate(view: ViewId, params?: Record<string, string>): void;
  setBrand(brand: number): void;
  setYear(year: number): void;
  setTerritory(t: Territory): void;
  setSpecialty(group: string | null): void;
  /** Merge view parameters; null removes one. `replace` updates the link without a history entry. */
  setParams(params: Record<string, string | null>, mode?: HistoryMode): void;
  /** A link to a view with the current scope (for anchors and copy link). */
  hrefFor(view: ViewId, params?: Record<string, string>): string;
}

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({
  meta,
  territories,
  children,
}: {
  meta: DataMeta;
  territories: TerritoryIndex;
  children: ReactNode;
}) {
  const ctx = useMemo<StoreContextValue>(
    () => ({ meta, territories, years: analysisYears(meta), defaultBrand: defaultBrandFor(meta) }),
    [meta, territories],
  );

  const [state, dispatch] = useReducer(reducer, undefined, () => {
    const { state: s, changed } = normalizeRoute(parseHash(window.location.hash), ctx);
    if (changed) history.replaceState(history.state, '', hashFor(s));
    return s;
  });

  const modeRef = useRef<HistoryMode>('push');
  const fromUrlRef = useRef(false);

  // URL -> state (back, forward, edited links).
  useEffect(() => {
    const onHash = () => {
      const { state: s, changed } = normalizeRoute(parseHash(window.location.hash), ctx);
      if (changed) history.replaceState(history.state, '', hashFor(s));
      fromUrlRef.current = true;
      dispatch({ type: 'sync', state: s });
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
    };
  }, [ctx]);

  // Check the link again when the territory index grows (the city list loads after the app is ready).
  const firstCtx = useRef(true);
  useEffect(() => {
    if (firstCtx.current) {
      firstCtx.current = false;
      return;
    }
    const { state: s, changed } = normalizeRoute(parseHash(window.location.hash), ctx);
    if (changed) {
      history.replaceState(history.state, '', hashFor(s));
      fromUrlRef.current = true;
      dispatch({ type: 'sync', state: s });
    }
  }, [ctx]);

  // State -> URL.
  useEffect(() => {
    if (fromUrlRef.current) {
      fromUrlRef.current = false;
      return;
    }
    const next = hashFor(state);
    if (next !== window.location.hash) {
      if (modeRef.current === 'replace') history.replaceState(history.state, '', next);
      else history.pushState(history.state, '', next);
    }
    modeRef.current = 'push';
  }, [state]);

  const act = useCallback((a: Action, mode: HistoryMode = 'push') => {
    modeRef.current = mode;
    dispatch(a);
  }, []);

  const store = useMemo<Store>(
    () => ({
      ...ctx,
      state,
      navigate: (view, params) => act({ type: 'navigate', view, params }),
      setBrand: (brand) => act({ type: 'setBrand', brand }),
      setYear: (year) => act({ type: 'setYear', year }),
      setTerritory: (territory) => act({ type: 'setTerritory', territory }),
      setSpecialty: (specialtyGroup) => act({ type: 'setSpecialty', specialtyGroup }),
      setParams: (params, mode = 'push') => act({ type: 'setParams', params }, mode),
      hrefFor: (view, params) => hashFor({ ...state, view, path: pathForView(view), params: params ?? {} }),
    }),
    [ctx, state, act],
  );

  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const s = useContext(StoreContext);
  if (!s) throw new Error('useStore outside StoreProvider');
  return s;
}

export function productName(meta: DataMeta, id: number): string {
  return meta.products.find((p) => p.id === id)?.name ?? `Product ${id}`;
}

/** Products for the brand picker: claims in the latest year, highest first. */
export function productsByVolume(meta: DataMeta, year = meta.latestYear) {
  const y = String(year);
  return [...meta.products].sort(
    (a, b) => (b.byYear[y]?.claims ?? 0) - (a.byYear[y]?.claims ?? 0) || a.name.localeCompare(b.name),
  );
}
