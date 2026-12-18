/**
 * Drift, the home view: how a static target list goes stale. The engine's headline comes first, then the
 * list controls (base year and decile cut in the link as `base` and `cut`, or the user's own list with
 * `list=upload`), KPI tiles, the list breakdown, where the lost volume went, the drift curve and two story
 * lists whose rows open the HCP panel.
 */
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import type { Engine, ListSpec } from '../../../src/engine/types';
import { useApp } from '../app-context';
import { Button } from '../components/Button';
import { Callout } from '../components/Callout';
import { DriftCurve } from '../components/charts/DriftCurve';
import { EmptyState } from '../components/EmptyState';
import { Skeleton } from '../components/Skeleton';
import { useFlags } from '../flags';
import { readUploadedList } from '../lib/actions';
import { useActiveWeights } from '../lib/approvals';
import { productColor } from '../lib/colors';
import { int, ms as fmtMs, plural } from '../lib/format';
import { NATIONAL } from '../lib/territory';
import { productName, useStore } from '../state/store';
import '../styles/views/drift.css';
import { placeTitle } from './CallPlan';
import { DriftControls, type ListMode } from './drift/DriftControls';
import { DriftKpis, ListBreakdown, type ReportContext, StoryList, WentTo } from './drift/DriftSections';
import { baseYears, DEFAULT_CUT, decileName, defaultBase, hasWriters, parseBase, parseCut } from './drift/listParams';
import { type MatchSummary, UploadPanel } from './drift/UploadPanel';
import { useDriftReport } from './drift/useDriftReport';
import { NoEngine } from './hcp/bits';
import { HcpPanel } from './hcp/HcpPanel';
import { useHcpParam } from './hcp/useHcpParam';

export function DriftView() {
  const app = useApp();
  if (!app.engine) {
    return (
      <div data-testid="view-drift">
        <header className="drift-head">
          <p className="eyebrow">Drift</p>
          <h1 className="page-title" tabIndex={-1} data-page-title>
            Target list drift
          </h1>
        </header>
        <NoEngine title="Drift" testId="drift-no-engine" />
      </div>
    );
  }
  return <Drift engine={app.engine} />;
}

