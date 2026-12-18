/**
 * Call plan: the ranked list for the scope, with segment chips, a specialty filter and a sort, paging through
 * `engine.callPlan` in a virtualized table. Segments and sort live in the link (`seg`, `sort`); a row opens
 * the HCP panel (`hcp`). Under 640 px the rows are cards.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { scopeLabel } from '../../../src/engine/narrate';
import type { Engine, Segment } from '../../../src/engine/types';
import { useApp } from '../app-context';
import { Button } from '../components/Button';
import { Callout } from '../components/Callout';
import { Chip, ChipGroup } from '../components/Chip';
import { EmptyState } from '../components/EmptyState';
import { Select } from '../components/Select';
import { type SortState, Table } from '../components/Table';
import { useActiveWeights } from '../lib/approvals';
import { segmentsFromParam, segmentsToParam } from '../lib/actions';
import { SEGMENT_KIND } from '../lib/colors';
import { RANK_BOOSTS, SEGMENT_BY_KEY, withBrand } from '../lib/definitions';
import { int, ms as fmtMs, plural } from '../lib/format';
import { NARROW_QUERY, useMediaQuery } from '../lib/hooks';
import { territoryFromScope, territoryLabel } from '../lib/territory';
import { productName, useStore } from '../state/store';
import '../styles/views/callplan.css';
import { planColumns, SORT_BY_COLUMN, sortStateFor } from './callplan/columns';
import { RankExplainer } from './callplan/RankExplainer';
import { type PlanSort, usePlanPages } from './callplan/usePlanPages';
import { WhyPeek } from './callplan/WhyPeek';
import { NoEngine } from './hcp/bits';
import { HcpPanel } from './hcp/HcpPanel';
import { useHcpParam } from './hcp/useHcpParam';
import { PageHeader } from './Placeholder';

const SORTS: { value: PlanSort; label: (brand: string) => string }[] = [
  { value: 'rank', label: () => 'Rank' },
  { value: 'score', label: () => 'Score' },
  { value: 'brandClaims', label: (b) => `${b} claims` },
  { value: 'classClaims', label: () => 'GLP-1 claims' },
  { value: 'shareChange', label: () => 'Share change' },
];

/** Segment chips in rank boost order (what the next call is worth), non writers never listed. */
const CHIP_SEGMENTS: Segment[] = RANK_BOOSTS.map((b) => b.segment).filter((s) => s !== 'non_writer');

function parseSort(raw: string | undefined): PlanSort {
  return SORTS.some((s) => s.value === raw) ? (raw as PlanSort) : 'rank';
}

/** "Ohio", "Columbus, OH", "the South", or "nationwide" for the page title. */
export function placeTitle(scope: { region?: string; state?: string; city?: string }, stateName: Map<string, string>): string {
  const t = territoryFromScope(scope);
  if (t.level === 'national') return 'nationwide';
  return territoryLabel(t, stateName);
}

export function CallPlanView() {
  const app = useApp();
  if (!app.engine) {
    return (
      <div data-testid="view-call-plan">
        <PageHeader title="Call plan" />
        <NoEngine title="The call plan" testId="call-plan-no-engine" />
      </div>
    );
  }
  return <CallPlan engine={app.engine} />;
}

