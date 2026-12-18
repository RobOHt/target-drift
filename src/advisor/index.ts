/**
 * Ask: plain language questions answered by deterministic, tested skills (SPEC 5).
 * The UI needs ask(), suggestedQuestions() and the visual types; tests and the eval use the rest.
 */
export { ask, askWithTrace, type AskTrace } from './ask';
export { answerId, answerKey, fnv1a64 } from './answerId';
export { SKILLS, skillInfo, suggestedQuestions, type Persona, type SkillInfo } from './catalog';
export { groundingCheck, type GroundingReport, type GroundingTrace } from './grounding';
export { route, scoreIntents, understand, INTENT_CUES, PRIORITY, THRESHOLD, type Route, type RouteHelp, type IntentScore } from './router';
export { reweight } from './skills';
export type { BarData, FactorsData, LineData, MatrixData, StackedData, TableData, ValueUnit, VisualData } from './visuals';
