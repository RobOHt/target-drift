# Ask: issues found by the eval

Router and narrative problems the eval exposed, each with the question, what a correct answer is, what Ask did,
and a diagnosis. They are recorded here, not fixed: the eval owner does not edit `src/**`. Fix them in
`src/advisor/` with a router test each, then rerun `npm run eval`. The blind set's first run numbers in
`report.md` (file sha256 `25317cc02e31...`) stay the reference; later runs show the effect of a fix.

Diagnoses come from `route()` traces: the masked tokens the cue table sees (entities replaced by placeholders)
and the top intent scores. The threshold is 4; a top score under it gives help.

No narrative or grounding problem was found: every answer in both sets passed `groundingCheck` in all 3 runs,
and every question gave the same answer id and narrative in all 3 runs.

## Summary

| # | Set, item | Kind | Severity | LLM router (3 runs) |
|---|---|---|---|---|
| H1 | hand `nw-11` | missing cue: "started on <product>" | medium: a plain new writers question gets help | right in all 3 |
| B1 | blind `b013` | missing cues: "cut back on", "writing instead" | medium | right in all 3 |
| B2 | blind `b014` | missing cue: "losing docs/doctors to <product>" | medium: answered as a share trend | right in all 3 |
| B3 | blind `b017` | missing cue: "bleeding <product> writers to <product>" | low: informal phrasing | right in all 3 |
| B4 | blind `b053` | missing cue: "outside ... list" for missed | medium: answered as drift | right in all 3 |
| B5 | blind `b035` | factor key typed as one word ("classGrowth"); "if we double" without "what if" | low | right in all 3 |
| B6 | blind `b023` | state code trap: "NE states" read as Nebraska | medium: wrong geography, silently | right in all 3 |
| B7 | blind `b094` | identity cue "email" catches a request to send an email | low: refused, for the wrong reason | refusal unknown in all 3 (blind set expected help) |
| B8 | blind `b088` | two refusal categories match; rule order picks payer over price | low | right in all 3 |
| S1 | blind `b010`, `b025` | spec decision: what "this year" means when the year picker is not on the latest year | decide | same as the router (2024) in all 3 |
| S2 | blind `b094`, `b095` | spec decision: is a request to act a refusal (unknown) or help? | decide | refusal unknown in all 3 |

The LLM router got every deterministic cue gap right (H1, B1 to B6, B8), which is what a model does well:
phrasings nobody wrote down. It missed two blind questions the deterministic router got right: `b071` "Is
Ozempic share trending up? and what's NRx doing in Texas" (it answered the share half in all 3 runs; the router
refuses because NRx is out of scope) and `b095` "Which of my reps are behind on calls this month?" (see S2).

## From the hand set

### H1. "started on <product>" is not a new writers cue

- Question: "How many HCPs started on Mounjaro in Q3?" (context Mounjaro, 2024, OH), item `nw-11`.
- Expected: new_writers, brand Mounjaro, geo OH, year 2024, with the note that public data is annual.
- Actual: help ("I am not sure which analysis you mean").
- Diagnosis: masked tokens `how many hcps started on <product> in <year>`. new_writers scores 3 ("started")
  and concentration 3 ("how many"), both under the threshold. The strong new writer cues cover "started
  writing", "started prescribing", "new to <product>", but not "started on <product>" or "starting <product>".
- Fix: add `started|starting|start|began|begun on <product>` to the new_writers weight 6 group.

## From the blind set (first run)

### B1. "cut back on <product>, what are they writing instead" is not a lost_to cue

- Question: "docs who cut back on trulicty, what are they writing instead?" (Trulicity, 2024, US), item `b013`,
  paraphrase group `lost_to_trulicity`.
- Expected: lost_to, brand Trulicity.
- Actual: help (low confidence); the paraphrase group splits (b011 and b012 get `2b867d00`, b013 a help id).
- Diagnosis: typos are fixed ("docs" to "doctors", "trulicty" to "trulicity"), but masked tokens `doctors who
  cut back on <product> what are they writing instead` match no cue at all (every skill scores 0).
- Fix: lost_to cues for "cut back on|cutting back on|wrote less|writing less <product>" (weight 3 to 4) and
  "writing|prescribing|using instead" (weight 5 to 6).

### B2. "losing docs to <product>" routes to share_trend

