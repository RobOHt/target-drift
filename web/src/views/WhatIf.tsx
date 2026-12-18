/**
 * What if (SPEC 3.7, 6): reweight the opportunity score, see who changes tier and why, and send the change
 * for approval. The proposed weights live in the link (`w`), so a scenario is shareable; the active weights
 * come from approvals and only change when someone approves a request in the Approvals drawer.
 */
import '../styles/views/whatif.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { scopeLabel } from '../../../src/engine/narrate';
import { DEFAULT_WEIGHTS, type FactorKey, type Weights } from '../../../src/engine/types';
import { useApp } from '../app-context';
import { TierMatrix } from '../components/charts/TierMatrix';
import { EmptyState } from '../components/EmptyState';
import { weightsFromParam, weightsToParam } from '../lib/actions';
import { addApproval, sameWeights, useActiveWeights, useApprovals } from '../lib/approvals';
import { dateTime, int } from '../lib/format';
import { productName, useStore } from '../state/store';
import { PageHeader, ScopeTags } from './Placeholder';
import { approvalSummary, Impact, type Where } from './whatif/Impact';
import { Movers } from './whatif/Movers';
import { useScenario } from './whatif/useScenario';
import { WeightPanel } from './whatif/WeightPanel';
import { PRESETS, type Preset, rebalance } from './whatif/weights';

const LEDE =
  'Reweight the opportunity score and see who would change tier, and why. Nothing changes until someone approves it: the call plan keeps the active weights until then.';

export function WhatIfView() {
  const app = useApp();
  const store = useStore();
  const { meta, engine } = app;
  const { scope, params } = store.state;
  const active = useActiveWeights();
  const approvals = useApprovals();
  const parsed = useMemo(() => weightsFromParam(params.w), [params.w]);
  const proposed = parsed ?? active;
  const unchanged = sameWeights(active, proposed);
  const brandName = productName(meta, scope.brand);
  const [justSent, setJustSent] = useState(false);

  // A broken `w` (not six whole numbers adding up to 100) is dropped from the link.
  const { setParams } = store;
  useEffect(() => {
    if (params.w !== undefined && !parsed) setParams({ w: null }, 'replace');
  }, [params.w, parsed, setParams]);

  const setProposed = (w: Weights) => setParams({ w: sameWeights(w, active) ? null : weightsToParam(w) }, 'replace');

  // While one slider moves, the others rescale from where they were when it started moving, so dragging
  // back restores them exactly. Any other change (another slider, a preset, reset, the link) re-anchors.
  const anchor = useRef<{ key: FactorKey; base: Weights; last: Weights } | null>(null);
  const proposedRef = useRef(proposed);
  proposedRef.current = proposed;
  const onSlide = (key: FactorKey, value: number) => {
    const a = anchor.current;
    const base = a && a.key === key && sameWeights(a.last, proposedRef.current) ? a.base : proposedRef.current;
    const next = rebalance(base, key, value);
    anchor.current = { key, base, last: next };
    setJustSent(false);
    setProposed(next);
  };
  const onPreset = (p: Preset) => {
    anchor.current = null;
    setJustSent(false);
    setProposed(p.weights);
  };
  const onReset = () => {
    anchor.current = null;
    setJustSent(false);
    setParams({ w: null }, 'replace');
  };

  const run = useScenario(engine, scope, active, proposed);

  const where = useMemo<Where>(() => {
    const place = scopeLabel({ region: scope.region, state: scope.state, city: scope.city }, meta);
    const spec = scope.specialtyGroup;
    return { place, year: scope.year, who: (n: number) => `${spec ? `${spec} ` : ''}${n === 1 ? 'HCP' : 'HCPs'}` };
  }, [scope.region, scope.state, scope.city, scope.specialtyGroup, scope.year, meta]);

  const pending = approvals.find((a) => a.status === 'pending' && sameWeights(a.from, active) && sameWeights(a.to, proposed)) ?? null;
  const decided =
    approvals
      .filter((a) => a.status !== 'pending' && sameWeights(a.to, proposed))
      .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''))[0] ?? null;
  const lastApproved =
    approvals
      .filter((a) => a.status === 'approved' && sameWeights(a.to, active))
      .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''))[0] ?? null;
  const activeNote = sameWeights(active, DEFAULT_WEIGHTS)
    ? 'the default weights'
    : lastApproved
      ? `the weights approved ${dateTime(lastApproved.decidedAt)}`
      : 'custom weights';

  const onSend = () => {
    const r = run.result;
    if (!r || run.stale || unchanged) return;
    const preset = PRESETS.find((p) => sameWeights(p.weights, proposed));
    addApproval({
      brand: scope.brand,
      year: scope.year,
      scope: { ...scope },
      from: { ...active },
      to: { ...proposed },
      summary: approvalSummary(r, where, active, proposed, brandName, preset?.label ?? null),
    });
    setJustSent(true);
  };

  if (!engine) {
    return (
      <div data-testid="view-what-if">
        <PageHeader title="What if" lede={LEDE} />
        <div className="card">
          <EmptyState icon="chart" title="What if needs the analytics engine">
            {app.engineReason ?? 'The engine did not start, so scores cannot be recomputed in this session.'}
          </EmptyState>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="view-what-if">
      <PageHeader title="What if" lede={LEDE} />
      <ScopeTags />
      <div className="whatif">
        <div className="whatif__weights">
          <WeightPanel
            brandName={brandName}
            active={active}
            proposed={proposed}
            activeNote={activeNote}
            onSlide={onSlide}
            onPreset={onPreset}
            onReset={onReset}
          />
          {run.result && !unchanged ? (
            // Narrow screens put the impact below the sliders; this bar keeps the count in view while they move.
            <button
              type="button"
              className={run.stale ? 'whatif__dock is-busy' : 'whatif__dock'}
              onClick={() => {
                const el = document.getElementById('impact-title');
                el?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
              }}
              data-testid="whatif-dock"
            >
              <span>
                {run.stale ? (
                  'Updating'
                ) : (
                  <>
                    <strong>{int(run.result.up + run.result.down)}</strong> of {int(run.result.total)} change tier
                  </>
                )}
              </span>
              <span className="whatif__dock-link">See impact</span>
            </button>
          ) : null}
        </div>
        <div className="whatif__results">
          <Impact
            result={run.result}
            stale={run.stale}
            error={run.error}
            where={where}
            brandName={brandName}
            active={active}
            proposed={proposed}
            unchanged={unchanged}
            pending={pending}
            decided={decided}
            onSend={onSend}
            justSent={justSent}
          />
          {run.result ? (
            <div className={run.stale ? 'card whatif__matrix is-stale' : 'card whatif__matrix'}>
              <TierMatrix
                matrix={run.result.matrix}
                title="Tier movement"
                subtitle={`HCPs ${where.place} by tier with the active weights (rows) and the proposed weights (columns).`}
                fromLabel="Active weights"
                toLabel="Proposed weights"
                testId="whatif-matrix"
              />
            </div>
          ) : null}
          {run.result && !unchanged ? <Movers result={run.result} scope={scope} place={where.place} stale={run.stale} /> : null}
        </div>
      </div>
    </div>
  );
}
