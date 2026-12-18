/** Which list to check: a deciles list built in a past year (base year and cut), or the user's own list. */
import { useId, type ReactNode } from 'react';
import type { DataMeta } from '../../../../src/engine/types';
import { Select } from '../../components/Select';
import { baseYears, CUT_OPTIONS, cutLabel, hasWriters } from './listParams';

export type ListMode = 'deciles' | 'upload';

export function DriftControls({
  meta,
  brand,
  brandName,
  year,
  mode,
  onMode,
  allowUpload,
  base,
  onBase,
  cut,
  onCut,
  children,
}: {
  meta: DataMeta;
  brand: number;
  brandName: string;
  year: number;
  mode: ListMode;
  onMode: (m: ListMode) => void;
  allowUpload: boolean;
  base: number;
  onBase: (y: number) => void;
  cut: number;
  onCut: (c: number) => void;
  /** the upload panel, shown in upload mode */
  children?: ReactNode;
}) {
  const id = useId();
  const cuts: number[] = CUT_OPTIONS.includes(cut as (typeof CUT_OPTIONS)[number]) ? [...CUT_OPTIONS] : [cut, ...CUT_OPTIONS].sort((a, b) => a - b);
  return (
    <section className="drift-controls" aria-labelledby={`${id}-t`} data-testid="drift-controls">
      <h2 id={`${id}-t`} className="visually-hidden">
        The list to check
      </h2>
      <div className="drift-controls__row">
        {allowUpload ? (
          <fieldset className="seg-toggle">
            <legend className="field__label">List</legend>
            <div className="seg-toggle__options">
              <label className="seg-toggle__option">
                <input
                  type="radio"
                  name={`${id}-mode`}
                  value="deciles"
                  checked={mode === 'deciles'}
                  onChange={() => onMode('deciles')}
                  data-testid="drift-mode-deciles"
                />
                <span>Built from past volume</span>
              </label>
              <label className="seg-toggle__option">
                <input
                  type="radio"
                  name={`${id}-mode`}
                  value="upload"
                  checked={mode === 'upload'}
                  onChange={() => onMode('upload')}
                  data-testid="drift-mode-upload"
                />
                <span>Your own list</span>
              </label>
            </div>
          </fieldset>
        ) : null}
        {mode === 'deciles' ? (
          <Select
            label="List built in"
            value={String(base)}
            options={baseYears(meta, year)
              .slice()
              .reverse()
              .map((y) => ({ value: String(y), label: hasWriters(meta, brand, y) ? String(y) : `${y} (no ${brandName} writers)` }))}
            onChange={(v) => onBase(Number(v))}
            className="drift-controls__base"
            testId="drift-base-year"
          />
        ) : null}
        <Select
          label={mode === 'deciles' ? 'Who is on the list' : 'Compare with'}
          value={String(cut)}
          options={cuts.map((c) => ({ value: String(c), label: mode === 'deciles' ? cutLabel(c) : `The ${year} list, ${cutLabel(c).charAt(0).toLowerCase()}${cutLabel(c).slice(1)}` }))}
          onChange={(v) => onCut(Number(v))}
          className="drift-controls__cut"
          testId="drift-cut"
        />
      </div>
      <p className="drift-controls__hint">
        {mode === 'deciles'
          ? `Checked against ${year}, the year picked at the top. Deciles rank ${brandName} writers by national volume; the territory picks who is shown.`
          : `Your list is checked against the list the same rule would build in ${year}, the year picked at the top.`}
      </p>
      {children}
    </section>
  );
}
