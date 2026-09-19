# AskCric v2

Ask questions about 19 seasons of IPL in plain English. One text box instead of twenty filtered
pages.

**Steps 1 and 2 are built:** the ETL and three Parquet files, the measurements that closed both
gating unknowns (no server, 2–19ms queries), and a query object derived from the re-labelled
61-question corpus. See `NOTES.md` for what was decided and why,
`CONTEXT.md` for the vocabulary, `docs/adr/` for the two decisions worth arguing about, and
`docs/diagram/` for the whole thing as one picture.

```bash
cat docs/diagram/askcric-v2-flow.clipboard.json | pbcopy   # then paste into excalidraw.com
```

## The shape

```
question
  │
  ├─▶ lexer          deterministic, offline, free
  │     names → ids via gazetteer · seasons, over windows, positions,
  │     qualifier floors, top-N via regex        MEASURED 59/59
  │
  ├─▶ classifier     one call, ~12 enum decisions, each with a probability
  │     the only model in the system, and the app works without it
  │
  ├─▶ QUERY OBJECT   the entire application state, in the URL
  │     { filters, groupBy, metric, dir, having, limit }
  │     text fills it · chips fill it · a link fills it
  │
  ├─▶ one SQL template over three Parquet files
  │     SELECT {group}, {metrics} FROM {grain}
  │     WHERE {filters} GROUP BY {group} HAVING {qualifier}
  │     ORDER BY {sort} LIMIT {n}
  │
  └─▶ duckdb-wasm in the browser → three views, chosen by result shape
```

## Three ideas, and that is the whole design

**The database ships with the code.** Three Parquet files, 1.81MB, queried by duckdb-wasm in the
page. The data is fixed until the next IPL, small, and public, so there is no server, no pool, and
nothing to secure. Queries take 2–19ms, which means no spinners and no loading states anywhere.
ADR 0001.

**Three grains, one template.** A ball sits inside an innings sits inside a match, so a row can
mean exactly three things — and that list is closed. `deliveries`, `innings_player`, `matches`.
Every question compiles to the same SQL; only the grain and the expressions change. Cricket
correctness (average divides by dismissals, strike-rate balls exclude wides, a bowler is charged
wides and no-balls but not byes) lives in the metric expressions, written once and tested.

**The query object is the app.** It sits in the URL and renders as editable chips. Typing replaces
it; clicking a chip edits one field and never re-parses, so a correction cannot be re-broken. The
classifier only has to be *close*, because every field it chose is visible and one click from
fixed — which is why a model is a convenience here and never the critical path.

## The interface is part of the point

"Functional" is not the bar. Chips are the primary interaction surface — adding, dropping and
correcting them *is* the app — so that is where the effort goes. **motion.dev** for animation.
No spinners anywhere, because millisecond queries leave nothing to wait for;
transitions carry the feedback instead. Keyboard-first. `prefers-reduced-motion` respected.
The empty state is a designed feature, not a fallback — see decision 15.

## Why not text-to-SQL

Because the cricket rules are not in the schema. A model reading column names writes
`SUM(runs) / COUNT(DISTINCT innings_id)` for batting average and returns a number that is
plausible, well-formatted, and wrong — and nobody notices. A fixed vocabulary has a ceiling; it
does not have that failure mode, and it can be scored against a labelled corpus. Full argument and
the conditions that would reverse it: ADR 0002.

## What is not here

Partnerships, streaks, milestones — they need window functions over the delivery stream, and they
get added when someone asks twice. Accounts and saved queries. Any attempt to generalise this to
databases that change.

## The spike that came first

`src/` currently holds Phase 0: a 61-question labelled corpus, an eval harness, a deterministic
lexer, and a classifier track that runs free against `classifier.dev`. It answered one question —
can a classifier replace the LLM in the parse step — and the answer was yes: 95.1% field accuracy,
monotonic calibration, and a lexer that is perfect and free. The corpus and the harness survive
into v2 and are the reason any future claim about accuracy can be checked instead of argued.

```bash
pnpm install
pnpm eval -- --track classifier-dev   # all 61 cases, no key, no billing
pnpm eval -- --dry                    # print every payload, call nothing, score the lexer
```
