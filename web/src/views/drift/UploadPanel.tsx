/**
 * "Your own list": NPIs pasted or read from a CSV or text file are matched in this browser with
 * `engine.matchNpis` (checked, hashed with SHA-256 on this device, matched against the shipped hash list),
 * so they never leave the browser. The matched hcp ids go to sessionStorage (saveUploadedList) and the
 * link gets `list=upload`. The sample button builds a list from random hcp ids, without any NPI.
 */
import { type ChangeEvent, useId, useRef, useState } from 'react';
import { attributeConditions, int as sqlInt } from '../../../../src/engine/sql';
import type { Engine, Scope } from '../../../../src/engine/types';
import { Button } from '../../components/Button';
import { Callout } from '../../components/Callout';
import { Icon } from '../../components/Icon';
import { saveUploadedList } from '../../lib/actions';
import { REPORTING_FLOOR } from '../../lib/definitions';
import { bytes, int, ms as fmtMs, plural } from '../../lib/format';

export const SAMPLE_SIZE = 500;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface MatchSummary {
  label: string;
  /** NPIs read from the input (10 digit numbers), before removing repeats */
  read: number;
  repeats: number;
  matched: number;
  unmatched: number;
  invalid: number;
  ms: number;
  /** a random sample: no NPIs were read */
  sample?: boolean;
}

/** Every 10 digit number in any CSV or text, in order. */
export function extractNpis(text: string): string[] {
  return text.match(/(?<!\d)\d{10}(?!\d)/g) ?? [];
}

