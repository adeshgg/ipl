# AskCric v2 — working agreement

Ask questions about 19 seasons of IPL in plain English. One text box instead of twenty filtered
pages.

**Status: design settled, nothing built.** The next task is build-order step 1.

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
- **Three grains, and only three.** Ball, player-innings, match. The list is closed.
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

Vite + React + TypeScript, deployed as static files, plus at most one serverless function for the
classifier call — and possibly zero, depending on a CORS check that is part of step 1.

## What survives from the spike

`src/lexer.ts` (works, 59/59, use as-is), `src/cases.ts` (the corpus — the only instrument that can
measure whether the vocabulary is good enough), `src/eval.ts` and `src/score.ts` (the harness).

`src/contract.ts`, `src/questions.ts`, `src/tracks.ts` and `results/` are spike-era and get deleted
when the new query object lands.

## Commands

```bash
pnpm install
pnpm eval -- --track classifier-dev   # all 61 cases, no key, no billing
pnpm eval -- --dry                    # print every payload, call nothing, score the lexer
pnpm typecheck
```
