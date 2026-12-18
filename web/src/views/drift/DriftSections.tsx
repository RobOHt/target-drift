/** The parts of a drift report: KPI tiles, the list breakdown, where the lost volume went, and the stories. */
import type { MouseEvent } from 'react';
import type { DataMeta, DriftReport, DriftStory } from '../../../../src/engine/types';
import { type BarDatum, BarChart } from '../../components/charts/BarChart';
import { StackedBar } from '../../components/charts/StackedBar';
import { EmptyState } from '../../components/EmptyState';
import { KpiTile } from '../../components/KpiTile';
import { OTHER_COLOR, productColor, TIER_COLOR } from '../../lib/colors';
import { REPORTING_FLOOR } from '../../lib/definitions';
import { compact, int, pct, plural, pts } from '../../lib/format';
import { productName } from '../../state/store';
import { Delta, placeText } from '../hcp/bits';
import { opensInPlace } from '../hcp/useHcpParam';
import { decileName } from './listParams';

/** How many competitors get their own bar before the rest fold into "Other products". */
const MAX_PRODUCT_BARS = 6;

/** List status colors: one blue ordinal ramp, darkest for kept (validated with the dataviz script, --ordinal). */
const STATUS_COLOR = { kept: TIER_COLOR.A.fill, fellOut: TIER_COLOR.B.fill, lapsed: TIER_COLOR.C.fill };

export interface ReportContext {
  meta: DataMeta;
  brandName: string;
  /** "the 2022 list" or "your list" */
  listName: string;
  upload: boolean;
}

const signedCompact = (n: number) => (n > 0 ? `+${compact(n)}` : compact(n));

function share(n: number, of: number): number {
  return of > 0 ? n / of : 0;
}

export function DriftKpis({ r, ctx }: { r: DriftReport; ctx: ReportContext }) {
  const B = ctx.brandName;
  const Y = r.year;
  const gap = r.listCapture - r.currentCapture;
  return (
    <div className="drift-kpis" data-testid="drift-kpis">
      <KpiTile
        label={ctx.upload ? 'HCPs on your list' : 'HCPs on the list'}
        value={int(r.listSize)}
        note={ctx.upload ? 'Matched to the data, in this territory' : `${decileName(r.minDecile)} in ${r.baseYear ?? ''}`}
        testId="kpi-list-size"
      />
      <KpiTile
        label={ctx.upload ? `On the ${Y} list` : 'Still on the list'}
        value={int(r.kept)}
        unit={`${pct(share(r.kept, r.listSize))} of the list`}
        note={`The same rule, applied to ${Y}, keeps them`}
        testId="kpi-kept"
      />
      <KpiTile
        label="Fell out"
        value={int(r.fellOut)}
        unit={`${pct(share(r.fellOut, r.listSize))} of the list`}
        note={`Still write ${B} in ${Y}, below the cut`}
        testId="kpi-fell-out"
      />
      <KpiTile
        label="Lapsed"
        value={int(r.lapsed)}
        unit={`${pct(share(r.lapsed, r.listSize))} of the list`}
        note={`Under ${REPORTING_FLOOR} ${B} claims in ${Y}`}
        testId="kpi-lapsed"
      />
      <KpiTile
        label={`Share of ${Y} ${B} volume`}
        value={pct(r.listCapture)}
        delta={{
          text: pts(gap),
          direction: gap > 0.0005 ? 'up' : gap < -0.0005 ? 'down' : 'flat',
          good: gap >= 0,
          versus: `vs ${pct(r.currentCapture)} for the ${Y} list`,
        }}
        testId="kpi-capture"
      />
      <KpiTile
        label="Missing from the list"
        value={int(r.missingCurrent)}
        unit="HCPs"
        note={`On the ${Y} list, not on ${ctx.listName}: ${pct(r.missingCurrentCapture)} of ${Y} ${B} volume`}
        testId="kpi-missing"
      />
    </div>
  );
}

export function ListBreakdown({ r, ctx }: { r: DriftReport; ctx: ReportContext }) {
  const B = ctx.brandName;
  const Y = r.year;
  const label = ctx.upload ? 'Your list' : `${r.baseYear} list`;
  const summary = `Of ${plural(r.listSize, 'HCP')} on ${ctx.listName}, ${pct(share(r.kept, r.listSize))} are on the ${Y} list, ${pct(
    share(r.fellOut, r.listSize),
  )} fell out and ${pct(share(r.lapsed, r.listSize))} lapsed.`;
  return (
    <div className="drift-card" data-testid="drift-stack">
      <StackedBar
        title={ctx.upload ? `Your list against the ${Y} list` : `What happened to the ${r.baseYear} list by ${Y}`}
        subtitle={`${plural(r.listSize, 'HCP')}, each counted once`}
        summary={summary}
        keys={[
          { key: 'kept', label: 'Still on the list', color: STATUS_COLOR.kept },
          { key: 'fellOut', label: 'Fell out', color: STATUS_COLOR.fellOut },
          { key: 'lapsed', label: 'Lapsed', color: STATUS_COLOR.lapsed },
        ]}
        rows={[{ id: 'list', label, values: { kept: r.kept, fellOut: r.fellOut, lapsed: r.lapsed } }]}
        rowHeader="List"
        showSummary
      />
      <dl className="drift-defs">
        <div>
          <dt>Still on the list</dt>
          <dd>
            Also on the list the same rule builds from {Y} volume ({decileName(r.minDecile).toLowerCase()}).
          </dd>
        </div>
        <div>
          <dt>Fell out</dt>
          <dd>
            Still wrote {B} in {Y}, but too little to make that list.
          </dd>
        </div>
        <div>
          <dt>Lapsed</dt>
          <dd>
            Under {REPORTING_FLOOR} {B} claims in {Y}, the level CMS does not report{ctx.upload ? ', including HCPs who never wrote it' : ''}.
          </dd>
        </div>
      </dl>
    </div>
  );
}

