/** "Rank is not the score": the boosts come from the engine's model, so the note cannot drift from the SQL. */
import type { MouseEvent, ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { RANK_BOOSTS, SEGMENT_BY_KEY } from '../../lib/definitions';
import { useStore } from '../../state/store';
import { opensInPlace } from '../hcp/useHcpParam';

/** A link to a section of Data & method; it opens the page, then scrolls to the section. */
export function MethodLink({ section, children }: { section: string; children: ReactNode }) {
  const store = useStore();
  const href = store.hrefFor('data');
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!opensInPlace(e)) return;
    e.preventDefault();
    store.navigate('data');
    // The view change scrolls to the top and focuses the page title first; then go to the section.
    window.setTimeout(() => {
      const el = document.getElementById(`dm-${section}`);
      if (!el) return;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'start' });
    }, 150);
  };
  return (
    <a href={href} onClick={onClick}>
      {children}
    </a>
  );
}

/** "Only when ...; otherwise 0." to "only when ..." */
function condition(note: string): string {
  const s = note.replace(/;.*$/, '').replace(/\.$/, '');
  return s.charAt(0).toLowerCase() + s.slice(1);
}

export function RankExplainer() {
  const boosts = RANK_BOOSTS.filter((b) => b.boost > 0);
  return (
    <div className="rank-note" data-testid="rank-explainer">
      <Icon name="info" size={16} className="rank-note__icon" />
      <p>
        <strong>Rank is not the score.</strong> The score rates each HCP from 0 to 10. The rank adds what the next call is
        worth for the HCP&apos;s segment:{' '}
        {boosts.map((b, i) => (
          <span key={b.segment}>
            <span className="nowrap">
              {SEGMENT_BY_KEY[b.segment]?.label.toLowerCase() ?? b.segment} +{b.boost}
            </span>
            {b.note ? ` (${condition(b.note)})` : ''}
            {i < boosts.length - 1 ? ', ' : '. '}
          </span>
        ))}
        <MethodLink section="definitions">How the score and rank work</MethodLink>
      </p>
    </div>
  );
}
