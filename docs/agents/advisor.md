# Ask (src/advisor): working notes

Owner: the Ask agent. Scope: `src/advisor/**`, `tests/advisor*.test.ts`, `eval/**`, `docs/evals/**`, this file.
Spec: `docs/SPEC.md` section 5. Contract: `src/engine/types.ts`.

## Status

- [x] 1. normalize.ts, entities.ts (plus cues.ts, the phrase language shared by router and refusals)
- [x] 2. refusals.ts
- [x] 3. router.ts, params.ts, answerId.ts, catalog.ts
- [x] 4. tests/advisor.router.test.ts: 190 cases
- [x] 5. skills/*.ts (one per skill), sql.ts, skills/types.ts (result type, SQL capture)
- [x] 6. narrative.ts, visuals.ts, quote.ts, grounding.ts, ask.ts, index.ts
- [x] 7. tests/advisor.answers.test.ts: 51 tests on the real engine and data
- [ ] 8. eval/ (hand set, run.ts, llm-router.ts), docs/evals/report.md

`npx vitest run tests/advisor.router.test.ts tests/advisor.answers.test.ts`: 241 passed, about 11 s.

## Files

| File | What |
|---|---|
| normalize.ts | text clean up, tokens with original case, contractions, typo table, fuzzy names |
| entities.ts | lexicon from meta.json; products and roles, states (code guards), regions, years and roles, periods, specialties, pid, factors, direction, decile cut; masked tokens |
| cues.ts | the cue phrase language ("a b", "a|b", "...", "^", placeholders) |
| refusals.ts | out of scope rules, in order, with reason and closest supported question |
| router.ts | INTENT_CUES table, scoring, PRIORITY tie break, THRESHOLD, slot rules, help |
| params.ts, answerId.ts | canonical params; FNV-1a 64 over skill, params, data version |
| catalog.ts | skill descriptions and params, suggested questions by persona |
| skills/*.ts, sql.ts | one runner per skill; SQL for lost_to, geo_slippage breakdown, new_writers, missed, concentration, what_if movers |
| quote.ts, narrative.ts | every narrative number goes through the Quoter, which records text, value, source path |
| visuals.ts | one data shape per visual kind (exported types for the UI) |
| grounding.ts | groundingCheck(answer, trace?) |
| ask.ts, index.ts | ask(), askWithTrace(), public exports |

## Decisions

- Pipeline: normalize, extract entities, refusal rules, intent scores, slot rules. Refusals run on the masked
  tokens (entities replaced by placeholders), so "insulin degludec/liraglutide" (Xultophy) is never refused as
  insulin and "New York" never counts as "new".
- Router: a table of cue groups per skill, each group counted once; threshold 4; ties go to the more specific
  skill (PRIORITY). Below the threshold the answer is help with suggestions, never a guess.
- Relative years anchor on the latest data year ("this year" = 2024, "last year" = 2023) with a visible note;
  "versus last year" is the default comparison and sets nothing. With no time words the context year applies.
- Context fills brand, year, territory and weights; the question wins over the context. Everything that changes
  the result is a param, so answerId = FNV-1a 64(skill|params|data version) names the answer.
- Ask imports pure helpers from src/engine (sql.ts builders and lit(), format.ts, model.ts, narrate.ts phrases)
  so it formats and scores exactly like the engine; engine state only through the Engine interface.
- Narratives never compute: skills put every quotable number in `data`, the Quoter formats and records it.
- lost_to matches each HCP's loss to competitor gains at the same HCP (proportional, capped at the gain), so
  "Mounjaro gains match 31% of the drop" adds up with the unmatched rest to 100%. Worded as "match", not "switched".
- geo_slippage ranks the 50 states and DC only (territories swing on a few hundred claims).
- what_if: double (or halve, "less") the factor, scale the others to keep the total, largest remainder.
- Answer.sql is the SQL that ran, taken from the Db query log; the one-time feature build is a comment line.
- Wegovy, Zepbound, Saxenda answers carry the Part D weight loss exclusion note (SPEC 2).

## Next

The eval: eval/questions.hand.jsonl, eval/run.ts, eval/llm-router.ts, docs/evals/report.md.

## Open questions

- None blocking. The SPEC mentions a blind question set written without seeing the router; not written here.

## Eval (step 8)

Owner: the eval agent. Scope: `eval/**`, `docs/evals/**`, `web/public/evals.json`, this section. Router or narrative
bugs found by the eval go to `docs/evals/issues.md` (question, expected, actual), not into `src/**`.

Design:
- Question files `eval/questions.<set>.jsonl`, one item per line: `{ id, question, context: { brand, year, geo },
  expect, group }`. `expect` uses the shared semantic vocabulary (also used by the blind set, whose author never saw
  the router): `{ skill, brand?, geo?, year?, baseYear?, minDecile?, factor?, direction?, pid? }`, `{ refusal }` or
  `{ help: true }`. Only the fields given are checked. `group` ties paraphrases that must give one answer id.
- `eval/expect.ts` is the one mapping from that vocabulary to the router's canonical params and Answer fields.
- `npm run eval` (eval/run.ts) runs `ask()` 3 times per question on the real engine in node and writes
  `docs/evals/report.md`, `docs/evals/results.json`, `web/public/evals.json`.
- `eval/llm-router.ts` routes the same questions with `claude -p` (CLI default model, 3 runs, concurrency 4,
  cache in `eval/.cache/llm/`); `npm run eval` scores it from the cache.

Status (2026-12-18): step 8 done. `npm run typecheck` clean, `npm test` 348 passed, `npm run eval` about 1 min.
Latency was measured with the shared laptop's 8 cores about 65% busy (other sessions); routing alone is 0.5 to 0.6 ms p50.
The blind author's readings (relative years from the picker year, no `unknown` refusals) are in `eval/BLIND.md`.

Results (final run; full tables in docs/evals/report.md):

| | hand, deterministic | hand, LLM | blind, deterministic | blind, LLM |
|---|---|---|---|---|
| Routing accuracy | 88/89 | 266/267 runs (89/89 run 1) | 86/96 | 273/288 runs (91/96 run 1) |
| Refusal precision / recall | 100% / 100% | 100% / 100% | 95.8% / 100% | 91.7% / 95.7% |
| Help where expected | 7/7 | 21/21 | 5/6 | 12/18 |
| Paraphrase groups, one answer id | 11/11 | 11/11 | 8/10 | 10/10 |
| Same answer id (and narrative) in 3 runs | 89/89 | 88/89 | 96/96 | 96/96 |
| Grounding (answers) | 65/65 | n/a | 64/64 | n/a |
| Latency p50 / p95 | 33 ms / 299 ms (whole answer) | 2.1 s / 3.1 s (routing) | 34 ms / 274 ms | 2.1 s / 2.9 s |

- The blind set (sha256 25317cc02e31..., 96 items) is reported as its first run, unchanged. It appeared at 09:27
  while its author was still editing contexts; the scored version was stable from 09:28:30 on, and a watcher saw
  no change through the final run. Never edit it; a revised blind set should be a new file.
- LLM router: `claude -p` at default settings answered with claude-opus-5-5 (the CLI also makes a tiny Haiku
  call; the router model is the one with the most output tokens). 537 calls in 299 s of wall time at concurrency
  4 (3 proof calls, 264 hand, 270 blind; 18 blind pairs reused hand replies because 6 blind questions are the
  catalog examples in the same context), 0 retries, 0 failures, $4.15 at list price on the subscription.
  Prompt `llm-router-v2-semantic` is part of the cache key: changing systemPrompt() means new calls.
- Findings: the deterministic router never varied and every answer was grounded; the LLM router generalized
  better to the blind phrasings (91 vs 86 of 96) but changed its routing on 1 of 185 questions between identical
  calls (st-15). Every deterministic miss is diagnosed in docs/evals/issues.md: H1 and B1 to B5 missing cue
  phrases, B6 "NE states" read as Nebraska, B7 identity cue "email" catching "email this to my RBD", B8 payer
  before price, and two spec decisions (S1 "this year" = latest data year or the picker year; S2 requests to act:
  refusal or help).
- web/public/evals.json (for the Data & method page): { runDate, generatedAt, dataVersion, runs, note, sets: [{
  set, label, file, sha256, counts: { questions, answers, refusals, help, groups }, deterministic: { countsPer,
  routingAccuracy, rightInEveryRun, answerSkillAccuracy, refusalCategoryAccuracy, refusalPrecision, refusalRecall,
  refusalByCategory, helpAccuracy, paraphraseConsistency, determinism, latencyMs: { p50, p95 },
  groundingPassRate }, llm: the same fields plus model and questionsScored (no grounding), or null }] }. Ratios
  are { n, d, rate }; deterministic counts are per question, LLM counts per (question, run).

Next (not done here, outside the eval's scope):
- Fix H1 and B1 to B8 in src/advisor with a router test each, then rerun `npm run eval`.
- Decide S1 and S2 in SPEC 5.
- Show web/public/evals.json on the Data & method page (UI agent).
- To rerun the LLM comparison after a router change: `npm run eval` reads the cache (free). After a question
  change: `npx tsx eval/llm-router.ts --runs 3` calls the model only for new prompts.
