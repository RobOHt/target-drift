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
