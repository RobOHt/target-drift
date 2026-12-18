import { useId } from 'react';
import { Icon } from './Icon';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectGroup {
  label: string;
  options: SelectOption[];
}

export interface SelectProps {
  label: string;
  /** keep the label for screen readers only */
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  options?: SelectOption[];
  groups?: SelectGroup[];
  size?: 'sm' | 'md';
  disabled?: boolean;
  hint?: string;
  id?: string;
  className?: string;
  /** layout: label above (stacked) or beside (inline) */
  layout?: 'stacked' | 'inline' | 'inset';
  testId?: string;
}

/** A native select, styled. Native keeps full keyboard and screen reader support on every platform. */
export function Select({
  label,
  hideLabel,
  value,
  onChange,
  options,
  groups,
  size = 'md',
  disabled,
  hint,
  id,
  className,
  layout = 'stacked',
  testId,
}: SelectProps) {
  const autoId = useId();
  const selectId = id ?? `sel-${autoId}`;
  const hintId = hint ? `${selectId}-hint` : undefined;
  return (
    <div className={['field', `field--${layout}`, className ?? ''].filter(Boolean).join(' ')}>
      <label htmlFor={selectId} className={hideLabel ? 'visually-hidden' : 'field__label'}>
        {label}
      </label>
      <div className={`select select--${size}`}>
        <select
          id={selectId}
          value={value}
          disabled={disabled}
          aria-describedby={hintId}
          data-testid={testId}
          onChange={(e) => onChange(e.target.value)}
        >
          {options?.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
          {groups?.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options.map((o) => (
                <option key={o.value} value={o.value} disabled={o.disabled}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <Icon name="chevron-down" className="select__chevron" />
      </div>
      {hint ? (
        <p id={hintId} className="field__hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
