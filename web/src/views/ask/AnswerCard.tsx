/**
 * One answer card (SPEC 5): the question, the progress line with its measured time, the narrative, the
 * visual, notes, sources, the answer id, the SQL, the suggested next step and follow ups. Refusals and help
 * answers have their own bodies. All text is rendered as text nodes.
 */
import { useId, useState } from 'react';
import { SKILLS } from '../../../../src/advisor';
import { scopeLabel } from '../../../../src/engine/narrate';
import { DEFAULT_WEIGHTS, type Answer, type NextStep, type RefusalCategory, type Scope, type Weights } from '../../../../src/engine/types';
import type { MatrixData } from '../../../../src/advisor';
import { useApp } from '../../app-context';
import { tierMoves } from '../../components/charts/TierMatrix';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { Tag } from '../../components/Tag';
import { hrefForAction } from '../../lib/actions';
import { addApproval, sameWeights, useApprovals } from '../../lib/approvals';
import { dateTime, int, ms as fmtMs } from '../../lib/format';
import { openApprovals } from '../../lib/open-approvals';
import { territoryFromScope, territoryLabel } from '../../lib/territory';
import { productName } from '../../state/store';
import { changedFactors } from '../whatif/weights';
import { factorName } from '../whatif/Impact';
import { AnswerVisualView } from './AnswerVisual';
import { RichText, stripBold } from './RichText';
import type { AskEntry } from './session';

export const ID_EXPLAINED = 'Same question, same answer: a hash of the skill, its parameters and the data version.';

const REFUSAL_LABEL: Record<RefusalCategory, string> = {
  new_rx: 'No new prescription measures',
  payer: 'No payer or channel data',
  future_year: 'No data after the latest year',
  identity: 'No names or NPIs',
  patient: 'No patient level data',
  other_class: 'GLP-1 class only',
  price: 'No price or cost data',
  unknown: 'Outside what Ask covers',
};

export interface AnswerCardProps {
  entry: AskEntry;
  /** the earlier card with the same answer id, while it is still on the page */
  earlier: AskEntry | null;
  onAsk: (question: string) => void;
}

