# AskCric v2 — working agreement

Ask questions about 19 seasons of IPL in plain English. One text box instead of twenty filtered
pages.

**Status: build-order steps 1 and 2 done (2026-09-20).** The ETL and the three Parquet files exist
and reconcile, both gating unknowns are closed (no server, latency holds), and the query object in
`src/query.ts` is derived from the re-labelled corpus. The next task is build-order step 3 —
query object → chips → SQL template, with no model involved. At the end of step 3 the product
works: click chips, get answers, no classifier anywhere.

**Picking up step 3.** `src/query.ts` is the contract — the SQL template fills its six slots and
nothing else. The metric declares its own grain (`grainOf`), so `FROM` is never a decision.
`METRICS` currently carries `grain`/`family`/`lowerBetter`/`desc` but no SQL; step 3 adds the
expression to each entry, which is where cricket correctness lives (average divides by
dismissals, strike-rate balls exclude wides, a bowler is charged wides and no-balls but not byes
or leg-byes, super overs excluded unless asked). Two filters need care: `over` is 1-indexed as a
human says it and the data is 0-indexed, and `result` means "the side the subject was playing
for won", so it compiles against `batting_team` or `bowling_team` depending on which filter is
set. `pnpm corpus` must still pass when you are done.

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

`src/lexer.ts` (works, 59/59, use as-is) and `src/cases.ts` (the corpus — the only instrument that
can measure whether the vocabulary is good enough, re-labelled in step 2).

Step 1 added `src/etl.ts`, `src/bench.ts` and `spike.html`. Step 2 added `src/query.ts` (the query
object and the whole vocabulary) and `src/corpus.ts` (the check).

`src/contract.ts`, `src/questions.ts`, `src/tracks.ts`, `src/eval.ts`, `src/score.ts` and
`results/` were deleted in step 2 — all six encoded the dead 27-field shape. The eval harness is
rebuilt against the new object in step 4. Git has them at `3c7cacc`.

## Commands

```bash
pnpm install
pnpm etl          # JSON + CSV -> public/data/*.parquet. Its 14 asserts are the whole test suite
pnpm corpus       # the 61 cases: valid, and every field demanded by a question or justified
pnpm bench        # the same wasm the browser runs, timed, in Node
pnpm dev          # then open /spike.html
pnpm typecheck
```

`data/` is git-ignored and is the one thing carried over from the old repo. If it is missing:
`cp -R ../askcric/data .`
