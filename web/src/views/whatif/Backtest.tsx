/**
 * Data & method, "Does the score predict next year?" (SPEC 3.8, flag `backtest`): rank HCPs as of the year
 * before the latest, with the active weights, and measure what happened the next year. Runs on a button press
 * (it builds that year's feature table first, a second or two in the browser).
 */
import '../../styles/views/whatif.css';
import { useState } from 'react';
import { RISK_SEGMENTS } from '../../../../src/engine/model';
import { featTable, litList } from '../../../../src/engine/sql';
import type { BacktestRow } from '../../../../src/engine/types';
import { useApp } from '../../app-context';
import { BAR_COLOR, BarChart } from '../../components/charts/BarChart';
import { Button } from '../../components/Button';
import { Callout } from '../../components/Callout';
import { useActiveWeights } from '../../lib/approvals';
import { OTHER_COLOR } from '../../lib/colors';
import { SEGMENT_BY_KEY } from '../../lib/definitions';
import { int, ms, pct1 } from '../../lib/format';
import { productName, useStore } from '../../state/store';
import { weightsToParam } from '../../lib/actions';

type Run =
  | { status: 'idle' }
  | { status: 'running'; brand: number }
  | { status: 'done'; brand: number; year: number; weightsKey: string; rows: BacktestRow[]; wallMs: number; atRisk: number | null }
  | { status: 'error'; brand: number; message: string };

export function Backtest() {
  const { engine, meta } = useApp();
  const store = useStore();
  const active = useActiveWeights();
  const brand = store.state.scope.brand;
  const year = meta.latestYear - 1;
  const [run, setRun] = useState<Run>({ status: 'idle' });
  const brandName = productName(meta, brand);
  const weightsKey = weightsToParam(active);

  const start = () => {
    if (!engine) return;
    setRun({ status: 'running', brand });
    const t0 = performance.now();
    engine
      .backtest(brand, year, active)
      .then(async (rows) => {
        const wallMs = performance.now() - t0;
        // How many HCPs the at risk orders can pick from (the backtest just built this feature table).
        let atRisk: number | null = null;
        try {
          const [r] = await engine.sql<{ n: number }>(
            `SELECT count(*)::INTEGER AS n FROM ${featTable(brand, year)} WHERE c1 > 0 AND segment IN ${litList(RISK_SEGMENTS)}`,
            'backtest at risk HCPs',
          );
          atRisk = typeof r?.n === 'number' ? r.n : null;
        } catch {
          atRisk = null;
        }
        setRun({ status: 'done', brand, year, weightsKey, rows, wallMs, atRisk });
      })
      .catch((e: unknown) => setRun({ status: 'error', brand, message: e instanceof Error ? e.message : String(e) }));
  };

  const shownFor = run.status === 'done' ? `${run.brand}|${run.weightsKey}` : null;
  const outdated = shownFor !== null && shownFor !== `${brand}|${weightsKey}`;

  return (
    <div className="stack backtest" data-testid="backtest">
      <p className="prose small">
        Rank {brandName} HCPs as of {year} (that year against the one before), then look at {year + 1}. Take the top tenth of
        the pool (current {brandName} writers plus untapped HCPs) in four orders and ask what share of the next year&apos;s
        change each one would have covered. Uses the active weights.
      </p>
      <div className="row-wrap">
        <Button
          variant={run.status === 'done' && !outdated ? 'secondary' : 'primary'}
          icon="refresh"
          onClick={start}
          disabled={!engine || run.status === 'running'}
          data-testid="backtest-run"
        >
          {run.status === 'running' ? 'Running' : run.status === 'done' ? `Run again for ${brandName}` : `Run the backtest for ${brandName}`}
        </Button>
        {run.status === 'running' ? (
          <span className="small muted row" role="status">
            <span className="spinner" aria-hidden="true" /> Building {year} features and ranking
          </span>
        ) : null}
        {run.status === 'done' ? (
          <span className="small muted" data-testid="backtest-ms">
            {productName(meta, run.brand)}, {run.year} to {run.year + 1}, ran in {ms(run.wallMs)}
            {outdated ? '. The brand or the weights changed since: run again to update.' : ''}
          </span>
        ) : null}
      </div>
      {!engine ? <p className="small muted">The backtest needs the analytics engine, which is not running in this session.</p> : null}
      {run.status === 'error' ? (
        <Callout tone="danger" title="The backtest did not run" live>
          {run.message}
        </Callout>
      ) : null}
      {run.status === 'done' ? <BacktestResult run={run} /> : null}
    </div>
  );
}

