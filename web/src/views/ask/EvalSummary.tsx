/**
 * Data & method, "How Ask was evaluated": reads ./evals.json at run time (written by `npm run eval` into
 * web/public). The file is optional; without it the section says so in one line. Every figure comes from
 * the file. Fields are read defensively, so a renamed field shows "n/a" instead of breaking the page.
 *
 * Expected shape (eval/run.ts): { generatedAt, dataVersion, runs, sets: [{ set, label, counts,
 * deterministic: { routingAccuracy: { n, d, rate }, ... latencyMs: { p50, p95 } }, llm: { model, ... } | null }] }
 */
import '../../styles/views/ask.css';
import { type ReactNode, useEffect, useState } from 'react';
import { useApp } from '../../app-context';
import { date, int, ms, pct1 } from '../../lib/format';

type Json = Record<string, unknown>;

function at(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Json)[key];
  }
  return cur;
}

function num(obj: unknown, path: string): number | null {
  const v = at(obj, path);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

interface Ratio {
  n: number | null;
  d: number | null;
  rate: number | null;
}

/** `{ n, d, rate }` or a bare rate. */
function ratio(obj: unknown, path: string): Ratio | null {
  const v = at(obj, path);
  if (typeof v === 'number' && Number.isFinite(v)) return { n: null, d: null, rate: v };
  if (!v || typeof v !== 'object') return null;
  const n = num(v, 'n');
  const d = num(v, 'd');
  const rate = num(v, 'rate') ?? (n !== null && d ? n / d : null);
  return { n, d, rate };
}

function showRatio(r: Ratio | null): ReactNode {
  if (!r || r.rate === null) return 'n/a';
  return (
    <>
      <span className="evals__rate">{pct1(r.rate)}</span>
      {r.n !== null && r.d !== null ? <span className="evals__nd"> {int(r.n)} of {int(r.d)}</span> : null}
    </>
  );
}

interface SetResult {
  id: string;
  label: string;
  questions: number | null;
  det: unknown;
  llm: unknown;
}

function readSets(json: unknown): SetResult[] {
  const sets = at(json, 'sets');
  if (Array.isArray(sets) && sets.some((s) => s && typeof s === 'object')) {
    return sets
      .filter((s): s is Json => !!s && typeof s === 'object')
      .map((s) => ({
        id: typeof s.set === 'string' ? s.set : 'set',
        label: typeof s.label === 'string' ? s.label : '',
        questions: num(s, 'counts.questions'),
        det: s.deterministic ?? null,
        llm: s.llm ?? null,
      }));
  }
  return [];
}

type Load = { state: 'loading' } | { state: 'missing' } | { state: 'ready'; json: Json; sets: SetResult[] };

const ROWS: { key: string; label: string; llm: boolean }[] = [
  { key: 'routingAccuracy', label: 'Routed right: answer kind, skill and parameters', llm: true },
  { key: 'refusalRecall', label: 'Out of scope questions refused', llm: true },
  { key: 'refusalPrecision', label: 'Refusals that were right to refuse', llm: true },
  { key: 'paraphraseConsistency', label: 'Paraphrase groups with one answer', llm: true },
  { key: 'determinism', label: 'Same answer on every run', llm: true },
  { key: 'groundingPassRate', label: 'Narrative numbers traced to the data', llm: false },
];

export function EvalSummary() {
  const { meta } = useApp();
  const [load, setLoad] = useState<Load>({ state: 'loading' });

  useEffect(() => {
    let live = true;
    fetch('./evals.json', { cache: 'no-cache' })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const json: unknown = await r.json();
        if (!json || typeof json !== 'object') throw new Error('not an object');
        const sets = readSets(json);
        if (!sets.length) throw new Error('no sets');
        if (live) setLoad({ state: 'ready', json: json as Json, sets });
      })
      .catch(() => {
        if (live) setLoad({ state: 'missing' });
      });
    return () => {
      live = false;
    };
  }, []);

  if (load.state === 'loading') return <p className="small muted">Reading the evaluation summary.</p>;
  if (load.state === 'missing') {
    return (
      <p className="small muted" data-testid="evals-missing">
        The evaluation summary is not part of this build. <code>npm run eval</code> writes it, with the full report in{' '}
        <code>docs/evals/report.md</code>.
      </p>
    );
  }

  const { json, sets } = load;
  const runs = num(json, 'runs');
  const version = typeof json.dataVersion === 'string' ? json.dataVersion : null;
  const generated = typeof json.generatedAt === 'string' ? json.generatedAt : null;
  const total = sets.reduce((s, x) => s + (x.questions ?? 0), 0);
  const blind = sets.find((s) => s.id === 'blind');
  const model = sets.map((s) => at(s.llm, 'model')).find((m): m is string => typeof m === 'string');

  return (
    <div className="stack evals" data-testid="evals">
      <p className="prose small">
        {int(total)} questions in {sets.length === 1 ? 'one set' : `${int(sets.length)} sets`}
        {runs !== null ? `, each asked ${int(runs)} times` : ''}, answered by the code the app runs, in node on the shipped
        data{version ? ` (version ${version})` : ''}
        {generated ? `, ${date(generated)}` : ''}. The same questions also went through a language model router
        {model ? ` (${model})` : ''}, offline, for comparison only; no model is in the app&apos;s decision path.
        {version && version !== meta.version ? ` This build ships data ${meta.version}, so figures may differ slightly.` : ''}
      </p>
      {blind ? <BlindHeadline set={blind} /> : null}
      {sets.map((s) => (
        <SetTable key={s.id} set={s} />
      ))}
      <p className="small muted">
        Routing counts a question right only when the answer kind, the skill and every parameter the question pins down
        match. Grounding checks that each number in a narrative resolves to the skill&apos;s result; it does not apply to
        the model, which only routes. The full report is <code>docs/evals/report.md</code> in the repository.
      </p>
    </div>
  );
}

