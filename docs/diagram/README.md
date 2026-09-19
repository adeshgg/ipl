# The flow diagram

`askcric-v2-flow.clipboard.json` — paste straight into [excalidraw.com](https://excalidraw.com):

```bash
cat docs/diagram/askcric-v2-flow.clipboard.json | pbcopy
```

`askcric-v2-flow.excalidraw` — the same drawing, opened with File → Open.

No PNG. The canvas is ~2800 × 3900 and an export is unreadable at any size that fits in a
document. Read it in Excalidraw, or read this file.

Regenerate both from `NOTES.md` if the design changes — the diagram is a view of the decision
record, not a second source of truth. If they disagree, `NOTES.md` wins.

**Last synced with `NOTES.md`: 2026-09-20**, after build order steps 1 and 2. The measured
numbers, the query object shape, the stack card and the build order are current.

---

## What is on it

Three columns. The left column is the runtime flow with arrows between the steps; the right
column is the worked examples and the decisions.

### 1 · INGEST — runs once, offline, no model anywhere

Raw data → one TypeScript script → three Parquet files.

- **Raw data** — 1,243 Cricsheet match files plus the enrichment CSV. The scrape is done and must
  never be run again.
- **One script** — flatten every ball into a row, join the CSV by person id, precompute batting
  position and per-innings totals, write Parquet. No ORM, no migrations, no Docker.
- **Its test** — the reconciliation numbers as asserts. 295,732 deliveries, Kohli 9,336 runs,
  Chahal 233 wickets. If those hold, the ETL is correct.
- **Three grains** — the full column list for `deliveries`, `innings_player`, and `matches`.
- Two side cards: **why three grains and never four** (grains are closed, metrics are open), and
  **denormalised on purpose**.
- One card in red: **what flattening does NOT fix.** Removing the JOIN does not remove the
  subject-versus-opponent ambiguity. It moves it into `groupBy`. This corrects a claim made in the
  first draft of the design and is on the diagram so it cannot quietly come back.

### 2 · ASK — what happens when someone types

The vertical spine, each step arrowed to the next:

**Input** → **Lexer** → **Classifier** → **THE QUERY OBJECT** → **Compile** → **Run** → **Render**

- **Input** — a typed question, a clicked chip, or a pasted URL. All three produce a query object.
- **Lexer** — deterministic, offline, free, and runs first. Gazetteer for names, regex for
  numbers. Measured 59/59. Whatever it resolves is never asked of the model.
- **Classifier** — the only model in the system, and not built yet (step 4). One enum decision
  per field in one call, each with a probability. The 95.1% field accuracy was measured against
  the old 27-field shape and needs re-measuring: the two worst-scoring fields no longer exist.
- **The query object** — the entire application state, in the URL. Shown as literal JSON.
- **Compile** — one SQL template. The metric declares its own grain. Cricket correctness lives in
  the metric expressions.
- **Run** — duckdb-wasm in the browser. Measured 2–19ms per query.
- **Render** — three views, chosen by the shape of the result.

Beside the spine, five cards:

- **Chips** — the interpretation, always visible, and the one rule: typing replaces the whole
  object, a chip edits one field and never re-parses.
- **Low confidence is a feature** — a field at 0.6 opens its chip pre-expanded.
- **Nothing fillable means nothing runs** — the query builder opens unexecuted rather than
  answering a question nobody asked.
- **Do we even need a model** — the app must work with the classifier deleted.
- **The UI is a first-class goal** — motion.dev, no spinners, chips that feel physical.

### 3 · The same questions, in the new shape

Five real questions, each with its actual query object. Read them in order:

1. *Virat Kohli vs left-arm pacers* — filters only, no group, one row.
2. *Left-handed batters with the most sixes* — **the same filter field as #1**, differing only in
   `groupBy`. That contrast is the entire subject-versus-opponent story in one glance.
3. *How does Chahal bowl to left- vs right-handers* — it is just `GROUP BY`.
4. *Most centuries by an overseas batter* — the one that switches grain to `innings_player`, and
   the reason the third file exists.
5. *Best economy by an overseas spinner against left-handers* — three `WHERE` clauses and a
   `HAVING`. This one was **unsupported** under the old engine and is ordinary now, which is the
   clearest single argument that the step 2 re-shape was worth doing.

### 4 · The decisions worth arguing about

Both ADRs condensed to **WIN / COST / REVERSE IT IF**, plus what is deliberately not built, the
corpus as the measuring instrument, the stack, and the three things still open.

### 5 · Build order

Six steps, with 1 and 2 marked done and step 3 flagged `<- YOU ARE HERE`. The spike came first
because two unknowns gated everything; both are now resolved (no server, 2–19ms queries).
