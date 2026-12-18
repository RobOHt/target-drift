/**
 * Data & method: sources, caveats, coverage, definitions, privacy, performance, build, disclaimer.
 * Works without the analytics engine. Every figure is read from meta.json, the boot timings or the query log.
 */
import { PACKAGE_VERSION as DUCKDB_WASM_VERSION } from '@duckdb/duckdb-wasm';
import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_WEIGHTS, FACTOR_GROUPS } from '../../../src/engine/types';
import { BUILD_ID, useApp } from '../app-context';
import { LineChart } from '../components/charts/LineChart';
import { Icon } from '../components/Icon';
import { KpiTile } from '../components/KpiTile';
import { Tag } from '../components/Tag';
import { PRODUCT_COLOR, OTHER_COLOR, EMPHASIS_COLOR } from '../lib/colors';
import {
  FACTORS,
  KIND_LABEL,
  LATEST_RELEASE,
  monthsAfterYearEnd,
  RANK_BOOSTS,
  REPORTING_FLOOR,
  SEGMENT_BY_KEY,
  SEGMENTS,
  TIER_CUTS,
  withBrand,
} from '../lib/definitions';
import { bytes, compact, date, dateTime, int, ms, pct, pct1, score as fmtScore } from '../lib/format';
import { useInterval } from '../lib/hooks';
import { summarize } from '../lib/stats';
import { productName, useStore } from '../state/store';
import { PageHeader } from './Placeholder';
import { useFlags } from '../flags';
import { EvalSummary } from './ask/EvalSummary';
import { Backtest } from './whatif/Backtest';

const SECTIONS = [
  { id: 'sources', label: 'Sources' },
  { id: 'caveats', label: 'Caveats' },
  { id: 'coverage', label: 'Coverage' },
  { id: 'definitions', label: 'Definitions' },
  { id: 'backtest', label: 'Does the score predict?' },
  { id: 'evals', label: 'How Ask was evaluated' },
  { id: 'privacy', label: 'Names and NPIs' },
  { id: 'performance', label: 'Performance' },
  { id: 'build', label: 'Build' },
] as const;