/** Build the features of (brand, year) before the first page, and time it. */
function useWarmFeatures(engine: Engine, brand: number, year: number) {
  const key = `${brand}:${year}`;
  const [state, setState] = useState<{ key: string; ms: number | null; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const t0 = performance.now();
    engine
      .ensureFeatures(brand, year)
      .then(() => {
        if (live) setState({ key, ms: performance.now() - t0, error: null });
      })
      .catch((e: unknown) => {
        if (live) setState({ key, ms: null, error: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      live = false;
    };
  }, [engine, brand, year, key, attempt]);
  const mine = state?.key === key ? state : null;
  return {
    ready: !!mine && !mine.error,
    ms: mine?.ms ?? null,
    error: mine?.error ?? null,
    retry: () => {
      setState(null);
      setAttempt((n) => n + 1);
    },
  };
}

function CallPlan({ engine }: { engine: Engine }) {
  const app = useApp();
  const store = useStore();
  const weights = useActiveWeights();
  const { scope, params } = store.state;
  const { meta } = app;
  const brand = productName(meta, scope.brand);
  const years = meta.years;
  const narrow = useMediaQuery(NARROW_QUERY);
  const mid = useMediaQuery('(min-width: 640px) and (max-width: 1099px)');
  const { hcpId, open } = useHcpParam();

  // Segments and sort from the link; anything invalid is dropped and the link fixed in place.
  const segments = useMemo(() => segmentsFromParam(params.seg).filter((s, i, all) => s !== 'non_writer' && all.indexOf(s) === i), [params.seg]);
  const sort = parseSort(params.sort);
  useEffect(() => {
    const seg = segments.length ? segmentsToParam(segments) : null;
    const fix: Record<string, string | null> = {};
    if ((params.seg ?? null) !== seg) fix.seg = seg;
    if (params.sort !== undefined && params.sort !== sort) fix.sort = sort === 'rank' ? null : sort;
    if (Object.keys(fix).length) store.setParams(fix, 'replace');
  }, [params.seg, params.sort, segments, sort, store]);

  const warm = useWarmFeatures(engine, scope.brand, scope.year);
  const plan = usePlanPages(engine, { scope, weights, segments, sort }, warm.ready);

  const columns = useMemo(
    () => planColumns({ brandName: brand, brandId: scope.brand, years, year: scope.year, trend: !mid }),
    [brand, scope.brand, years, scope.year, mid],
  );

  const setSegments = (next: Segment[]) => store.setParams({ seg: next.length ? segmentsToParam(next) : null }, 'replace');
  const setSort = (next: PlanSort) => store.setParams({ sort: next === 'rank' ? null : next }, 'replace');
  const onSortChange = useCallback(
    (s: SortState) => {
      const target = s ? SORT_BY_COLUMN[s.id] : undefined;
      store.setParams({ sort: !target || target.sort === 'rank' ? null : target.sort }, 'replace');
    },
    [store],
  );

  const selectedIndex = useMemo(() => {
    if (hcpId === null) return null;
    const i = plan.rows.findIndex((r) => r?.hcpId === hcpId);
    return i >= 0 ? i : null;
  }, [plan.rows, hcpId]);

  const tableWrap = useRef<HTMLDivElement>(null);
  const counts = plan.counts;
  const allCount = counts ? CHIP_SEGMENTS.reduce((a, s) => a + counts[s], 0) : null;
  const place = placeTitle(scope, store.territories.stateName);
  const title = `${brand} call plan, ${place}${scope.specialtyGroup ? `, ${scope.specialtyGroup}` : ''}, ${scope.year}`;
  // "nationally", "in Ohio", "in the South", "in Columbus, OH" (the engine's wording)
  const where = scopeLabel({ region: scope.region, state: scope.state, city: scope.city }, meta);
  const busy = !warm.ready || plan.loading || plan.stale;
  const error = warm.error ?? plan.error;

  return (
    <div data-testid="view-call-plan" className="callplan">
      <PageHeader
        eyebrow="Call plan"
        title={title}
        lede={`Current GLP-1 writers ${where}${scope.specialtyGroup ? ` (${scope.specialtyGroup} only)` : ''}, ranked for the next call. Scores compare each HCP with writers nationally. Segments are observed from ${scope.year - 1} to ${scope.year}, not predicted.`}
      />

      <div className="callplan__filters" data-testid="call-plan-filters">
        <ChipGroup label={`Segments, observed ${scope.year - 1} to ${scope.year}`}>
          {CHIP_SEGMENTS.map((s) => (
            <Chip
              key={s}
              label={SEGMENT_BY_KEY[s]?.label ?? s}
              kind={SEGMENT_KIND[s]}
              count={counts ? counts[s] : undefined}
              selected={segments.includes(s)}
              onToggle={(on) => setSegments(on ? [...segments, s] : segments.filter((x) => x !== s))}
              title={withBrand(SEGMENT_BY_KEY[s]?.rule ?? '', brand)}
              testId={`segment-chip-${s}`}
            />
          ))}
          {segments.length ? (
            <Button variant="ghost" size="sm" onClick={() => setSegments([])} data-testid="segment-clear">
              Show all segments
            </Button>
          ) : null}
        </ChipGroup>
        <div className="callplan__selects">
          <Select
            label="Specialty"
            size="sm"
            layout="inline"
            value={scope.specialtyGroup ?? ''}
            options={[{ value: '', label: 'All specialties' }, ...meta.specialtyGroups.map((g) => ({ value: g.name, label: g.name }))]}
            onChange={(v) => store.setSpecialty(v || null)}
            testId="specialty-filter"
          />
          <Select
            label="Sort by"
            size="sm"
            layout="inline"
            value={sort}
            options={SORTS.map((s) => ({ value: s.value, label: s.label(brand) }))}
            onChange={(v) => setSort(parseSort(v))}
            testId="sort-select"
          />
        </div>
      </div>

      <RankExplainer />

      <div className="callplan__status" data-testid="call-plan-total" data-busy={busy || undefined}>
        <span aria-live="polite">
          {!warm.ready && !error ? (
            `Scoring ${brand} ${scope.year} in this browser. The first build of a brand and year takes a second or two.`
          ) : plan.loading ? (
            'Ranking HCPs'
          ) : segments.length && allCount !== null ? (
            <>
              Showing <strong className="num">{int(plan.total)}</strong> of {plural(allCount, 'HCP')}:{' '}
              {segments.map((s) => SEGMENT_BY_KEY[s]?.label ?? s).join(', ')}
            </>
          ) : (
            <>
              <strong className="num">{int(plan.total)}</strong> {plan.total === 1 ? 'HCP' : 'HCPs'} ranked
            </>
          )}
        </span>
        {warm.ready && !plan.loading ? (
          plan.stale ? <span className="callplan__timing">Updating</span> : <Timing warmMs={warm.ms} pageMs={plan.ms} />
        ) : null}
      </div>

      {error ? (
        <Callout
          tone="danger"
          title="Could not build the call plan"
          live
          action={
            <Button size="sm" onClick={warm.error ? warm.retry : plan.retry}>
              Try again
            </Button>
          }
        >
          {error}
        </Callout>
      ) : null}

      <div ref={tableWrap} className={plan.stale ? 'callplan__table is-stale' : 'callplan__table'}>
        <Table
          key={plan.shownKey ?? 'loading'}
          label={title}
          columns={columns}
          rows={plan.rows}
          rowCount={plan.total}
          getRowKey={(_, i) => i}
          rowHeight={76}
          height={narrow ? 'min(74vh, 680px)' : 'clamp(440px, calc(100dvh - 220px), 920px)'}
          sort={sortStateFor(sort)}
          onSortChange={onSortChange}
          onRowActivate={(row) => open(row.hcpId)}
          selectedKey={selectedIndex}
          onRangeChange={plan.onRangeChange}
          loading={busy}
          minWidth={mid ? 900 : 1040}
          testId="call-plan-table"
          empty={
            <EmptyState
              compact
              icon="search"
              title="No HCPs match these filters"
              action={
                segments.length || scope.specialtyGroup ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      if (segments.length) setSegments([]);
                      if (scope.specialtyGroup) store.setSpecialty(null);
                    }}
                  >
                    Clear the filters
                  </Button>
                ) : undefined
              }
            >
              {segments.length
                ? `No current GLP-1 writer ${where} is in ${segments.length === 1 ? 'this segment' : 'these segments'} for ${scope.year}.`
                : `No current GLP-1 writers ${where} for ${scope.year}. Try a larger territory.`}
            </EmptyState>
          }
        />
      </div>
      <WhyPeek container={tableWrap} rows={plan.rows} />
      <HcpPanel />
    </div>
  );
}

function Timing({ warmMs, pageMs }: { warmMs: number | null; pageMs: number | null }) {
  const parts: string[] = [];
  if (warmMs !== null && warmMs >= 100) parts.push(`scored in ${fmtMs(warmMs)}`);
  if (pageMs !== null) parts.push(`first page in ${fmtMs(pageMs)}`);
  if (!parts.length) return null;
  return <span className="callplan__timing">{`In this browser: ${parts.join(', ')}`}</span>;
}
