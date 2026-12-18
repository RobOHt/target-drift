# Acceptance run on the live site

Run on 18 December 2026 against https://roboht.github.io/target-drift/ (build `mxt70s0k`, data `876655ff1a5b`) in the T3 Code browser (Chromium), at 1440 x 900 and 390 x 844, starting from an empty cache for this origin. Every flow below passed.

| Screenshot | Flow | What was checked |
| --- | --- | --- |
| [01-drift.png](01-drift.png) | Open the site | Ready and the computed headline shown 7.2 s after navigation on a cold load; fact.parquet (5.0 MB) in 0.6 s; DuckDB-WASM served gzipped (8.8 MB on the wire). Headline: of 15,708 HCPs on the 2022 Trulicity list, 9,905 (63%) still on it in 2024; the old list holds 35% of 2024 volume against 50%; 9,592 HCPs missing. |
| [02-drift-curve-and-stories.png](02-drift-curve-and-stories.png) | Scroll Drift | The staleness curve (71% after one year, 63% after two, 53% after five; volume held 50% to 18%) and the story lists. |
| [03-call-plan-switching-out.png](03-call-plan-switching-out.png) | Call plan, national, Switching out chip | Segment counts sum to the 125,706 HCPs in the plan; ranks keep their place under the filter; reasons generated from the numbers. |
| [04-hcp-panel-score-breakdown.png](04-hcp-panel-score-breakdown.png) | Keyboard: focus a row, Enter | The panel opens with `hcp=` in the link; score 8.1 (tier A) taken apart into six weighted factors; "Ranked 18th nationally with score 8.1: switch out risk adds 1.5." |
| [05-what-if-win-switchers-ohio.png](05-what-if-win-switchers-ohio.png) | What if, Ohio, preset "Win switchers" | Weights in the link (`w=10,15,5,20,40,10`); "3,215 of 7,744 HCPs in Ohio change tier: 2,094 up, 1,121 down."; movers explained by their driving factor. |
| [06-approval-approved.png](06-approval-approved.png) | Send for approval, then approve in Approvals | Pending until approved; approving replaced the active weights for every view; reset to the defaults afterwards. |
| [07-ask-where-lost-prescribers-went.png](07-ask-where-lost-prescribers-went.png) | Open the README's Ask link | Answered on load in 442 ms: 79,815 prescribers wrote less Trulicity, 1,833,942 fewer claims; Mounjaro and Ozempic gains match 31% each; Mounjaro grew at 41,363 of them. Answer id `2b867d00`, SQL shown, next step to the call plan. |
| [08-ask-same-question-same-answer.png](08-ask-same-question-same-answer.png) | Ask an NBRx question, a score question, then the first question again | NBRx refused with the reason and the closest question (new writers); "Why does HCP 35D67S have a score of 8.1?" answered in 182 ms; the repeated question returned the same id `2b867d00`, marked "Same answer as before". |
| [09-data-method-backtest.png](09-data-method-backtest.png) | Data & method, run the backtest | Ran in 2.3 s: the top 11,237 of 112,369 HCPs by score held 7.8% of 2024 Trulicity growth, against 5.3% by 2023 volume and 4.8% random, with the baseline explained; the Ask evaluation section reads the shipped `evals.json`. |
| [10-mobile-call-plan-mounjaro-ohio.png](10-mobile-call-plan-mounjaro-ohio.png) | 390 px, Mounjaro, Ohio call plan | No horizontal overflow; rows as cards; menu instead of pickers; "scored in 1.1 s, first page in 70 ms". |
| [11-diagnostics-query-log.png](11-diagnostics-query-log.png) | Diagnostics drawer | 62 queries in the session, p50 42 ms, p95 1.1 s (feature builds); every query's SQL and timing. |

The end to end suite (`npm run e2e`, 18 tests) covers the same flows on every deploy, plus deep links, the Back button, the uploaded list and a base year with no writers.
