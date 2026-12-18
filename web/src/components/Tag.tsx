import type { ReactNode } from 'react';
import type { ReasonKind, Tier } from '../../../src/engine/types';
import { TIER_COLOR } from '../lib/colors';

export type TagTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** A static label. With `kind`, it carries a segment kind color and dot; with `tone`, a status. */
export function Tag({
  kind,
  tone,
  children,
  title,
  size = 'md',
}: {
  kind?: ReasonKind;
  tone?: TagTone;
  children: ReactNode;
  title?: string;
  size?: 'sm' | 'md';
}) {
  const cls = kind ? `tag tag--kind-${kind}` : `tag tag--${tone ?? 'neutral'}`;
  return (
    <span className={`${cls} tag--${size}`} title={title}>
      {kind ? <span className={`dot dot--${kind}`} aria-hidden="true" /> : null}
      <span className="tag__text">{children}</span>
    </span>
  );
}

/** Tier A to D on the ordinal ramp, with the score beside it when given. */
export function TierBadge({ tier, score, title }: { tier: Tier; score?: string; title?: string }) {
  const c = TIER_COLOR[tier];
  return (
    <span className="tier" title={title ?? `Tier ${tier}`}>
      {score !== undefined ? <span className="tier__score num">{score}</span> : null}
      <span className="tier__badge" style={{ background: c.fill, color: c.text }} aria-label={`tier ${tier}`}>
        {tier}
      </span>
    </span>
  );
}
