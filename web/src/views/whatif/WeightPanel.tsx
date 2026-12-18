/**
 * The proposed weights: four presets, six integer sliders in two groups (Current value, Potential), the
 * total, and reset. Each slider shows the factor's plain meaning and a tick where the active weight sits.
 */
import { type CSSProperties, useId } from 'react';
import { FACTOR_GROUPS, type FactorKey, type Weights } from '../../../../src/engine/types';
import { Button } from '../../components/Button';
import { sameWeights } from '../../lib/approvals';
import { FACTORS, withBrand } from '../../lib/definitions';
import { fillBrand, groupTotal, PLAIN_MEANING, PRESETS, type Preset, weightTotal } from './weights';

export interface WeightPanelProps {
  brandName: string;
  active: Weights;
  proposed: Weights;
  /** "Default weights" or "Approved Dec 18, 9:41 AM" */
  activeNote: string;
  onSlide: (key: FactorKey, value: number) => void;
  onPreset: (preset: Preset) => void;
  onReset: () => void;
}

export function WeightPanel({ brandName, active, proposed, activeNote, onSlide, onPreset, onReset }: WeightPanelProps) {
  const total = weightTotal(proposed);
  const unchanged = sameWeights(active, proposed);
  return (
    <section className="card wpanel" aria-labelledby="wpanel-title" data-testid="whatif-weights">
      <div className="wpanel__head">
        <div>
          <h2 id="wpanel-title" className="card__title">
            Proposed weights
          </h2>
          <p className="wpanel__active small muted" data-testid="whatif-active-note">
            Active: {activeNote}
          </p>
        </div>
        <p className="wpanel__total" data-testid="whatif-total" data-total={total}>
          <span className="wpanel__total-label">Total</span> <span className="num">{total}%</span>
        </p>
      </div>

      <div className="presets" role="group" aria-labelledby="presets-title">
        <div className="presets__head">
          <h3 id="presets-title" className="presets__title">
            Presets
          </h3>
          <span className="presets__key" aria-hidden="true">
            Current value / potential
          </span>
        </div>
        {PRESETS.map((p) => {
          const on = sameWeights(proposed, p.weights);
          const cv = groupTotal(p.weights, 'Current value');
          const po = groupTotal(p.weights, 'Potential');
          return (
            <button
              key={p.id}
              type="button"
              className="preset"
              aria-pressed={on}
              onClick={() => onPreset(p)}
              data-testid={`preset-${p.id}`}
            >
              <span className="preset__label">{p.label}</span>
              <span className="preset__split num" aria-hidden="true">
                {cv} / {po}
              </span>
              <span className="preset__why">
                {fillBrand(p.rationale, brandName)}
                <span className="visually-hidden">
                  {' '}
                  Current value {cv}%, potential {po}%.
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {FACTOR_GROUPS.map((g) => {
        const now = groupTotal(proposed, g.group);
        const was = groupTotal(active, g.group);
        return (
          <fieldset key={g.group} className="wgroup">
            <legend className="wgroup__legend">
              <span>{g.group}</span>
              <span className="wgroup__total num">
                {now}%{now !== was ? <span className="wgroup__was"> (active {was}%)</span> : null}
              </span>
            </legend>
            {g.factors.map((k) => (
              <WeightSlider key={k} factor={k} brandName={brandName} value={proposed[k]} active={active[k]} onChange={onSlide} />
            ))}
          </fieldset>
        );
      })}

      <div className="wpanel__foot">
        <p className="small muted">Moving one weight rescales the others in proportion, so the total stays at {total}%.</p>
        <Button size="sm" variant="ghost" icon="refresh" onClick={onReset} disabled={unchanged} data-testid="whatif-reset">
          Reset to active
        </Button>
      </div>
    </section>
  );
}

function WeightSlider({
  factor,
  brandName,
  value,
  active,
  onChange,
}: {
  factor: FactorKey;
  brandName: string;
  value: number;
  active: number;
  onChange: (key: FactorKey, value: number) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const label = withBrand(FACTORS[factor].label, brandName);
  const delta = value - active;
  const style = { '--v': value / 100, '--a': active / 100 } as CSSProperties;
  return (
    <div className="wslider" data-testid={`weight-${factor}`} data-value={value}>
      <div className="wslider__head">
        <label htmlFor={id} className="wslider__label">
          {label}
        </label>
        {delta !== 0 ? (
          <span className={`wslider__delta num ${delta > 0 ? 'is-up' : 'is-down'}`} aria-hidden="true">
            {delta > 0 ? '+' : '-'}
            {Math.abs(delta)}
          </span>
        ) : null}
        <output htmlFor={id} className="wslider__value num" aria-hidden="true">
          {value}%
        </output>
      </div>
      <div className="wslider__track" style={style}>
        <input
          id={id}
          type="range"
          min={0}
          max={100}
          step={1}
          value={value}
          aria-describedby={hintId}
          aria-valuetext={`${value}%${delta !== 0 ? `, active ${active}%` : ''}`}
          onChange={(e) => onChange(factor, Number(e.currentTarget.value))}
          data-testid={`slider-${factor}`}
        />
        {delta !== 0 ? <span className="wslider__tick" aria-hidden="true" title={`Active weight ${active}%`} /> : null}
      </div>
      <p id={hintId} className="wslider__hint">
        {fillBrand(PLAIN_MEANING[factor], brandName)}
        {delta !== 0 ? <span className="wslider__was"> Active {active}%.</span> : null}
      </p>
    </div>
  );
}