export function UploadPanel({
  engine,
  scope,
  npiFileBytes,
  summary,
  onMatched,
  firstYear,
  current,
}: {
  engine: Engine;
  scope: Scope;
  /** the list the report shows now, if any */
  current: { label: string; size: number } | null;
  /** first data year, for the "not found" note */
  firstYear: number;
  /** size of the hashed NPI list that is loaded on the first match */
  npiFileBytes: number | null;
  summary: MatchSummary | null;
  onMatched: (summary: MatchSummary) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<null | 'match' | 'sample'>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function match(raw: string, label: string) {
    const npis = extractNpis(raw);
    if (!npis.length) {
      setError('No 10 digit numbers found. Paste NPIs one per line, or choose a CSV or text file that has them.');
      return;
    }
    setBusy('match');
    setError(null);
    const t0 = performance.now();
    try {
      const res = await engine.matchNpis(npis);
      const repeats = npis.length - new Set(npis).size;
      const s: MatchSummary = {
        label,
        read: npis.length,
        repeats,
        matched: res.matched.length,
        unmatched: res.unmatched.length,
        invalid: res.invalid.length,
        ms: performance.now() - t0,
      };
      if (res.matched.length) saveUploadedList({ hcpIds: res.matched, label });
      onMatched(s);
    } catch (e) {
      setError(`Could not match the NPIs: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }

  async function sample() {
    setBusy('sample');
    setError(null);
    const t0 = performance.now();
    try {
      // Random HCPs with GLP-1 claims in the analysis year or the year before, in the current territory.
      const where = [
        ...attributeConditions({ region: scope.region, state: scope.state, city: scope.city, specialtyGroup: scope.specialtyGroup }),
        `hcp_id IN (SELECT hcp_id FROM fact WHERE "year" IN (${sqlInt(scope.year - 1)}, ${sqlInt(scope.year)}))`,
      ].join(' AND ');
      const rows = await engine.sql<{ hcp_id: number }>(
        `SELECT hcp_id::INTEGER AS hcp_id FROM hcp WHERE ${where} ORDER BY random() LIMIT ${sqlInt(SAMPLE_SIZE)}`,
        'random sample list',
      );
      const ids = rows.map((r) => Number(r.hcp_id));
      const label = `${plural(ids.length, 'random HCP')} from this data`;
      saveUploadedList({ hcpIds: ids, label });
      onMatched({ label, read: 0, repeats: 0, matched: ids.length, unmatched: 0, invalid: 0, ms: performance.now() - t0, sample: true });
    } catch (e) {
      setError(`Could not pick a sample: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setError(`${file.name} is ${bytes(file.size)}. Lists up to ${bytes(MAX_FILE_BYTES)} are read here.`);
      return;
    }
    await match(await file.text(), file.name);
  }

  return (
    <div className="upload" data-testid="upload-panel">
      <Callout tone="neutral" title="NPIs never leave this browser">
        Each NPI is checked (10 digits and its check digit), hashed with SHA-256 on this device, and matched against
        the hashed list that came with the app{npiFileBytes ? ` (${bytes(npiFileBytes)}, loaded on the first match)` : ''}.
        Nothing is uploaded, and the matched list stays in this tab only.
      </Callout>

      <div className="upload__grid">
        <div className="upload__paste">
          <label htmlFor={`${id}-npis`} className="field__label">
            Paste NPIs
          </label>
          <p id={`${id}-hint`} className="field__hint">
            Any layout works: every 10 digit number is read as an NPI.
          </p>
          <textarea
            id={`${id}-npis`}
            className="upload__textarea"
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-describedby={`${id}-hint`}
            placeholder="One NPI per line, or the rows of a CSV"
            spellCheck={false}
            data-testid="upload-textarea"
          />
          <div className="upload__actions">
            <Button variant="primary" onClick={() => void match(text, 'Pasted list')} disabled={busy !== null || !text.trim()} data-testid="upload-match">
              {busy === 'match' ? 'Matching' : 'Match NPIs'}
            </Button>
            <input
              ref={fileRef}
              id={`${id}-file`}
              type="file"
              accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values"
              className="visually-hidden"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => void onFile(e)}
              data-testid="upload-file"
            />
            <Button icon="table" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
              Choose a CSV or text file
            </Button>
          </div>
        </div>
        <div className="upload__sample">
          <p className="upload__or">No list at hand?</p>
          <Button onClick={() => void sample()} disabled={busy !== null} data-testid="upload-random">
            {busy === 'sample' ? 'Picking HCPs' : `Try it with ${int(SAMPLE_SIZE)} random HCPs from this data`}
          </Button>
          <p className="field__hint">Picked at random from HCPs with GLP-1 claims in {scope.year - 1} or {scope.year} in this territory. No NPIs are used.</p>
        </div>
      </div>

      <div aria-live="polite" className="upload__status">
        {busy === 'match' ? <p className="small muted">Checking and hashing the NPIs in this browser.</p> : null}
        {error ? (
          <Callout tone="danger" title="Nothing matched yet">
            {error}
          </Callout>
        ) : summary ? (
          <MatchResult summary={summary} firstYear={firstYear} current={current} />
        ) : current ? (
          <div className="upload__result" data-testid="upload-current">
            <p>
              <Icon name="check" size={16} /> Checking your list: <strong>{current.label}</strong>, {plural(current.size, 'HCP')}.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MatchResult({
  summary: s,
  firstYear,
  current,
}: {
  summary: MatchSummary;
  firstYear: number;
  current: { label: string; size: number } | null;
}) {
  if (s.sample) {
    return (
      <div className="upload__result" data-testid="upload-result">
        <p>
          <Icon name="check" size={16} /> Your list: <strong>{s.label}</strong>, picked in {fmtMs(s.ms)}.
        </p>
      </div>
    );
  }
  return (
    <div className="upload__result" data-testid="upload-result">
      <p>
        <Icon name={s.matched ? 'check' : 'info'} size={16} /> {s.label}: read {plural(s.read, 'NPI')}
        {s.repeats ? `, ${plural(s.repeats, 'repeat')} removed` : ''}, matched in {fmtMs(s.ms)}.
        {!s.matched && current ? ` None matched, so the report still shows ${current.label}.` : ''}
      </p>
      <dl className="upload__counts">
        <div>
          <dt>Matched</dt>
          <dd className="num">{int(s.matched)}</dd>
        </div>
        <div>
          <dt>Not found in the GLP-1 data</dt>
          <dd className="num">{int(s.unmatched)}</dd>
        </div>
        <div>
          <dt>Invalid</dt>
          <dd className="num">{int(s.invalid)}</dd>
        </div>
      </dl>
      <p className="field__hint">
        Not found: a valid NPI with no GLP-1 product at {REPORTING_FLOOR} or more claims in any year since {firstYear}.
        Invalid: not 10 digits with a valid check digit.
      </p>
    </div>
  );
}