function BlindHeadline({ set }: { set: SetResult }) {
  const rules = ratio(set.det, 'routingAccuracy');
  const model = ratio(set.llm, 'routingAccuracy');
  const rulesMs = num(set.det, 'latencyMs.p50');
  const modelMs = num(set.llm, 'latencyMs.p50');
  const det = ratio(set.det, 'determinism');
  if (!rules || rules.rate === null) return null;
  return (
    <p className="evals__headline" data-testid="evals-headline">
      On questions written by someone who never saw the rules, the rules routed <strong>{pct1(rules.rate)}</strong> right
      {model && model.rate !== null ? (
        <>
          {' '}
          and the language model <strong>{pct1(model.rate)}</strong>
        </>
      ) : null}
      .
      {rulesMs !== null ? (
        <>
          {' '}
          The rules give a whole answer in <strong>{ms(rulesMs)}</strong> (median, in node)
          {modelMs !== null ? (
            <>
              ; the model takes <strong>{ms(modelMs)}</strong> only to route
            </>
          ) : null}
          .
        </>
      ) : null}
      {det && det.rate !== null ? (
        <>
          {' '}
          The rules gave the same answer on every run for <strong>{pct1(det.rate)}</strong> of the questions.
        </>
      ) : null}
    </p>
  );
}

const SET_NAME: Record<string, string> = { hand: 'Hand set', blind: 'Blind set' };

function setName(id: string): string {
  return SET_NAME[id] ?? `${id.charAt(0).toUpperCase()}${id.slice(1)} set`;
}

/** The label says who wrote the questions, either as a sentence or as a fragment ("another agent, who ..."). */
function setAuthor(label: string): string | null {
  if (!label) return null;
  return /^[a-z]/.test(label) ? `Written by ${label}.` : label;
}

function SetTable({ set }: { set: SetResult }) {
  const hasLlm = !!set.llm && typeof set.llm === 'object';
  const p50 = num(set.det, 'latencyMs.p50');
  const p95 = num(set.det, 'latencyMs.p95');
  const lp50 = num(set.llm, 'latencyMs.p50');
  const lp95 = num(set.llm, 'latencyMs.p95');
  return (
    <div className="evals__set" data-testid={`evals-set-${set.id}`}>
      <h3 className="sub-title evals__set-title">
        {setName(set.id)}
        {set.questions !== null ? <span className="muted"> ({int(set.questions)} questions)</span> : null}
      </h3>
      {setAuthor(set.label) ? <p className="small muted evals__set-by">{setAuthor(set.label)}</p> : null}
      <div className="table-scroll">
        <table className="stable evals__table">
          <caption className="visually-hidden">{setName(set.id)}: results by router</caption>
          <thead>
            <tr>
              <th scope="col">Check</th>
              <th scope="col" className="num">
                Rules, in the app
              </th>
              {hasLlm ? (
                <th scope="col" className="num">
                  Language model, offline
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row.label}</th>
                <td className="num">{showRatio(ratio(set.det, row.key))}</td>
                {hasLlm ? <td className="num">{row.llm ? showRatio(ratio(set.llm, row.key)) : 'does not apply'}</td> : null}
              </tr>
            ))}
            <tr>
              <th scope="row">Time per question, median and p95</th>
              <td className="num">{p50 !== null ? `${ms(p50)}, ${ms(p95)}` : 'n/a'}</td>
              {hasLlm ? <td className="num">{lp50 !== null ? `${ms(lp50)}, ${ms(lp95)}` : 'n/a'}</td> : null}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
