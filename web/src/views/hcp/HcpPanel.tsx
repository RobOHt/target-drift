/**
 * The HCP panel, opened on Drift and Call plan whenever the link has `hcp=<hcpId>` (see useHcpParam).
 * Everything in it comes from `engine.hcpDetail(scope, hcpId, weights)`: the observed segment, score and
 * rank with the engine's rank note, the score breakdown, the reason, and claims by year.
 */
import { useEffect, useRef, useState } from 'react';
import type { DataMeta, HcpDetail, Scope, Weights } from '../../../../src/engine/types';
import { DEFAULT_WEIGHTS } from '../../../../src/engine/types';
import { useApp } from '../../app-context';
import { Button } from '../../components/Button';
import { Callout } from '../../components/Callout';
import { BAR_COLOR } from '../../components/charts/BarChart';
import { FactorBars } from '../../components/charts/FactorBars';
import { LineChart } from '../../components/charts/LineChart';
import { Drawer } from '../../components/Drawer';
import { Icon } from '../../components/Icon';
import { Skeleton, SkeletonText } from '../../components/Skeleton';
import { Tag, TierBadge } from '../../components/Tag';
import { sameWeights, useActiveWeights } from '../../lib/approvals';
import { productColor, SEGMENT_KIND } from '../../lib/colors';
import { KIND_LABEL, REPORTING_FLOOR, SEGMENT_BY_KEY } from '../../lib/definitions';
import { compact, int, ms as fmtMs, ordinal, pct, pts, score as fmtScore } from '../../lib/format';
import { productName, useStore } from '../../state/store';
import '../../styles/views/hcp.css';
import { claimsText, Delta, placeText } from './bits';
import { copyText } from './copy';
import { useHcpDetail } from './useHcpDetail';
import { useHcpParam } from './useHcpParam';

export function HcpPanel() {
  const app = useApp();
  const store = useStore();
  const weights = useActiveWeights();
  const { hcpId, close } = useHcpParam();
  const scope = store.state.scope;
  const state = useHcpDetail(app.engine, scope, hcpId, weights);
  const headRef = useRef<HTMLDivElement>(null);
  const open = hcpId !== null;
  // Show a result only for the HCP asked for; a result for the same HCP under an older scope stays, dimmed.
  const detail = state.detail && state.detail.row.hcpId === hcpId ? state.detail : null;

  // A panel that came with the page has no opener to return focus to: give focus to the page title.
  const wasOpen = useRef(open);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closed) return;
    const t = window.setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) {
        document.querySelector<HTMLElement>('[data-page-title]')?.focus({ preventScroll: true });
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, [open]);

  const title = detail ? `HCP ${detail.row.pid}` : state.error ? 'HCP not loaded' : 'HCP details';
  const subtitle = detail ? `${detail.row.specialty} · ${placeText(detail.row)}` : state.error ? undefined : 'Loading';

  return (
    <Drawer
      open={open}
      onClose={close}
      title={title}
      subtitle={subtitle}
      width={620}
      testId="hcp-panel"
      className="hcp-drawer"
      initialFocus={headRef}
      footer={detail ? <CopyLink /> : undefined}
    >
      <div
        ref={headRef}
        tabIndex={-1}
        className="hcp-head"
        data-testid="hcp-header"
        aria-busy={state.loading || undefined}
        data-state={detail ? 'ready' : state.error ? 'error' : 'loading'}
      >
        {detail ? (
          <HcpHead detail={detail} scope={scope} meta={app.meta} />
        ) : state.error ? (
          <Callout
            tone="danger"
            title="Could not load this HCP"
            action={
              <Button size="sm" onClick={state.retry}>
                Try again
              </Button>
            }
          >
            {/unknown hcp_id/i.test(state.error) ? `This link points to an HCP that is not in this data (id ${hcpId ?? ''}).` : state.error}
          </Callout>
        ) : (
          <HeadSkeleton />
        )}
      </div>
      {detail ? (
        <div className={state.loading ? 'hcp-body is-stale' : 'hcp-body'}>
          <HcpBody detail={detail} scope={scope} meta={app.meta} weights={weights} ms={state.ms} />
        </div>
      ) : !state.error ? (
        <BodySkeleton />
      ) : null}
    </Drawer>
  );
}

