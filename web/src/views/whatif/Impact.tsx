/**
 * What the proposed weights do, in numbers from engine.scenario: one sentence, tier A before and after,
 * the weight changes, and the approval step (human review before any change, SPEC 3.7).
 */
import type { Approval, FactorKey, ScenarioResult, Weights } from '../../../../src/engine/types';
import { Button } from '../../components/Button';
import { Callout } from '../../components/Callout';
import { Icon } from '../../components/Icon';
import { TIERS } from '../../lib/colors';
import { FACTORS, withBrand } from '../../lib/definitions';
import { dateTime, int, ms } from '../../lib/format';
import { openApprovals } from '../../lib/open-approvals';
import { changedFactors } from './weights';

export interface Where {
  /** "in Ohio", "nationally", "in Columbus, OH" */
  place: string;
  /** "HCPs" or "Endocrinology HCPs", singular for 1 */
  who: (n: number) => string;
  /** the analysis year */
  year: number;
}

export function tierCounts(matrix: number[][]): { before: number[]; after: number[] } {
  const before = TIERS.map((_, r) => (matrix[r] ?? []).reduce((a, b) => a + b, 0));
  const after = TIERS.map((_, c) => matrix.reduce((a, row) => a + (row[c] ?? 0), 0));
  return { before, after };
}

export function factorName(key: FactorKey, brandName: string): string {
  return withBrand(FACTORS[key].label, brandName);
}

/** One line for the Approvals drawer, which lists every weight change under it. */
export function approvalSummary(r: ScenarioResult, where: Where, from: Weights, to: Weights, brandName: string, presetLabel: string | null): string {
  const top = changedFactors(from, to)[0];
  const what = presetLabel ? `${presetLabel} preset` : top ? `${factorName(top.key, brandName)} ${top.from}% to ${top.to}%` : 'No weight changes';
  const changed = r.up + r.down;
  return `${what}: ${int(changed)} of ${int(r.total)} ${where.who(r.total)} ${where.place} change tier (${int(r.up)} up, ${int(r.down)} down).`;
}

export interface ImpactProps {
  result: ScenarioResult | null;
  stale: boolean;
  error: string | null;
  where: Where;
  brandName: string;
  active: Weights;
  proposed: Weights;
  unchanged: boolean;
  pending: Approval | null;
  /** the latest decided request for exactly these weights, if any */
  decided: Approval | null;
  onSend: () => void;
  /** focus the Open Approvals button once, right after sending */
  justSent: boolean;
}

