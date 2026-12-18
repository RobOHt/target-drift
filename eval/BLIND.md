# Blind eval set for Ask

`eval/questions.blind.jsonl` holds 96 questions for Ask. They were written without reading how Ask is built (no router, no tests, no existing evals). The set measures how Ask handles questions from someone who knows only what the spec says the app can and cannot answer.

## Who the questions imitate

People at a pharma company typing into a box:

- **Brand managers and brand leads**: share trends, competitor framing ("vs Mounjaro", "are we losing docs to Mounjaro"), and what if questions about the score.
- **Sales leaders, regional business directors and district managers**: states, territories, new writers, lost writers and reps. They write chatty, use abbreviations (docs, MDs, RBD, TRx, Rx, NE, YoY, pts), make typos (trulicty, monjaro, loosing, drifed), and type state codes in capitals.
- **Commercial analytics**: deciles, list retention, "D7 to 10" style cuts, factor keys typed as code (`classGrowth`), and one formal request.
- **Commercial operations**: tiers, scenarios, target lists and the call plan.

## How I chose them

- I started from SPEC 5. Each skill's example question appears once, nearly verbatim, and I wrote paraphrases around it.
- There are 10 paraphrase groups of 3 or 4 questions, one per skill plus one refusal group. Members of a group share the same context, so they must resolve to the same call (the validator checks this).
- I wrote at least 3 questions for each out of scope category in SPEC 5. Where I could, each one looks like an in scope question:
  - NBRx asked per state
  - new writers in 2025
  - phone numbers for new writers
  - patients switching brands
  - an out of class brand losing share to an in class one
  - a list price question that names two brands and the word "list"
- Help questions are contentless prompts, requests for things the app does not do, and a score question without a pid.
- Most contexts are the default (Trulicity, 2024, US). I varied brand, year and geo in two cases: where the question should override the context, and where the expectation does not depend on it (refusals, help, and questions that name every field).
- The pids come from `hcp.parquet`. Most are endocrinologists, who are likely GLP-1 writers. Two are pids that look like numbers or years (`208403`, `5H2022`).

## Format

One JSON object per line:

`{"id", "question", "context": {"brand", "year", "geo"}, "expect", "group"}`

`expect` takes one of three forms:

- `{"skill": ..., fields}`. The fields are `brand`, `geo`, `year`, `baseYear`, `minDecile`, `factor`, `direction` and `pid`. I include a field only when the question determines it; the one exception is reading 18 below. `brand: "context"` means the selected brand. A missing field is not something the question decides, so a checker should not compare it.
- `{"refusal": category}`.
- `{"help": true}`.

`group` is empty for questions outside a paraphrase group.

## Counts

| Expected | Count |
|---|---|
| `share_trend` | 10 |
| `lost_to` | 8 |
| `geo_slippage` | 7 |
| `explain_score` | 6 |
| `what_if` | 9 |
| `new_writers` | 8 |
| `missed` | 5 |
| `concentration` | 7 |
| `drift` | 7 |
| **skills total** | **67** |
| refusal `new_rx` | 4 |
| refusal `payer` | 3 |
| refusal `future_year` | 3 |
| refusal `identity` | 3 |
| refusal `patient` | 3 |
| refusal `other_class` | 3 |
| refusal `price` | 4 |
| **refusals total** | **23** |
| help | 6 |
| **total** | **96** |

`what_if` covers every factor:

| Factor | Questions |
|---|---|
| `classGrowth`, more | 4 (the paraphrase group) |
| `brandVolume`, less | 1 |
| `switchOpportunity`, more | 1 |
| `brandTrend`, less | 1 |
| `classVolume`, more | 1 |
| `brandShare`, less | 1 |

Directions: 6 more, 3 less.

Paraphrase groups (36 questions):

| Group | Size |
|---|---|
| `share_trend_trulicity` | 4 |
| `lost_to_trulicity` | 3 |
| `geo_slippage_trulicity_2024` | 4 |
| `explain_57B59W` | 3 |
| `what_if_classGrowth_more` | 4 |
| `new_writers_mounjaro_oh` | 4 |
| `missed_trulicity` | 3 |
| `concentration_ozempic` | 4 |
| `drift_2022_list` | 4 |
| `refuse_new_rx_mounjaro_oh` | 3 |

Contexts:

- **Brands:** Trulicity 55, Ozempic 18, Mounjaro 16, Rybelsus 6, Victoza 1.
- **Years:** 2020: 3, 2021: 3, 2022: 7, 2023: 7, 2024: 76.
- **Geos:** US 72, states 16 (OH 6, TX 4, NY 2, CA 2, IN 1, FL 1), regions 8 (Northeast 3, Midwest 2, South 2, West 1).

The refusal category `unknown` is not used (see reading 17).

## Readings I chose where the spec leaves room

