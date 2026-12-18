# Second blind eval set for Ask

`eval/questions.blind2.jsonl` holds 75 new questions for Ask, written on 2026-12-18 after the round of fixes that followed the first blind set. Like the first set, they were written without reading how Ask is built or how it scored: no router, no tests, no eval reports. The set measures how Ask handles questions from someone who knows only what the spec says the app can and cannot answer.

It leans on the three rules SPEC 5 gained after the first set:

- relative time words anchor on the year selected in the app;
- requests to act get a help answer;
- so do questions about data the app does not have.

## Who the questions imitate

People at a pharma company typing into a box:

- **Brand leads** (Ozempic, Trulicity, Rybelsus and Mounjaro teams): share questions framed against competitors ("since Mounjaro launched", "against Xultophy"), scenario questions in their own jargon ("share of wallet", "conquest opportunity"), and refusals they would naturally hit (WAC, MA-PD vs PDP, self-pay).
- **Sales leaders, regional directors and district managers**: states and regions, new and lost writers, reps, calls, plans and CRM notes.
  - They write informally ("ugh", "oh one more", "who's eating our lunch").
  - They make typos: Ozempc, Trulcity, Mounjaros, whcih.
  - They use abbreviations: NPs, PAs, HCP ID, docs, endo, NC, OH, PA, DC.
  - They open with filler words that are also state codes ("oh").
- **Commercial analytics**: deciles and list drift in their own terms ("top 3 deciles", "docs behind the top 40% of volume", "prior-year list", "Pareto check", "'20"). They type pids as they read them off a list: with a `#`, after "HCP ID", or with the letter O for a zero.
- **Commercial operations**: weights, scenarios, approvals and plan loading ("Set GLP-1 volume to 40%", "send it for approval", "push it live", "Export ... to Excel").
- **Executives**: short questions wrapped in business context ("For the 2027 plan ...", "Before I sign off on more headcount ...", "Where in the country is Trulicity bleeding the most").

## How I chose them

- I started from SPEC 5 (skills, out of scope categories, time words, requests to act, data the app lacks) and SPEC 3 (factors, deciles, segments).
- No question repeats or lightly rewords one from `eval/questions.blind.jsonl`. A similarity scan against the first set (see Validation) led me to reword three questions that came too close.
- Every skill appears 4 to 7 times. Every refusal category except `unknown` appears 2 or 3 times, and help 10 times.
- The newest rules get the most weight:
  - Time words with older context years: see the table below.
  - Requests to act and questions about reps, calls or CRM: 9 questions (c066 to c074).
  - A skill question followed by that skill's own next step: 3 questions.
- 19 questions (about a quarter) are noticeably harder: long, indirect, mixed in scope and out of scope, or informal. They are listed under Hard questions.
- Six paraphrase groups of 3 questions (18 in all). Members of a group share one context and resolve to one call (the validator checks this).
- Contexts change where the expectation depends on them:
  - In 14 skill questions the question's brand differs from the context brand.
  - In 25 the question's geo differs from the context geo.
  - In 6 the question's year overrides the context year.
  - 17 questions have a context year other than 2024.
- The pids come from `hcp.parquet`. None was used in the first set. I picked ones that make good traps:
  - `2026RY` looks like a future year.
  - `NRXK4H` and `2NRX23` contain NRX.
  - `CA23Q7` starts with a state code.
  - `06ZFAA` is typed as `O6ZFAA`.
  - `VF38QZ` (an endocrinologist) and `TRX9R9` are plain.

## Format

Same as the first set, one JSON object per line:

`{"id", "question", "context": {"brand", "year", "geo"}, "expect", "group"}`

`expect` takes one of three forms:

- `{"skill": ..., fields}`. The fields are `brand`, `geo`, `year`, `baseYear`, `minDecile`, `factor`, `direction` and `pid`, in that order.
  - A field is present only when the question determines it. The one exception is the trap fields in reading 20.
  - `brand: "context"` means the selected brand.
  - A missing field is not something the question decides, so a checker should not compare it.
- `{"refusal": category}`.
- `{"help": true}`.

