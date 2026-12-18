/**
 * Loads the drift report and the drift curve. The curve depends only on the scope and the cut, so changing
 * the base year or the list reruns only the report. While a new answer loads, the previous one stays on
 * screen (dimmed by the view), so controls never flash skeletons.
 */
import { useEffect, useRef, useState } from 'react';
import type { DriftCurvePoint, DriftReport, Engine, ListSpec, Scope, Weights } from '../../../../src/engine/types';
import { scopeKey } from '../hcp/useHcpDetail';

interface Loaded<T> {
  key: string;
  value: T | null;
  /** time measured here, around the engine call */
  ms: number | null;
  error: string | null;
}

/**
 * One engine call per key. `key === null` pauses (nothing starts, the last answer stays); when a paused key
 * comes back to the one already loaded, nothing reruns. `retry` reruns the current key.
 */
function useLoad<T>(key: string | null, run: () => Promise<T>): { shown: Loaded<T> | null; loading: boolean; retry: () => void } {
  const [state, setState] = useState<Loaded<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const runRef = useRef(run);
  runRef.current = run;
  const stateRef = useRef(state);
  stateRef.current = state;
  /** the attempt the shown answer was loaded under */
  const loadedAttempt = useRef(0);
  useEffect(() => {
    if (key === null) return;
    const s = stateRef.current;
    if (s && s.key === key && !s.error && loadedAttempt.current === attempt) return;
    let live = true;
    const t0 = performance.now();
    runRef
      .current()
      .then((value) => {
        if (!live) return;
        loadedAttempt.current = attempt;
        setState({ key, value, ms: performance.now() - t0, error: null });
      })
      .catch((e: unknown) => {
        if (!live) return;
        loadedAttempt.current = attempt;
        setState({ key, value: null, ms: null, error: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      live = false;
    };
  }, [key, attempt]);
  return {
    shown: state,
    loading: key !== null && state?.key !== key,
    retry: () => setAttempt((n) => n + 1),
  };
}

export function useDriftReport(engine: Engine, scope: Scope, list: ListSpec | null, cut: number, weights: Weights) {
  const sk = scopeKey(scope);
  const listKey = list === null ? null : list.kind === 'deciles' ? `d:${list.baseYear}:${list.minDecile}` : `u:${list.hcpIds.length}:${hashIds(list.hcpIds)}`;
  const reportKey = listKey === null ? null : `${sk}|${listKey}|${cut}|${JSON.stringify(weights)}`;
  const curveKey = `${sk}|${cut}`;

  const report = useLoad<DriftReport>(reportKey, () => {
    if (!list) return Promise.reject(new Error('no list'));
    return engine.drift({ scope, list, minDecile: cut, weights });
  });
  // DuckDB-WASM runs one query at a time, so the curve waits for the report: the headline comes first
  // instead of sharing the queue with the curve (about 0.7 s sooner on a first load).
  const curve = useLoad<DriftCurvePoint[]>(report.loading ? null : curveKey, () => engine.driftCurve(scope, cut));

  return {
    report: report.shown?.value ?? null,
    reportMs: report.shown?.ms ?? null,
    reportError: report.shown?.key === reportKey ? report.shown.error : null,
    /** the report on screen belongs to older settings */
    reportStale: report.loading && report.shown !== null,
    reportLoading: report.loading,
    curve: curve.shown?.value ?? null,
    curveMs: curve.shown?.ms ?? null,
    curveError: curve.shown?.key === curveKey ? curve.shown.error : null,
    curveStale: curve.shown !== null && curve.shown.key !== curveKey,
    retry: () => {
      report.retry();
      curve.retry();
    },
  };
}

/** A short fingerprint of an id list, so two different uploads of the same size get different keys. */
function hashIds(ids: readonly number[]): string {
  let h = 2166136261;
  for (const id of ids) {
    h ^= id;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36);
}
