# AskCric v2 — working agreement

Ask questions about 19 seasons of IPL in plain English. One text box instead of twenty filtered
pages.

**Status: build-order steps 1–4 done (1–3 on 2026-09-20, 4 on 2026-09-23), then a correctness
review of 1–4 on 2026-09-23.** The ETL and the three Parquet files exist and reconcile, the query
object in `src/query.ts` is derived from the re-labelled corpus, the chips answer questions with no
model, and the text box fills the same object through `src/classify.ts`. The review made the
lexer's gazetteer the data, checks the lexer offline in `pnpm corpus`, and gave the ball grain a
row per non-striker dismissal; *What the review after step 4 found* in NOTES.md has the detail and
four known issues, each assigned to a step. **Next: build-order step 5, the three views.**

**Step 5: the three views.** Today every answer is one plain table in `Answer` in `src/app.tsx`.
Replace it with three views, chosen by the shape of the result (decision 11), never by the
classifier:

1. **One row → a stat line.** A player's record or a pooled figure, e.g. Kohli vs left-arm pace.
2. **Rows keyed by `season` → a chart.** `groupBy: season` is the only such key today.
3. **Anything else → the ranked table.** Leaderboards, comparisons, `batter_hand`/`bowler_kind`
   splits.

Those are the three `if`s. Branch on `rows` and `q.groupBy`; `Answer` gets only `rows` today, so pass it the group.
Don't add a view field to the query object and don't ask the model. Draw the chart as inline SVG:
no chart library, and it's one series. Motion, polish and decision 13's low-confidence chip are
step 6, not this one.

**Done when:** `pnpm smoke` has one check per view (its `link()` opens any query by URL), and
`pnpm smoke`, `pnpm typecheck`, `pnpm corpus` and `pnpm sql` all pass. Then mark step 5 done in
NOTES.md's build order and point this paragraph at step 6.

**The text box stays out of the way.** `src/classify.ts` is imported once by `app.tsx` and only
ever calls `set()`, the same door a chip uses. Keep it deletable. Its check is `pnpm eval`, which
calls classifier.dev for real, so it is a measurement and not a gate. Run it one request at a
time: parallel bursts tripped a 403 proxy guard. Read *What step 4 found* in NOTES.md before
changing its descriptions or its 0.90 threshold.

**When you touch the SQL.** `src/sql.ts` assembles it and holds no cricket; every expression lives
on its metric in `query.ts`. Two traps have `pnpm sql` asserts on the generated text because no
answer looks wrong when they break: `over` is 1-indexed as a human says it and 0-indexed in the
data, and `result` means "the side the subject was playing for won", so it compiles against
`batting_team` or `bowling_team` depending on the subject. `pnpm corpus` and `pnpm sql` must both
pass when you are done.

## Read these first, in this order

1. **`NOTES.md`** — the 19 decisions, what is deliberately not being built, and the build order.
   This is the source of truth. If anything else disagrees with it, it wins.
2. **`CONTEXT.md`** — the glossary. *Grain* is the concept the whole data model turns on; read it
   before touching the schema. The cricket definitions at the bottom are the ones that are
   counterintuitive and the reason text-to-SQL was rejected.
3. **`docs/adr/`** — the two decisions that will look wrong in three months, with the conditions
   that would actually justify reversing them. Read them before proposing a server or an LLM that
   writes SQL; both cases are already argued, and re-opening them needs new evidence, not a new
   opinion.
4. **`docs/diagram/`** — the same design as one canvas, if a picture helps.

## This is a new project

There is an older version of this idea in a different repo. **It is not a reference.** Do not port
from it, do not match its conventions, and do not cite it as precedent. Two things were carried
over and nothing else: the raw data, and the labelled corpus in `src/cases.ts`.

## How to work here

**Laziness, in the specific sense.** Fewest files, shortest diff, standard library before a
dependency, native platform feature before a library, one line before fifty. No interface with one
implementation, no config for a value that never changes, no scaffolding for later. Delete more
than you add.

**Do not be lazy about understanding.** Trace the whole flow before choosing where to change it. A
small diff in the wrong place is a second bug, not a saving.

**Non-trivial logic leaves one runnable check behind** — the smallest thing that fails if the
logic breaks. No frameworks, no fixtures, no per-function suites. The ETL's check is the
reconciliation asserts; the parser's check is the corpus.

**Correctness beats reach.** A question the vocabulary cannot express should decline visibly. A
number that is subtly wrong is the failure mode this whole design exists to prevent.

**Deliberate corner-cuts get a `ponytail:` comment** naming the ceiling and the upgrade path.

## Things that are already decided — do not re-litigate

- **No server.** duckdb-wasm in the browser, three Parquet files. ADR 0001.
- **No text-to-SQL.** Fixed vocabulary, query object, one SQL template. ADR 0002.
- **Three grains, and only three.** Ball, player-innings, match. The list is closed — and step 2's
  re-labelling held it closed, so don't re-open it without a question that needs a fourth.
- **A model in exactly one place** — the text box. Delete it and the app must still work.
- **The classifier never picks the UI.** Result shape does, via three `if`s.
- **No partnerships, streaks, milestones, accounts, or saved queries.** Not yet, on purpose.
- **No planning for generalisation** to databases that change.

Each of these has a written reason and a written reversal condition. Bring evidence, not
preference.

## The interface is a goal, not a polish pass

Genuinely nice, not merely functional. **motion.dev** for animation. No spinners. Chips must feel
physical. Keyboard-first. `prefers-reduced-motion` respected. Load the
`emil-design-engineering` skill before writing UI.

## Stack

Vite + React + TypeScript, deployed as static files. **Zero serverless functions** —
`classifier.dev` allows any browser origin, measured in step 1, so the browser calls it directly.

## What survives from the spike

`src/lexer.ts` (its gazetteer is now read from the data; see *What the review after step 4 found*) and `src/cases.ts` (the corpus — the only instrument that
can measure whether the vocabulary is good enough, re-labelled in step 2).

Step 1 added `src/etl.ts`, `src/bench.ts` and `spike.html`. Step 2 added `src/query.ts` (the query
object and the whole vocabulary) and `src/corpus.ts` (the check). Step 3 added `src/sql.ts` (the
compiler), `src/sqlcheck.ts` (its check), and the app itself — `index.html`, `src/main.tsx`,
`src/app.tsx`, `src/db.ts`, `src/ui.css`. Step 4 added `src/classify.ts` (the text box) and `src/eval.ts` (its
check).

`src/contract.ts`, `src/questions.ts`, `src/tracks.ts`, `src/eval.ts`, `src/score.ts` and
`results/` were deleted in step 2 — all six encoded the dead 27-field shape. `src/eval.ts` is the
new harness, rebuilt against the new object in step 4.

## Commands

```bash
pnpm install
pnpm etl          # JSON + CSV -> public/data/*.parquet. Its 17 asserts are the whole test suite
pnpm corpus       # the 63 cases: valid, every field demanded or justified, and the lexer reads each as labelled
pnpm sql          # the same 63, compiled to SQL and run against the Parquet
pnpm eval         # the 63 through the classifier, for real: accuracy and calibration (needs network)
pnpm smoke        # the built app in headless Chrome: same question, same number, typed or clicked
pnpm bench        # the same wasm the browser runs, timed, in Node
pnpm dev          # the app, at /. /spike.html is still step 1's measurement page
pnpm build        # dist/ — the entire deployment, static files only
pnpm typecheck
```

`data/` is git-ignored and is the one thing carried over from the old repo. If it is missing:
`cp -R ../askcric/data .`