export function WentTo({ r, ctx }: { r: DriftReport; ctx: ReportContext }) {
  const B = ctx.brandName;
  const from = r.baseYear ?? r.year - 1;
  if (r.decliners === 0) {
    return (
      <div className="chart" data-testid="drift-went">
        <h3 className="chart__title">Where the lost volume went</h3>
        <EmptyState compact icon="chart" title={`No HCP on ${ctx.listName} wrote less ${B}`}>
          {`Every HCP on ${ctx.listName} wrote as much ${B} in ${r.year} as in ${from} or more.`}
        </EmptyState>
      </div>
    );
  }
  const sorted = [...r.wentTo].sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  const own = sorted.slice(0, MAX_PRODUCT_BARS);
  const rest = sorted.slice(MAX_PRODUCT_BARS);
  const restChange = rest.reduce((a, w) => a + w.change, 0);
  const restHcps = rest.reduce((a, w) => a + w.hcps, 0);
  const data: BarDatum[] = [
    {
      id: 'brand',
      label: B,
      value: -r.lostClaims,
      color: productColor(r.brand, r.brand),
      note: `lost at ${plural(r.decliners, 'HCP')}`,
    },
    ...own
      .sort((a, b) => b.change - a.change)
      .map((w) => ({
        id: `p${w.productId}`,
        label: productName(ctx.meta, w.productId),
        value: w.change,
        color: productColor(w.productId, r.brand),
        note: w.hcps > 0 ? `top gainer at ${plural(w.hcps, 'HCP')}` : undefined,
      })),
  ];
  if (rest.length && restChange !== 0) {
    data.push({
      id: 'other',
      label: `${rest.length} other ${rest.length === 1 ? 'product' : 'products'}`,
      value: restChange,
      color: OTHER_COLOR,
      note: restHcps > 0 ? `top gainer at ${plural(restHcps, 'HCP')}` : undefined,
    });
  }
  const gainers = r.wentTo.filter((w) => w.change > 0).slice(0, 2);
  const summary =
    `At the ${plural(r.decliners, 'HCP')} on ${ctx.listName} whose ${B} claims fell from ${from} to ${r.year}, ${B} lost ${int(r.lostClaims)} claims` +
    (gainers.length
      ? ` while ${gainers.map((g, i) => `${productName(ctx.meta, g.productId)} ${i === 0 ? 'gained ' : ''}${int(g.change)}`).join(' and ')}.`
      : ' and no competitor gained.');
  return (
    <BarChart
      title="Where the lost volume went"
      subtitle={`Claim change from ${from} to ${r.year} at the ${plural(r.decliners, 'HCP')} on ${ctx.listName} who wrote less ${B}`}
      summary={summary}
      showSummary
      data={data}
      format={signedCompact}
      labelHeader="Product"
      valueHeader={`Claim change, ${from} to ${r.year}`}
      noteHeader="Note"
      testId="drift-went"
    />
  );
}

export function StoryList({
  title,
  subtitle,
  stories,
  kind,
  hrefFor,
  onOpen,
  testId,
  empty,
}: {
  title: string;
  subtitle: string;
  stories: DriftStory[];
  kind: 'lost' | 'missing';
  hrefFor: (hcpId: number) => string;
  onOpen: (hcpId: number) => void;
  testId: string;
  empty: string;
}) {
  return (
    <section className="drift-card drift-stories" aria-labelledby={`${testId}-t`} data-testid={testId}>
      <h3 id={`${testId}-t`} className="chart__title">
        {title}
      </h3>
      <p className="chart__subtitle">{subtitle}</p>
      {stories.length === 0 ? (
        <p className="drift-stories__empty">{empty}</p>
      ) : (
        <ol className="drift-stories__list">
          {stories.map((s) => (
            <li key={s.hcpId}>
              <a
                className="story"
                href={hrefFor(s.hcpId)}
                data-testid="story"
                onClick={(e: MouseEvent<HTMLAnchorElement>) => {
                  if (!opensInPlace(e)) return;
                  e.preventDefault();
                  onOpen(s.hcpId);
                }}
              >
                <span className="story__top">
                  <code className="story__pid">{s.pid}</code>
                  <span className="story__where">
                    {s.specialty} · {placeText(s)}
                  </span>
                  <span className="story__num">
                    {kind === 'lost' ? <Delta value={s.bNow - s.bBase} label="claims" /> : <span className="num">{int(s.bNow)}</span>}
                  </span>
                </span>
                <span className="story__text">{s.text}</span>
              </a>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
