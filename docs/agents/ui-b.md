# UI phase 2, part B: What if, Ask, Data & method additions

Owner: UI agent B. Scope: `web/src/views/WhatIf.tsx`, `web/src/views/whatif/**`, `web/src/views/Ask.tsx`,
`web/src/views/ask/**`, new sections in `web/src/views/DataMethod.tsx`, `web/src/styles/views/whatif.css`,
`web/src/styles/views/ask.css`, `e2e/what-if.spec.ts`, `e2e/ask.spec.ts`, this file.
Agent A builds Drift, Call plan and the HCP panel at the same time (not touched here).

## Status

| # | Item | State |
|---|---|---|
| 1 | What if | done |
| 2 | Ask | done |
| 3 | Data & method: How Ask was evaluated, Does the score predict next year? | done |
| 4 | e2e: `e2e/what-if.spec.ts` (3 tests), `e2e/ask.spec.ts` (3 tests) | done, 6 passed (34.7 s) |
| 5 | Browser check at 1440, 1024, 768 and 390; 24 questions; screenshots in `docs/uat/drafts/` | done |

`npx tsc --noEmit -p tsconfig.json` passes; `npx vitest run tests/ui-whatif.test.ts` 7 passed.

Run the e2e on this agent's own build and port, with its own output folder (a parallel Playwright run by
another agent empties `test-results/`, which broke trace writing here):

```
npx vite build --config web/vite.config.ts --outDir ../dist-b
npx vite preview --config web/vite.config.ts --outDir ../dist-b --port 4193 --strictPort --bypass-lock
E2E_PORT=4193 E2E_REUSE_SERVER=1 npx playwright test e2e/what-if.spec.ts e2e/ask.spec.ts --reporter=list --output=test-results-b
```

## Map

- `web/src/views/WhatIf.tsx`: state and composition. Proposed weights come from `w` in the link
  (`weightsFromParam`), else the active weights; a broken `w` is dropped. Sliders write `w` with
  `setParams(..., 'replace')`, and remove it when the proposal equals the active weights.
- `web/src/views/whatif/weights.ts`: `rebalance(base, key, value)` (largest remainder, integer only, zeros stay
  zero, even split when the others are all zero), `PRESETS`, `PLAIN_MEANING`, `changedFactors`, `groupTotal`.
  While one slider moves, the others rescale from where they were when it started (anchor), so dragging back
  restores them exactly. Unit tests: `tests/ui-whatif.test.ts`.
- `web/src/views/whatif/useScenario.ts`: `engine.scenario` debounced 250 ms (first run immediately); only the
  latest request may set the result; the older result stays on screen dimmed (`is-stale`) until the new one lands.
- `web/src/views/whatif/Impact.tsx`: headline from the numbers, tier A before and after, weight changes, the
  approval step (pending state with Open Approvals, approved and rejected notes). `approvalSummary` writes the
  one line shown in the drawer.
- `web/src/views/whatif/Movers.tsx`: top movers each way (engine text), links to
  `hrefFor('call-plan', scope, { hcp })`.
- `web/src/views/Ask.tsx`: input, persona suggestions, answers list, deep link `q` (asked once per value,
  `deepLink.handled`), screen reader announcements.
- `web/src/views/ask/session.ts`: the session store (newest first, 40 kept, sessionStorage), one question at a
  time in order, `repeatOf` for "Same answer as before", `runInQueue` so warm up work never counts in an answer's
  measured time.
- `web/src/views/ask/AnswerCard.tsx`: card, refusal body, help body, id row, SQL disclosure, next step, follow ups.
- `web/src/views/ask/AnswerVisual.tsx`: one renderer per visual kind with the phase 1 charts; a signed stacked
  visual (gains and losses) is drawn as diverging bars, since gains and losses do not stack into a whole. Series
  and bars named after a product take `productColor`; a non product bar among products ("Not matched") takes a
  lighter neutral than the "Other" gray; elsewhere neutral is slate, gray when the skill emphasizes other bars.
- `web/src/views/ask/EvalSummary.tsx`: Data & method "How Ask was evaluated"; reads `./evals.json`
  (`{ generatedAt, dataVersion, runs, sets: [{ set, label, counts, deterministic, llm }] }`, ratios as
  `{ n, d, rate }`), defensive about renamed fields, a one line note when the file is missing.