function HcpHead({ detail, scope, meta }: { detail: HcpDetail; scope: Scope; meta: DataMeta }) {
  const { row, breakdown } = detail;
  const brand = productName(meta, scope.brand);
  const segment = SEGMENT_BY_KEY[row.segment];
  return (
    <>
      <div className="hcp-head__tags">
        <Tag kind={SEGMENT_KIND[row.segment]}>{segment?.label ?? row.segment}</Tag>
        <span className="hcp-head__observed">
          Observed {scope.year - 1} to {scope.year}, not a prediction
        </span>
      </div>
      <dl className="hcp-stats">
        <div className="hcp-stat">
          <dt>Score</dt>
          <dd>
            <TierBadge tier={row.tier} score={fmtScore(row.score)} title={`Score ${fmtScore(row.score)} of 10, tier ${row.tier}`} />
          </dd>
        </div>
        <div className="hcp-stat">
          <dt>Rank</dt>
          <dd className="num">{row.rank > 0 ? ordinal(row.rank) : 'Not ranked'}</dd>
        </div>
        <div className="hcp-stat">
          <dt>
            {brand} claims {scope.year}
          </dt>
          <dd>
            <span className="num">{claimsText(row.b1)}</span>{' '}
            <Delta value={row.b1 - row.b0} label={`since ${scope.year - 1}`} className="hcp-stat__delta" />
          </dd>
        </div>
        <div className="hcp-stat">
          <dt>{brand} share</dt>
          <dd>
            <span className="num">{pct(row.s1)}</span> <Delta value={row.ds} format={(v) => pts(v)} label={`since ${scope.year - 1}`} className="hcp-stat__delta" />
          </dd>
        </div>
      </dl>
      <p className="hcp-head__note" data-testid="hcp-rank-note">
        {breakdown.rankNote}
      </p>
    </>
  );
}

function HcpBody({ detail, scope, meta, weights, ms }: { detail: HcpDetail; scope: Scope; meta: DataMeta; weights: Weights; ms: number | null }) {
  const { row, breakdown } = detail;
  const brand = productName(meta, scope.brand);
  const years = meta.years;
  const yearIndex = years.indexOf(scope.year);
  const first = years[0] ?? scope.year;
  const last = years[years.length - 1] ?? scope.year;
  const reason = row.reason;
  const source = meta.sources.prescriber;

  const series = detail.history.map((h) => ({
    id: `p${h.productId}`,
    label: productName(meta, h.productId),
    color: productColor(h.productId, scope.brand),
    values: years.map((y) => h.byYear.find((b) => b.year === y)?.claims ?? 0),
  }));
  const classValues = years.map((y) => detail.classByYear.find((c) => c.year === y)?.claims ?? 0);
  const competitors = series.length - 1;
  const historySummary = `Claims per year at this HCP, ${first} to ${last}: ${series
    .map((s) => `${s.label} ${int(s.values[0] ?? 0)} in ${first} and ${int(s.values[s.values.length - 1] ?? 0)} in ${last}`)
    .join('; ')}. Years under ${REPORTING_FLOOR} claims show as 0.`;
  const classSummary = `GLP-1 claims at this HCP: ${years.map((y, i) => `${int(classValues[i] ?? 0)} in ${y}`).join(', ')}.`;

  return (
    <>
      <section className="hcp-section" aria-labelledby="hcp-reason-title" data-testid="hcp-reason">
        <h3 id="hcp-reason-title" className="hcp-section__title">
          Why see this HCP
        </h3>
        <div className={`hcp-reason hcp-reason--${reason.kind}`}>
          <div className="hcp-reason__head">
            <Tag kind={reason.kind} size="sm">
              {KIND_LABEL[reason.kind]}
            </Tag>
            <p className="hcp-reason__title">{reason.title}</p>
          </div>
          <p className="hcp-reason__text">{reason.text}</p>
        </div>
      </section>

      <section className="hcp-section">
        <FactorBars
          score={breakdown.score}
          tier={breakdown.tier}
          groups={breakdown.groups}
          title="Score breakdown"
          subtitle={`Each factor is a percentile or share from 0 to 100, compared with ${lowerFirst(breakdown.peerGroup)}.`}
          note={
            sameWeights(weights, DEFAULT_WEIGHTS)
              ? 'Default weights. An approved change in What if would change them here and in the call plan.'
              : 'Approved weights from What if, used here and in the call plan.'
          }
          testId="hcp-breakdown"
        />
      </section>

      <section className="hcp-section">
        <LineChart
          title={competitors > 0 ? `${brand} and ${competitors === 1 ? 'its top competitor' : `its top ${competitors} competitors`}` : `${brand} at this HCP`}
          subtitle={`Claims per year at this HCP. Under ${REPORTING_FLOOR} claims shows as 0.`}
          summary={historySummary}
          x={years}
          series={series}
          format={int}
          highlightIndex={yearIndex >= 0 ? yearIndex : undefined}
          height={220}
          bare
          testId="hcp-history"
        />
      </section>

      <section className="hcp-section">
        <LineChart
          title="GLP-1 claims at this HCP"
          subtitle={`All ${meta.products.length} GLP-1 products, claims per year`}
          summary={classSummary}
          x={years}
          series={[{ id: 'class', label: 'GLP-1 claims', color: BAR_COLOR, values: classValues }]}
          format={int}
          axisFormat={(v) => (Math.abs(v) >= 10000 ? compact(v) : int(v))}
          highlightIndex={yearIndex >= 0 ? yearIndex : undefined}
          height={180}
          bare
          testId="hcp-class"
        />
      </section>

      <p className="hcp-sources" data-testid="hcp-sources">
        Source: {source?.title ?? 'Medicare Part D Prescribers by Provider and Drug'}, {first} to {last},{' '}
        {source?.publisher ?? 'CMS'}. The score uses {scope.year - 1} and {scope.year}. CMS does not report an HCP and
        drug with under {REPORTING_FLOOR} claims in a year, so those count as 0 here.{' '}
        {source?.url ? (
          <a href={source.url} target="_blank" rel="noreferrer">
            Dataset
            <Icon name="external" size={12} className="hcp-sources__icon" />
            <span className="visually-hidden"> (opens in a new tab)</span>
          </a>
        ) : null}
        {ms !== null ? <span className="hcp-sources__ms"> Loaded in {fmtMs(ms)} in this browser.</span> : null}
      </p>
    </>
  );
}

