# Fan DRS — working agreement

The app was called AskCric v2 until its public launch (2026-12); older notes and commits use that name.

Ask questions about 19 seasons of IPL in plain English. One text box instead of twenty filtered
pages.

**Status: all six build-order steps done** (1–3 on 2026-09-20, 4–6 on 2026-09-23). The ETL and
the three Parquet files exist and reconcile, the query object in `src/query.ts` is derived from
the re-labelled corpus, the chips answer questions with no model, the text box fills the same
object through `src/classify.ts`, the answer is one of four views, and decision 19's motion,
first-load, keyboard, empty-state and offer-chip work is in. *What steps 5 and 6 built* in NOTES.md
has the detail. **First use (2026-09-26)** reported eight things; *What first use found* in NOTES.md
says what changed — chiefly `bySeason`, `settle`, and the page as one sheet. *What the second pass
added* covers stage, venue, opponent, single innings, fielding and the match-level questions, all
still on three grains.

**The four views are four `if`s** in `Answer` in `src/views.tsx` (decision 11): one row is a stat
line (a side's record leads with a pie), rows keyed by season (`bySeason`) are a chart with a series
per group (bars for a total, a line for a `rate` metric), two or three rows (or however many
players the chips named) with no top-N are a comparison (radar plus the numbers side by side),
anything else is the ranked table, drawn as horizontal bars above it when it is 30 rows or fewer.
Past five series the chart and the radar become a panel each on one scale (small multiples). Beneath a stat line or a comparison
the app also draws its seasons, and beneath a season chart the seasons summed — the same query with
one key more or fewer, run by `app.tsx`. They branch on the rows and the query that produced them, never on the
classifier; don't add a view field to the query object. Nothing is measured in JS: bars are CSS
scales in a grid and the two SVGs use a fixed viewBox, because an SVG drawn at a measured width
once put bars over the wrong seasons. Series colours follow the entity, never its rank, and stop
at five (validated all-pairs for colour-blind separation); a sixth series is a sixth panel, never a sixth colour.

**The text box stays out of the way.** `src/classify.ts` is imported once by `app.tsx` and only
ever calls `set()`, the same door a chip uses. Keep it deletable. Its check is `pnpm eval`, which
calls classifier.dev for real, so it is a measurement and not a gate. It runs one request at a
time and over IPv6 only: classifier.dev's 403 proxy guard refuses a carrier's shared IPv4 address
outright (*What the eval found* in NOTES.md). Read *What step 4 found* in NOTES.md before
changing its descriptions or its 0.80 threshold (lowered from 0.90; *The bar at 0.80*).

**Ranked lists get their defaults as chips.** `settle` in `src/sql.ts` fills what a ranked list of
players cannot do without — a floor on a rate (10 balls for a matchup, 60 for an open board), a
top-N, and for a named player's opponents the player's strike rate — and both the text box and the
chips call it when they reshape a question. The compiler never does, so every default is visible
and removable. `pnpm corpus` fails a label that is missing one.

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
4. **`docs/walkthrough/`** — how it works, as ten Excalidraw canvases, if a picture helps.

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
- **The classifier never picks the UI.** Result shape does, via four `if`s.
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
check). The charts pass split the views out into `src/views.tsx`.

`src/contract.ts`, `src/questions.ts`, `src/tracks.ts`, `src/eval.ts`, `src/score.ts` and
`results/` were deleted in step 2 — all six encoded the dead 27-field shape. `src/eval.ts` is the
new harness, rebuilt against the new object in step 4.

## Commands

```bash
pnpm install
pnpm etl          # JSON + CSV -> public/data/*.parquet. Its 21 asserts are the whole test suite
pnpm corpus       # the 117 cases (5 must decline): valid, every field demanded or justified, and the lexer reads each as labelled
pnpm sql          # the same cases, compiled to SQL and run against the Parquet
pnpm eval         # the 112 answerable cases through the classifier, for real: accuracy and calibration (needs network, IPv6)
pnpm smoke        # the built app in headless Chrome: a check per view, typed or clicked, same number as Node
pnpm bench        # the same wasm the browser runs, timed, in Node
pnpm dev          # the app, at /. /spike.html is still step 1's measurement page
pnpm build        # dist/ — the entire deployment, static files only
pnpm typecheck
```

`data/` is git-ignored and is the one thing carried over from the old repo. If it is missing:
`cp -R ../askcric/data .`