export function AnswerCard({ entry, earlier, onAsk }: AnswerCardProps) {
  const app = useApp();
  const a = entry.answer;
  const qid = useId();
  const kind = entry.status === 'done' && a ? a.kind : entry.status;
  const brand = typeof a?.call?.params.brand === 'number' ? a.call.params.brand : entry.scope.brand;
  // An answer names the scope its skill ran in (the question can override the top bar); anything else names
  // the context it was asked in.
  const answered = a?.kind === 'answer' && a.call ? callScope(a, entry.scope) : null;
  const shown = answered ?? entry.scope;
  const where = territoryLabel(territoryFromScope(shown), app.territories.stateName);
  const customWeights = !sameWeights(entry.weights, DEFAULT_WEIGHTS);

  return (
    <article
      className={`answer answer--${kind}`}
      id={`answer-${entry.key}`}
      aria-labelledby={qid}
      aria-busy={entry.status === 'pending'}
      tabIndex={-1}
      data-testid="answer"
      data-kind={kind}
      data-answer-id={a?.answerId ?? ''}
    >
      <header className="answer__head">
        <h2 id={qid} className="answer__question" data-testid="answer-question">
          {entry.question}
        </h2>
        <p className="answer__context">
          {answered ? 'Answered for' : 'Asked with'} {productName(app.meta, shown.brand)}, {shown.year}, {where}
          {shown.specialtyGroup ? `, ${shown.specialtyGroup}` : ''}
          {customWeights ? ', approved custom weights' : ''}
          {answered ? '' : ' in the top bar'}
        </p>
      </header>

      {entry.status === 'pending' ? (
        <p className="answer__progress answer__progress--busy" role="status">
          <span className="spinner" aria-hidden="true" />
          Working on it
        </p>
      ) : entry.status === 'error' || !a ? (
        <div className="answer__error">
          <p className="answer__progress">
            <Icon name="alert" size={14} /> This question did not finish: {entry.error ?? 'unknown error'}
          </p>
          <Button size="sm" variant="secondary" icon="refresh" onClick={() => onAsk(entry.question)}>
            Ask again
          </Button>
        </div>
      ) : (
        <>
          <p className="answer__progress" data-testid="answer-progress">
            <Icon name={a.kind === 'refusal' ? 'shield' : 'check'} size={14} className="answer__progress-icon" />
            <span>{a.progress}</span>
          </p>
          {a.kind === 'refusal' ? (
            <RefusalBody answer={a} onAsk={onAsk} />
          ) : a.kind === 'help' ? (
            <HelpBody answer={a} />
          ) : (
            <>
              <p className="answer__narrative" data-testid="answer-narrative">
                <RichText text={a.narrative} />
              </p>
              {a.visual ? <AnswerVisualView visual={a.visual} brand={brand} scope={entry.scope} /> : null}
              {a.call?.notes.length ? (
                <ul className="answer__notes" data-testid="answer-notes">
                  {a.call.notes.map((n) => (
                    <li key={n}>
                      <Icon name="info" size={14} className="answer__note-icon" />
                      <span>{n}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
          <p className="answer__sources" data-testid="answer-sources">
            <span className="answer__sources-label">Sources</span> {a.sources}
          </p>
          <IdRow answer={a} repeat={entry.repeatOf !== null} earlier={earlier} />
          {a.sql.length ? <SqlDisclosure sql={a.sql} ms={a.ms} /> : null}
          {a.kind === 'answer' ? <NextStepCard answer={a} entry={entry} /> : null}
          {a.kind !== 'refusal' && a.followUps.length ? <FollowUps questions={a.followUps.slice(0, 3)} onAsk={onAsk} /> : null}
        </>
      )}
    </article>
  );
}

function IdRow({ answer, repeat, earlier }: { answer: Answer; repeat: boolean; earlier: AskEntry | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="answer__idrow">
      <span className="idchip" title={ID_EXPLAINED} data-testid="answer-id">
        <span className="idchip__label">Answer</span> <code className="idchip__code">{answer.answerId}</code>
      </span>
      <button
        type="button"
        className="btn btn--ghost btn--sm btn--icon-only"
        aria-label="What is the answer id?"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="info" size={14} />
      </button>
      {repeat ? (
        <span className="answer__repeat" data-testid="answer-repeat">
          <Tag tone="success" size="sm">
            Same answer as before
          </Tag>
          {earlier ? (
          <a
            href={`#answer-${earlier.key}`}
            className="small"
            onClick={(e) => {
              e.preventDefault();
              const el = document.getElementById(`answer-${earlier.key}`);
              el?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
              el?.focus({ preventScroll: true });
            }}
          >
            See the earlier card
          </a>
          ) : null}
        </span>
      ) : null}
      <p id={id} className="answer__id-help small muted" hidden={!open}>
        {ID_EXPLAINED} Asking again, or asking a paraphrase that means the same, gives this id.
      </p>
    </div>
  );
}

function SqlDisclosure({ sql, ms }: { sql: string[]; ms: number }) {
  // Each statement starts with a "-- label" comment; a comment alone (the feature table it reads) is not a query.
  const statements = sql.filter((s) => s.split(/\r?\n/).some((line) => line.trim() !== '' && !line.trim().startsWith('--')));
  return (
    <details className="answer__sql" data-testid="answer-sql">
      <summary>
        Show SQL <span className="muted">({statements.length === 1 ? '1 statement' : `${int(statements.length)} statements`}, answered in {fmtMs(ms)})</span>
      </summary>
      <ol className="answer__sql-list">
        {sql.map((s, i) => (
          <li key={i}>
            <pre>
              <code>{s}</code>
            </pre>
          </li>
        ))}
      </ol>
    </details>
  );
}

function actionLabel(action: NextStep['action']): string | null {
  switch (action.type) {
    case 'open_call_plan':
      return 'Open call plan';
    case 'open_hcp':
      return 'Open HCP';
    case 'open_drift':
      return 'Open Drift';
    case 'open_what_if':
      return 'Open What if';
    case 'send_for_approval':
      return 'Send for approval';
    case 'none':
      return null;
  }
}

/** The scope a skill call ran in: the asked context, overridden by what the question named. */
function callScope(answer: Answer, fallback: Scope): Scope {
  const p = answer.call?.params ?? {};
  const s: Scope = {
    brand: typeof p.brand === 'number' ? p.brand : fallback.brand,
    year: typeof p.year === 'number' ? p.year : fallback.year,
  };
  const str = (k: string) => (typeof p[k] === 'string' && p[k] ? (p[k] as string) : undefined);
  const city = str('city');
  const state = str('state');
  const region = str('region');
  if (city) s.city = city;
  if (state) s.state = state;
  else if (region) s.region = region;
  const spec = str('specialty');
  if (spec) s.specialtyGroup = spec;
  return s;
}

function NextStepCard({ answer, entry }: { answer: Answer; entry: AskEntry }) {
  const app = useApp();
  const approvals = useApprovals();
  const id = useId();
  const step = answer.nextStep;
  if (!step) return null;
  const action = step.action;
  const scope = callScope(answer, entry.scope);
  const href = hrefForAction(action, entry.scope);
  const label = actionLabel(action);
  const pending =
    action.type === 'send_for_approval'
      ? (approvals.find((x) => x.status === 'pending' && sameWeights(x.from, action.from) && sameWeights(x.to, action.to)) ?? null)
      : null;

  const send = (from: Weights, to: Weights) => {
    const top = changedFactors(from, to)[0];
    const brandName = productName(app.meta, scope.brand);
    const what = top ? `${factorName(top.key, brandName)} ${top.from}% to ${top.to}%` : 'Weight change';
    const matrix = answer.visual?.kind === 'matrix' ? (answer.visual.data as MatrixData).cells : null;
    const m = matrix ? tierMoves(matrix) : null;
    const place = scopeLabel({ region: scope.region, state: scope.state, city: scope.city }, app.meta);
    const impact = m ? `: ${int(m.up + m.down)} of ${int(m.total)} HCPs ${place} change tier (${int(m.up)} up, ${int(m.down)} down)` : '';
    addApproval({ brand: scope.brand, year: scope.year, scope, from: { ...from }, to: { ...to }, summary: `${what}, from Ask${impact}.` });
  };

  return (
    <section className="nextstep" aria-labelledby={id} data-testid="answer-next-step">
      <p id={id} className="nextstep__eyebrow">
        Suggested next step
      </p>
      <div className="nextstep__row">
        <p className="nextstep__label">{step.label}</p>
        {href && label ? (
          <a className="btn btn--primary btn--sm" href={href} data-testid="next-step-action">
            <span className="btn__label">{label}</span>
            <Icon name="chevron-right" size={14} />
          </a>
        ) : action.type === 'send_for_approval' ? (
          pending ? (
            <span className="nextstep__pending" data-testid="next-step-pending">
              <Tag tone="warning" size="sm">
                Pending approval
              </Tag>
              <Button size="sm" variant="secondary" icon="approvals" onClick={() => openApprovals()}>
                Open Approvals
              </Button>
            </span>
          ) : (
            <Button size="sm" variant="primary" icon="approvals" onClick={() => send(action.from, action.to)} data-testid="next-step-action">
              Send for approval
            </Button>
          )
        ) : null}
      </div>
      {action.type === 'send_for_approval' ? (
        <p className="nextstep__note small muted">
          {pending ? `Sent ${dateTime(pending.createdAt)}. ` : ''}Human review before any change: scores and call plans keep the active
          weights until someone approves this in Approvals.
        </p>
      ) : null}
    </section>
  );
}

function FollowUps({ questions, onAsk }: { questions: string[]; onAsk: (q: string) => void }) {
  const id = useId();
  return (
    <div className="followups" role="group" aria-labelledby={id} data-testid="answer-followups">
      <p id={id} className="followups__label">
        Ask a follow-up
      </p>
      <div className="followups__list">
        {questions.map((q) => (
          <button key={q} type="button" className="followup" onClick={() => onAsk(q)}>
            {q}
          </button>
        ))}
      </div>
    </div>
  );
}

function RefusalBody({ answer, onAsk }: { answer: Answer; onAsk: (q: string) => void }) {
  const r = answer.refusal;
  if (!r) return <p className="answer__narrative">{stripBold(answer.narrative)}</p>;
  return (
    <div className="refusal" data-testid="answer-refusal" data-category={r.category}>
      <p className="refusal__title">
        <Tag tone="warning" size="sm">
          Not answered
        </Tag>
        <span>{REFUSAL_LABEL[r.category]}</span>
      </p>
      <p className="refusal__reason" data-testid="refusal-reason">
        {r.reason}
      </p>
      <div className="refusal__alt">
        <p className="refusal__alt-label">Closest question Ask can answer</p>
        <button type="button" className="followup followup--primary" onClick={() => onAsk(r.alternative)} data-testid="refusal-alternative">
          {r.alternative}
        </button>
      </div>
    </div>
  );
}

function HelpBody({ answer }: { answer: Answer }) {
  // A general help answer lists every skill; help for a question that missed one detail starts folded.
  const [all, setAll] = useState(answer.call === null);
  const id = useId();
  return (
    <div className="help" data-testid="answer-help">
      <p className="answer__narrative">
        <RichText text={answer.narrative} />
      </p>
      <button
        type="button"
        className="btn btn--ghost btn--sm help__toggle"
        aria-expanded={all}
        aria-controls={id}
        onClick={() => setAll((v) => !v)}
      >
        <Icon name={all ? 'chevron-down' : 'chevron-right'} size={14} />
        <span className="btn__label">What Ask can answer</span>
      </button>
      <ul id={id} className="help__skills" data-testid="help-skills" hidden={!all}>
        {SKILLS.map((s) => (
          <li key={s.skill}>
            <span className="help__skill">{s.title}</span>
            <span className="help__desc">{s.description}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
