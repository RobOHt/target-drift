/**
 * Diagnostics: the session query log (label, time, rows, SQL), latency p50 and p95, feature flag toggles,
 * and the data version and build id. Reads the Db log directly, so it works with or without the engine.
 */
import { useMemo, useRef, useState } from 'react';
import type { QueryStat } from '../../../src/engine/db';
import { BUILD_ID, useApp } from '../app-context';
import { Button } from '../components/Button';
import { Drawer } from '../components/Drawer';
import { EmptyState } from '../components/EmptyState';
import { FLAG_INFO, FLAG_KEYS, hasOverrides, resetFlags, setFlag, useFlags } from '../flags';
import { dateTime, int, ms, time } from '../lib/format';
import { useInterval } from '../lib/hooks';
import { summarize } from '../lib/stats';

const SHOW = 100;

export function DiagnosticsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const app = useApp();
  const flags = useFlags();
  // The log is a plain, bounded array the Db appends to; poll its newest entry while the drawer is open.
  const [version, setVersion] = useState(0);
  const seen = useRef('');
  useInterval(
    () => {
      const log = app.db.log;
      const sig = `${log.length}:${log[log.length - 1]?.at ?? 0}`;
      if (sig !== seen.current) {
        seen.current = sig;
        setVersion((v) => v + 1);
      }
    },
    1000,
    open,
  );

  const { entries, stats } = useMemo(() => {
    const log: QueryStat[] = [...app.db.log];
    return { entries: log.reverse().slice(0, SHOW), stats: summarize(log.map((q) => q.ms)) };
    // `version` forces a re-read of the mutable log array.
  }, [app.db.log, version, open]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Diagnostics"
      subtitle={`Data ${app.meta.version} · build ${BUILD_ID}`}
      width={560}
      testId="diagnostics"
    >
      <section aria-labelledby="diag-queries" className="stack">
        <div className="row">
          <h3 id="diag-queries" className="spacer">
            Session queries
          </h3>
          <Button size="sm" variant="ghost" icon="refresh" onClick={() => setVersion((v) => v + 1)}>
            Refresh
          </Button>
        </div>
        <dl className="perf-grid diag-stats" aria-label="Query latency">
          <Stat label="Queries" value={int(stats.count)} />
          <Stat label="p50" value={ms(stats.p50)} />
          <Stat label="p95" value={ms(stats.p95)} />
          <Stat label="Total" value={ms(stats.total)} />
        </dl>
        {entries.length === 0 ? (
          <EmptyState compact icon="database" title="No queries yet">
            Queries appear here as the app runs them.
          </EmptyState>
        ) : (
          <ol className="qlog" aria-label={`Newest ${int(entries.length)} queries`}>
            {entries.map((q, i) => (
              <li key={`${q.at}-${i}`} className="qlog__item">
                <div className="qlog__head">
                  <span className="qlog__label">{q.label}</span>
                  <span className="qlog__ms num">{ms(q.ms)}</span>
                </div>
                <div className="qlog__meta">
                  {int(q.rows)} {q.rows === 1 ? 'row' : 'rows'} · {time(q.at)}
                </div>
                <details className="qlog__sql">
                  <summary>SQL</summary>
                  <pre>
                    <code>{q.sql.trim()}</code>
                  </pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="diag-flags" className="stack section">
        <div className="row">
          <h3 id="diag-flags" className="spacer">
            Feature flags
          </h3>
          <Button size="sm" variant="ghost" onClick={resetFlags} disabled={!hasOverrides()}>
            Reset to defaults
          </Button>
        </div>
        <p className="small muted">
          Saved in this browser. A link can set them too, for example <code>?ff=ask:off,upload:on</code>.
        </p>
        <ul className="flags">
          {FLAG_KEYS.map((k) => (
            <li key={k} className="flags__item">
              <div className="flags__text">
                <span id={`flag-${k}`} className="flags__label">
                  {FLAG_INFO[k].label}
                </span>
                <span id={`flag-${k}-d`} className="flags__desc">
                  {FLAG_INFO[k].description}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                className="switch"
                aria-checked={flags[k]}
                aria-labelledby={`flag-${k}`}
                aria-describedby={`flag-${k}-d`}
                data-testid={`flag-${k}`}
                onClick={() => setFlag(k, !flags[k])}
              />
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="diag-build" className="stack section">
        <h3 id="diag-build">Build</h3>
        <dl className="dl-grid">
          <dt>Data version</dt>
          <dd>
            <code>{app.meta.version}</code>
          </dd>
          <dt>Data built</dt>
          <dd>{dateTime(app.meta.builtAt)}</dd>
          <dt>App build</dt>
          <dd>
            <code>{BUILD_ID}</code>
          </dd>
          <dt>Analytics engine</dt>
          <dd>{app.engine ? 'Connected' : (app.engineReason ?? 'Not connected')}</dd>
          <dt>Load time</dt>
          <dd>{ms(app.timings.totalMs)}</dd>
        </dl>
      </section>
    </Drawer>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="diag-stat">
      <dt>{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}
