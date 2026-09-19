# AskCric v2 — decision record

Design settled 2026-09-19. Nothing is built yet. This file records what was decided and why;
`CONTEXT.md` holds the vocabulary, `docs/adr/` holds the two decisions that will look wrong in
three months, and `docs/diagram/` holds the whole thing as one picture.

**This is a new project.** There is an earlier version of this idea in another repo. It is not a
reference, not a source of code, and not a standard to match — the only thing carried over is the
raw data and the labelled corpus. Nothing below should be read as a port of anything.

**The problem:** a fixed cricket dataset, queried in natural language, instead of a site with
twenty pages and twenty filters.

**The shape:** three Parquet files, one SQL template, a query object that lives in the URL, and a
classifier used in exactly one place.

---

## What was decided

### The data

**1. Three grains, and only three.** Cricket nests a ball inside an innings inside a match, so
there are exactly three things a row can mean: `deliveries` (~295,732 rows), `innings_player`
(~35,000), `matches` (1,243). This list is closed — no future question adds a fourth, because
there is nothing else to nest. Definitions in `CONTEXT.md`.

`innings_player` exists because centuries, fifties, highest score, best figures and five-wicket
hauls are properties of an innings, not of a ball. No ball knows it was part of a century, so no
amount of cleverness computes them while grouping ball rows.

**2. Denormalised on purpose.** Every ball row carries the batter's attributes and the bowler's
attributes already flattened onto it. Columnar dictionary encoding makes the repeated strings
nearly free, and it removes every JOIN.

**What this does not fix:** it does not remove the subject-versus-opponent ambiguity. "Kohli
against left-arm pace" and "Chahal against left- and right-handers" produce the *same* `WHERE`
clause and differ only in `GROUP BY`. Something still has to read English and decide which. The
ambiguity moved from the schema into one field; it did not disappear. Any claim that flattening
"makes the question disappear" is wrong and should not be repeated.

**3. One ETL script, TypeScript, idempotent.** Reads the Cricsheet JSON and the enrichment CSV,
writes three Parquet files. No ORM, no migrations, no Docker, no `schema.sql`. The scrape is
already done and must never be re-run.

Its test is the reconciliation numbers, as asserts: 1,243 matches · 2,514 innings · 295,732
deliveries · 14,705 wickets · 964 people · 36 venues · 15 franchises · 19 seasons. Spot checks:
Kohli 9,336 runs, Chahal 233 wickets, SRH 287 in 2024. After enrichment: 866 batting hands · 798
bowling styles · 896 nationalities.

**4. Batting position is computed at ingest**, as an integer column on the ball row — not derived
at query time. Same for anything else that would otherwise need a window function to recover.
Precomputing offline against immutable data is the cheapest trade in the project.

### The query

**5. One SQL template.** `SELECT {group}, {metrics} FROM {grain} WHERE {filters} GROUP BY {group}
HAVING {qualifier} ORDER BY {sort} LIMIT {n}`. Cricket correctness lives in the metric
expressions, written once, tested individually.

**6. The grain is declared by the metric**, not chosen by a classifier and not looked up in a
second table: `{ sql: 'MAX(runs)', from: 'innings_player' }`. A mismatched combination is
unrepresentable rather than merely unlikely.

**7. The query object is the application state.** It lives in the URL. Text fills it, chips fill
it, a link fills it; everything downstream reads it. Shareable, bookmarkable, diffable, testable
without a browser.

**8. One nullable `metric` field, not a list.** There are two different things here: the *named
metric* (what you sort by — often absent, as in "Kohli vs left-arm pace") and the *display bundle*
(which columns appear — never absent). Only the first is a judgement call. The bundle is a static
default per role, and role derives from which filter the person landed in: a person in `batter`
means batting columns.

### The model

**9. Fixed vocabulary, not text-to-SQL.** ADR 0002. The short version: the cricket rules are not
in the schema, a model writing raw SQL will return numbers that are plausible and wrong, and
generated SQL cannot be scored against a corpus.