1. **Relative years count from the analysis year in context, not from the calendar date.** SPEC 5's own example "Which states slipped this year" only makes sense that way, and its `missed` row uses "last year's list" for Y - 1.
   - "this year" = context year: b010, b019, b022, b025 (context 2022), b044.
   - "last year" = context year - 1: b024 (2023), b067 (baseYear 2023).
   - "next year" = context year + 1. In b077 that is 2025, so the expectation is `future_year`.
2. **"This month", "this week" and "this quarter" map to 2024**, even when the context year is older. SPEC 5 says these are answered with the latest annual data. Three questions test it with an older context: b008 (context 2023), b014 (context 2023) and b047 (context 2022). "Today" (b063) has context 2024 anyway.
3. **Molecules map to one product:**
   - dulaglutide = Trulicity (b004).
   - tirzepatide = Mounjaro (b043, b058). Zepbound has 14 claims in the 2024 prescriber file, against 4,694,896 for Mounjaro.
   - semaglutide = Ozempic (b009). Ozempic holds 91% of 2024 semaglutide claims: 9,930,484 of 10,906,364 across Ozempic, Rybelsus and Wegovy.
   - oral semaglutide = Rybelsus (b048).
   - "Bydureon BCise" = Bydureon, from the `brands` list in meta.json (b059).
4. **With a competitor in the question, the brand is the subject:** the brand that "we" sell, or the one losing, not the product after "vs" or "to". See b007, b014, b016, b017, b018.
5. **`brand: "context"` is used only for first person references** (we, our, us, our brand). A question that names no brand and has no first person gets no brand field.
6. **"nationally" overrides a region or state context with `US`** (b009). "my territory" means the context geo (b018, TX).
7. **A Census region the user names is the expected geo for any skill.** Examples: lost_to Midwest (b017), what_if South (b037), new_writers West (b048), concentration Midwest (b058). For geo_slippage, a region limits which states are compared (b023). No share_trend question names a region, because SPEC 5 describes that engine call as national or state.
8. **State codes and words that collide with them:**

   | Question | Wording | Expected reading |
   |---|---|---|
   | b023 | "NE states" | Northeast. "states" is plural and Nebraska is one state. |
   | b005, b047, b059, b060 | "in MD", "in IN", "in PA", "in ME" | the states |
   | b016 | "MDs" | doctors |
   | b006 | "OK so" | okay |
   | b025, b046 | "me" | the pronoun |
   | b024 | "hi" | a greeting |
   | b052 | "South Carolina" | SC, not the South region |
   | b015, b045 | "New York" | NY, even though "new" also appears as a word |

9. **Deciles:**
   - "top decile" = minDecile 10 (b066).
   - "deciles 7 to 10" = 7 (b065).
   - "deciles 8-10" = 8 (b053).
   - "top half of volume" = 6 (b067). SPEC 3.5 says minDecile 6 is "the writers behind the top half of volume".
   - "top decile" inside a concentration question (b055) asks for the decile table, so it is not a minDecile.
10. **`missed` keeps a decile cut the user names.** b053 expects `missed` with minDecile 8. SPEC 5 defines missed against last year's deciles 6 to 10 list; when the user names another cut, I expect it carried rather than silently replaced by 6.
11. **One skill per question.** Some two part questions are covered by one skill:
    - "Which states slipped this year, and why?" is geo_slippage. The SPEC example covers both parts. b024 is the same shape.
    - "are we bleeding Trulicity writers to Mounjaro ..., and roughly how many?" is lost_to (b017).

    A question that mixes in scope and out of scope parts (b071, share trend plus NRx) is refused as `new_rx`. SPEC 5's pipeline detects out of scope before scoring intents, and the refusal offers the closest supported question.
12. **"New patients" is `new_rx`, not `patient`** (b070). SPEC 5 lists new patients with NBRx and NRx. Patient counts, patients switching, adherence and persistence are `patient` (b081 to b083).
13. **Medicare spend is `price`** (b089): Medicare is in scope, but the question is about cost. Rebates at PBMs are also `price` (b088), because SPEC 5 lists rebates under price even though PBMs are payers. "Cost effective" is `price` (b090).
14. **An out of class product asked about next to an in class one is `other_class`** (b086, Lantus losing share to Soliqua).
15. **"forecast" is `future_year`** (b077).
16. **A score question without a pid is help** (b096). SPEC 5 says explain_score needs a pid.
17. **Vague and unsupported questions:**
    - A vague "How are we doing ..." is share_trend for the context brand (b010, and b007 with a competitor).
    - Contentless prompts ("thoughts?"), capability questions ("help", "what can you answer?") and actions the app does not have (email, rep call activity) are help.
    - The refusal category `unknown` is never expected. SPEC 5 does not define it, and the brief asks for help on these.
18. **Trap fields filled from context.** When a trap word could plant a wrong geo or year in a question that names none, the expectation includes that field with the context value, so the misread can be measured:
    - b024 ("hi"): geo US.
    - b025 ("me"): geo US.
    - b030 (pid `208403` contains "2084"): year 2024.

    This is the only exception to "only the fields the question determines".