export function Impact({ result, stale, error, where, brandName, active, proposed, unchanged, pending, decided, onSend, justSent }: ImpactProps) {
  const changes = changedFactors(active, proposed);
  const busy = stale || !result;
  return (
    <section className="card impact" aria-labelledby="impact-title" aria-busy={busy} data-testid="whatif-impact">
      <div className="impact__head">
        <h2 id="impact-title" className="card__title">
          Impact
        </h2>
        {busy && !error ? (
          <span className="impact__busy small muted" data-testid="whatif-updating">
            <span className="spinner" aria-hidden="true" />
            {result ? 'Updating' : 'Scoring every HCP under both weightings'}
          </span>
        ) : result && !error ? (
          <span className="impact__time small muted" data-testid="whatif-ms">
            Rescored in {ms(result.ms)}
          </span>
        ) : null}
      </div>

      {error ? (
        <Callout tone="danger" title="The scenario did not run" live>
          {error}
        </Callout>
      ) : null}

      {result ? (
        <div className={stale ? 'impact__body is-stale' : 'impact__body'}>
          {/* One live region that stays mounted, so screen readers hear each new result. */}
          <div aria-live="polite" aria-atomic="true">
            <Headline result={result} where={where} unchanged={unchanged} />
          </div>
          {!unchanged && changes.length > 0 ? (
            <div className="impact__changes">
              <h3 className="impact__label">Weight changes</h3>
              <ul className="wchanges" data-testid="whatif-changes">
                {changes.map((c) => (
                  <li key={c.key}>
                    <span>{factorName(c.key, brandName)}</span>{' '}
                    <span className="num nowrap">
                      {c.from}% <span aria-hidden="true">&rarr;</span>
                      <span className="visually-hidden">to</span> {c.to}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : !error ? (
        <div className="impact__placeholder" aria-hidden="true">
          <span className="skeleton" style={{ width: '90%', height: 22 }} />
          <span className="skeleton" style={{ width: '60%', height: 14 }} />
        </div>
      ) : null}

      <div className="approve" data-testid="whatif-approval">
        {pending && !unchanged ? (
          <Callout
            tone="info"
            title="Waiting for approval"
            live
            action={
              <Button
                size="sm"
                variant="secondary"
                icon="approvals"
                onClick={() => openApprovals()}
                autoFocus={justSent}
                data-testid="whatif-open-approvals"
              >
                Open Approvals
              </Button>
            }
          >
            <span data-testid="whatif-pending">
              Sent {dateTime(pending.createdAt)}. The call plan keeps the active weights until someone approves this change.
            </span>
          </Callout>
        ) : (
          <div className="approve__row">
            <Button variant="primary" icon="approvals" onClick={onSend} disabled={unchanged || busy || !!error} data-testid="whatif-send">
              Send for approval
            </Button>
            <p className="approve__note small muted" data-testid="whatif-approval-note">
              {unchanged && decided?.status === 'approved' ? (
                <>
                  <Icon name="check" size={14} className="inline-icon" /> Approved {dateTime(decided.decidedAt)}: these weights
                  now drive every score and call plan.{' '}
                </>
              ) : !unchanged && decided?.status === 'rejected' ? (
                `A request with these weights was rejected ${dateTime(decided.decidedAt)}; you can send it again. `
              ) : null}
              Human review before any change: the call plan and every score keep the active weights until someone approves a
              change in Approvals.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function Headline({ result: r, where, unchanged }: { result: ScenarioResult; where: Where; unchanged: boolean }) {
  const { before, after } = tierCounts(r.matrix);
  const changed = r.up + r.down;
  if (r.total === 0) {
    return (
      <p className="impact__headline" data-testid="whatif-headline" data-total={0}>
        No {where.who(2)} {where.place} wrote GLP-1 claims in {where.year}, so there is nobody to rescore.
      </p>
    );
  }
  if (unchanged) {
    return (
      <div>
        <p className="impact__headline" data-testid="whatif-headline" data-total={r.total} data-changed={0}>
          <strong>{int(r.total)}</strong> {where.who(r.total)} {where.place} are scored with the active weights:{' '}
          {TIERS.map((t, i) => (
            <span key={t}>
              <strong>{int(before[i])}</strong> in tier {t}
              {i < TIERS.length - 2 ? ', ' : i === TIERS.length - 2 ? ' and ' : '.'}
            </span>
          ))}
        </p>
        <p className="impact__sub small muted">Move a weight or pick a preset to see who would change tier.</p>
      </div>
    );
  }
  const aBefore = before[0] ?? 0;
  const aAfter = after[0] ?? 0;
  return (
    <div>
      <p className="impact__headline" data-testid="whatif-headline" data-total={r.total} data-changed={changed} data-up={r.up} data-down={r.down}>
        {changed === 0 ? (
          <>
            None of the <strong>{int(r.total)}</strong> {where.who(r.total)} {where.place} change tier: scores move, but none
            crosses a tier cut.
          </>
        ) : (
          <>
            <strong>{int(changed)}</strong> of <strong>{int(r.total)}</strong> {where.who(r.total)} {where.place} change tier:{' '}
            <strong>{int(r.up)}</strong> up, <strong>{int(r.down)}</strong> down.
          </>
        )}
      </p>
      <p className="impact__sub">
        Tier A {aAfter === aBefore ? 'stays at' : aAfter > aBefore ? 'grows from' : 'shrinks from'} <strong className="num">{int(aBefore)}</strong>
        {aAfter === aBefore ? '' : (
          <>
            {' '}
            to <strong className="num">{int(aAfter)}</strong>
          </>
        )}{' '}
        {aAfter === 1 ? 'HCP' : 'HCPs'}.
      </p>
    </div>
  );
}
