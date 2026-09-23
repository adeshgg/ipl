# AskCric v2

Ask questions about 19 seasons of IPL in plain English. One text box instead of twenty filtered
pages.

**Build order steps 1 and 2 are done.** The ETL and the three Parquet files exist and reconcile,
both gating unknowns are closed (there is no server, and queries run in 2–19ms), and the query
object is derived from the re-labelled 61-question corpus. Step 3 is next — query object → chips
→ SQL template — and at the end of it the product works with no model involved.

`NOTES.md` is the source of truth for what was decided and why, `CONTEXT.md` is the vocabulary,
`docs/adr/` holds the two decisions worth arguing about, and `docs/diagram/` is the whole design
as one picture.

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
  ├─▶ classifier     one call, one enum decision per field, each with a probability
  │     the only model in the system, and the app works without it
  │     MEASURED 54/60 exact, 99.7% of applied answers right   (pnpm eval)
  │
  ├─▶ QUERY OBJECT   the entire application state, in the URL
  │     { filters, groupBy, metric, dir, having, limit }
  │     text fills it · chips fill it · a link fills it
  │
  ├─▶ one SQL template over three Parquet files
  │     SELECT {groupBy}, {metrics} FROM {grain}   ← the metric declares the grain
  │     WHERE {filters} GROUP BY {groupBy} HAVING {having}
  │     ORDER BY {metric} {dir} LIMIT {limit}
  │
  └─▶ duckdb-wasm in the browser → three views, chosen by result shape
```

## Three ideas, and that is the whole design

**The database ships with the code.** Three Parquet files, 1.88MB, queried by duckdb-wasm in the
page. The data is fixed until the next IPL, small, and public, so there is no server, no pool, and
nothing to secure. Queries take 2–19ms, which means no spinners and no loading states anywhere.
ADR 0001.

**Three grains, one template.** A ball sits inside an innings sits inside a match, so a row can
mean exactly three things — and that list is closed. `deliveries` (295,732 balls, plus a row per
non-striker dismissal), `innings_player` (33,522), `matches` (1,243). Every question compiles to the same SQL; only the
grain and the expressions change, and the metric declares its own grain so a wrong pairing is
unrepresentable. Cricket correctness (average divides by dismissals, strike-rate balls exclude
wides, a bowler is charged wides and no-balls but not byes) lives in the metric expressions,
written once and tested.

Re-labelling the corpus held that list closed under real pressure: the twelve old `team_*`
metrics turned out to be ordinary metrics with a different `GROUP BY`, not a fourth grain.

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

## Where it stands

| | |
|---|---|
| `src/etl.ts` | Cricsheet JSON + the enrichment CSV → three Parquet files. Its 14 reconciliation asserts are the whole test suite |
| `src/query.ts` | the query object and the entire vocabulary — 16 filters plus `groupBy`, `metric`, `dir`, `having`, `limit` |
| `src/cases.ts` | 61 questions with hand-asserted query objects. The only instrument that can measure whether the vocabulary is too limiting |
| `src/corpus.ts` | proves every field and enum value is demanded by a named question, or carries a written reason |
| `src/sql.ts` | the query object → one SQL string. The only place SQL is assembled |
| `src/sqlcheck.ts` | compiles all 61 questions and runs them against the real Parquet |
| `src/app.tsx` | the chips, the URL, the answer. Every chip is generated from the schema |
| `src/db.ts` | duckdb-wasm and the three Parquet files, booted once |
| `src/smoke.ts` | drives the built app in headless Chrome and checks it against the Node answer |
| `src/lexer.ts` | names → ids from a gazetteer read out of the data, and the numeric extractors. Checked offline by `pnpm corpus` |
| `src/classify.ts` | free text → the query object, via the lexer and one classifier.dev call. The only model, and deletable |
| `src/eval.ts` | runs all 61 questions through the text box's path and scores the object, plus a calibration table |
| `src/bench.ts`, `spike.html` | step 1's latency measurements, in Node and in a real page |

Still to build: the three views (step 5), and the interface proper (step 6).

## Running it

```bash
pnpm install
pnpm etl          # → public/data/*.parquet, and 14 reconciliation asserts
pnpm corpus       # the 61 cases: valid, and every field justified
pnpm sql          # the same 61, compiled to SQL and run against the Parquet
pnpm eval         # the 61 through the classifier, for real: accuracy and calibration (needs network)
pnpm smoke        # the built app in headless Chrome: same question, same number, typed or clicked
pnpm bench        # the same wasm the browser runs, timed, in Node
pnpm dev          # the app, at /. /spike.html is still step 1's measurement page
pnpm build        # dist/ — the entire deployment, static files only
pnpm typecheck
```

`public/data/*.parquet` is committed — 1.8MB, and the only reason a fresh clone can run anything,
since the 104MB of raw Cricsheet JSON it is built from is not in git. Re-run `pnpm etl` only when
the ETL itself changes; the scrape is done and must never be re-run.

`pnpm etl` needs that raw data in `data/`. It is the one thing carried over from the older repo:

```bash
cp -R ../askcric/data .    # data/raw/ipl_json, data/raw/register, data/enrichment
```

## Deploying

`pnpm build` writes `dist/` — HTML, JS, CSS, the duckdb wasm, and the three Parquet files copied
out of `public/`. That directory is the entire deployment: static files, no server, no serverless
functions, no build step on the host. The 104MB of raw Cricsheet JSON is an input to `pnpm etl`
and never goes near it.

A first visit transfers ~9.4MB compressed, most of it duckdb-wasm, and caches. Serve it with gzip
or brotli on — uncompressed the wasm alone is 33MB.

Match data is from [Cricsheet](https://cricsheet.org) under ODC-BY, which requires attribution —
the app displays it in the footer.