**10. A model is used in exactly one place: the text box.** Free typing over phrasings nobody
anticipated is the only part of this system that genuinely needs one. Everything else was pushed
into regex, gazetteers, static defaults, and `if` statements on the result shape.

**11. The classifier never picks the UI.** The result's shape already determines the view — one
row is a stat line, rows keyed by a person or team are a ranked table, rows keyed by season or
over are a chart. Three `if`s. Asking a model is asking a question we already have the answer to.

**12. The lexer runs first and owns what it can.** Names resolve through a gazetteer over the 964
people, 15 teams and 36 venues. Seasons, over windows, batting positions, qualifier floors and
top-N are regexes. **Measured: 59/59 on all five numeric fields.** Nothing the lexer resolves is
ever asked of the model.

### The interface

**13. Chips are the substrate, not a fallback.** Every set field renders as an editable chip. The
menu to add one is built from the schema, so it covers the whole query space without per-query UI.
Low classifier confidence just means a chip opens pre-expanded showing the alternatives it was
torn between — that is the entire "needs confirmation" feature, for free.

**14. Typing replaces everything; a chip edits one thing.** Two writers, one object, no merge. A
chip edit writes straight to the query object and never re-parses, so a correction cannot be
re-broken by the parser. Retyping discards chip edits, which is fine, because the user did it on
purpose. There is no "which fields did the user touch" hidden state.

**15. Nothing fillable means nothing runs.** If the classifier cannot fill anything above
threshold — "who was the best captain" — the app lands on the chips with the query
**unexecuted**: an empty state and an open query builder. Never a confident table answering a
question nobody asked, and never a dead-end refusal. This is also the cheapest way to discover
what the vocabulary is missing.

### The stack

**16. duckdb-wasm in the browser, no server.** ADR 0001. Single-digit millisecond queries, static
hosting, nothing to secure. Costs ~13MB on first load.

**17. Vite + React + TypeScript**, deployed as static files, plus **at most one** serverless
function. `api.typesafe.ai` requires a bearer token, which cannot ship in a static site;
`classifier.dev/v1/classify` sends no auth header, so the browser may be able to call it directly.
Untested — check CORS during the spike. If it works, there is no server at all.

**18. This repo, not a new one.** The corpus and the eval harness are the two assets that are
expensive to rebuild. `src/lexer.ts` is a working drop-in. `contract.ts`, `questions.ts`,
`tracks.ts` and `results/` get deleted when the new query object lands.

### The look and feel

**19. The interface is a first-class goal, not a coat of paint.** "Functional" is not the bar.
This should be genuinely nice to use, and that is part of why the project exists.

- **motion.dev** is the animation library.
- **No spinners, anywhere.** Queries take single-digit milliseconds, so there is nothing to wait
  for. Transitions carry the feedback that a loading state would otherwise carry. The one real
  wait is the first-load Parquet fetch, and that gets a proper designed state rather than a
  throbber.
- **Chips must feel physical.** They are the primary interaction surface — adding, dropping,
  editing, and correcting them is the app. This is where the animation budget goes.
- **Keyboard-first.** The text box and the chip menu should both be fully operable without a
  mouse.
- **`prefers-reduced-motion` respected everywhere.**
- Empty, first-load, and error states are designed, not afterthoughts. Decision 15 makes the
  empty state a *feature* — it is the query builder — so it deserves real attention.

Load the `emil-design-engineering` skill before building UI. It covers interaction polish,
accessibility, touch targets, easing, and reduced-motion. There is no motion.dev-specific skill
installed; add one if the need shows up.

---

## What is explicitly not being built

**Partnerships, streaks, milestones.** They need window functions over the delivery stream rather
than the aggregate template. Ship without them and say so. Add each when someone asks twice — the
`innings_player` grain makes partnerships cheap when that day comes, since a `stand_index` column
drops straight into it.

**Accounts, saved queries, anything needing a write.** The day a write arrives, add Postgres for
that and leave the cricket data in Parquet.

**Generalisation to changing databases.** Dropped deliberately. Every load-bearing choice here is
the opposite of generalisable — a hand-flattened table, hand-written cricket metrics, a cricket
gazetteer, a fixed vocabulary. The thing that transfers is the *pattern*, not the code, and the
pattern is learned by building it concretely once.