export function DataMethod() {
  const app = useApp();
  const store = useStore();
  const flags = useFlags();
  const { meta } = app;
  const brand = productName(meta, store.state.scope.brand);
  const latest = meta.latestYear;
  const latestDetail = meta.yearsDetail.find((y) => y.year === latest);

  // Product coverage in the latest year (visible prescriber claims over national claims).
  const productCoverage = useMemo(
    () =>
      meta.products
        .map((p) => {
          const y = p.byYear[String(latest)];
          const national = y?.nationalClaims ?? 0;
          const visible = y?.claims ?? 0;
          return { id: p.id, name: p.name, maker: p.maker, molecule: p.molecule, visible, national, coverage: national > 0 ? visible / national : null };
        })
        .sort((a, b) => b.national - a.national),
    [meta, latest],
  );
  const lowest = productCoverage
    .filter((p) => p.coverage !== null && p.national > 0)
    .sort((a, b) => (a.coverage ?? 0) - (b.coverage ?? 0))
    .slice(0, 3);

  const months = LATEST_RELEASE.year === latest ? monthsAfterYearEnd(latest, LATEST_RELEASE.published) : null;
  const published = LATEST_RELEASE.year === latest ? new Date(`${LATEST_RELEASE.published}-15T12:00:00`) : null;

  return (
    <div data-testid="view-data">
      <PageHeader
        title="Data & method"
        lede="Where the numbers come from, what they can and cannot say, and how each one is computed. Counts, coverage and timings on this page are read from the shipped data description or measured in this session."
      />
      <div className="method">
        <nav className="method__toc" aria-label="On this page">
          <ul>
            {SECTIONS.filter((s) => s.id !== 'backtest' || flags.backtest).map((s) => (
              <li key={s.id}>
                <a href={store.hrefFor('data')} onClick={(e) => {
                  e.preventDefault();
                  const el = document.getElementById(`dm-${s.id}`);
                  el?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
                  el?.focus({ preventScroll: true });
                }}>
                  {s.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="method__content">
          {/* Sources */}
          <section id="dm-sources" tabIndex={-1} className="section" aria-labelledby="dm-sources-h">
            <h2 id="dm-sources-h" className="section__title">
              Sources
            </h2>
            <p className="section__lede">
              Two public files from the Centers for Medicare & Medicaid Services, pulled through the CMS data API and
              reduced to the GLP-1 and GIP class: {meta.products.length} products, {meta.years[0]} to {latest}.
            </p>
            <ul className="source-list">
              {Object.entries(meta.sources).map(([key, s]) => {
                const datasets = (s as { datasets?: Record<string, string> }).datasets;
                const filter = (s as { filter?: string }).filter;
                return (
                  <li key={key} className="source">
                    <a className="source__title" href={s.url} target="_blank" rel="noreferrer">
                      {s.title}
                      <Icon name="external" size={14} className="inline-icon" />
                      <span className="visually-hidden"> (opens in a new tab)</span>
                    </a>
                    <p className="source__meta">
                      {s.publisher}. Retrieved {date(s.retrieved)}.
                    </p>
                    {filter ? (
                      <p className="source__meta">
                        Rows kept: generic name in {filter.replace(/^Gnrc_Name in /, '')}.
                      </p>
                    ) : null}
                    {datasets ? (
                      <details className="source__details">
                        <summary>Dataset versions by year</summary>
                        <table className="stable">
                          <thead>
                            <tr>
                              <th scope="col">Year</th>
                              <th scope="col">CMS dataset id</th>
                            </tr>
                          </thead>
                          <tbody>
                            {Object.entries(datasets).map(([y, id]) => (
                              <tr key={y}>
                                <th scope="row">{y}</th>
                                <td>
                                  <code>{id}</code>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Caveats */}
          <section id="dm-caveats" tabIndex={-1} className="section" aria-labelledby="dm-caveats-h">
            <h2 id="dm-caveats-h" className="section__title">
              Caveats
            </h2>
            <p className="section__lede">What this data cannot tell you. Views repeat the ones that matter where they apply.</p>
            <ul className="caveats" data-testid="caveats">
              <li>
                <Icon name="info" />
                <span>
                  <strong>Medicare Part D only.</strong> About 80% of Medicare beneficiaries are in Part D. Commercial,
                  Medicaid and cash claims are not in this data.
                </span>
              </li>
              <li>
                <Icon name="info" />
                <span>
                  <strong>Annual data.</strong> The latest year is {latest}
                  {published && months !== null
                    ? `, published in ${published.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}, about ${months} months after the year ended`
                    : ''}
                  . A question about this month or this quarter is answered with the latest year.
                </span>
              </li>
              <li>
                <Icon name="info" />
                <span>
                  <strong>Claims, not patients.</strong> A claim is a fill or a refill. There is no new prescription
                  (NRx), new to brand (NBRx) or new patient measure.
                </span>
              </li>
              <li>
                <Icon name="info" />
                <span>
                  <strong>Small cells are hidden.</strong> CMS does not report a prescriber and drug with fewer than{' '}
                  {REPORTING_FLOOR} claims in a year, so a missing row means 0 to {REPORTING_FLOOR - 1}. A "new writer"
                  is newly visible at {REPORTING_FLOOR} or more claims, and small or new brands are under represented
                  {latestDetail?.coverage
                    ? `: in ${latest} the prescriber file holds ${pct(latestDetail.coverage)} of national GLP-1 claims`
                    : ''}
                  {lowest.length
                    ? `, but only ${lowest.map((p) => `${pct(p.coverage)} for ${p.name}`).join(', ')}`
                    : ''}
                  .
                </span>
              </li>
              <li>
                <Icon name="info" />
                <span>
                  <strong>Weight loss use is excluded from Part D.</strong> Wegovy and Zepbound rows reflect other
                  covered uses, so they are small here.
                </span>
              </li>
              <li>
                <Icon name="info" />
                <span>
                  <strong>No names.</strong> CMS publishes prescriber names; this app never ships or shows them.
                </span>
              </li>
              <li>
                <Icon name="info" />
                <span>
                  <strong>Observed, not predicted.</strong> Segments describe what happened between two years. They are
                  not forecasts.
                </span>
              </li>
            </ul>
          </section>

          {/* Coverage */}
          <section id="dm-coverage" tabIndex={-1} className="section" aria-labelledby="dm-coverage-h">
            <h2 id="dm-coverage-h" className="section__title">
              Coverage by year
            </h2>
            <p className="section__lede">
              Claims the app can see (prescriber rows with {REPORTING_FLOOR} or more claims) against unsuppressed
              national totals from the geography file.
            </p>
            <div className="stack">
              <LineChart
                title="GLP-1 claims in Medicare Part D"
                subtitle="National total and the part visible at prescriber level"
                summary={`In ${latest}, ${compact(latestDetail?.claims ?? 0)} of ${compact(latestDetail?.nationalClaims ?? 0)} national GLP-1 claims are visible at prescriber level (${pct(latestDetail?.coverage ?? 0)}). Coverage rose from ${pct(meta.yearsDetail[0]?.coverage ?? 0)} in ${meta.yearsDetail[0]?.year}.`}
                x={meta.yearsDetail.map((y) => y.year)}
                series={[
                  { id: 'national', label: 'National', color: OTHER_COLOR, values: meta.yearsDetail.map((y) => y.nationalClaims) },
                  { id: 'visible', label: 'Visible', color: EMPHASIS_COLOR, values: meta.yearsDetail.map((y) => y.claims) },
                ]}
                format={compact}
                height={240}
                testId="coverage-chart"
              />
              <div className="table-scroll">
                <table className="stable" data-testid="coverage-table">
                  <caption className="visually-hidden">Coverage by year</caption>
                  <thead>
                    <tr>
                      <th scope="col">Year</th>
                      <th scope="col" className="num">
                        Prescriber rows
                      </th>
                      <th scope="col" className="num">
                        Prescribers
                      </th>
                      <th scope="col" className="num">
                        Visible claims
                      </th>
                      <th scope="col" className="num">
                        National claims
                      </th>
                      <th scope="col" className="num">
                        Coverage
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {meta.yearsDetail.map((y) => (
                      <tr key={y.year}>
                        <th scope="row">{y.year}</th>
                        <td className="num">{int(y.rows)}</td>
                        <td className="num">{int(y.hcps)}</td>
                        <td className="num">{int(y.claims)}</td>
                        <td className="num">{int(y.nationalClaims)}</td>
                        <td className="num">{y.coverage === null ? 'n/a' : pct1(y.coverage)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <h3 className="sub-title">Products in {latest}</h3>
              <div className="table-scroll">
                <table className="stable" data-testid="product-table">
                  <caption className="visually-hidden">Products and their coverage in {latest}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Product</th>
                      <th scope="col">Molecule</th>
                      <th scope="col">Maker</th>
                      <th scope="col" className="num">
                        Visible claims
                      </th>
                      <th scope="col" className="num">
                        National claims
                      </th>
                      <th scope="col" className="num">
                        Coverage
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {productCoverage.map((p) => (
                      <tr key={p.id}>
                        <th scope="row">
                          <span className="product-cell">
                            <span
                              className="product-swatch"
                              style={{ background: PRODUCT_COLOR[p.id] ?? OTHER_COLOR }}
                              aria-hidden="true"
                            />
                            {p.name}
                          </span>
                        </th>
                        <td>{p.molecule}</td>
                        <td>{p.maker}</td>
                        <td className="num">{int(p.visible)}</td>
                        <td className="num">{int(p.national)}</td>
                        <td className="num">{p.coverage === null ? 'n/a' : pct(p.coverage)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small muted">
                The swatch is the color each product keeps in every chart. Products without their own color are drawn in
                gray as Other.
              </p>
            </div>
          </section>

          {/* Definitions */}
          <section id="dm-definitions" tabIndex={-1} className="section" aria-labelledby="dm-definitions-h">
            <h2 id="dm-definitions-h" className="section__title">
              Definitions
            </h2>
            <p className="section__lede">
              For a brand (here {brand}) and an analysis year compared with the year before. Each HCP gets one segment,
              a 0 to 10 opportunity score, and a rank in the call plan.
            </p>

            <h3 className="sub-title">Segments, first match wins</h3>
            <div className="table-scroll">
              <table className="stable stable--stack" data-testid="segments-table">
                <thead>
                  <tr>
                    <th scope="col">Segment</th>
                    <th scope="col">Kind</th>
                    <th scope="col">Rule, in plain words</th>
                  </tr>
                </thead>
                <tbody>
                  {SEGMENTS.map((s) => (
                    <tr key={s.key}>
                      <th scope="row">
                        <Tag kind={s.kind}>{s.label}</Tag>
                      </th>
                      <td data-label="Kind">{KIND_LABEL[s.kind]}</td>
                      <td data-label="Rule">{withBrand(s.rule, brand)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3 className="sub-title">Opportunity score</h3>
            <p className="prose small">
              Six factors, each from 0 to 100, computed nationally among HCPs who wrote any GLP-1 in the year. The score is
              their weighted average on a 0 to 10 scale, rounded to one decimal. Weights always add up to 100 and can be
              changed on What if.
            </p>
            <div className="table-scroll">
              <table className="stable stable--stack" data-testid="factors-table">
                <thead>
                  <tr>
                    <th scope="col">Group</th>
                    <th scope="col">Factor</th>
                    <th scope="col" className="num">
                      Default weight
                    </th>
                    <th scope="col">How it is computed</th>
                  </tr>
                </thead>
                <tbody>
                  {FACTOR_GROUPS.flatMap((g) =>
                    g.factors.map((k, i) => (
                      <tr key={k}>
                        {i === 0 ? (
                          <th scope="rowgroup" rowSpan={g.factors.length}>
                            {g.group}
                          </th>
                        ) : null}
                        <td className="stable__lead">{withBrand(FACTORS[k].label, brand)}</td>
                        <td className="num" data-label="Default weight">
                          {DEFAULT_WEIGHTS[k]}%
                        </td>
                        <td data-label="How">{withBrand(FACTORS[k].how, brand)}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
            <p className="small muted tier-line">
              Tiers: A at {fmtScore(TIER_CUTS.A)} or more, B at {fmtScore(TIER_CUTS.B)} or more, C at{' '}
              {fmtScore(TIER_CUTS.C)} or more, D below.
            </p>

            <h3 className="sub-title">Call plan order</h3>
            <p className="prose small">
              Rank is not the score. It adds the value of the next call: priority is the score plus a boost for the
              segment, and HCPs are ranked by priority, then score, then GLP-1 volume. Not a target HCPs are left out.
              The HCP panel explains any rank that differs from score order.
            </p>
            <div className="table-scroll">
              <table className="stable stable--stack" data-testid="boosts-table">
                <thead>
                  <tr>
                    <th scope="col">Segment</th>
                    <th scope="col" className="num">
                      Boost
                    </th>
                    <th scope="col">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {RANK_BOOSTS.map((b) => (
                    <tr key={b.segment}>
                      <th scope="row">
                        <Tag kind={SEGMENT_BY_KEY[b.segment].kind}>{SEGMENT_BY_KEY[b.segment].label}</Tag>
                      </th>
                      <td className="num" data-label="Boost">
                        +{b.boost.toFixed(2)}
                      </td>
                      <td data-label={b.note ? 'Note' : undefined}>{b.note ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3 className="sub-title">Deciles and target lists</h3>
            <div className="prose small">
              <p>
                Order the brand's writers by claims, highest first, and cut the volume into tenths. Decile 10 is the few
                writers behind the first tenth of brand volume; decile 1 is the long tail.
              </p>
              <p>
                A list "deciles 6 to 10" built in a year is every writer behind the top half of that year's volume. Drift
                applies the same rule to a later year and compares: who is still on it, who fell out, who lapsed, and who
                the old list misses.
              </p>
            </div>
          </section>

          {/* Backtest (flag backtest) */}
          {flags.backtest ? (
            <section id="dm-backtest" tabIndex={-1} className="section" aria-labelledby="dm-backtest-h">
              <h2 id="dm-backtest-h" className="section__title">
                Does the score predict next year?
              </h2>
              <p className="section__lede">
                Segments describe what happened; the score is meant to point at where the next year&apos;s change will be. This
                checks it against what actually happened.
              </p>
              <Backtest />
            </section>
          ) : null}

          {/* Ask evaluation */}
          <section id="dm-evals" tabIndex={-1} className="section" aria-labelledby="dm-evals-h">
            <h2 id="dm-evals-h" className="section__title">
              How Ask was evaluated
            </h2>
            <p className="section__lede">
              Ask routes a question to a fixed skill with rules, not a language model. A written set of questions checks that
              routing, the refusals and that every number in an answer comes from the data.
            </p>
            <EvalSummary />
          </section>

          {/* Privacy */}
          <section id="dm-privacy" tabIndex={-1} className="section" aria-labelledby="dm-privacy-h">
            <h2 id="dm-privacy-h" className="section__title">
              Names and NPIs
            </h2>
            <div className="prose">
              <ul>
                <li>
                  Prescriber names and NPIs are never shipped to the browser and never shown. Each prescriber appears as a
                  six character id, for example in the call plan, with specialty, city and state.
                </li>
                <li>
                  The id is a salted hash of the NPI (salt <code>{meta.salt}</code>, SHA-256, written in Crockford base32),
                  so it is stable across views and years but cannot be turned back into an NPI.
                </li>
                <li>
                  To match your own target list, the app loads a separate table of salted NPI hashes and hashes your NPIs
                  in this browser. Your file is never uploaded.
                </li>
                <li>Questions that ask for names, NPIs or contact details are refused with the reason.</li>
              </ul>
            </div>
          </section>

          {/* Performance */}
          <section id="dm-performance" tabIndex={-1} className="section" aria-labelledby="dm-performance-h">
            <h2 id="dm-performance-h" className="section__title">
              Performance
            </h2>
            <p className="section__lede">Measured in this browser, this session. Nothing runs on a server.</p>
            <Performance />
          </section>

          {/* Build */}
          <section id="dm-build" tabIndex={-1} className="section" aria-labelledby="dm-build-h">
            <h2 id="dm-build-h" className="section__title">
              Build
            </h2>
            <BuildInfo />
          </section>

          <section className="section" aria-label="Disclaimer">
            <p className="disclaimer" data-testid="disclaimer">
              Independent demo by Robin Zhong. Not affiliated with ODAIA or CMS.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

function Performance() {
  const app = useApp();
  const t = app.timings;
  const [tick, setTick] = useState(0);
  useInterval(() => setTick((v) => v + 1), 2000);
  const queries = useMemo(() => summarize(app.db.log.map((q) => q.ms)), [app.db.log, tick]);
  const files = (['fact.parquet', 'hcp.parquet', 'geo.parquet'] as const).map((f) => ({ name: f, bytes: app.meta.files[f]?.bytes ?? 0 }));
  return (
    <div className="stack">
      <div className="perf-grid" data-testid="perf-timings">
        <KpiTile label="Ready after" value={ms(t.totalMs)} note="From the first request to a usable app" />
        <KpiTile label="Query engine" value={ms(t.engineMs)} note={`${bytes(t.engineBytes)} download and compile`} />
        <KpiTile label="Data download" value={ms(t.metaMs + t.dataMs)} note={`${bytes(t.dataBytes)} of Parquet, in parallel with the engine`} />
        <KpiTile label="Table build" value={ms(t.registerMs + t.buildMs)} note={`${int(app.meta.rows)} rows into memory`} />
      </div>
      <div className="table-scroll">
        <table className="stable stable--stack" data-testid="perf-steps">
          <caption className="visually-hidden">Load steps</caption>
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col" className="num">
                Time
              </th>
              <th scope="col">Detail</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Query engine (DuckDB-WASM)</th>
              <td className="num" data-label="Time">{ms(t.engineMs)}</td>
              <td>Download, compile and open, from this site</td>
            </tr>
            <tr>
              <th scope="row">Data description</th>
              <td className="num" data-label="Time">{ms(t.metaMs)}</td>
              <td>meta.json</td>
            </tr>
            <tr>
              <th scope="row">Data files</th>
              <td className="num" data-label="Time">{ms(t.dataMs)}</td>
              <td>{files.map((f) => `${f.name} ${bytes(f.bytes)}`).join(', ')}</td>
            </tr>
            <tr>
              <th scope="row">Checksums</th>
              <td className="num" data-label="Time">{t.verified ? ms(t.verifyMs) : 'n/a'}</td>
              <td>{t.verified ? 'SHA-256 of each file matches meta.json' : 'Skipped: this browser context cannot hash'}</td>
            </tr>
            <tr>
              <th scope="row">Tables</th>
              <td className="num" data-label="Time">{ms(t.registerMs + t.buildMs)}</td>
              <td>Register the buffers, then copy fact, hcp, geo and products into memory</td>
            </tr>
            <tr>
              <th scope="row">Territory index</th>
              <td className="num" data-label="Time">{app.placesMs === null ? 'n/a' : ms(app.placesMs)}</td>
              <td>
                {app.places ? `${int(app.places.length)} cities for the territory picker, loaded after the app was ready` : 'Loading after the app is ready'}
              </td>
            </tr>
            <tr>
              <th scope="row">Analytics engine</th>
              <td className="num" data-label="Time">{app.engine ? ms(t.analyticsMs) : 'n/a'}</td>
              <td>{app.engine ? 'Ready' : (app.engineReason ?? 'Not connected')}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="perf-grid" data-testid="perf-queries" aria-live="off">
        <KpiTile label="Queries this session" value={int(queries.count)} note="Every query is in Diagnostics with its SQL" />
        <KpiTile label="Median query" value={ms(queries.p50)} note="p50" />
        <KpiTile label="Slow queries" value={ms(queries.p95)} note="p95" />
      </div>
    </div>
  );
}

function BuildInfo() {
  const app = useApp();
  const [core, setCore] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const run = app.engine
      ? app.engine.sql<{ v: string }>('SELECT version() AS v', 'duckdb version')
      : app.db.query<{ v: string }>('SELECT version() AS v', 'duckdb version');
    run
      .then((rows) => {
        if (live) setCore(rows[0]?.v ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [app.engine, app.db]);
  return (
    <dl className="dl-grid" data-testid="build-info">
      <dt>Data version</dt>
      <dd>
        <code>{app.meta.version}</code>, built {dateTime(app.meta.builtAt)}
      </dd>
      <dt>App build</dt>
      <dd>
        <code>{BUILD_ID}</code>
      </dd>
      <dt>Query engine</dt>
      <dd>
        DuckDB {core ?? ''} in WebAssembly (duckdb-wasm {DUCKDB_WASM_VERSION})
      </dd>
      <dt>Rows and prescribers</dt>
      <dd>
        {int(app.meta.rows)} rows, {int(app.meta.hcps)} prescribers
      </dd>
      <dt>Files</dt>
      <dd>
        {Object.entries(app.meta.files)
          .map(([name, f]) => `${name} ${bytes(f.bytes)}`)
          .join(', ')}
      </dd>
    </dl>
  );
}
