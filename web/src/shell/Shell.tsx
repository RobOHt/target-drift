/** The ready app: top bar, the current view, footer, and the Diagnostics and Approvals drawers. */
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext, type AppData } from '../app-context';
import { useFlags } from '../flags';
import { useApprovals } from '../lib/approvals';
import type { BootResult } from '../lib/boot';
import { buildTerritoryIndex, loadPlaces, type Place, territoryFromScope, territoryLabel } from '../lib/territory';
import { VIEWS } from '../state/route';
import { productName, StoreProvider, useStore } from '../state/store';
import { AskView } from '../views/Ask';
import { CallPlanView } from '../views/CallPlan';
import { DataMethod } from '../views/DataMethod';
import { DriftView } from '../views/Drift';
import { WhatIfView } from '../views/WhatIf';
import { NotFound, ViewOff } from '../views/Placeholder';
import { ApprovalsDrawer } from './ApprovalsDrawer';
import { DiagnosticsDrawer } from './DiagnosticsDrawer';
import { TopBar } from './TopBar';

export function Shell({ result }: { result: BootResult }) {
  // The city list is not needed to render; load it right after the first paint.
  const [places, setPlaces] = useState<{ places: Place[]; ms: number } | null>(null);
  useEffect(() => {
    let live = true;
    loadPlaces(result.db)
      .then((p) => {
        if (live) setPlaces(p);
      })
      .catch((e) => console.error('territory index', e));
    return () => {
      live = false;
    };
  }, [result.db]);
  const data = useMemo<AppData>(
    () => ({
      ...result,
      places: places?.places ?? null,
      placesMs: places?.ms ?? null,
      territories: buildTerritoryIndex(result.meta, places?.places ?? null),
    }),
    [result, places],
  );
  return (
    <AppContext.Provider value={data}>
      <StoreProvider meta={data.meta} territories={data.territories}>
        <ShellInner data={data} />
      </StoreProvider>
    </AppContext.Provider>
  );
}

function ShellInner({ data }: { data: AppData }) {
  const store = useStore();
  const flags = useFlags();
  const approvals = useApprovals();
  const pending = approvals.filter((a) => a.status === 'pending').length;
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const { view, scope } = store.state;
  const def = VIEWS.find((v) => v.id === view);

  // Title for the tab and the history list.
  useEffect(() => {
    const label = def?.label ?? (view === 'not-found' ? 'Not found' : 'Target Drift');
    const where = territoryLabel(territoryFromScope(scope), data.territories.stateName);
    document.title = `${label} · ${productName(data.meta, scope.brand)} ${scope.year} · ${where} · Target Drift`;
  }, [def, view, scope, data]);

  // Move focus to the new page title when the view changes (not on first load).
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    window.scrollTo({ top: 0 });
    document.querySelector<HTMLElement>('[data-page-title]')?.focus({ preventScroll: true });
  }, [view]);

  // A disabled feature closes its drawer.
  useEffect(() => {
    if (!flags.diagnostics) setDiagnosticsOpen(false);
  }, [flags.diagnostics]);

  let content: ReactNode;
  if (view === 'data') content = <DataMethod />;
  else if (view === 'not-found') content = <NotFound path={store.state.path} />;
  else if (def?.flag && !flags[def.flag]) content = <ViewOff label={def.label} flag={def.flag} />;
  else if (view === 'drift') content = <DriftView />;
  else if (view === 'call-plan') content = <CallPlanView />;
  else if (view === 'what-if') content = <WhatIfView />;
  else if (view === 'ask') content = <AskView />;
  else content = <NotFound path={store.state.path} />;

  return (
    <div className="app" data-testid="app-ready" data-view={view} data-cities={data.places ? 'ready' : 'loading'}>
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        Skip to content
      </a>
      <TopBar
        onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        onOpenApprovals={() => setApprovalsOpen(true)}
        pending={pending}
      />
      <main id="main" className="main" tabIndex={-1}>
        {content}
      </main>
      <footer className="footer">
        <div className="footer__inner">
          <span>Independent demo by Robin Zhong. Not affiliated with ODAIA or CMS.</span>
          <span>
            Medicare Part D, {data.meta.years[0]} to {data.meta.latestYear} · data {data.meta.version}
          </span>
        </div>
      </footer>
      {flags.diagnostics ? (
        <DiagnosticsDrawer open={diagnosticsOpen} onClose={() => setDiagnosticsOpen(false)} />
      ) : null}
      <ApprovalsDrawer open={approvalsOpen} onClose={() => setApprovalsOpen(false)} />
    </div>
  );
}