**LLM-written SQL as an escape hatch.** Correct shape, wrong time. Build it only when the corpus
shows the ceiling is real. See ADR 0002.

---

## What the spike measured

The Phase 0 spike asked whether a classifier can replace an LLM in the parse step. Three results
survive into v2:

**The lexer is free and perfect.** 59/59 on seasons, over windows, batting positions, qualifier
floors and top-N — including four cases that were real observed LLM failures. This is the finding
that justifies the split, and it is independent of how any model scores.

**Jev via `classifier.dev`, all 61 cases:** 95.1% field accuracy over 1,595 decisions, 25/61 exact,
~1.1s per case, no errors, no key, no billing.

**Calibration is monotonic and steep:** 34% correct below 0.60, 89.8% at 0.90–0.95, 98.9% above
0.95. The confidence number is load-bearing, which is what makes decision 13 work. At T=0.90 only
23% of cases clear every field — under the old design that was a failure; under decision 13 it
means 77% of questions have a chip worth highlighting.

The weakest fields were `matchupSplit` (72.9%) and `compareMode` (78.0%), and the dominant failure
was reading "X vs left-arm pace" as a comparison rather than a matchup. Both fields are gone in
the new shape — they collapse into `groupBy` — so those numbers do not carry forward. They do
carry a lesson: when a field scores badly, redesign the question before doubting the model. Option
descriptions are the entire accuracy lever on a zero-shot classifier.

**The corpus is the instrument.** 61 questions with hand-asserted parses, built from real observed
LLM failures. It is labelled against the old 27-field shape and needs re-labelling against the new
~12-field object before it is worth anything — roughly an afternoon, and unavoidable, because
without it "the vocabulary is too limiting" stays a feeling instead of a number.

---

## Build order

Two unknowns gate everything, and they are both cheap to resolve.

**1. The spike — one afternoon.** Write the ETL script, produce the three Parquet files, load them
in a blank page, and run the ugliest query available: `GROUP BY batter` over 295k rows with three
filters and a `HAVING`. Print the milliseconds. In the same sitting, check whether
`classifier.dev` allows a browser origin. Those two answers decide whether there is a server and
whether the latency story holds.

**2. Re-label the corpus** against the new query object. Do this before writing the vocabulary, not
after — the rule is that an enum value exists only because a real question demanded it.

**3. Query object → chips → SQL template.** The substrate, in that order, with no model involved.
At the end of this step the product works: typing nothing, clicking chips, getting answers.

**4. Wire the classifier into the text box.** Same week, not the same quarter. It must remain
removable — if the classifier is deleted the app still works, which is the property that keeps it
off the critical path.

**5. The three views.** Stat line, ranked table, chart, chosen by result shape.

**6. Make it feel good.** Decision 19. Motion on the chips, the designed first-load state, the
keyboard paths, the empty state. This is a named step, not a polish pass that gets cut — the
interface being genuinely nice is part of why this project exists.

Stop after 6 and use it before deciding anything else.

---

## Where everything lives

| file | what it is |
|---|---|
| `NOTES.md` | this file — the 19 decisions, what is not being built, the build order |
| `CONTEXT.md` | the glossary. Grain, filter vs group, and the cricket definitions that are counterintuitive |
| `docs/adr/0001-*` | the database runs in the browser — the trade, and what would reverse it |
| `docs/adr/0002-*` | fixed vocabulary, not text-to-SQL — the trade, and what would reverse it |
| `docs/diagram/` | the whole design as one Excalidraw canvas, plus a written walkthrough |
| `src/cases.ts` | the 61-question labelled corpus. The measuring instrument. Needs re-labelling (build order step 2) |
| `src/lexer.ts` | the deterministic extractor. Works, 59/59, survives into v2 as-is |
| `src/eval.ts`, `src/score.ts` | the eval harness. Survives |
| `src/contract.ts`, `src/questions.ts`, `src/tracks.ts`, `results/` | spike-era, delete when the new query object lands |

If the diagram and `NOTES.md` disagree, `NOTES.md` wins.
