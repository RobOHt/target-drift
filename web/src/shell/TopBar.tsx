/**
 * Top bar: app name, scope pickers (brand, year, territory), view navigation, Diagnostics and Approvals.
 * Views are links (each has a URL), marked with aria-current. Under 640 px everything moves into a menu drawer.
 */
import { useState } from 'react';
import { Button, IconButton } from '../components/Button';
import { Drawer } from '../components/Drawer';
import { useFlags } from '../flags';
import { territoryFromScope } from '../lib/territory';
import { VIEWS, type ViewId } from '../state/route';
import { useStore } from '../state/store';
import { Logo } from './Logo';
import { BrandPicker, scopeSummary, TerritoryPicker, YearPicker } from './ScopePickers';

export function visibleViews(flags: ReturnType<typeof useFlags>) {
  return VIEWS.filter((v) => !v.flag || flags[v.flag]);
}

export function TopBar({
  onOpenDiagnostics,
  onOpenApprovals,
  pending,
}: {
  onOpenDiagnostics: () => void;
  onOpenApprovals: () => void;
  pending: number;
}) {
  const store = useStore();
  const flags = useFlags();
  const [menuOpen, setMenuOpen] = useState(false);
  const { scope } = store.state;
  const territory = territoryFromScope(scope);
  const views = visibleViews(flags);
  const current: ViewId = store.state.view;
  const approvalsName = pending > 0 ? `Approvals, ${pending} pending` : 'Approvals';
  const summary = scopeSummary(store.meta, scope.brand, scope.year, territory, store.territories);

  const pickers = (layout: 'inset' | 'stacked', prefix = '') => (
    <>
      <BrandPicker
        meta={store.meta}
        brand={scope.brand}
        year={scope.year}
        onChange={store.setBrand}
        layout={layout}
        testId={`${prefix}brand-picker`}
      />
      <YearPicker years={store.years} year={scope.year} onChange={store.setYear} layout={layout} testId={`${prefix}year-picker`} />
      <TerritoryPicker
        index={store.territories}
        value={territory}
        onChange={store.setTerritory}
        layout={layout}
        testId={`${prefix}territory-picker`}
      />
    </>
  );

  return (
    <header className="topbar">
      <div className="topbar__inner">
        <div className="topbar__row">
          <a className="brandmark" href={store.hrefFor('drift')} aria-label="Target Drift, home">
            <Logo />
            <span>Target Drift</span>
          </a>
          <div className="topbar__scope" role="group" aria-label="Scope">
            {pickers('inset')}
          </div>
          <button
            type="button"
            className="topbar__scope-chip"
            onClick={() => setMenuOpen(true)}
            aria-label={`Scope: ${summary}. Open the menu to change it.`}
          >
            {summary}
          </button>
          <div className="topbar__actions">
            {flags.diagnostics ? (
              <Button
                variant="ghost"
                icon="activity"
                onClick={onOpenDiagnostics}
                aria-label="Diagnostics"
                title="Diagnostics: query log and feature flags"
                data-testid="open-diagnostics"
              >
                Diagnostics
              </Button>
            ) : null}
            <Button
              variant="ghost"
              icon="approvals"
              onClick={onOpenApprovals}
              badge={pending}
              aria-label={approvalsName}
              title="Approvals: weight changes sent from What if"
              data-testid="open-approvals"
            >
              Approvals
            </Button>
          </div>
          <IconButton
            className="topbar__menu-button"
            icon="menu"
            label="Open menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
            data-testid="open-menu"
          />
        </div>
        <nav className="nav" aria-label="Views">
          {views.map((v) => (
            <a
              key={v.id}
              className="nav__link"
              href={store.hrefFor(v.id)}
              aria-current={v.id === current ? 'page' : undefined}
              data-testid={`nav-${v.id}`}
            >
              {v.label}
            </a>
          ))}
        </nav>
      </div>
      <Drawer open={menuOpen} onClose={() => setMenuOpen(false)} title="Target Drift" side="left" width={340} testId="menu">
        <div className="menu">
          <section aria-labelledby="menu-scope">
            <h3 id="menu-scope" className="menu__section-title">
              Scope
            </h3>
            <div className="menu__fields">{pickers('stacked', 'menu-')}</div>
          </section>
          <nav aria-labelledby="menu-views">
            <h3 id="menu-views" className="menu__section-title">
              Views
            </h3>
            <ul className="menu__nav">
              {views.map((v) => (
                <li key={v.id}>
                  <a
                    href={store.hrefFor(v.id)}
                    aria-current={v.id === current ? 'page' : undefined}
                    onClick={() => setMenuOpen(false)}
                  >
                    {v.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <section aria-labelledby="menu-tools">
            <h3 id="menu-tools" className="menu__section-title">
              Tools
            </h3>
            <div className="menu__actions">
              {flags.diagnostics ? (
                <Button
                  variant="secondary"
                  icon="activity"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenDiagnostics();
                  }}
                >
                  Diagnostics
                </Button>
              ) : null}
              <Button
                variant="secondary"
                icon="approvals"
                badge={pending}
                badgeLabel="pending"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenApprovals();
                }}
              >
                Approvals
              </Button>
            </div>
          </section>
        </div>
      </Drawer>
    </header>
  );
}
