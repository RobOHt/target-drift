/**
 * The HCPs whose score moves most under the proposed weights, each way, with the engine's reason
 * ("Up 1.8: GLP-1 growth weight 8% to 25%, and this HCP is at the 97th percentile for GLP-1 growth.").
 * Each HCP links to the call plan, where its panel shows the score under the active weights.
 */
import { useState } from 'react';
import type { ScenarioMover, ScenarioResult, Scope } from '../../../../src/engine/types';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { TierBadge } from '../../components/Tag';
import { hrefFor } from '../../lib/actions';
import { int, score as fmtScore } from '../../lib/format';

const FIRST = 5;

export function Movers({ result, scope, place, stale }: { result: ScenarioResult; scope: Scope; place: string; stale: boolean }) {
  const up = result.topUp.filter((m) => m.scoreTo > m.scoreFrom);
  const down = result.topDown.filter((m) => m.scoreTo < m.scoreFrom);
  return (
    <section className={stale ? 'card movers is-stale' : 'card movers'} aria-labelledby="movers-title" data-testid="whatif-movers">
      <h2 id="movers-title" className="card__title">
        Biggest score changes
      </h2>
      <p className="card__lede">
        The HCPs {place} whose score moves most with the proposed weights, and the weight change that moved each one. An
        HCP's panel in the call plan shows its score under the active weights.
      </p>
      <div className="movers__cols">
        <MoverList title="Moving up" dir="up" movers={up} scope={scope} />
        <MoverList title="Moving down" dir="down" movers={down} scope={scope} />
      </div>
    </section>
  );
}

function MoverList({ title, dir, movers, scope }: { title: string; dir: 'up' | 'down'; movers: ScenarioMover[]; scope: Scope }) {
  const [all, setAll] = useState(false);
  const shown = all ? movers : movers.slice(0, FIRST);
  const id = `movers-${dir}`;
  return (
    <div className={`moverlist moverlist--${dir}`}>
      <h3 id={id} className="moverlist__title">
        <Icon name={dir === 'up' ? 'arrow-up' : 'arrow-down'} size={16} className="moverlist__icon" />
        {title}
        <span className="moverlist__count num">{int(movers.length)}</span>
      </h3>
      {movers.length === 0 ? (
        <p className="small muted">No HCP's score {dir === 'up' ? 'rises' : 'falls'} with these weights.</p>
      ) : (
        <ol className="moverlist__items" aria-labelledby={id} data-testid={`movers-${dir}`}>
          {shown.map((m) => (
            <li key={m.hcpId} className="mover" data-testid="mover">
              <div className="mover__top">
                <a
                  className="mover__pid"
                  href={hrefFor('call-plan', scope, { hcp: String(m.hcpId) })}
                  title={`Open HCP ${m.pid} in the call plan`}
                >
                  HCP {m.pid}
                </a>
                <span className="mover__scores">
                  <TierBadge tier={m.tierFrom} score={fmtScore(m.scoreFrom)} />
                  <span className="mover__arrow" aria-hidden="true">
                    &rarr;
                  </span>
                  <span className="visually-hidden">to</span>
                  <TierBadge tier={m.tierTo} score={fmtScore(m.scoreTo)} />
                </span>
              </div>
              <p className="mover__who">
                {m.specialty}, {m.city}, {m.state}
              </p>
              <p className="mover__text">{m.text}</p>
            </li>
          ))}
        </ol>
      )}
      {movers.length > FIRST ? (
        <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)} aria-expanded={all}>
          {all ? `Show the first ${FIRST}` : `Show all ${movers.length}`}
        </Button>
      ) : null}
    </div>
  );
}