function Drift({ engine }: { engine: Engine }) {
  const app = useApp();
  const store = useStore();
  const flags = useFlags();
  const weights = useActiveWeights();
  const { meta } = app;
  const { scope, params } = store.state;
  const Y = scope.year;
  const brandName = productName(meta, scope.brand);
  const { open, href } = useHcpParam();

  // ---------- Link parameters ----------
  const mode: ListMode = flags.upload && params.list === 'upload' ? 'upload' : 'deciles';
  const parsedBase = parseBase(params.base, meta, Y);
  const base = parsedBase ?? defaultBase(meta, scope.brand, Y);
  const cut = parseCut(params.cut) ?? DEFAULT_CUT;
  useEffect(() => {
    const fix: Record<string, string | null> = {};
    if (params.base !== undefined && parsedBase === null) fix.base = null;
    if (params.cut !== undefined && parseCut(params.cut) === null) fix.cut = null;
    if (params.list !== undefined && params.list !== 'upload') fix.list = null;
    if (Object.keys(fix).length) store.setParams(fix, 'replace');
  }, [params.base, params.cut, params.list, parsedBase, store]);

  // ---------- The list ----------
  const [listVersion, setListVersion] = useState(0);
  const [summary, setSummary] = useState<MatchSummary | null>(null);
  const uploaded = useMemo(() => (mode === 'upload' ? readUploadedList() : null), [mode, listVersion]);
  const list = useMemo<ListSpec | null>(() => {
    if (mode === 'deciles') return { kind: 'deciles', baseYear: base, minDecile: cut };
    return uploaded ? { kind: 'npis', hcpIds: uploaded.hcpIds, label: uploaded.label } : null;
  }, [mode, base, cut, uploaded]);

  const d = useDriftReport(engine, scope, list, cut, weights);
  const r = d.report;
  const upload = mode === 'upload';
  const ctx: ReportContext = { meta, brandName, upload, listName: upload ? 'your list' : `the ${r?.baseYear ?? base} list` };
  const place = placeTitle(scope, store.territories.stateName);
  const title = `${brandName} target list, ${place}${scope.specialtyGroup ? `, ${scope.specialtyGroup}` : ''}, ${Y}`;
  const compareYear = r?.baseYear ?? Y - 1;
  const showReport = list !== null && r !== null && r.listSize > 0;

  return (
    <div data-testid="view-drift" className="drift">
      <header className="drift-head">
        <p className="eyebrow">Drift</p>
        <h1 className="page-title" tabIndex={-1} data-page-title>
          {title}
        </h1>
        <div className="drift-head__answer" aria-live="polite" aria-busy={d.reportLoading || undefined}>
          {list === null ? (
            <p className="drift-headline drift-headline--muted" data-testid="drift-headline">
              Match your own list below to see how much of it still holds in {Y}.
            </p>
          ) : d.reportError ? (
            <Callout
              tone="danger"
              title="Could not compute the drift report"
              action={
                <Button size="sm" onClick={d.retry}>
                  Try again
                </Button>
              }
            >
              {d.reportError}
            </Callout>
          ) : r ? (
            <>
              <p className={d.reportStale ? 'drift-headline is-stale' : 'drift-headline'} data-testid="drift-headline">
                {r.headline}
              </p>
              <p className="drift-meta">
                {d.reportStale
                  ? 'Updating'
                  : `Computed in ${fmtMs(d.reportMs)} in this browser from Medicare Part D prescriber claims, ${compareYear} and ${Y}.`}
              </p>
            </>
          ) : (
            <div className="drift-headline-skeleton" role="status" aria-label="Computing the drift report">
              <Skeleton height={24} width="96%" />
              <Skeleton height={24} width="88%" />
              <Skeleton height={24} width="52%" />
              <p className="drift-meta">
                Building {brandName} {Y} in this browser. The first build of a brand and year takes a second or two.
              </p>
            </div>
          )}
        </div>
      </header>

      <DriftControls
        meta={meta}
        brand={scope.brand}
        brandName={brandName}
        year={Y}
        mode={mode}
        onMode={(m) => store.setParams({ list: m === 'upload' ? 'upload' : null }, 'replace')}
        allowUpload={flags.upload}
        base={base}
        onBase={(y) => store.setParams({ base: String(y) }, 'replace')}
        cut={cut}
        onCut={(c) => store.setParams({ cut: c === DEFAULT_CUT ? null : String(c) }, 'replace')}
      >
        {upload ? (
          <UploadPanel
            engine={engine}
            scope={scope}
            firstYear={meta.years[0] ?? Y - 1}
            npiFileBytes={meta.files['npi_hash.parquet']?.bytes ?? null}
            summary={summary}
            current={uploaded ? { label: uploaded.label, size: uploaded.hcpIds.length } : null}
            onMatched={(s) => {
              setSummary(s);
              if (s.matched > 0) {
                setListVersion((v) => v + 1);
                store.setParams({ list: 'upload' }, 'replace');
              }
            }}
          />
        ) : null}
      </DriftControls>

      {list !== null && r !== null && r.listSize === 0 ? (
        <div className={d.reportStale ? 'drift-body is-stale' : 'drift-body'} aria-busy={d.reportStale || undefined}>
          <EmptyList
            r={r}
            brand={scope.brand}
            brandName={brandName}
            upload={upload}
            base={base}
            curveYears={d.curve && !d.curveStale ? d.curve.map((p) => p.baseYear) : null}
          />
        </div>
      ) : null}

      {showReport && r ? (
        <div className={d.reportStale ? 'drift-body is-stale' : 'drift-body'} aria-busy={d.reportStale || undefined}>
          <DriftKpis r={r} ctx={ctx} />
          <div className="drift-grid">
            <ListBreakdown r={r} ctx={ctx} />
            <WentTo r={r} ctx={ctx} />
          </div>
        </div>
      ) : list !== null && !r && !d.reportError ? (
        <BodySkeleton />
      ) : null}

      <section className={d.curveStale ? 'drift-curve is-stale' : 'drift-curve'}>
        {d.curveError ? (
          <Callout tone="danger" title="Could not compute the drift curve">
            {d.curveError}
          </Callout>
        ) : d.curve === null ? (
          <div className="chart">
            <Skeleton width="40%" height={16} />
            <div style={{ marginTop: 12 }}>
              <Skeleton height={220} radius={6} />
            </div>
          </div>
        ) : d.curve.filter((p) => p.baseYear < Y).length === 0 ? (
          <div className="chart" data-testid="drift-curve">
            <h3 className="chart__title">How fast the list goes stale</h3>
            <EmptyState compact icon="chart" title={`No earlier ${brandName} lists to compare`}>
              {`${brandName} has no reported writers ${place === 'nationwide' ? '' : `in ${place} `}before ${Y}, so there is no list from an earlier year to check against ${Y}.`}
            </EmptyState>
          </div>
        ) : (
          <DriftCurve
            points={d.curve}
            year={Y}
            color={productColor(scope.brand, scope.brand)}
            subtitle={`${decileName(cut)} lists built in each year, checked against ${Y}.${upload ? ' Decile lists, for comparison with yours.' : ''}`}
            testId="drift-curve"
          />
        )}
      </section>

      {showReport && r ? (
        <div className={d.reportStale ? 'drift-grid drift-body is-stale' : 'drift-grid drift-body'}>
          <StoryList
            title={upload ? 'Biggest losses on your list' : 'Biggest losses on the list'}
            subtitle={`${brandName} claims, ${compareYear} to ${Y}. ${plural(r.decliners, 'HCP')} on ${ctx.listName} wrote less; these lost the most.`}
            stories={r.storiesLost}
            kind="lost"
            hrefFor={href}
            onOpen={open}
            testId="stories-lost"
            empty={`No HCP on ${ctx.listName} wrote less ${brandName} in ${Y} than in ${compareYear}.`}
          />
          <StoryList
            title={upload ? 'Biggest writers missing from your list' : 'Biggest writers missing from it'}
            subtitle={`${plural(r.missingCurrent, 'HCP')} on the ${Y} list are not on ${ctx.listName}; the largest ${Y} ${brandName} writers first. By score, ${int(r.missingTierA)} tier A ${r.missingTierA === 1 ? 'HCP is' : 'HCPs are'} missing too.`}
            stories={r.storiesMissing}
            kind="missing"
            hrefFor={href}
            onOpen={open}
            testId="stories-missing"
            empty={`Every HCP on the ${Y} list is on ${ctx.listName}.`}
          />
        </div>
      ) : null}

      <HcpPanel />
    </div>
  );
}

