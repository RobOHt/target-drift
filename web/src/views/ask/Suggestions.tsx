/** Suggested questions by persona (Brand, Sales, Analytics, Ops), from the catalog in src/advisor. */
import type { Persona } from '../../../../src/advisor';
import { Tabs } from '../../components/Tabs';

export const PERSONAS: readonly { id: Persona; label: string; blurb: string }[] = [
  { id: 'Brand', label: 'Brand', blurb: 'Share, losses and where prescribing concentrates.' },
  { id: 'Sales', label: 'Sales', blurb: 'Who to see next in the territory, and why.' },
  { id: 'Analytics', label: 'Analytics', blurb: 'Slippage, reweighting and list decay.' },
  { id: 'Ops', label: 'Ops', blurb: 'How current the target list is, and what it misses.' },
];

export function Suggestions({
  questions,
  persona,
  onPersona,
  onAsk,
}: {
  questions: Record<Persona, string[]>;
  persona: Persona;
  onPersona: (p: Persona) => void;
  onAsk: (q: string) => void;
}) {
  const info = PERSONAS.find((p) => p.id === persona) ?? PERSONAS[0]!;
  return (
    <section className="card suggest" aria-labelledby="suggest-title" data-testid="ask-suggestions">
      <h2 id="suggest-title" className="card__title">
        Suggested questions
      </h2>
      <Tabs label="Questions for" items={PERSONAS.map((p) => ({ id: p.id, label: p.label }))} value={persona} onChange={(v) => onPersona(v as Persona)} size="sm">
        <p className="suggest__blurb small muted">{info.blurb}</p>
        <ul className="suggest__list">
          {questions[persona].map((q) => (
            <li key={q}>
              <button type="button" className="suggest__q" onClick={() => onAsk(q)} data-testid="suggested-question">
                {q}
              </button>
            </li>
          ))}
        </ul>
      </Tabs>
    </section>
  );
}