19. **A pid typed in lowercase is expected in uppercase** (b029, `hk3cyt` = `HK3CYT`). A possessive ("57B59W's", b028) is the same pid.
20. **what_if factor names:**

    | User's words | Factor |
    |---|---|
    | GLP-1 growth, market growth, class growth, `classGrowth` | `classGrowth` |
    | current brand volume | `brandVolume` |
    | competitor volume | `switchOpportunity` |
    | share trend | `brandTrend` |
    | total GLP-1 volume | `classVolume` |
    | brand share of GLP-1 | `brandShare` |

    Direction is more for "more heavily", "bump up", "double", "mattered more" and "more emphasis", and less for "cared less", "half the weight" and "weighted less".
21. **An explicit year in a lost_to or drift question is the analysis year Y:**
    - "did we lose ... in 2022" = year 2022 (b016).
    - "still holds in 2023" = year 2023 (b065).

## Traps and what they test

- **Words that are also state codes:**
  - "OK so" (b006)
  - "me" (b025, b046)
  - "hi" (b024)
  - "or" in "gaining or losing" and "up or down" (b001, b004)
  - "in" before Indiana (b046), and IN as the state (b047)
  - MDs (b016) against MD as Maryland (b005)
  - NE (b023)
  - PA as Pennsylvania (b059)
  - ME as Maine (b060)
- **"new" next to "New York"** (b015, b045). b015 is a lost_to question that contains "new" only inside the place name.
- **South Carolina against the South region** (b052).
- **All capitals** (b022): "STATES" is a valid six character Crockford string.
- **Pids that look like numbers or years:** `208403` (b030) and `5H2022` together with an explicit 2023 (b031).
- **A real pid inside a refusal:** b078 asks for a name and NPI (identity), b083 asks for patient counts (patient).
- **Near misses for in scope skills:**
  - b068 to b070 (NBRx and new patients by state)
  - b076 (new writers in Q4 2025)
  - b079 (contact details for new writers)
  - b081 (patients switching)
  - b087 (list price)
- **Incidental:** ordinary six letter words that are valid Crockford strings (states, brands, change, ranked, market, target, answer) appear in 16 questions. A router that treats such a word as a pid without checking `hcp.parquet` will misroute them. Only b022 is deliberate.

## Not covered

- Specialty filters (there is no expect field for them).
- Cities.
- Years before 2019, or 2019 as the analysis year.
- Named quarters such as "Q4 2023".
- what_if questions that change two factors.
- Uploaded NPI lists.
- The refusal category `unknown`.

## Validation

A throwaway script, kept outside the repo, checked the following:

- Every line parses and has exactly the keys `id, question, context, expect, group`.
- Ids are unique and sequential (b001 to b096), and no question appears twice.
- Context brands are product names from meta.json, years are 2020 to 2024, and geos are US, a state code or a region.
- `expect` has exactly one of `skill`, `refusal` or `help`.
- Skill names, refusal categories and factor keys are the literals parsed from the `SkillName`, `RefusalCategory` and `FactorKey` unions in `src/engine/types.ts`.
- Expect fields come from the allowed list. `baseYear` is 2019 or later and before the year. `minDecile` is 1 to 10. `direction` is more or less. Every what_if has a factor and a direction, and every explain_score has a pid.
- Every expected pid exists in `hcp.parquet`: `57B59W`, `HK3CYT`, `208403`, `5H2022`. The two pids used in refusal questions (`57B59W`, `K2TW5E`) also exist.
- No question contains a real pid other than its expected one, except the two refusal questions above.
- Every paraphrase group has 3 or 4 members, one shared context, and one resolved call. Resolving means filling `context` and missing fields from the context.

Result: all checks passed.

## Files I read

- `docs/SPEC.md`:
  - A search for lines starting with `#`, which showed the section and subsection titles, including the titles of sections 4, 6 and 7.
  - Lines 1 to 130 (sections 1, 2 and 3).
  - Lines 145 to 166 (section 5).

  I did not read the bodies of sections 4, 6 and 7.
- `src/engine/types.ts`, the whole file.
- `web/public/data/meta.json`, the whole file.
- `web/public/data/hcp.parquet`, through duckdb queries only:
  - the schema and 8 sample rows
  - endocrinologists in 10 states
  - all digit pids, year-like pids, and pids that start with a state code
  - a check that some common words are not pids
  - the full pid list, for validation
- To test only whether files exist, without reading them: `eval/questions.blind.jsonl` and `eval/BLIND.md` (both absent before I wrote them), and the byte sizes of `types.ts`, `meta.json` and `hcp.parquet`. I did not list the `eval/` folder.
- The tool harness showed me `CLAUDE.md` automatically. Its only content is "See AGENTS.md.", and I did not open `AGENTS.md`.

I did not open or search `src/advisor/`, `tests/`, `docs/agents/`, anything in `eval/` other than the two files I wrote, or any router code.
