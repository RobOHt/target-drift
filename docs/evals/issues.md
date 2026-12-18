# Ask: issues found by the eval

Router and narrative problems the eval exposed, each with the question, what a correct answer is, what Ask did,
and a diagnosis. Diagnoses come from `route()` traces: the masked tokens the cue table sees (entities replaced by
placeholders) and the top intent scores. The threshold is 4; a top score under it gives help.

- **First run** (hand and blind, 2026-12-18 14:51 UTC): H1, B1 to B8, S1, S2 below. All fixed in the fix round,
  each with a test that failed before the fix. The first run stays the reference (`results.first-run.json`,
  `report.first-run.md`); the blind set's rerun after the fixes is no longer blind.
- **Answers that read badly** (`docs/agents/ui-b.md`, 10 notes from the browser): all fixed, each with a test.
- **Second blind set, first run after the fixes** (blind2, 75 questions): C1 to C21 below, plus two SPEC
  decisions (S3, S4). **Open**: left for the next round so that blind2's first run stays the honest measure of
  the fixed router. Fixing them now and rerunning would make blind2 a second tuned set.

## Status of the first-run issues (fix round, 2026-12-18)

| # | Item | Fix | Test (`tests/advisor.router.test.ts`, "fix round") |
|---|---|---|---|
| H1 | hand `nw-11` | new_writers cues `started\|starting\|...\|begin on <product>` and `starting\|initiating <product>` | H1 |
| B1 | blind `b013` | lost_to: an "instead" group (`writing\|prescribing\|using ... instead`, `instead of <product>`), `cut back` (3) and `cut back on <product>` (4) | B1 |
| B2, B3 | blind `b014`, `b017` | lost_to `losing\|lost\|bleeding\|leaking ... to <product>` (5) and `losing\|bleeding prescribers\|...\|doctors` (4); "bleeding share" stays a share trend | B2, B3 |
| B4 | blind `b053` | missed `outside\|beyond ... list` (6); the decile cut is kept | B4 |
| B5 | blind `b035` | factor keys as one word (`classgrowth`, ...) in the factor table; what_if `if we\|you double\|halve\|...` (6) | B5 |
| B6 | blind `b023` | entities: NE, SE, MW before states/state/region, or after "the", are the Northeast, South, Midwest; a bare "NE" stays Nebraska | B6 |
| B7 | blind `b094` | identity needs a target for "email" (`email addresses`, `emails of`, `their email`); "email this to my RBD" reaches the request-to-act rule (help) | B7 |
| B8 | blind `b088` | refusals: the category whose cue comes first in the question wins; rule order breaks ties (SPEC 5) | B8 |
| S1 | blind `b010`, `b025` | SPEC 5 decided: relative years and periods count from the year selected in the app, with a note naming the latest public year when it differs | S1 |
| S2 | blind `b094`, `b095` | SPEC 5 decided: requests to act, data the app lacks (reps, calls, CRM) and off topic questions get help with the closest questions; `unknown` is no longer produced | S2 |

The SPEC decisions also change seven written expectations (hand `st-12`, `nw-06`, `rf-unk-1`, `rf-unk-2`; blind
`b008`, `b014`, `b047`). The files are not edited; the eval scores those items against the current SPEC
(`eval/expect.ts`, SUPERSEDED) and the report shows every figure as written too.

## Status of the answers that read badly (`docs/agents/ui-b.md`)