/** A list with no members in scope: the engine's sentence, and a way to a year or territory that has one. */
function EmptyList({
  r,
  brand,
  brandName,
  upload,
  base,
  curveYears,
}: {
  r: { headline: string; year: number; baseYear: number | null };
  brand: number;
  brandName: string;
  upload: boolean;
  base: number;
  /** base years with a non-empty list in this scope, from the drift curve; null while it loads */
  curveYears: number[] | null;
}) {
  const store = useStore();
  const { meta } = store;
  const Y = r.year;
  // The report's own base year: while the next one loads, this card still describes the one on screen.
  const listYear = r.baseYear ?? base;
  if (upload) {
    const national = !store.state.scope.region && !store.state.scope.state && !store.state.scope.specialtyGroup;
    return (
      <div className="card" data-testid="drift-empty">
        <EmptyState
          icon="search"
          title="None of your list is in this territory"
          action={
            national ? undefined : (
              <Button
                variant="primary"
                onClick={() => {
                  store.setTerritory(NATIONAL);
                  store.setSpecialty(null);
                }}
              >
                Check it nationwide
              </Button>
            )
          }
        >
          {r.headline}
        </EmptyState>
      </div>
    );
  }
  // Years with a list to compare. Nationally, meta.json's claims by year answer at once; in a territory or a
  // specialty the drift curve does (it skips empty years), so no action is offered until it has loaded.
  const s = store.state.scope;
  const scoped = !!(s.region || s.state || s.city || s.specialtyGroup);
  const withLists = scoped ? curveYears : meta.years.filter((y) => hasWriters(meta, brand, y));
  const card = (action: ReactNode, text: string) => (
    <div className="card" data-testid="drift-empty">
      <EmptyState icon="inbox" title={`No ${listYear} list for ${brandName}`} action={action}>
        {text}
      </EmptyState>
    </div>
  );
  if (withLists === null) return card(undefined, 'Looking for the nearest year that has a list.');
  // The nearest earlier year after the base, else the latest earlier year.
  const earlier = withLists.filter((y) => y < Y);
  const nextBase = earlier.find((y) => y > listYear) ?? earlier[earlier.length - 1] ?? null;
  if (nextBase !== null) {
    return card(
      <Button variant="primary" onClick={() => store.setParams({ base: String(nextBase) }, 'replace')} data-testid="drift-empty-action">
        Use the {nextBase} list
      </Button>,
      `The nearest year with a ${brandName} list to compare is ${nextBase}.`,
    );
  }
  // Otherwise a later analysis year: the first one with an earlier year that has writers.
  const firstWriterYear = withLists.length ? Math.min(...withLists) : null;
  const laterYear =
    firstWriterYear === null ? null : (store.years.find((y) => y > firstWriterYear && y !== Y && baseYears(meta, y).some((b) => b >= firstWriterYear)) ?? null);
  if (laterYear !== null) {
    return card(
      <Button variant="primary" onClick={() => store.setYear(laterYear)} data-testid="drift-empty-action">
        Check {laterYear} instead
      </Button>,
      `${brandName} first has reported writers${scoped ? ' here' : ''} in ${firstWriterYear}, so pick ${laterYear} or later as the year to check.`,
    );
  }
  return card(
    undefined,
    scoped
      ? `${brandName} has no reported writers here up to ${Y}. Try a larger territory or another brand.`
      : `${brandName} has no reported writers in any year of this data. Pick another brand.`,
  );
}

function BodySkeleton() {
  return (
    <div className="drift-body" aria-hidden="true">
      <div className="drift-kpis">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="kpi">
            <Skeleton width="55%" height={12} />
            <Skeleton width="45%" height={28} />
            <Skeleton width="80%" height={12} />
          </div>
        ))}
      </div>
      <div className="drift-grid">
        <div className="chart">
          <Skeleton width="50%" height={16} />
          <div style={{ marginTop: 16 }}>
            <Skeleton height={28} radius={6} />
          </div>
        </div>
        <div className="chart">
          <Skeleton width="45%" height={16} />
          <div style={{ marginTop: 16, display: 'grid', gap: 10 }}>
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} height={16} width={`${90 - i * 12}%`} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