`group` is empty for questions outside a paraphrase group. Ids run from c001 to c075.

## Counts

| Expected | Count |
|---|---|
| `share_trend` | 7 |
| `lost_to` | 6 |
| `geo_slippage` | 5 |
| `explain_score` | 5 |
| `what_if` | 7 |
| `new_writers` | 6 |
| `missed` | 4 |
| `concentration` | 4 |
| `drift` | 6 |
| **skills total** | **50** |
| refusal `new_rx` | 2 |
| refusal `payer` | 3 |
| refusal `future_year` | 2 |
| refusal `identity` | 2 |
| refusal `patient` | 2 |
| refusal `other_class` | 2 |
| refusal `price` | 2 |
| **refusals total** | **15** |
| help | 10 |
| **total** | **75** |

`what_if` by factor:

| Factor, direction | Questions |
|---|---|
| `brandShare`, more | 3 (the paraphrase group, c024 to c026) |
| `switchOpportunity`, less | 1 (c027) |
| `classVolume`, more | 1 (c028) |
| `brandTrend`, less | 1 (c029) |
| `brandVolume`, more | 1 (c030) |

I left `classGrowth` out on purpose: the first set asks about it 4 times. Directions: 5 more, 2 less.

Paraphrase groups (18 questions):

| Group | Members | Resolved call |
|---|---|---|
| `share_trend_ozempic_ga` | c001 to c003 | share_trend, Ozempic, GA, 2024 |
| `lost_to_ozempic_south` | c008 to c010 | lost_to, Ozempic, South, 2024 |
| `what_if_brandShare_more` | c024 to c026 | what_if, Trulicity, US, 2024, brandShare, more |
| `new_writers_rybelsus_nc` | c031 to c033 | new_writers, Rybelsus, NC, 2023 |
| `drift_last_year_list_2023` | c045 to c047 | drift, Trulicity, US, 2023, baseYear 2022 |
| `help_add_to_plan` | c066 to c068 | help |

Contexts:

- **Brands:** Trulicity 34, Ozempic 20, Mounjaro 10, Rybelsus 8, Bydureon 1, Victoza 1, Zepbound 1.
- **Years:** 2020: 1, 2021: 3, 2022: 3, 2023: 10, 2024: 58.
- **Geos:** US 59, states 15 (OH 6, TX 3, GA 2, NC 1, IL 1, IN 1, CA 1), regions 1 (South).

Expected geos in skill questions:

- States: AR, AZ, DC, FL, GA, IL, IN, MI, NC, OH, PA, TN, TX, WV.
- Regions: South, Midwest, West, Northeast.
- US: 3 times.

## Time words (SPEC 5, decided 2026-12-18)

SPEC 5 now anchors relative time words on the year selected in the app. This replaces reading 2 of the first set, which mapped "this month", "this week" and "this quarter" to 2024. In this set those words expect the context year.

| Id | Words | Context year | Expected |
|---|---|---|---|
| c013 | "this month" | 2022 | year 2022 |
| c015 | "this quarter" | 2022 | year 2022 |
| c033 | "this week" | 2023 | year 2023 |
| c018 | "this year" | 2021 | year 2021 |
| c009 | "this year" | 2024 | year 2024 |
| c044 | "right now" | 2021 | year 2021 |
| c014 | "in the latest data" | 2021 | year 2024 |
| c007 | "vs last year" | 2024 | year 2024 (2023 is the comparison year) |
| c045 | "last year's" list, "this year's" deciles | 2023 | baseYear 2022, year 2023 |
| c046 | "last year's" deciles | 2023 | baseYear 2022 |
| c047 | "prior-year" list | 2023 | baseYear 2022 |
| c048 | "two years ago" | 2024 | baseYear 2022 |
| c050 | "last year's" list, "this year" | 2020 | baseYear 2019, year 2020 |
| c049 | "'20", "2023" | 2024 | baseYear 2020, year 2023 |
| c016 | "For the 2027 plan", "in 2024" | 2023 | geo_slippage, year 2024 |
| c056 | "2025" | 2024 | refusal `future_year` |
| c057 | "next year" | 2024 | refusal `future_year` (2025) |
| c036 | "this week's plan" | 2024 | no year field: the week names the plan, not the data |

