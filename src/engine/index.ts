/**
 * Public API of the engine. Browser and node code import from here; node-only helpers live in
 * node-data.ts and db-node.ts and are imported directly, so the browser bundle never pulls `node:` modules.
 */
export * from './types';
export type { Db, QueryStat, Row } from './db';
export { createEngine, type EngineOptions, type FeatureInfo, scenarioDriver, assertReadOnly, NPI_HASH_FILE } from './engine';
export { loadTables, DATA_FILES, type DataFile, type LoadTimings } from './load';
export * from './format';
export {
  BOOSTS,
  BOOST_REASON,
  FACTOR_COLUMN,
  FACTOR_KEYS,
  REPORTING_FLOOR,
  RISK_SEGMENTS,
  SEGMENT_KIND,
  SEGMENTS,
  SHARE_MOVE,
  TIER_CUTS,
  TIERS,
  boostFor,
  factorLabel,
  tierOf,
} from './model';
export { reasonFor, reasonContext, topShareNationally, type ReasonContext } from './reasons';
export { scopeLabel, factorPhrase, decileText } from './narrate';
export { isValidNpi, cleanNpi, npiHash } from './npi';
export {
  lit,
  featTable,
  featStatsTable,
  FEATURE_COLUMNS,
  scoreExpr,
  rawScoreExpr,
  tierExpr,
  priorityExpr,
  weightTotal,
} from './sql';
