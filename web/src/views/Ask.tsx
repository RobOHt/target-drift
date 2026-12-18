/**
 * Ask (SPEC 5, 6): plain language questions answered by fixed, tested skills. Suggested questions by persona,
 * an input, and answer cards, newest first, kept for the session. `q` in the link asks on load, so a link
 * opens with its answer; asking from the page writes the question back into the link.
 */
import '../styles/views/ask.css';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { type Persona, suggestedQuestions } from '../../../src/advisor';
import type { AskContext } from '../../../src/engine/types';
import { useApp } from '../app-context';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { useActiveWeights } from '../lib/approvals';
import { int } from '../lib/format';
import { useStore } from '../state/store';
import { AnswerCard } from './ask/AnswerCard';
import { stripBold } from './ask/RichText';
import { askQuestion, clearSession, deepLink, type AskEntry, runInQueue, useAskSession } from './ask/session';
import { Suggestions } from './ask/Suggestions';
import { PageHeader, ScopeTags } from './Placeholder';

const LEDE =
  'Plain language questions answered by fixed, tested skills over the public data. The same question gives the same answer, with the numbers, a chart, the sources and the SQL that produced it.';

let rememberedPersona: Persona = 'Brand';

function tidy(q: string): string {
  return q.replace(/\s+/g, ' ').trim();
}

export function AskView() {
  const app = useApp();
  const store = useStore();
  const { meta, engine } = app;
  const { scope, params } = store.state;
  const weights = useActiveWeights();
  const entries = useAskSession();
  const [text, setText] = useState('');
  const [persona, setPersonaState] = useState<Persona>(rememberedPersona);
  const [topPid, setTopPid] = useState<string | undefined>(undefined);
  const [announce, setAnnounce] = useState('');
  const ctx = useMemo<AskContext>(() => ({ scope, weights }), [scope, weights]);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const { setParams } = store;

  const setPersona = (p: Persona) => {
    rememberedPersona = p;
    setPersonaState(p);
  };

  // Warm the feature table for the scope, then find the top of the call plan, which gives the Sales persona a
  // real HCP to ask about. Both run in the question queue, so an answer's own timing never includes them.
  const scopeKey = JSON.stringify([scope, weights]);
  useEffect(() => {
    if (!engine) return;
    let live = true;
    setTopPid(undefined);
    const { scope: s, weights: w } = ctxRef.current;
    runInQueue(() => engine.callPlan({ scope: s, weights: w, limit: 1 })).then(
      (r) => {
        if (live) setTopPid(r.rows[0]?.pid);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [engine, scopeKey]);

  const suggestions = useMemo(() => suggestedQuestions(ctx, meta, topPid), [ctx, meta, topPid]);

  const reveal = (key: string, focus: boolean) => {
    requestAnimationFrame(() => {
      const el = document.getElementById(`answer-${key}`);
      if (!el) return;
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      if (focus) el.focus({ preventScroll: true });
    });
  };

  /** Ask now, in the current context. `focus` moves focus to the new card (for buttons inside the list). */
  const submit = (raw: string, focus = false) => {
    const question = tidy(raw);
    if (!question || !engine) return;
    deepLink.handled = question;
    setParams({ q: question }, 'replace');
    const key = askQuestion(engine, question, ctxRef.current);
    reveal(key, focus);
  };

  // A link with `q` asks once when it arrives.
  useEffect(() => {
    const q = tidy(params.q ?? '');
    if (!q || !engine || deepLink.handled === q) return;
    deepLink.handled = q;
    askQuestion(engine, q, ctxRef.current);
  }, [params.q, engine]);

  // Tell screen readers when an answer lands.
  const seen = useRef<Map<string, AskEntry['status']>>(new Map());
  useEffect(() => {
    let message = '';
    for (const e of entries) {
      const before = seen.current.get(e.key);
      if (before === 'pending' && e.status !== 'pending') {
        const a = e.answer;
        message =
          e.status === 'error' || !a
            ? `The question "${e.question}" did not finish.`
            : a.kind === 'refusal'
              ? `Not answered: ${a.refusal?.reason ?? stripBold(a.narrative)}`
              : `Answered: ${e.question}`;
      }
      seen.current.set(e.key, e.status);
    }
    if (message) setAnnounce(message);
  }, [entries]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(text);
    setText('');
  };

  const done = entries.filter((e) => e.status !== 'pending').length;
  const working = entries.some((e) => e.status === 'pending');

  return (
    <div data-testid="view-ask">
      <PageHeader title="Ask" lede={LEDE} />
      <ScopeTags />
      <div className="ask">
        <section className="card ask__input" aria-labelledby="ask-label">
          <form onSubmit={onSubmit} className="askform" role="search" aria-label="Ask a question">
            <label id="ask-label" htmlFor="ask-q" className="askform__label">
              Ask a question
            </label>
            <div className="askform__row">
              <input
                id="ask-q"
                className="askform__input"
                type="text"
                value={text}
                onChange={(e) => setText(e.currentTarget.value)}
                placeholder="Type a question"
                autoComplete="off"
                spellCheck
                maxLength={300}
                aria-describedby="ask-hint"
                disabled={!engine}
                data-testid="ask-input"
              />
              <Button type="submit" variant="primary" disabled={!engine || tidy(text) === ''} data-testid="ask-submit">
                Ask
              </Button>
            </div>
            <p id="ask-hint" className="askform__hint small muted">
              Brand, year and territory come from the top bar unless the question names them. Scores use the active
              weights.
            </p>
          </form>
        </section>

        <div className="ask__side">
          <Suggestions questions={suggestions} persona={persona} onPersona={setPersona} onAsk={(q) => submit(q)} />
        </div>

        <section className="ask__answers" aria-labelledby="answers-title" data-testid="ask-answers">
          <div className="ask__answers-head">
            <h2 id="answers-title" className="ask__answers-title">
              Answers {done > 0 ? <span className="ask__count num">{int(done)}</span> : null}
            </h2>
            {working ? (
              <span className="small muted ask__working">
                <span className="spinner" aria-hidden="true" /> Answering
              </span>
            ) : null}
            {entries.length > 0 ? (
              <Button size="sm" variant="ghost" onClick={clearSession} disabled={working} data-testid="ask-clear">
                Clear answers
              </Button>
            ) : null}
          </div>
          {!engine ? (
            <div className="card">
              <EmptyState icon="alert" title="Ask needs the analytics engine">
                {app.engineReason ?? 'The engine did not start, so questions cannot be answered in this session.'}
              </EmptyState>
            </div>
          ) : entries.length === 0 ? (
            <div className="card">
              <EmptyState icon="search" title="No questions yet" compact>
                Type a question or pick a suggestion. Each answer shows its numbers, a small chart, the sources and the SQL
                that produced it, and suggests one next step.
              </EmptyState>
            </div>
          ) : (
            <div className="ask__list">
              {entries.map((e, i) => (
                <AnswerCard
                  key={e.key}
                  entry={e}
                  earlier={e.repeatOf ? (entries.slice(i + 1).find((x) => x.key === e.repeatOf) ?? null) : null}
                  onAsk={(q) => submit(q, true)}
                />
              ))}
            </div>
          )}
        </section>
      </div>
      <div className="visually-hidden" aria-live="polite" data-testid="ask-live">
        {announce}
      </div>
    </div>
  );
}