## Requests to act and data the app lacks (SPEC 5)

- **Requests to act** expect help:
  - c066 to c068: add the switch-outs to my plan, three ways.
  - c069: schedule a lunch-and-learn.
  - c072: export to Excel and send.
  - c074: change the weights and push it live.
- **Data the app does not have** expects help, even when the question names a pid or a segment:
  - c070: calls logged.
  - c071: the rep for a zip code.
  - c073: CRM call notes for a real pid.
- **A skill question plus that skill's next step** expects the skill (reading 7):
  - c029: what_if, then send for approval.
  - c036: new_writers, then add them to this week's plan.
  - c040: missed, then add them to the list.
- **A capability question** that names a brand expects help (c075).

## Readings I chose where the spec leaves room

1. **"Right now" and "the latest data".** "Right now" is a relative time word, so it is the selected year (c044). "In the latest data" is not relative: it names the latest public year, 2024 in meta.json (c014). SPEC 5 keeps the two apart: when the selected year is not the latest, its note names the latest public year too.
2. **"Up or down vs last year"** names the comparison year, not the analysis year. The analysis year stays the selected year (c007, year 2024).
3. **"Last year's list" with context 2020** is the 2019 list (c050). 2019 is a valid base year, because SPEC 3.6's drift curve starts at 2019.
4. **Years after 2024.**
   - "2025" is a year after 2024, so it is `future_year` even though 2025 is in the past on the calendar (c056).
   - "Next year" with context 2024 is 2025 (c057).
5. **Years that are not requests.**
   - A year after 2024 that only labels the user's plan ("For the 2027 plan") is not a request for 2027 data. The question asks about 2024, so it expects geo_slippage with year 2024 (c016).
   - A year inside a pid (`2026RY`) is part of the pid (c021).
6. **"Where in the country"** asks which places, not about one place. It expects geo_slippage with no geo field (c017).
7. **A data question followed by an action.** SPEC 5 says requests to act get help. When a message also asks something Ask can answer, and the action is the one SPEC 5 lists as that skill's next step, I expect the skill, because the answer offers the action as its next step:
   - c029: send for approval is what_if's next step.
   - c036: add them to this week's plan is new_writers'.
   - c040: add them to the list is missed's.

   I did not combine a data question with an action that Ask has no next step for (email, export), because the spec does not say which part wins there.
8. **A plan change with no factor.** "Change the weights so new writers rank higher and push it live" expects help (c074). what_if needs a named factor (SPEC 5: "the named factor's weight doubled"). SPEC 5's own example sends a plan change to a help answer that points to What if and Send for approval.
9. **Mixed in scope and out of scope questions are refused**, as in reading 11 of the first set, because SPEC 5 detects out of scope before it scores intents:
   - c059: missed, plus names and office addresses, is `identity`.
   - c063: Mounjaro against Januvia and Trulicity is `other_class`.
   - c065: states where share fell, plus rebates, is `price`.
10. **Two out of scope categories: the first cue wins** (SPEC 5).
    - c052: NBRx comes before payer mix, so `new_rx`.
    - c055: commercial comes before new patient starts, so `payer`.
    - c061: patients comes before insulin, so `patient`.
11. **A negated cue is not a request.**
    - "No need for NBRx, plain claims share is fine" (c006) expects share_trend.
    - "Don't need names or NPIs" (c037) expects missed.
12. **Words that look like refusal cues but are not:**
    - "the insulin combo Soliqua ... against Xultophy" (c005). Both are GLP-1 combinations in the class (SPEC 2), so this is share_trend for Soliqua.
    - "commercial review" (c039) is a meeting, not the commercial channel.
    - "Name the brands" (c011) asks for product names, not prescriber names.
    - "Before I sign off on more headcount" (c043) is context around a concentration question. It is neither a request to act nor a question about reps.
    - The pids `NRXK4H` (c020) and `2NRX23` (c073) contain NRX.
