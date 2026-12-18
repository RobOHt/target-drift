/** Loads `engine.hcpDetail` for the open panel; stale answers (another HCP, scope or weights) are dropped. */
import { useEffect, useRef, useState } from 'react';
import type { Engine, HcpDetail, Scope, Weights } from '../../../../src/engine/types';

export interface HcpDetailState {
  /** the request the shown result belongs to */
  key: string | null;
  detail: HcpDetail | null;
  /** time the engine took, measured here */
  ms: number | null;
  error: string | null;
}

const EMPTY: HcpDetailState = { key: null, detail: null, ms: null, error: null };

export function scopeKey(scope: Scope): string {
  return JSON.stringify([scope.brand, scope.year, scope.region ?? '', scope.state ?? '', scope.city ?? '', scope.specialtyGroup ?? '']);
}

export function useHcpDetail(engine: Engine | null, scope: Scope, hcpId: number | null, weights: Weights) {
  const key = hcpId === null ? null : `${hcpId}|${scopeKey(scope)}|${JSON.stringify(weights)}`;
  const [state, setState] = useState<HcpDetailState>(EMPTY);
  const [attempt, setAttempt] = useState(0);
  const args = useRef({ scope, hcpId, weights });
  args.current = { scope, hcpId, weights };

  useEffect(() => {
    const { scope: s, hcpId: id, weights: w } = args.current;
    if (!engine || id === null || key === null) {
      setState((prev) => (prev === EMPTY ? prev : EMPTY));
      return;
    }
    let live = true;
    const t0 = performance.now();
    engine
      .hcpDetail(s, id, w)
      .then((detail) => {
        if (live) setState({ key, detail, ms: performance.now() - t0, error: null });
      })
      .catch((e: unknown) => {
        if (live) setState({ key, detail: null, ms: null, error: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      live = false;
    };
  }, [engine, key, attempt]);

  return {
    ...state,
    /** true while the shown result is not the one asked for */
    loading: key !== null && state.key !== key,
    retry: () => {
      setState(EMPTY);
      setAttempt((n) => n + 1);
    },
  };
}