- `web/src/views/whatif/Backtest.tsx`: Data & method "Does the score predict next year?" (flag `backtest`);
  `engine.backtest(brand, meta.latestYear - 1, activeWeights)` on a button press, plus one count query for the
  at risk pool (`engine.sql`, built from `featTable` and `litList`), so a small pool explains a low loss capture
  (Mounjaro 2023: 92 HCPs).
- Narrow screens: What if keeps a sticky count ("3,215 of 7,744 change tier, See impact") at the bottom of the
  weights column, since the impact card is below the sliders.

## Test hooks

- What if: `view-what-if`, `whatif-weights`, `whatif-total` (`data-total`), `weight-<factor>` (`data-value`),
  `slider-<factor>` (the range input), `preset-<id>`, `whatif-reset`, `whatif-active-note`, `whatif-impact`,
  `whatif-headline` (`data-total`, `data-changed`, `data-up`, `data-down`), `whatif-updating`, `whatif-ms`,
  `whatif-changes`, `whatif-send`, `whatif-pending`, `whatif-open-approvals`, `whatif-approval-note`,
  `whatif-matrix` (cells are `td.tiermatrix__cell`), `whatif-movers`, `movers-up`, `movers-down`, `mover`.
- Ask: `view-ask`, `ask-input`, `ask-submit`, `ask-suggestions`, `suggested-question`, `ask-answers`, `ask-clear`,
  `ask-live`, `answer` (`data-kind` pending, answer, refusal, help, error; `data-answer-id`), `answer-question`,
  `answer-progress`, `answer-narrative`, `answer-visual` (`data-kind`), `answer-notes`, `answer-sources`,
  `answer-id`, `answer-repeat`, `answer-sql`, `answer-next-step`, `next-step-action`, `next-step-pending`,
  `answer-followups`, `answer-refusal` (`data-category`), `refusal-reason`, `refusal-alternative`, `answer-help`,
  `help-skills`.

## Shared files changed

| File | Change |
|---|---|
| `web/src/lib/open-approvals.ts` | new: `openApprovals()` clicks the top bar button (`open-approvals`), which stays in the DOM at every width |
| `web/src/styles/layout.css` | added `.approval__head > .tag { flex: none; }` so the status tag keeps its width next to a two line summary |
| `tests/ui-whatif.test.ts` | new unit test file for `web/src/views/whatif/weights.ts` |
| `web/src/views/DataMethod.tsx` | two new sections (owned additions): `dm-backtest` (flag `backtest`, `web/src/views/whatif/Backtest.tsx`) and `dm-evals` (`web/src/views/ask/EvalSummary.tsx`), their table of contents entries, and `useFlags` |
| `.gitignore` | added `test-results-*/` (per agent Playwright output) |

## Notes for the engine owner

- Mover text says "at the 100th percentile" for the top HCP (cume_dist 1.0). "the top HCP for Trulicity share
  trend" or "at the top for ..." would read better. Seen in What if, Trulicity 2024, Ohio, competitor volume 24%.

## Notes for the Ask owner (answers that read badly)

Asked in the browser (vite preview of this build, data 876655ff1a5b, Trulicity 2024 National in the top bar,
default weights unless stated). Most answers read well; these would trip a brand lead:

1. **"Ozempic gained most" when the asked brand gained more.** "Is Mounjaro gaining share in Ohio?" says
   "...up 11 pts in 2024 alone. ... Ozempic gained most in 2024, up 7 pts to 42%." Mounjaro (the subject) gained
   11 pts, so "gained most" reads as a contradiction. Say "Among other brands, Ozempic gained most" (share_trend,
   `topGainer` excludes the brand).
2. **Rounded shares that do not subtract.** "Why did Trulicity slip in Florida?": "fell from 28% to 15% in 2024,
   -14 pts against -13 pts nationally". 28 minus 15 is 13. Quote the change from the rounded shares, or give the
   shares one decimal when the difference would not match. Also "-14 pts against -13 pts" reads better as "down
   14 pts, against 13 pts nationally".
3. **"took ... more".** geo_slippage: "Prescribers who wrote less Trulicity cut 76,095 claims and 2,250 who fell
   below 11 claims took 46,671 more." Suggest "...and 2,250 who fell below 11 claims account for another 46,671."
   Same sentence in "Which states slipped this year, and why?" (Massachusetts).
4. **"100th percentile".** "Why does HCP 4V0TK7 have the score it has?": "Trulicity volume, 2.5 points (100th
   percentile)". cume_dist of the top value is 1.0; "the top of" or "99th or above" reads better. The engine's
   What if mover text has the same phrase ("at the 100th percentile for Trulicity share trend").
