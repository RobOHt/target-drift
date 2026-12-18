/** The skill registry: one tested runner per SkillName (SPEC 5). */
import type { AskContext, Engine, SkillName } from '../../engine/types';
import type { Params } from '../params';
import { run as concentration } from './concentration';
import { run as drift } from './drift';
import { run as explainScore } from './explain_score';
import { run as geoSlippage } from './geo_slippage';
import { run as lostTo } from './lost_to';
import { run as missed } from './missed';
import { run as newWriters } from './new_writers';
import { run as shareTrend } from './share_trend';
import type { SkillOutcome } from './types';
import { run as whatIf } from './what_if';

export type Runner = (engine: Engine, params: Params, ctx: AskContext) => Promise<SkillOutcome<unknown>>;

export const RUNNERS: Record<SkillName, Runner> = {
  share_trend: shareTrend,
  lost_to: lostTo,
  geo_slippage: geoSlippage,
  explain_score: explainScore,
  what_if: whatIf,
  new_writers: newWriters,
  missed,
  concentration,
  drift,
};

export type { ConcentrationData } from './concentration';
export type { DriftData } from './drift';
export type { ExplainScoreData } from './explain_score';
export type { GeoSlippageData, StateSlip } from './geo_slippage';
export type { LostToData } from './lost_to';
export type { MissedData } from './missed';
export type { NewWritersData } from './new_writers';
export type { ShareTrendData } from './share_trend';
export type { WhatIfData } from './what_if';
export { reweight } from './what_if';
export { isProblem, type SkillOutcome, type SkillProblem, type SkillResult } from './types';