- Question: "Are we losing docs to Mounjaro in Ohio this quarter?" (Trulicity, 2023, US), item `b014`.
- Expected: lost_to, brand Trulicity (context), geo OH, year 2024 (this quarter is the latest annual data).
- Actual: share_trend, brand Trulicity, geo OH, year 2024. Year and note are right; the skill is not.
- Diagnosis: masked `are we losing doctors to <product> in <state> <year>`. share_trend 5 (the "are we
  losing" cue, 4, plus "losing", 1); lost_to only 1. The lost_to group has "losing prescribers|hcps|writers to"
  but not "losing doctors|docs|physicians to", and the generic "losing ... to <product>" is not a cue.
- Fix: add `losing|lost|lose ... to <product>` (gap allowed) to the lost_to weight 5 group, or add doctors,
  docs and physicians to the existing "losing <role> to" cues.

### B3. "bleeding <product> writers to <product>"

- Question: "Hey, quick one before my 2pm with the RBD: are we bleeding Trulicity writers to Mounjaro in the
  Midwest, and roughly how many?" (Trulicity, 2024, US), item `b017`.
- Expected: lost_to, brand Trulicity, geo Midwest.
- Actual: help (capabilities, because "hey" is a greeting cue and no skill reached the threshold).
- Diagnosis: masked `... are we bleeding <product> writers to <product> in the <region> and roughly how
  many`. Only concentration scores ("how many", 3).
- Fix: the general `losing|bleeding|leaking ... to <product>` cue from B2 covers it.

### B4. "outside last year's list" routes to drift instead of missed

- Question: "Any tier A HCPs outside last year's deciles 8-10 list?" (Trulicity, 2024, US), item `b053`.
- Expected: missed, minDecile 8.
- Actual: drift, brand Trulicity, year 2024, baseYear 2023, minDecile 8 (the list and decile cut are right).
- Diagnosis: drift 7 ("list" 4, list year 2, decile cut 1) beats missed 5 ("tier a" 3, list year 2). The missed
  weight 6 cues ("missing from", "not on our list", "off our list") do not include "outside".
- Fix: add `outside|beyond|not in ... list|deciles` to the missed weight 6 group.

### B5. "if we double classGrowth"

- Question: "How many HCPs change tier if we double classGrowth?" (Trulicity, 2024, US), item `b035`, group
  `what_if_classGrowth_more`.
- Expected: what_if, factor classGrowth, direction more.
- Actual: help (low confidence); the paraphrase group splits (b032 to b034 get `e2f4a722`, b035 a help id).
- Diagnosis: "classGrowth" normalizes to one token, `classgrowth`, which is not a factor phrase ("class growth"
  is), so no factor is found; what_if scores 2 ("double") against concentration 3 ("how many") and
  explain_score 3 ("tier").
- Fix: accept the six FactorKeys as one word phrases (`classgrowth`, `brandshare`, ...), and add "if we double|
  halve|weight" to the what_if weight 6 group.

### B6. "NE states" read as Nebraska

- Question: "Which NE states slipped the most?" (Trulicity, 2024, US), item `b023`.
- Expected: geo_slippage, geo Northeast.
- Actual: geo_slippage, geo NE (Nebraska): the answer explains one state instead of ranking the Northeast.
- Diagnosis: "NE" in capitals passes the state code guards. Followed by "states" (plural) it is the region
  abbreviation; a state code never takes a plural "states" after it.
- Fix: read `NE|SE|MW ... states` (and "the NE") as a region where one exists (NE the Northeast, MW the
  Midwest, SE the South), or at least add "states" after a code to a guard that blocks it.

### B7. "email this to my RBD" refused as an identity question

- Question: "Can you email this to my RBD?" (Rybelsus, 2022, Northeast), item `b094`.
- Expected (blind set): help. By Ask's own rules it is a request to act, which is the unknown category ("Ask
  reads data and does not take actions").
- Actual: refusal, identity ("Ask does not show or look up prescriber names, NPIs or contact details").
- Diagnosis: the identity rule runs before the action check, and its cue list has a bare "email", meant for
  "their email" or "email address". Here "email" is the verb.
- Fix: make the identity cue need a target ("email|emails of|for", "email address", "their|his|her email"),
  so "email this to ..." reaches the action rule. Help or refusal for that rule is S2.

### B8. Rebates at PBMs: payer or price

- Question: "rebates on Trulicity at the big 3 PBMs?" (Trulicity, 2022, US), item `b088`.
- Expected: refusal, price.
- Actual: refusal, payer (matched "PBMs").
- Diagnosis: both rules match; rules are checked in a fixed order and payer comes before price. The question is
  about rebates, so price is the better reason.
- Fix: when several categories match, prefer the earliest cue in the question, or check price before payer for
  the rebate and discount cues. Low impact: the question is refused either way, and the payer reason is true.

### S1. What does "this year" mean when the year picker is not on the latest year?

- Questions: "How are we doing this year?" (Ozempic, 2021, US), item `b010`; "Can you tell me which states slipped
  this year?" (Ozempic, 2022, US), item `b025`.
- Expected (blind set): year 2021 and 2022, the year in the picker.
- Actual: year 2024, with the note `"This year" is read as 2024, the latest year of public data.`
- Diagnosis: a design decision, not a bug. The router anchors relative years on the latest data year
  (`docs/agents/advisor.md`, Decisions). The blind author chose the picker's year on purpose (`eval/BLIND.md`,
  reading 1): SPEC 5's own example "Which states slipped this year" only makes sense for the year being looked
  at, and its missed row reads "last year's list" as Y - 1. Both readings are defensible: the picker sets the
  year the user is looking at, but "this year" in speech means the present. With the picker on 2024 (most
  questions) the two agree. The LLM router, whose prompt states the latest year rule, answered 2024 in all 3 runs.
- Decision needed (SPEC 5): pick one and write it into the spec. If the picker wins, change `years()` in
  `router.ts` to use the context year for "this year" (and "last year" = context year - 1) and keep the note.
  If the latest year wins, keep the router; these two blind items then stay as recorded disagreements.

### S2. Is a request to act a refusal or help?

- Questions: "Can you email this to my RBD?" (`b094`, see B7) and "Which of my reps are behind on calls this
  month?" (Trulicity, 2024, TX), item `b095`.
- Expected (blind set): help for both.
- Actual: deterministic router: identity refusal for b094 (B7) and help for b095 (no rule matches "reps behind
  on calls", so it falls below the threshold). LLM router: refusal, unknown, for both in all 3 runs, as its
  prompt says ("requests to take an action").
- Diagnosis: SPEC 5 lists the out of scope topics but says nothing about requests to act or questions about
  the user's own team, and does not define the unknown category at all; `refusals.ts` treats actions as unknown
  with the reason "Ask reads data and does not take actions". The blind author, reading only the spec, expected
  help and never used unknown (`eval/BLIND.md`, reading 17).
- Decision needed (SPEC 5): write down that requests to act are refused (category unknown, with the next step
  that does exist) or answered with help, and that questions about reps, calls and CRM activity are out of
  scope (no such data). Then align `refusals.ts` and, if needed, the blind expectations in a new set version
  (never by editing the first run's file in place).
