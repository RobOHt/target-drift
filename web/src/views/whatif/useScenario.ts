/**
 * Runs engine.scenario (SPEC 3.7) for the current scope and weights, debounced while sliders move.
 * Only the latest request may set the result; an older one that finishes late is dropped. While a newer
 * request is on its way the previous result stays on screen, marked stale, so nothing jumps.
 */
import { useEffect, useRef, useState } from 'react';
import { FACTOR_KEYS } from '../../../../src/engine/model';
import type { Engine, ScenarioResult, Scope, Weights } from '../../../../src/engine/types';

export interface ScenarioRun {
  result: ScenarioResult | null;
  /** true while the shown result belongs to other inputs than the current ones */
  stale: boolean;
  error: string | null;
  /** wall time of the last finished request, including the wait in the query queue */
  wallMs: number | null;
}

export function scenarioKey(scope: Scope, from: Weights, to: Weights): string {
  const w = (x: Weights) => FACTOR_KEYS.map((k) => x[k]).join(',');
  return [scope.brand, scope.year, scope.region ?? '', scope.state ?? '', scope.city ?? '', scope.specialtyGroup ?? '', w(from), w(to)].join('|');
}

export function useScenario(engine: Engine | null, scope: Scope, from: Weights, to: Weights, debounceMs = 250): ScenarioRun {
  const key = scenarioKey(scope, from, to);
  const [state, setState] = useState<{ result: ScenarioResult | null; key: string | null; error: string | null; wallMs: number | null }>({
    result: null,
    key: null,
    error: null,
    wallMs: null,
  });
  const latest = useRef({ scope, from, to });
  latest.current = { scope, from, to };
  const seq = useRef(0);
  const ran = useRef(false);

  useEffect(() => {
    if (!engine) return;
    const id = ++seq.current;
    const wait = ran.current ? debounceMs : 0;
    ran.current = true;
    const timer = window.setTimeout(() => {
      const t0 = performance.now();
      const q = latest.current;
      engine.scenario({ scope: q.scope, from: q.from, to: q.to }).then(
        (result) => {
          if (id === seq.current) setState({ result, key, error: null, wallMs: performance.now() - t0 });
        },
        (e: unknown) => {
          if (id === seq.current) setState((s) => ({ ...s, key, error: e instanceof Error ? e.message : String(e) }));
        },
      );
    }, wait);
    return () => window.clearTimeout(timer);
  }, [engine, key, debounceMs]);

  return { result: state.result, stale: state.key !== key, error: state.key === key ? state.error : null, wallMs: state.wallMs };
}