function BacktestResult({ run }: { run: Extract<Run, { status: 'done' }> }) {
  const { meta } = useApp();
  const name = productName(meta, run.brand);
  const growth = run.rows.find((r) => r.metric === 'growth_capture');
  const loss = run.rows.find((r) => r.metric === 'loss_capture');
  if (!growth || !loss) {
    return (
      <p className="small muted" data-testid="backtest-empty">
        There is no {run.year + 1} data to check a {run.year} ranking against.
      </p>
    );
  }
  const kn = growth.n > 0 ? growth.k / growth.n : 0;
  const poolShare = kn > 0 ? growth.random / kn : 0;
  const outside = Math.max(0, 1 - poolShare);
  const best = Math.max(growth.byScore, growth.byPriority, growth.byStaticVolume);
  return (
    <div className="stack" data-testid="backtest-result">
      <p className="backtest__headline">
        The top <strong>{int(growth.k)}</strong> of <strong>{int(growth.n)}</strong> HCPs by opportunity score held{' '}
        <strong>{pct1(growth.byScore)}</strong> of all {name} growth in {run.year + 1}, against{' '}
        <strong>{pct1(growth.byStaticVolume)}</strong> for the top {int(growth.k)} by {run.year} {name} volume and{' '}
        <strong>{pct1(growth.random)}</strong> for {int(growth.k)} picked at random.
        {best === growth.byPriority && growth.byPriority > growth.byScore ? ` Call plan priority did best, at ${pct1(growth.byPriority)}.` : ''}
      </p>
      <p className="small muted backtest__note" data-testid="backtest-random-note">
        Random is {pct1(growth.random)}, not {pct1(kn)} ({int(growth.k)} of {int(growth.n)}): {pct1(outside)} of the{' '}
        {run.year + 1} growth came from HCPs outside the {run.year} pool, who had no {name} claims that year. No ranking of{' '}
        {run.year} HCPs can pick them, so a random {int(growth.k)} covers {pct1(kn)} of the other {pct1(poolShare)}.
      </p>
      <p className="backtest__loss" data-testid="backtest-loss-note">
        For losses, the score and priority orders pick from the HCPs in at risk segments (
        {RISK_SEGMENTS.map((x) => SEGMENT_BY_KEY[x].label.toLowerCase()).join(', ')}){run.atRisk !== null ? `, ${int(run.atRisk)} in ${run.year}` : ''}. The top{' '}
        {int(run.atRisk === null ? loss.k : Math.min(loss.k, run.atRisk))} of them by priority held{' '}
        <strong>{pct1(loss.byPriority)}</strong> of the {name} claims lost in {run.year + 1}; the top {int(loss.k)} by {run.year}{' '}
        volume held <strong>{pct1(loss.byStaticVolume)}</strong>.
      </p>
      <div className="grid-2 backtest__charts">
        <BarChart
          title={`Growth captured by the top ${int(growth.k)}`}
          subtitle={`Share of all ${name} claim growth, ${run.year} to ${run.year + 1}`}
          summary={`Opportunity score ${pct1(growth.byScore)}, call plan priority ${pct1(growth.byPriority)}, ${run.year} volume ${pct1(growth.byStaticVolume)}, random ${pct1(growth.random)}.`}
          data={[
            { id: 'score', label: 'Opportunity score', value: growth.byScore, color: BAR_COLOR },
            { id: 'priority', label: 'Call plan priority', value: growth.byPriority, color: BAR_COLOR },
            { id: 'volume', label: `${run.year} volume`, value: growth.byStaticVolume, color: BAR_COLOR },
            { id: 'random', label: 'Random pick', value: growth.random, color: OTHER_COLOR },
          ]}
          format={pct1}
          labelHeader="Order"
          valueHeader="Growth captured"
          testId="backtest-growth"
        />
        <BarChart
          title={`Losses caught by the top ${int(loss.k)}`}
          subtitle={`Share of all ${name} claims lost, ${run.year} to ${run.year + 1}; score and priority rank the at risk segments`}
          summary={`Score among at risk HCPs ${pct1(loss.byScore)}, priority among at risk HCPs ${pct1(loss.byPriority)}, ${run.year} volume ${pct1(loss.byStaticVolume)}, random ${pct1(loss.random)}.`}
          data={[
            { id: 'score', label: 'Score, at risk', value: loss.byScore, color: BAR_COLOR },
            { id: 'priority', label: 'Priority, at risk', value: loss.byPriority, color: BAR_COLOR },
            { id: 'volume', label: `${run.year} volume`, value: loss.byStaticVolume, color: BAR_COLOR },
            { id: 'random', label: 'Random pick', value: loss.random, color: OTHER_COLOR },
          ]}
          format={pct1}
          labelHeader="Order"
          valueHeader="Losses caught"
          testId="backtest-loss"
        />
      </div>
    </div>
  );
}