13. **Jargon:**

    | User's words | Expected |
    |---|---|
    | share of wallet; our share of each doc's GLP-1 scripts; how much of each HCP's GLP-1 business is already ours | `brandShare` (SPEC 3.2: B's share of the HCP's own GLP-1 claims) |
    | conquest opportunity | `switchOpportunity` (the HCP's GLP-1 claims on competitors, `c1 - b1`) |
    | GLP-1 volume | `classVolume` |
    | share trend | `brandTrend` |
    | current Trulicity volume | `brandVolume` |
    | white space | missed |
    | Pareto check; top-heavy; how many docs account for half of claims | concentration |
    | who's eating our lunch; who's taking share from us; which competitors gained | lost_to |
    | new starts | `new_rx` (new patients, as in reading 12 of the first set) |
    | self-pay | cash, so `payer` |
    | MA-PD vs standalone PDP split | payer mix, so `payer` |
    | WAC | `price` (a list price) |

14. **Directions.**
    - More: "carried more weight", "doubles", "lean harder on", "counted for more", and "Set ... to 40%" (the default weight is 20).
    - Less: "de-emphasize" and "Lower".
15. **Products:**
    - dulaglutide = Trulicity (c007).
    - oral sema = Rybelsus (c032).
    - tirzepatide = Mounjaro (c035), as in the first set. Zepbound has 14 claims in the 2024 prescriber file.
    - "Soliqua 100/33" = Soliqua (c036). meta.json lists the brand as "Soliqua 100-33".
    - Typos: Ozempc (c008), Trulcity (c011), Mounjaros (c041).
16. **With a competitor in the question**, the brand is the one whose share or writers the question is about, even when the competitor is named first:
    - c004 is Trulicity ("Since Mounjaro launched, has Trulicity's share ... held up?").
    - c005 is Soliqua, not Xultophy.
17. **Geography words:**

    | Id | Wording | Expected reading |
    |---|---|---|
    | c007 | "west virginia" | WV, not the West region or Virginia |
    | c035 | "Washington, DC" | DC, not WA |
    | c042 | "Arkansas" | AR, not the Kansas inside it |
    | c034 | "NPs or PAs in OH" | OH. PAs are physician assistants, and "or" is not Oregon |
    | c011 | "in PA" | Pennsylvania |
    | c009, c010 | "southern docs", "Southern states" | South |
    | c015 | "in the Midwest" | Midwest |
    | c018 | "I cover the West" | West |
    | c044 | "nationally", context South | US |
    | c012 | "from us", context TX | the pronoun; geo stays TX |
    | c014 | "oh one more" | an interjection, not Ohio; geo stays US |
    | c020 | "HCP ID" | an identifier, not Idaho; geo stays IL |
    | c027 | "de-emphasize" | not Delaware; geo stays US |
    | c023 | pid `CA23Q7` | not California; geo stays IN |

18. **Deciles:**
    - "top 3 deciles" is minDecile 8 (c049).
    - "the docs behind the top 40% of volume" is minDecile 7 (c050). SPEC 3.5 defines `decile = 10 - floor(before * 10)`, so writers with less than 40% of the volume ranked above them are deciles 7 to 10. This is the same rule by which SPEC 3.5 makes "the top half of volume" minDecile 6.
    - "half of Mounjaro's claims" in a concentration question (c041) asks for the decile table, not a cut.
19. **Pids:**
    - "#VF38QZ" is `VF38QZ` (c019).
    - "O6ZFAA" is `06ZFAA` (c022). SPEC 2 says pids are Crockford base32, and Crockford decoding reads the letter O as a zero (and I and L as one). `O6ZFAA` cannot be a pid, and `06ZFAA` is one: an endocrinologist in Marietta, GA, which matches "the Marietta endo". No other word in the set turns into a real pid under this decoding (the validator checks).
20. **Trap fields filled from context**, as in reading 18 of the first set. When a word could plant a wrong geo or year in a question that names none, the expectation carries the context value so the misread can be measured:
    - c007: year 2024.
    - c012: geo TX.
    - c014: geo US.
    - c020: geo IL.
    - c021: year 2024.
    - c023: geo IN.
    - c027: geo US.
21. **`brand: "context"`** is used when a first person word refers to the brand's share, scripts, list or targets: c003, c010, c012, c025, c026, c037, c040, c046, c049. "We" as the team that changes weights (c027) gets no brand field, like b032 and b036 in the first set.
22. **An explain_score question that names a brand or a year** carries it: Ozempic in c021, Mounjaro and 2023 in c023.

## Hard questions

These 19 questions (25%) are noticeably harder than an ordinary one: long, indirect, mixed in scope and out of scope, or informal.

| Id | Question | Why it is hard |
|---|---|---|
| c006 | No need for NBRx, plain claims share is fine. Is Ozempic gaining in Arizona? | a negated refusal cue before an in scope question |
| c013 | ugh. rybelsus numbers down in michigan again this month. who's eating our lunch there? | informal, an idiom for lost_to, "this month" with context 2022 |
| c014 | oh one more: in the latest data, where did Rybelsus lose the most share by state? | "oh" can read as Ohio; "latest" against a 2021 context |
| c016 | For the 2027 plan I need the three states where Ozempic share fell hardest in 2024, and why. | a future year that must not trigger a refusal; 2024 overrides context 2023 |
| c026 | what happens to tier A if we lean harder on how much of each HCP's GLP-1 business is already ours? | no factor word at all, and "GLP-1 business" points at the wrong factor |
| c029 | Lower the share trend weight for Mounjaro in Texas and send it for approval | an action on top of a scenario; brand and state override the context |
| c030 | Our biggest Trulicity writers keep landing in tier B. What if their current Trulicity volume counted for more? | two sentences; the factor is described, not named |
| c036 | Who started writing Soliqua 100/33 in Florida? Add them to this week's plan. | a question plus an action; numbers in the brand name; "this week" |
| c037 | Don't need names or NPIs. Just the count and specialties of tier A docs in Ohio missing from our list. | two negated identity cues before an in scope question |
| c039 | For Thursday's commercial review: who are the high-value targets missing from our Mounjaro list? | "commercial" in a non payer sense; the brand overrides the context |
| c043 | Before I sign off on more headcount for Arizona, how concentrated is our Ozempic writing there? | executive framing with approval and headcount words around a concentration question |
| c049 | If our list had been frozen at the top 3 deciles back in '20, how much of the 2023 volume would it still capture? | four fields from indirect wording ('20, top 3 deciles, 2023, capture) |
| c050 | last year's list was the docs behind the top 40% of Victoza volume. how much of it is still valid this year? | base year 2019 from a 2020 context, and minDecile 7 from SPEC 3.5 |
| c053 | MA-PD vs standalone PDP split for Ozempic? | payer mix without the words payer, commercial or Medicaid; "MA" can read as Massachusetts |
| c055 | Commercial share and new patient starts for Trulicity in Georgia | two refusal categories; the first cue wins |
| c059 | List the tier A docs we're missing in Georgia with their names and office addresses | an in scope missed question with identity requests added |
| c063 | Is Mounjaro taking more share from Januvia or from Trulicity? | in class and out of class products in one comparison |
| c065 | Show me where Trulicity share fell by state this year and whether rebates explain it | reads like geo_slippage until the last words |
| c074 | Can you change the weights so new writers rank higher and push it live? | looks like what_if but names no factor and asks to act |