5. **New writers without the floor caveat.** "Who started writing Trulicity in California?": "1,667 HCPs in
   California started writing Trulicity in 2024". SPEC 2 says a new writer is newly visible at 11 or more claims;
   lost_to carries a floor note, new_writers does not. Add the note ("New means 11 or more claims this year after
   fewer than 11 last year; some were writing below the floor.").
6. **"2024 to 2024".** "How is Zepbound doing?" sources line: "CMS ... Geography and Drug, 2024 to 2024".
7. **This month, not answered.** "What changed this month for Rybelsus?" gets help ("could not match"). SPEC 5
   says "this month" is answered with the latest annual data and a note; a share trend for Rybelsus with the note
   is what a brand lead expects.
8. **Odd closest question.** "How many patients started insulin glargine last year?" is refused as patient level
   (fine) but the closest question offered is "Where did the Trulicity prescribers we lost go?", unrelated to
   the question. For patient starts the new writers question is closer.
9. **Two "tenths" in one answer.** "How concentrated is Trulicity prescribing?": "the busiest tenth, 10,148
   writers, wrote 35%. The first tenth of claims came from just 1,284 HCPs". A tenth of writers and a tenth of
   claims in consecutive sentences; "the busiest 10% of writers" would separate them.
10. **Visual gaps** (the UI handles what it gets): the lost_to bars stop at five competitors, so they do not add
    up to the drop (1,822,752 of 1,833,942 claims nationally); an "Other competitors" bar would close it. The
    concentration bars emphasize deciles 6 to 10 with no way to say why; a `legend` or `emphasisLabel` field on
    `BarData` ("Deciles 6 to 10, the usual target list") would let the UI explain it. The share trend with `vs`
    has a title naming only the brand ("Trulicity share of GLP-1 claims") while it draws two lines.

## Browser checking (2026-12-18)

Playwright MCP (real Chrome) on the `dist-b` preview, plus scripted Chromium for 1024 and 768 (the MCP profile was
held by another session for the first half hour). Flows walked: What if by keyboard (Tab through presets, Enter
on a preset, arrows on a slider), send, open Approvals from the page, approve, active weights change, reset, a
shared `w` link and a broken one; Ask by typing, by suggestion, by persona tabs with the arrow keys, by follow up,
by refusal alternative, by `q` link, Send for approval from an Ask what if answer at 390 px (the drawer opens from
the page there too), next steps to the call plan and back; Data & method backtest for Trulicity and Mounjaro and
the evaluation tables. No horizontal overflow at 390.

Questions asked (24): share trend (Trulicity; Trulicity vs Ozempic; Mounjaro in Ohio; Zepbound), lost to
(national; Ohio), concentration, new writers (California; Ozempic endocrinologists in New York), missed (Texas;
Ohio), states that slipped, Florida slip, score explanation (4V0TK7), what if (GLP-1 growth; competitor volume,
national and Ohio), drift 2022, refusals (NBRx, names and NPI, 2026 forecast, commercial payer mix, price,
insulin patients), help ("hello"), and "What changed this month for Rybelsus?" (help, see note 7).

Screenshots in `docs/uat/drafts/`: `what-if-1440-win-switchers.png`, `what-if-390-weights.png`,
`what-if-390-sliders-dock.png`, `ask-1440-florida-slip.png`, `ask-1440-explain-score.png`,
`ask-390-lost-to-ohio.png`, `ask-390-what-if-sent-for-approval.png`, `approvals-390-from-ask.png`,
`data-method-1440-backtest-mounjaro.png`, `data-method-1440-ask-evaluation.png`, `data-method-390-backtest.png`.

## Decisions

- Proposed weights live only in the link; leaving What if through the top navigation drops them (back restores
  them). Sending stores them in the approval.
- The What if scenario runs even when nothing changed, so the page opens with the current tier split rather
  than an empty state.
- An answer card names the scope its skill ran in ("Answered for Mounjaro, 2024, Ohio"), which can differ from the
  top bar when the question names a brand or place; refusals and help name the top bar context.
- Ask warms the feature table (through the top call plan row, which also feeds the Sales "why this score"
  suggestion) in the same queue as questions, so an answer's own time never includes the warm up.

## Next, if there is time

- A visual legend for emphasized bars once `BarData` can say what the emphasis means (note 10).
- Backtest for the four large brands side by side (SPEC 3.8 lists Ozempic, Mounjaro, Trulicity, Rybelsus); today
  it runs for the brand in the top bar.
