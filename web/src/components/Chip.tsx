import type { ReactNode } from 'react';
import type { ReasonKind } from '../../../src/engine/types';
import { int } from '../lib/format';
import { Icon } from './Icon';

export interface ChipProps {
  label: string;
  selected: boolean;
  onToggle: (selected: boolean) => void;
  count?: number;
  /** colored dot for a segment kind */
  kind?: ReasonKind;
  disabled?: boolean;
  testId?: string;
  title?: string;
}

/** A filter toggle (aria-pressed), optionally with a count and a segment kind dot. */
export function Chip({ label, selected, onToggle, count, kind, disabled, testId, title }: ChipProps) {
  return (
    <button
      type="button"
      className="chip"
      aria-pressed={selected}
      disabled={disabled}
      data-testid={testId}
      title={title}
      onClick={() => onToggle(!selected)}
    >
      {selected ? <Icon name="check" size={14} className="chip__check" /> : null}
      {kind ? <span className={`dot dot--${kind}`} aria-hidden="true" /> : null}
      <span className="chip__label">{label}</span>
      {count !== undefined ? <span className="chip__count num">{int(count)}</span> : null}
    </button>
  );
}

export function ChipGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="chip-group">
      {children}
    </div>
  );
}
