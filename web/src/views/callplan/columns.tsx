/** Columns of the call plan table, and the cells they render. Card roles drive the layout under 640 px. */
import type { ReactNode } from 'react';
import type { CallPlanRow } from '../../../../src/engine/types';
import { Sparkline } from '../../components/charts/Sparkline';
import type { Column, SortState } from '../../components/Table';
import { Tag, TierBadge } from '../../components/Tag';
import { productColor } from '../../lib/colors';
import { KIND_LABEL } from '../../lib/definitions';
import { int, pct, pts, score as fmtScore } from '../../lib/format';
import { claimsText, Delta, placeText } from '../hcp/bits';
import type { PlanSort } from './usePlanPages';

/** Column id to the engine's sort, and the one direction the engine sorts it in. */
export const SORT_BY_COLUMN: Record<string, { sort: PlanSort; dir: 'asc' | 'desc' }> = {
  rank: { sort: 'rank', dir: 'asc' },
  score: { sort: 'score', dir: 'desc' },
  b: { sort: 'brandClaims', dir: 'desc' },
  share: { sort: 'shareChange', dir: 'desc' },
  c: { sort: 'classClaims', dir: 'desc' },
};

export function sortStateFor(sort: PlanSort): SortState {
  const entry = Object.entries(SORT_BY_COLUMN).find(([, v]) => v.sort === sort);
  return entry ? { id: entry[0], dir: entry[1].dir } : { id: 'rank', dir: 'asc' };
}

function TwoLine({ main, sub }: { main: ReactNode; sub: ReactNode }) {
  return (
    <span className="cp-num">
      <span className="cp-num__main">{main}</span>
      <span className="cp-num__sub">{sub}</span>
    </span>
  );
}

export function WhyCell({ row }: { row: CallPlanRow }) {
  const r = row.reason;
  return (
    <div className="why">
      <div className="why__head">
        <Tag kind={r.kind} size="sm">
          {KIND_LABEL[r.kind]}
        </Tag>
        <span className="why__title">{r.title}</span>
      </div>
      <p className="why__text">{r.text}</p>
    </div>
  );
}

export function planColumns(o: {
  brandName: string;
  brandId: number;
  years: number[];
  year: number;
  /** show the 2019 to 2024 sparkline column */
  trend: boolean;
}): Column<CallPlanRow>[] {
  const prev = o.year - 1;
  const since = `since ${prev}`;
  const first = o.years[0];
  const last = o.years[o.years.length - 1];
  const highlight = o.years.indexOf(o.year);
  const cols: Column<CallPlanRow>[] = [
    {
      id: 'rank',
      header: 'Rank',
      title: 'Call order: the score plus what the next call is worth for the HCP\'s segment',
      width: '60px',
      align: 'right',
      sortable: true,
      defaultDir: 'asc',
      card: 'meta',
      render: (r) => <span className="cp-rank">{int(r.rank)}</span>,
    },
    {
      id: 'score',
      header: 'Score',
      title: 'Opportunity score from 0 to 10, with its tier (A is 7.5 and up)',
      width: '84px',
      sortable: true,
      card: 'meta',
      render: (r) => <TierBadge tier={r.tier} score={fmtScore(r.score)} title={`Score ${fmtScore(r.score)} of 10, tier ${r.tier}`} />,
    },
    {
      id: 'hcp',
      header: 'HCP',
      width: 'minmax(150px, 1fr)',
      card: 'title',
      render: (r) => (
        <span className="cell-2">
          <span className="cell-2__main">
            <code>{r.pid}</code>
          </span>
          <span className="cell-2__sub" title={`${r.specialty} · ${placeText(r)}`}>
            {r.specialty} · {placeText(r)}
          </span>
        </span>
      ),
    },
    {
      id: 'why',
      header: 'Why see this HCP',
      width: 'minmax(240px, 2.6fr)',
      render: (r) => <WhyCell row={r} />,
    },
    {
      id: 'b',
      header: `${o.brandName} claims`,
      title: `${o.brandName} claims in ${o.year}, and the change ${since}`,
      width: '112px',
      align: 'right',
      sortable: true,
      render: (r) => <TwoLine main={claimsText(r.b1)} sub={<Delta value={r.b1 - r.b0} label={since} />} />,
    },
    {
      id: 'share',
      header: 'Share',
      title: `${o.brandName} share of the HCP's GLP-1 claims in ${o.year}, and the change in points ${since}. Sorting puts the largest gain first.`,
      width: '96px',
      align: 'right',
      sortable: true,
      render: (r) => <TwoLine main={pct(r.s1)} sub={<Delta value={r.ds} format={(v) => pts(v)} label={since} />} />,
    },
    {
      id: 'c',
      header: 'GLP-1 claims',
      title: `Claims of all GLP-1 products in ${o.year}, and the change ${since}`,
      width: '108px',
      align: 'right',
      sortable: true,
      render: (r) => <TwoLine main={int(r.c1)} sub={<Delta value={r.c1 - r.c0} label={since} />} />,
    },
  ];
  if (o.trend) {
    cols.push({
      id: 'trend',
      header: `${first} to ${last}`,
      title: `${o.brandName} claims per year, ${first} to ${last}; the dot marks ${o.year}`,
      width: '120px',
      render: (r) => (
        <Sparkline
          values={r.spark}
          labels={o.years}
          label={`${o.brandName} claims`}
          highlight={highlight >= 0 ? highlight : undefined}
          accent={productColor(o.brandId, o.brandId)}
          width={96}
          height={24}
        />
      ),
    });
  }
  return cols;
}
