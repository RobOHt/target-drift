/** Loading screen with real progress for each boot step, and a calm error screen with retry. */
import { useEffect, useRef, useState } from 'react';
import type { BootState, BootStep } from '../lib/boot';
import { bytes, int, ms } from '../lib/format';
import { Button } from '../components/Button';
import { Callout } from '../components/Callout';
import { Icon } from '../components/Icon';
import { Logo } from './Logo';

function useElapsed(startedAt: number, running: boolean): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(id);
  }, [running]);
  return Math.max(0, now - startedAt);
}

const STEP_HELP: Record<BootStep['id'], string> = {
  engine: 'DuckDB compiled to WebAssembly, served from this site',
  data: 'Medicare Part D GLP-1 prescribing, 2019 to 2024',
  tables: 'Parquet copied into in-memory tables',
  analytics: 'Segments, scores and drift',
};

function StepIcon({ status }: { status: BootStep['status'] }) {
  if (status === 'active') return <span className="spinner" aria-hidden="true" />;
  if (status === 'done') return <Icon name="check" size={14} strokeWidth={2.25} />;
  if (status === 'error') return <Icon name="close" size={12} strokeWidth={2.25} />;
  if (status === 'skipped') return <Icon name="chevron-right" size={12} strokeWidth={2.25} />;
  return <span className="dot dot--none" aria-hidden="true" />;
}

const STATUS_TEXT: Record<BootStep['status'], string> = {
  waiting: 'waiting',
  active: 'in progress',
  done: 'done',
  skipped: 'skipped',
  error: 'failed',
};

function StepRow({ step }: { step: BootStep }) {
  const hasBytes = step.total !== undefined && step.total > 0;
  const fraction = hasBytes ? Math.min(1, (step.loaded ?? 0) / (step.total ?? 1)) : 0;
  let right = '';
  if (step.status === 'done' || step.status === 'skipped') right = step.ms !== undefined ? ms(step.ms) : '';
  else if (step.status === 'active' && hasBytes) right = `${Math.round(fraction * 100)}%`;
  const showBar = step.status === 'active';
  return (
    <li className="boot-step" data-status={step.status} data-testid={`boot-step-${step.id}`}>
      <span className="boot-step__icon">
        <StepIcon status={step.status} />
      </span>
      <span className="boot-step__label">
        {step.label}
        <span className="visually-hidden">, {STATUS_TEXT[step.status]}</span>
      </span>
      <span className="boot-step__right">{right}</span>
      <span className="boot-step__detail">
        {step.status === 'skipped' && step.detail
          ? step.detail
          : hasBytes
            ? step.status === 'done'
              ? `${bytes(step.total)}. ${STEP_HELP[step.id]}.`
              : `${bytes(step.loaded ?? 0)} of ${bytes(step.total)}${step.detail ? `. ${step.detail}` : ''}`
            : step.detail ?? STEP_HELP[step.id]}
      </span>
      {showBar ? (
        <span className="boot-step__bar">
          {hasBytes && fraction < 1 ? (
            <span
              className="progress"
              role="progressbar"
              aria-label={`${step.label} download`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(fraction * 100)}
            >
              <span className="progress__fill" style={{ width: `${fraction * 100}%` }} />
            </span>
          ) : (
            <span className="progress progress--indeterminate" role="progressbar" aria-label={step.label}>
              <span className="progress__fill" />
            </span>
          )}
        </span>
      ) : null}
      {step.id === 'data' && step.files && step.status === 'active' ? (
        <ul className="boot__files boot-step__detail" aria-label="Files">
          {step.files.map((f) => (
            <li key={f.name}>
              <span>{f.name}</span>
              <span className="num">
                {f.done ? `${bytes(f.total)}, done` : `${bytes(f.loaded)} of ${bytes(f.total)}`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function LoadingScreen({ state }: { state: BootState }) {
  const elapsed = useElapsed(state.startedAt, state.status === 'loading');
  const meta = state.meta;
  const done = state.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  // Announce step completions, not every byte.
  const [announce, setAnnounce] = useState('');
  const lastDone = useRef(0);
  useEffect(() => {
    if (done !== lastDone.current) {
      lastDone.current = done;
      const last = [...state.steps].reverse().find((s) => s.status === 'done' || s.status === 'skipped');
      if (last) setAnnounce(`${last.label} ${last.status === 'done' ? 'ready' : 'skipped'}.`);
    }
  }, [done, state.steps]);

  return (
    <div className="boot" data-testid="boot-loading">
      <main className="boot__card" aria-labelledby="boot-title" aria-busy="true">
        <div className="boot__brand brandmark">
          <Logo size={28} />
          <span>Target Drift</span>
        </div>
        <h1 id="boot-title" className="boot__title">
          Loading the data into your browser
        </h1>
        <p className="boot__lede">
          {meta
            ? `${int(meta.rows)} Medicare Part D rows for ${int(meta.hcps)} prescribers, ${meta.years[0]} to ${meta.latestYear}. Every number is computed here; nothing you do is sent anywhere.`
            : 'Public Medicare Part D prescribing data for the GLP-1 class. Every number is computed here; nothing you do is sent anywhere.'}
        </p>
        <ol className="boot__steps">
          {state.steps.map((s) => (
            <StepRow key={s.id} step={s} />
          ))}
        </ol>
        <div className="boot__foot">
          <span>
            Step {Math.min(done + 1, state.steps.length)} of {state.steps.length}
          </span>
          <span className="num">Elapsed {ms(elapsed)}</span>
        </div>
        <div className="visually-hidden" aria-live="polite">
          {announce}
        </div>
      </main>
    </div>
  );
}

export function ErrorScreen({ state, onRetry }: { state: BootState; onRetry: () => void }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const step = state.steps.find((s) => s.id === state.error?.step);
  return (
    <div className="boot" data-testid="boot-error">
      <main className="boot__card" aria-labelledby="boot-error-title">
        <div className="boot__brand brandmark">
          <Logo size={28} />
          <span>Target Drift</span>
        </div>
        <h1 id="boot-error-title" className="boot__title" tabIndex={-1} ref={ref}>
          The app could not finish loading
        </h1>
        <p className="boot__lede">
          Nothing was lost. This is usually a dropped connection or a browser setting, and trying again often works.
        </p>
        <div style={{ marginTop: 'var(--sp-5)' }}>
          <Callout tone="danger" title={step ? `${step.label} failed` : 'Loading failed'}>
            {state.error?.message ?? 'Unknown error.'}
          </Callout>
        </div>
        <ol className="boot__steps">
          {state.steps.map((s) => (
            <StepRow key={s.id} step={s} />
          ))}
        </ol>
        <p className="boot__error-detail">
          Target Drift needs a recent Chrome, Edge, Firefox or Safari with WebAssembly and Web Workers turned on. If
          the problem stays, a private window rules out an old cached copy of the data.
        </p>
        <div className="boot__actions">
          <Button variant="primary" icon="refresh" onClick={onRetry} data-testid="boot-retry">
            Try again
          </Button>
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Reload the page
          </Button>
        </div>
      </main>
    </div>
  );
}
