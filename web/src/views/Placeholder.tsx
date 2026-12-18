/** Holding pages for the views that need the analytics engine (built in phase 2). */
import { useApp } from '../app-context';
import type { FlagKey } from '../flags';
import { EmptyState } from '../components/EmptyState';
import { Tag } from '../components/Tag';
import { int } from '../lib/format';
import { territoryFromScope, territoryLabel } from '../lib/territory';
import type { ViewId } from '../state/route';
import { productName, useStore } from '../state/store';

const COPY: Partial<Record<ViewId, { title: string; lede: string }>> = {
  drift: {
    title: 'Drift',
    lede: 'How fast a static target list goes stale: pick a list built in a past year, see what those HCPs did since, and who the list misses today.',
  },
  'call-plan': {
    title: 'Call plan',
    lede: 'A ranked list for the territory with a 0 to 10 opportunity score, an observed segment, a reason to see each HCP, and a score you can take apart.',
  },
  'what-if': {
    title: 'What if',
    lede: 'Reweight the score, see how many HCPs change tier and why, and send the change for approval.',
  },
  ask: {
    title: 'Ask',
    lede: 'Plain language questions answered by fixed, tested skills. The same question gives the same answer, with the SQL that produced it.',
  },
};

export function PageHeader({ title, lede, eyebrow }: { title: string; lede?: string; eyebrow?: string }) {
  return (
    <div className="page-header">
      <div className="page-header__text">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1 className="page-title" tabIndex={-1} data-page-title>
          {title}
        </h1>
        {lede ? <p className="page-lede">{lede}</p> : null}
      </div>
    </div>
  );
}

export function ScopeTags() {
  const { state, meta, territories } = useStore();
  const s = state.scope;
  return (
    <div className="scope-line" aria-label="Current scope">
      <Tag tone="info">{productName(meta, s.brand)}</Tag>
      <Tag>
        {s.year} compared with {s.year - 1}
      </Tag>
      <Tag>{territoryLabel(territoryFromScope(s), territories.stateName)}</Tag>
      {s.specialtyGroup ? <Tag>{s.specialtyGroup}</Tag> : null}
    </div>
  );
}

export function PlaceholderView({ view }: { view: ViewId }) {
  const app = useApp();
  const store = useStore();
  const copy = COPY[view] ?? { title: 'View', lede: '' };
  return (
    <div data-testid={`view-${view}`}>
      <PageHeader title={copy.title} lede={copy.lede} />
      <ScopeTags />
      <div className="card" style={{ marginTop: 'var(--sp-6)' }}>
        <EmptyState
          icon="chart"
          title={app.engine ? `${copy.title} is being built` : `${copy.title} needs the analytics engine`}
          action={
            <a className="btn btn--secondary" href={store.hrefFor('data')}>
              Read the data and method
            </a>
          }
        >
          {app.engine
            ? 'The engine is connected. This view arrives in the next build.'
            : `The data is loaded: ${int(app.meta.rows)} rows for ${int(app.meta.hcps)} prescribers. The segments, scores and drift that this view shows come from the analytics engine, which is not part of this build yet.`}
        </EmptyState>
      </div>
    </div>
  );
}

export function ViewOff({ label, flag }: { label: string; flag: FlagKey }) {
  const store = useStore();
  return (
    <div data-testid="view-off">
      <PageHeader title={label} />
      <div className="card">
        <EmptyState
          icon="flag"
          title={`${label} is turned off`}
          action={
            <a className="btn btn--secondary" href={store.hrefFor('drift')}>
              Go to Drift
            </a>
          }
        >
          A feature flag hides this view. Turn it back on in Diagnostics, or open a link with{' '}
          <code>?ff={flag}:on</code>.
        </EmptyState>
      </div>
    </div>
  );
}

export function NotFound({ path }: { path: string }) {
  const store = useStore();
  return (
    <div data-testid="view-not-found">
      <PageHeader title="Page not found" />
      <div className="card">
        <EmptyState
          icon="search"
          title={`There is no view at #/${path}`}
          action={
            <a className="btn btn--primary" href={store.hrefFor('drift')}>
              Go to Drift
            </a>
          }
        >
          The link may be old or mistyped. Your brand, year and territory are kept.
        </EmptyState>
      </div>
    </div>
  );
}
