/**
 * Approvals: weight changes sent from What if (SPEC 3.7), kept in this browser. Approving one makes its
 * weights the active weights for scores and call plans.
 */
import { type Approval, DEFAULT_WEIGHTS, type FactorKey, FACTOR_GROUPS, type Weights } from '../../../src/engine/types';
import { useApp } from '../app-context';
import { Button } from '../components/Button';
import { Drawer } from '../components/Drawer';
import { EmptyState } from '../components/EmptyState';
import { Tag, type TagTone } from '../components/Tag';
import { decideApproval, resetActiveWeights, sameWeights, useActiveWeights, useApprovals } from '../lib/approvals';
import { FACTORS, withBrand } from '../lib/definitions';
import { date, dateTime } from '../lib/format';
import { territoryFromScope, territoryLabel } from '../lib/territory';

const STATUS: Record<Approval['status'], { label: string; tone: TagTone }> = {
  pending: { label: 'Pending', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'neutral' },
};

const ORDER: FactorKey[] = FACTOR_GROUPS.flatMap((g) => g.factors);

export function sortApprovals(list: Approval[]): Approval[] {
  return [...list].sort((a, b) => {
    if ((a.status === 'pending') !== (b.status === 'pending')) return a.status === 'pending' ? -1 : 1;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export function ApprovalsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const app = useApp();
  const approvals = useApprovals();
  const active = useActiveWeights();
  const isDefault = sameWeights(active, DEFAULT_WEIGHTS);
  const lastApproved = approvals
    .filter((a) => a.status === 'approved' && sameWeights(a.to, active))
    .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? ''))[0];
  const pending = approvals.filter((a) => a.status === 'pending').length;
  const brandName = (id: number) => app.meta.products.find((p) => p.id === id)?.name ?? `Product ${id}`;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Approvals"
      subtitle={pending > 0 ? `${pending} waiting for a decision` : 'Nothing waiting'}
      width={520}
      testId="approvals"
    >
      <section className="active-weights" aria-labelledby="aw-title">
        <div className="row">
          <h3 id="aw-title" className="spacer">
            Active weights
          </h3>
          {!isDefault ? (
            <Button size="sm" variant="ghost" onClick={resetActiveWeights}>
              Use default weights
            </Button>
          ) : null}
        </div>
        <p className="small muted">
          {isDefault
            ? 'Default weights from the method. Approving a change replaces them for every view.'
            : lastApproved
              ? `From the change approved ${dateTime(lastApproved.decidedAt)}.`
              : 'Custom weights.'}
        </p>
        <WeightList weights={active} />
      </section>

      <section aria-labelledby="ap-title" className="section">
        <h3 id="ap-title" className="approvals__title">
          Requests
        </h3>
        {approvals.length === 0 ? (
          <EmptyState icon="approvals" title="No approval requests yet" compact testId="approvals-empty">
            When someone reweights the score on What if and sends it for approval, the request appears here with
            the change and how many HCPs it moves.
          </EmptyState>
        ) : (
          <ul className="approvals">
            {sortApprovals(approvals).map((a) => {
              const s = STATUS[a.status];
              const changed = ORDER.filter((k) => a.from[k] !== a.to[k]);
              const where = territoryLabel(territoryFromScope(a.scope), app.territories.stateName);
              return (
                <li key={a.id} className="approval" data-testid="approval" data-status={a.status}>
                  <div className="approval__head">
                    <p className="approval__summary">{a.summary}</p>
                    <Tag tone={s.tone}>{s.label}</Tag>
                  </div>
                  <p className="approval__meta">
                    {brandName(a.brand)} · {a.year} · {where} · sent {date(a.createdAt)}
                  </p>
                  {changed.length > 0 ? (
                    <table className="stable approval__changes">
                      <caption className="visually-hidden">Weight changes</caption>
                      <thead>
                        <tr>
                          <th scope="col">Factor</th>
                          <th scope="col" className="num">
                            From
                          </th>
                          <th scope="col" className="num">
                            To
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {changed.map((k) => (
                          <tr key={k}>
                            <th scope="row">{withBrand(FACTORS[k].label, brandName(a.brand))}</th>
                            <td className="num">{a.from[k]}%</td>
                            <td className="num">{a.to[k]}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="small muted">No weight changes.</p>
                  )}
                  {a.status === 'pending' ? (
                    <div className="approval__actions">
                      <Button variant="primary" size="sm" icon="check" onClick={() => decideApproval(a.id, 'approved')}>
                        Approve
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => decideApproval(a.id, 'rejected')}>
                        Reject
                      </Button>
                    </div>
                  ) : (
                    <p className="approval__decided">
                      {s.label} {dateTime(a.decidedAt)}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </Drawer>
  );
}

export function WeightList({ weights }: { weights: Weights }) {
  return (
    <dl className="weights">
      {FACTOR_GROUPS.map((g) => (
        <div key={g.group} className="weights__group">
          <dt className="weights__group-title">{g.group}</dt>
          {g.factors.map((k) => (
            <dd key={k} className="weights__item">
              <span>{withBrand(FACTORS[k].label, 'Brand')}</span>
              <span className="num">{weights[k]}%</span>
            </dd>
          ))}
        </div>
      ))}
    </dl>
  );
}