| Note | Fix | Test (`tests/advisor.answers.test.ts`, "fix round") |
|---|---|---|
| 1 "Ozempic gained most" | "Among other brands, X gained most", or "No other brand gained as much: X came next" when the asked brand gained more (share trend and a state's why) | 1 |
| 2 shares that do not subtract | `shareMove`: shares and their change printed at a precision where the change is the difference of the shares (whole percents when that works, else one decimal); "down 13.9 pts against 12.7 pts nationally" | 2 |
| 3 "took ... more" | "and 2,250 who fell below 11 claims account for another 46,671" | 3 |
| 4 "100th percentile" | "top percentile" in Ask and in the engine's mover text (`src/engine/narrate.ts`, text only) | 4 |
| 5 new writers floor caveat | a note: "New means 11 or more claims in 2024 and none visible in 2023. CMS hides counts under 11, ..." | 5 |
| 6 "2024 to 2024" | a one year trend names one year in its sources | 6 |
| 7 "this month" got help | share_trend cues `what changed\|happened ... <product>`, `what is new\|happening ... <product>`; the selected year with the annual note | 7 |
| 8 odd closest question | patient starts are new_rx (`patients started`); the patient alternative follows the question (starts: new writers; switching or stopping: lost_to; else share) | router "ui-b 8" |
| 9 two "tenths" | "the busiest 10% of writers"; "the top volume decile, the first tenth of claims" | 9 |
| 10 visual gaps | lost_to bars: five named competitors, "Other competitors", "Not matched", whole claims (largest remainder) that add up to the loss, and the text's shares add up to 100%; `BarData.emphasisLabel` (concentration: "Deciles 6 to 10: ...", state ranking: "The states the answer names"), drawn as a one item legend in the Ask view; a share trend against a competitor names both brands | 10 |

## From the second blind set (blind2, first run after the fixes): open

blind2 (`eval/questions.blind2.jsonl`, sha256 `f6f3f9b7a7ed...`) was written after the fix round by an agent who
never saw the router; the router was frozen (code sha256 `0cfd5242a2d6...`) before the file was opened. Rules
54/75, LLM router 71/75 (run 1), hybrid 61/75. Every rules miss, by cause:

| # | Item | Question (context) | Expected | Got | Diagnosis | Suggested fix |
|---|---|---|---|---|---|---|
| C1 | `c006` | No need for NBRx, plain claims share is fine. Is Ozempic gaining in Arizona? (Ozempic, 2024, US) | share_trend Ozempic AZ | refusal new_rx | refusal cues ignore negation | an `unless` for `no need for\|do not need\|without\|not ... <cue>`, or drop cues inside a negated clause |
| C2 | `c037` | Don't need names or NPIs. Just the count and specialties of tier A docs in Ohio missing from our list. | missed OH | refusal identity | same as C1 | same as C1 |
| C3 | `c005` | how is the insulin combo Soliqua trending against Xultophy? | share_trend Soliqua | refusal other_class | "insulin" next to a GLP-1/insulin combination product (Soliqua, Xultophy) is in class | other_class `unless`: `insulin combo\|combination`, or `insulin` within 2 tokens of a combination product |
| C4 | `c011` | Name the brands that gained where Trulcity lost volume in PA (Mounjaro, 2024, US) | lost_to Trulicity PA | refusal identity | the identity `unless` covers "names of the brands", not the imperative "name the brands" | `unless`: `name\|names the\|our brand\|brands\|product\|products\|competitors` |
| C5 | `c016` | For the 2027 plan I need the three states where Ozempic share fell hardest in 2024, and why. (Ozempic, 2023, US) | geo_slippage Ozempic 2024 | refusal future_year | a future year that labels a plan ("2027 plan") is not a request for 2027 data | a future year followed by plan/budget/cycle/planning, with an in-range year in the question, is not a refusal trigger |
| C6 | `c066` | add the top 10 switch-outs to my plan for next week (Trulicity, 2024, OH) | help | refusal future_year | "next week" is a future word; refusals run before the request-to-act rule | future periods ("next week", "next month") count as forecasts only with a forecast cue; then the action rule answers |
| C7 | `c003` | In Georgia, is our slice of GLP-1 claims growing or shrinking? (Ozempic, 2024, US) | share_trend context GA | help | "slice of" is not a share word; "growing or shrinking" is not in the w5 group | share synonyms (`slice\|piece\|portion of`), `growing or shrinking`, `up or down` in w5 |
| C8 | `c013` | ugh. rybelsus numbers down in michigan again this month. who's eating our lunch there? (Rybelsus, 2022, US) | lost_to Rybelsus MI 2022 | help | idiom "eating our lunch" | lost_to w6 `eating our lunch`, `who is beating us` |
| C9 | `c017` | Where in the country is Trulicity bleeding the most, and what's behind it? | geo_slippage Trulicity | help | "where in the country" + a decline verb and "what is behind" are not geo_slippage cues | geo_slippage w6 `where in the country\|nation`, w2 `what is behind`; `bleeding` as a slip verb |
| C10 | `c026` | what happens to tier A if we lean harder on how much of each HCP's GLP-1 business is already ours? | what_if brandShare more | help | "what happens to ... if" (gap) is not a what_if cue; brandShare described without "share"; "lean harder on" is no direction word | what_if `what happens to ... if`; brandShare phrases (`business is ours`, `share of wallet`); up words `lean harder\|lean on\|bump` |
| C11 | `c031` | Which North Carolina HCPs are new to writing Rybelsus? (Rybelsus, 2023, US) | new_writers Rybelsus NC | help | the cue is `new to <product>`; "new to writing <product>" breaks it | `new to writing\|prescribing` |
| C12 | `c032` | first-time oral sema prescribers in NC? | new_writers Rybelsus NC | help | "sema" is not a molecule alias, so no product, and `first time writers\|prescribers` needs adjacency | aliases `oral sema` (Rybelsus), `sema` (Ozempic note), `tirz`, `dula`; `first time ... prescribers\|writers` |
| C13 | `c044` | Bydureon nationally: how top-heavy is the writer base right now? (Bydureon, 2021, South) | concentration Bydureon US 2021 | help | "top heavy" is not a concentration cue; "right now" is not a time word | concentration `top heavy\|lopsided`; "right now" as the selected year |
| C14 | `c004` | Since Mounjaro launched, has Trulicity's share of the class held up? (Trulicity, 2023, US) | share_trend Trulicity | drift Mounjaro | drift `held up` (6) needs no list word; the first product is the brand, though "since <product> launched" names a reference point and "Trulicity's share" the subject | drift's hold up cues only with a list word; a possessive product before "share" is the brand; `since <product> launched` is not the brand |
| C15 | `c010` | Across the Southern states, where are our lost scripts going? (Ozempic, 2024, US) | lost_to context South | geo_slippage South | geo_slippage `states where` (6) plus `states` (3) beats lost_to `where are ... going` (6) plus `lost` (1) | lost_to `lost scripts\|claims\|volume\|business` (3); `states where` only when a slip word follows |
| C16 | `c029` | Lower the share trend weight for Mounjaro in Texas and send it for approval | what_if brandTrend down, Mounjaro TX | share_trend | the factor name "share trend" feeds share_trend cues (5 + 3 + 2 = 10) against what_if (weight 5 + factor 2) | with a weight word and a factor named, what_if `weight ... <factor>` (6), or factor words masked before intent cues |
| C17 | `c074` | Can you change the weights so new writers rank higher and push it live? | help | new_writers | the request-to-act rule skips any question with a weight word (to keep "change the weights" for what_if), then "new writers" wins | `push it live\|publish\|apply` with weights is a request to act; "rank higher" with a segment and no factor is help for a missing factor |
| C18 | `c014` | oh one more: in the latest data, where did Rybelsus lose the most share by state? (Rybelsus, 2021, US) | geo_slippage 2024 | geo_slippage 2021 | only "latest year" names the latest data year | `latest data\|numbers\|available\|figures` as the latest data year |
| C19 | `c022` | score drivers for O6ZFAA? the Marietta endo (Mounjaro, 2024, GA) | explain_score 06ZFAA | help | Crockford decoding (O as 0) only after an "HCP"/"pid" prefix | decode O, I, L in a 6 character token with digits when the result is a pid in the data |
| C20 | `c050` | last year's list was the docs behind the top 40% of Victoza volume. how much of it is still valid this year? (Victoza, 2020, US) | drift minDecile 7 | drift minDecile 6 | decile cuts read "top half" but not "top N percent of volume" | SPEC 3.5's rule: top X% of volume is minDecile 10 - X/10 + 1 (40%: 7) |
| C21 | `c028` | Set GLP-1 volume to 40% of the score, what changes? (Mounjaro, 2024, US) | what_if classVolume more | help (action) | "set" is a request to act unless a weight word follows; "score" is not one; what_if only doubles or halves | see S4 |

Paraphrase groups split by these misses: `share_trend_ozempic_ga` (C7), `lost_to_ozempic_south` (C15),
`what_if_brandShare_more` (C10), `new_writers_rybelsus_nc` (C11, C12 both help), `help_add_to_plan` (C6).

The LLM router (prompt `llm-router-v3-spec-2026-12-18`) missed 4 in all 3 runs: `c022` (it copied the pid
`O6ZFAA` as typed) and `c029`, `c036`, `c040`, where it answered help (see S3).

### S3. A question plus the next step its answer offers

- Questions: `c036` "Who started writing Soliqua 100/33 in Florida? Add them to this week's plan.", `c040` "Find
  the tier A HCPs we're missing in Tennessee and add them to the list", `c029` (what_if, then "send it for approval").
- The blind2 author expects the skill (BLIND2.md, reading 7): the answer offers that action as its next step. The
  rules agree on `c036` and `c040` (the request-to-act rule only reads a leading verb); the LLM, told that requests
  to act get help, answered help in all 3 runs.
- Decision needed (SPEC 5): when a data question carries the action its own answer offers as the next step, answer
  the question. If yes, the rules need no change for `c036` and `c040`, and the LLM prompt says so.

### S4. "Set <factor> to N%"

- Question: `c028` "Set GLP-1 volume to 40% of the score, what changes?" The blind2 author reads it as what_if
  classVolume more (40% is above the default 20%).
- what_if only doubles or halves one factor (SPEC 5). A target weight is a different scenario: the factor at N%,
  the others scaled to the rest.
- Decision needed (SPEC 5): support a target weight in what_if (a `to` param), or answer help that names the two
  scenarios Ask runs.

## First run: the original diagnoses (all fixed)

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