function lowerFirst(s: string): string {
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function CopyLink() {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (status === 'idle') return;
    const t = window.setTimeout(() => setStatus('idle'), 5000);
    return () => window.clearTimeout(t);
  }, [status]);
  return (
    <div className="hcp-footer">
      <span className="hcp-footer__status" role="status">
        {status === 'copied'
          ? 'Link copied. It opens this HCP with the same brand, year and territory.'
          : status === 'failed'
            ? 'Could not copy. Copy the address from the address bar.'
            : ''}
      </span>
      <Button
        icon={status === 'copied' ? 'check' : 'copy'}
        data-testid="hcp-copy-link"
        onClick={async () => setStatus((await copyText(window.location.href)) ? 'copied' : 'failed')}
      >
        Copy link
      </Button>
    </div>
  );
}

function HeadSkeleton() {
  return (
    <div className="hcp-skeleton" role="status" aria-label="Loading the HCP">
      <div className="row">
        <Skeleton width={110} height={22} radius={11} />
        <Skeleton width={180} height={14} />
      </div>
      <div className="hcp-stats hcp-stats--skeleton">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="hcp-stat">
            <Skeleton width="60%" height={12} />
            <Skeleton width="80%" height={22} />
          </div>
        ))}
      </div>
      <Skeleton width="90%" />
    </div>
  );
}

function BodySkeleton() {
  return (
    <div className="hcp-body hcp-body--skeleton" aria-hidden="true">
      <section className="hcp-section">
        <Skeleton width="40%" height={16} />
        <div className="hcp-skeleton__block">
          <SkeletonText lines={3} label="Loading the reason" />
        </div>
      </section>
      <section className="hcp-section">
        <Skeleton width="35%" height={16} />
        <div className="hcp-skeleton__rows">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} height={18} />
          ))}
        </div>
      </section>
      <section className="hcp-section">
        <Skeleton width="45%" height={16} />
        <Skeleton height={180} radius={6} />
      </section>
    </div>
  );
}