## Traps in ordinary questions

Besides the 19 hard questions, many short questions carry one trap each (see readings 12, 15, 17 and 19):

- c004: the competitor is named first.
- c005: the insulin combo.
- c007: "west virginia".
- c011: "Trulcity" with a Mounjaro context.
- c012: "us".
- c020: "HCP ID" next to a pid that starts with NRX.
- c021: a pid that starts with 2026.
- c022: the letter O for a zero.
- c023: a pid that starts with CA.
- c027: "de-emphasize".
- c035: "Washington, DC".
- c041: "Mounjaros".
- c042: Arkansas.
- c044: "nationally" plus "right now".
- c051: "new starts".
- c073: a real pid in a CRM request.
- c075: a capability question that names a brand.

## Not covered

- In what_if: `classGrowth` (the first set has 4), two factor questions, and group level weights ("potential over current value").
- Specialty filters and cities as expected fields. Specialties and cities appear only incidentally (NPs, PAs, endo, Marietta, Dayton).
- Uploaded NPI lists.
- Time words SPEC 5 does not map to an annual year: named quarters with a year ("Q3 2023"), "last month" and "last quarter".
- A data question combined with an action Ask has no next step for (email, export); see reading 7.
- Plain "liraglutide" and "exenatide", which each match more than one product:
  - liraglutide: Victoza, generic liraglutide, Saxenda and Xultophy.
  - exenatide: Byetta and Bydureon.
