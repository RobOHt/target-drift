/**
 * Pages of `engine.callPlan` for the virtualized table.
 *
 * - One request at a time (DuckDB-WASM runs one query at a time anyway); after each answer the loader looks
 *   at the rows on screen now, so a fast scroll asks only for the pages it ends on.
 * - A new query (scope, weights, segments, sort) keeps the old rows on screen, dimmed, until its first page
 *   arrives: no skeleton flash, no jump.
 * - At most MAX_PAGES pages stay in memory; the ones farthest from the screen go first.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CallPlanQuery, CallPlanRow, Engine, Scope, Segment, Weights } from '../../../../src/engine/types';

export const PAGE_SIZE = 100;
const MAX_PAGES = 40;

export type PlanSort = NonNullable<CallPlanQuery['sort']>;

export interface PlanQuery {
  scope: Scope;
  weights: Weights;
  /** empty means every listed segment */
  segments: Segment[];
  sort: PlanSort;
}

interface Cache {
  key: string;
  total: number | null;
  counts: Record<Segment, number> | null;
  pages: Map<number, CallPlanRow[]>;
  /** time of the first page, measured here */
  ms: number | null;
  error: string | null;
}

export function planKey(q: PlanQuery): string {
  const s = q.scope;
  return JSON.stringify([s.brand, s.year, s.region ?? '', s.state ?? '', s.city ?? '', s.specialtyGroup ?? '', q.weights, [...q.segments].sort(), q.sort]);
}

function emptyCache(key: string): Cache {
  return { key, total: null, counts: null, pages: new Map(), ms: null, error: null };
}

/** The first page the screen needs that is not loaded, or null. */
function nextWanted(c: Cache, range: [number, number]): number | null {
  if (c.error) return null;
  if (c.total === null) return c.pages.has(0) ? null : 0;
  if (c.total === 0) return null;
  const last = Math.max(0, c.total - 1);
  const from = Math.floor(Math.min(range[0], last) / PAGE_SIZE);
  const to = Math.floor(Math.min(range[1], last) / PAGE_SIZE);
  for (let p = from; p <= to; p++) if (!c.pages.has(p)) return p;
  return null;
}

function trim(c: Cache, range: [number, number]): void {
  if (c.pages.size <= MAX_PAGES) return;
  const center = (range[0] + range[1]) / 2 / PAGE_SIZE;
  const far = [...c.pages.keys()].sort((a, b) => Math.abs(b - center) - Math.abs(a - center));
  for (const p of far) {
    if (c.pages.size <= MAX_PAGES) break;
    c.pages.delete(p);
  }
}

export function usePlanPages(engine: Engine, query: PlanQuery, enabled: boolean) {
  const key = planKey(query);
  const [tick, setTick] = useState(0);
  const queryRef = useRef(query);
  queryRef.current = query;
  const current = useRef<Cache>(emptyCache(key));
  const display = useRef<Cache | null>(null);
  const range = useRef<[number, number]>([0, 30]);
  const busy = useRef(false);

  const pump = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      for (;;) {
        const c = current.current;
        // The query may have moved on since this cache was made; its own effect will pump again.
        if (planKey(queryRef.current) !== c.key) break;
        const page = nextWanted(c, range.current);
        if (page === null) break;
        const { scope, weights, segments, sort } = queryRef.current;
        const t0 = performance.now();
        try {
          const res = await engine.callPlan({
            scope,
            weights,
            segments: segments.length ? segments : undefined,
            sort,
            offset: page * PAGE_SIZE,
            limit: PAGE_SIZE,
          });
          if (current.current !== c) continue;
          c.pages.set(page, res.rows);
          c.total = res.total;
          c.counts = res.segmentCounts;
          if (c.ms === null) c.ms = performance.now() - t0;
          trim(c, range.current);
          if (display.current !== c) display.current = c;
        } catch (e) {
          if (current.current !== c) continue;
          c.error = e instanceof Error ? e.message : String(e);
        }
        setTick((t) => t + 1);
      }
    } finally {
      busy.current = false;
    }
  }, [engine]);

  useEffect(() => {
    if (current.current.key !== key) {
      current.current = emptyCache(key);
      range.current = [0, 30];
    }
    if (enabled) void pump();
  }, [key, enabled, pump]);

  const onRangeChange = useCallback(
    (start: number, end: number) => {
      // Ranges reported by a table that still shows an older query do not ask for pages.
      if (display.current !== current.current) return;
      range.current = [start, end];
      void pump();
    },
    [pump],
  );

  const retry = useCallback(() => {
    current.current = emptyCache(planKey(queryRef.current));
    setTick((t) => t + 1);
    void pump();
  }, [pump]);

  const shown = display.current;
  const total = shown?.total ?? 0;
  // A sparse array the table indexes into; rebuilt when a page arrives.
  const rows = useMemo(() => {
    const out = new Array<CallPlanRow | undefined>(total);
    if (shown) for (const [p, list] of shown.pages) list.forEach((r, i) => (out[p * PAGE_SIZE + i] = r));
    return out;
    // tick changes whenever pages change
  }, [shown, total, tick]);

  const c = current.current;
  return {
    /** key of the rows on screen (remount the table when it changes) */
    shownKey: shown?.key ?? null,
    rows,
    total,
    counts: shown?.counts ?? null,
    /** time of the first page of the rows on screen */
    ms: shown?.ms ?? null,
    /** the rows on screen belong to an older query; the new one is loading */
    stale: shown !== null && shown.key !== key,
    /** nothing to show yet */
    loading: shown === null,
    error: c.key === key ? c.error : null,
    onRangeChange,
    retry,
  };
}