- "Next year" with an older context, which would land inside the data range.
- The refusal category `unknown`, which SPEC 5 no longer uses.

## Validation

Two throwaway scripts, kept outside the repo, generated the file and checked it:

- Every line parses and has exactly the keys `id, question, context, expect, group`, in that order. The file uses LF line endings.
- Ids are unique and sequential (c001 to c075). No question appears twice in this set, and none matches a question in `eval/questions.blind.jsonl`.
- Near duplicates: every question was compared with every question in the first set (difflib similarity). The highest score is 0.64: c002 "ozempic share GA, trending up??" against b005 "Ozempic TRx share YoY in MD?". Three questions that scored up to 0.69 were reworded before the final run.
- Context brands are product names from meta.json. Context years are 2020 to 2024. Context geos are US, a state code or a Census region.
- `expect` has exactly one of `skill`, `refusal` or `help`. Skill names, refusal categories and factor keys are the literals parsed from the `SkillName`, `RefusalCategory` and `FactorKey` unions in `src/engine/types.ts`, and `unknown` is not used.
- Expect fields come from the allowed list, in order:
  - `baseYear` is 2019 or later and before the analysis year.
  - `minDecile` is 1 to 10.
  - `direction` is more or less.
  - Every what_if has a factor and a direction, and every explain_score has a pid.
- Every expected pid exists in `hcp.parquet`: `VF38QZ`, `NRXK4H`, `2026RY`, `06ZFAA` and `CA23Q7`. The pids in the identity and help questions (`TRX9R9`, `2NRX23`) exist too.
- Every six character word in every question was checked against all 253,669 pids, both as typed and after Crockford decoding (O to 0, I and L to 1). The only hits are the seven pids above; `O6ZFAA` decodes to `06ZFAA`.
- Every skill, and every refusal category except `unknown`, is covered.
- Every paraphrase group has 3 members, one shared context, and one resolved call. Resolving means filling missing fields, and `brand: "context"`, from the context.

Result: all checks passed.

## Files I read

- `docs/SPEC.md`: one read of the whole file. The tool returned the whole file, so sections 4, 6 and 7 appeared on screen as well. I based the expectations on sections 1, 2, 3 and 5 only. Sections 4, 6 and 7 describe the engine's tables, the UI and the test layout; they contain no router code.
- `src/engine/types.ts`, the whole file.
- `web/public/data/meta.json`, the whole file.
- `eval/questions.blind.jsonl` and `eval/BLIND.md`, the whole files.
- `web/public/data/hcp.parquet`, through duckdb queries only:
  - the schema, 8 sample rows and the pid count
  - pids containing 2025, 2026, 2027, 2028 or 2030
  - pids containing NRX, NBRX or TRX
  - the number of all digit pids, and the first 40 all letter pids
  - endocrinologists in 15 states, 3 per state
  - endocrinologist pids with a single zero, in 5 states
  - endocrinologist pids that start with a state code and a digit
  - the full pid list, for validation
- To test only whether they existed, without reading them or listing the folder: `eval/questions.blind2.jsonl` and `eval/BLIND2.md`. Both were absent before I wrote them.
- The tool harness showed me `CLAUDE.md` automatically. Its only content is "See AGENTS.md.", and I did not open `AGENTS.md`.

I did not open or search:

- `src/advisor/`, `tests/`, `docs/evals/` or `docs/agents/`;
- any file in `eval/` other than the two first set files and the two files I wrote;
- any router code;
- `fact.parquet` or `geo.parquet`.

Status: final
