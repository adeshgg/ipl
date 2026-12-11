# Fan DRS (was AskCric v2) — decision record

Design settled 2026-09-19. Build order steps 1–3 done 2026-09-20, steps 4–6 2026-09-23. All six
are done; the next thing is to use it. This file records what was decided and why; `CONTEXT.md` holds the vocabulary, `docs/adr/`
holds the two decisions that will look wrong in three months, and `docs/walkthrough/` explains
how it works as ten Excalidraw canvases.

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
there are exactly three things a row can mean: `deliveries` (295,732 balls, plus 571 non-striker
dismissal rows — see *What the review after step 4 found*), `innings_player`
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
without a browser. The address is `?batter=virat-kohli&phase=death&by=bowler&stat=economy`; `src/link.ts`
is the one place that knows the grammar, and `pnpm corpus` round-trips every labelled question
and every name in the vocabulary through it. The first form, JSON in the hash, still opens and is
rewritten to the short one. A name nobody has, or two people share, declines rather than dropping.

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
row is a stat line, rows keyed by season are a chart, two or three rows with no top-N are a
comparison, anything else is a ranked table. Four `if`s (three until *What the charts pass
added*). Asking a model is asking a question we already have the answer to.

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

**16. duckdb-wasm in the browser, no server.** ADR 0001. Millisecond queries, static hosting,
nothing to secure. **Measured:** ~9.4MB compressed on first load (7.3MB wasm + 1.88MB Parquet +
0.3MB app), 2–19ms per query. The wasm figure was recorded as ~3MB in step 1 and corrected against
a real production build in step 3.

**17. Vite + React + TypeScript**, deployed as static files, and **zero serverless functions**.
`api.typesafe.ai` requires a bearer token, which cannot ship in a static site;
`classifier.dev/v1/classify` sends no auth header. **Measured 2026-09-20: it allows any browser
origin** — preflight and the real POST both return `access-control-allow-origin: *`, and rate
limits (3,000/min, 20,000/day) are counted per client IP, so every visitor gets their own budget.
The browser calls it directly. There is no server at all. **Caveat measured in step 4:** the
free tier refuses "anonymous proxy traffic" (403, `proxy_requires_payment`), and it applied that
to a Reliance Jio mobile address — carrier-grade NAT, i.e. many real users behind one IP. It
refuses that shared IPv4 address on every request, not after a burst; IPv6 from the same phone goes
through. See *What the eval found*.

**18. This repo, not a new one.** The corpus and the eval harness are the two assets that are
expensive to rebuild. `src/lexer.ts` is a working drop-in. `contract.ts`, `questions.ts`,
`tracks.ts` and `results/` get deleted when the new query object lands.

### The look and feel

**19. The interface is a first-class goal, not a coat of paint.** "Functional" is not the bar.
This should be genuinely nice to use, and that is part of why the project exists.

- **motion.dev** is the animation library.
- **No spinners, anywhere.** Queries take 2–19ms (measured), so there is nothing to wait
  for. Transitions carry the feedback that a loading state would otherwise carry. The one real
  wait is the first-load Parquet fetch, and that gets a proper designed state rather than a
  throbber. *Amended 2026-12-11:* one exception — a skeleton that holds the answer's place (the
  meta line, the stat grid, a row of bars; no spinner, no words) while a typed question is being
  read or a query runs for longer than 150ms, because the owner saw the previous answer sitting
  under the new question. Chip edits answer in milliseconds and never show it.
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
LLM failures. It was labelled against the old 27-field shape; step 2 re-labelled it against the new
query object, which is what turns "the vocabulary is too limiting" from a feeling into a number.
See *What step 2 found*.

---

## What step 1 measured

**There is no server.** `classifier.dev/v1/classify` returns `access-control-allow-origin: *` on
both the preflight and the real POST, accepts `content-type`, and rate-limits per client IP. The
"at most one serverless function" in decision 17 is now zero.

**The data is far smaller than assumed.** 1.88MB of Parquet, not ~10MB — `deliveries` 1.44MB,
`innings_player` 414KB, `matches` 24KB. zstd over dictionary-encoded columns does the work that
decision 2 predicted, more of it than predicted.

**The latency story holds.** Warm medians over the real files: full scan 3.5ms · runs per season
6.8ms · Kohli vs left-arm pace 9.2ms · `GROUP BY batter` with three filters and a `HAVING` 11.3ms
· economy for overseas spin vs left-handers (three filters + `HAVING`) 18.8ms. Centuries at
`innings_player` grain 1.7ms. Nothing here needs a spinner. Note the honest number is 2–19ms, not
"single-digit" — the two heaviest shapes are 11ms and 19ms.

**Boot, confirmed in a real browser:** duckdb-wasm boots in 515ms, the three Parquet files fetch
and register in 887ms, and the ugly query then runs cold in 17ms / warm median 11ms — against
11.3ms for the same query under Node. The wasm numbers transfer; first load is ~1.4s of setup
before the first answer, on localhost with a warm cache.

**The ETL reconciles exactly.** All 13 asserts pass, including the three spot checks. Two required
canonicalisation that the design had not named: 19 raw team strings collapse to the 15 franchises
via four renames, and 60 raw venue strings collapse to 36 grounds via the pre-comma prefix plus
five ground renames. Both are in `src/etl.ts` as small literal maps.

**Still unmeasured:** memory on a mid-range phone, and the page-load numbers in a real browser
rather than the same wasm binary under Node.

---

## What step 2 found

Re-labelling all 61 questions against the new object, and deriving the vocabulary from that rather
than the other way round. `pnpm corpus` now enforces the rule as a build failure.

**27 fields became 16 filters plus five.** The whole object is `filters`, `groupBy`, `metric`,
`dir`, `having`, `limit`. Every one of the 16 filter fields is demanded by a named question; the
check fails if one stops being.

**The two worst-scoring fields no longer exist.** `matchupSplit` (72.9%) and `compareMode` (78.0%)
both turned out to be `groupBy` wearing different hats. "Kohli versus Bumrah" is two filters and
no group; "Compare Ashwin and Jadeja" is one bowler filter holding two ids plus `groupBy: bowler`;
"How does Chahal bowl to left- vs right-handers" is `groupBy: batter_hand`. The classifier never
has to tell those apart again, because they are the same question.

**The twelve `team_*` metrics collapsed too.** `team_sixes` is `sixes` with `groupBy: "team"`.
`team_innings_runs` is `runs` with `groupBy: "team_innings"` — one row per team innings, which is
a finer GROUP BY key, not a fourth grain. The grain list stayed closed under the pressure of a
real corpus, which is the first actual evidence for decision 1.

**The rank-direction bug became unrepresentable.** `dir: null` means the metric's natural
direction, so "best strike rate" and "best economy" both set no direction at all and resolve
opposite ways. Only "worst" sets `dir`. The real observed LLM failure — emitting `asc` for "best"
and returning the worst strike rates — has no field left to get wrong.

**60 of 61 are now expressible, up from 59.** `overseas-spinner-vs-lhb-econ` ("best economy by an
overseas spinner against left-handers") was unsupported under the old engine and is now three
WHERE clauses and a GROUP BY. The one remaining decline is `csk-vs-mi-h2h`, which needs a
team+opponent filter pair with OR semantics and a `winner` group — semantics nothing else wants.
It stays declined until a second question asks, and decision 15 already covers what the app does
with it.

**Seven vocabulary items are undemanded and say why.** `groupBy: season` exists because decision
11 routes season-keyed results to the chart view; `fours` and `dismissals` are display-bundle
members; `hundreds`, `fifties`, `highest_score` and `innings` stand on `innings_player`, which
would otherwise have no metric at all. The check prints all seven every run rather than letting
them hide.

**The ETL grew one column.** `winner` is now on every ball row, because "lowest total successfully
defended" and "best team win percentage" need it and neither is a match-grain question. That is
decision 2's own rule — add a column back when a query actually needs one.

---

## What step 3 built

The query object compiles to SQL and the chips drive it. No model anywhere: `pnpm dev` and the
product answers questions.

**`src/sql.ts` is the only place SQL is assembled**, and it holds no cricket. Every expression
lives on its metric in `query.ts`, which is what makes "an average divides by dismissals" a thing
written once. The compiler decides three things and nothing else: which slot each field fills,
what the grain calls each column, and which side the subject was on.

**The check had to execute.** `pnpm sql` compiles all 61 questions and runs them against the real
Parquet, because a SQL template type-checks perfectly and still returns a number that is quietly
wrong. Four things it caught, none of which a reading would have:

- **A team total is not the sum of its batters' runs.** `runs` as `sum(runs_batter)` made SRH's
  record 272; it is 287, and the 15 in between are extras, which belong to the team and to no
  batter. `runs` now carries an `asTeam` expression, used when one row of the answer is a team.
- **`innings_player` held 108 super-over rows**, which CONTEXT.md says are excluded from
  everything. The ETL now drops them before it aggregates; all 14 reconciliation asserts still
  pass.
- **`retired hurt` was dividing batting averages.** 19 of them. A retired *out* is a dismissal; a
  retired hurt is not.
- **"left- vs right-handers" came back as three rows**, the third keyed `null` — 114 balls of
  295,557 have no recorded batting hand. Group keys are now `IS NOT NULL`, so grouping and
  filtering agree about which rows exist.

**Two things only showed up in use.** Both were found by a person clicking, not by any check,
which is the argument for step 3 shipping before step 4 rather than after it:

- **Nobody searches for "V Kohli".** Cricsheet writes the scorecard abbreviation and that is all
  the ball rows carry, so typing "virat" matched nothing. `enwiki_title` from the enrichment CSV
  is the name a person types, and 774 of the 804 who have played have one, so `innings_player`
  gained a `full_name` column — decision 2's rule, a column added back because something needs it.
  The chip searches on both halves (`Vaibhav Sooryavanshi (V Suryavanshi)`) and shows only the
  first, because the two spellings disagree often enough to matter.
- **A pooled chip looked exactly like a split one.** Two batters in one filter added them
  together, which is correct and invisible. There is still no `versus` chip — decision 8 deleted
  that field and step 2 confirmed it — but the chip that pools now says it is pooling and offers
  the group that splits it, and the row count says what one row means. That is the entire
  subject-versus-opponent distinction made visible without adding a field to the query object.

Penalty runs left the bowler's account at the same time: 10 runs across two balls in 19 seasons,
but a penalty is not charged to anyone, and the expression is the place that says so.

**The chips are generated, not written.** `FILTER_UI` in `query.ts` gives each filter its shape —
a list, a pair, an enum, or options read out of the Parquet at boot — and `app.tsx` has no
per-field branch anywhere. Adding a filter is one line in `Filters`, one in `FILTER_UI`, one in
the compiler. That is decision 13 holding up: the chips already cover parts of the query space no
corpus question has ever asked for.

**The first-load number was wrong.** Step 1 recorded ~3MB of wasm from a dev server; the first
production build says `duckdb-eh.wasm` is 33MB raw and 7.3MB gzipped, so a first visit is ~9.4MB.
Corrected in decision 16 and in ADR 0001. The query latency story is untouched.

---

## What step 4 found

The text box fills the query object through `src/classify.ts`: the lexer first, then one
classifier.dev request holding ~13 enum questions, then plain code that writes the object. The
model answers which side each named person is on, which attributes are mentioned, what one row of
the answer means, what it is ranked by, and whether "worst" reverses it. Everything else is
deterministic. `pnpm eval` runs all 61 through that path.

**54 of 60 exact, and every miss is a field left unset, not a wrong one.** Of model answers that
clear the 0.90 bar, 99.7% are right (707 of them, ~95% of all answers). Three runs of the
0.90–0.95 band scored 49/50; below 0.90 it drops under 60%. The spike's calibration survived the
new shape. ~0.6s per question.

**Raising the bar to 0.95 was tried and reverted.** It cost seven exact parses to prevent one
error, and a dropped field is not safe: "Rohit vs spin" without the spin filter is Rohit's career
line, which is the bug that started this project. Confidence moves about ±0.05 between identical
runs, so the error at exactly 0.90 was fixed in its description instead ("plain spin names no kind
of spin").

**Masking cannot tell "Kohli vs Rohit" from "Kohli vs Bumrah".** Once both are `<PLAYER_n>` they
are the same sentence. The question stays masked, so no other answer leans on who a player is, but
each role question is told the name. That fixed all three wrong roles. Two people in one role with
no group now always splits; every comparison in the corpus agrees.

**What is left is decision 13's job.** The six remaining misses are right answers below the bar:
`batter_hand` groups at 0.5–0.85, "left-handers in the powerplay" at 0.84, "lowest total defended"
reading `runs` at 0.7. A chip that opens pre-expanded with the model's first guess would turn every
one of them into a single click. That is not built — today a below-bar answer is dropped — and it
belongs with step 6's chips. One label is arguable rather than missed: "Compare Raina and Rayudu"
names no statistic, and the model says so at 1.00.

**Two labels were made consistent.** `wrist-best-econ` gained `bowler_kind: spin`, as every other
case with `bowler_spin` already had; the SQL answer is the same. `runs` and `highest_score` got
sharper descriptions, since the model read "highest team total" as the batter's innings record.

**The free tier has a proxy guard.** A burst of four parallel requests from a Jio mobile address
was refused wholesale for several minutes: 403, "Anonymous proxy traffic requires a funded API
key", well under the published rate limit. `pnpm eval` is sequential now and has not tripped it
since. (Corrected in *What the eval found*: it was never the burst. The guard refuses Jio's shared
IPv4 address outright, and the runs that worked went over IPv6.) In the app a refused call is not
fatal — the lexer's half still fills the object and a line says the model was unreachable — but
CGNAT is how a large share of Indian mobile users reach the internet. **Unmeasured, and the one
thing that could reopen decision 17:** whether ordinary one-question-at-a-time traffic from shared
carrier IPs trips it. (It does, on IPv4; see *What the eval found*.) If it does, the reversal is a
funded key behind exactly one serverless function, and nothing else in the design moves.

---

## What the review after step 4 found

Prompted by a report: "Kohli against left arm pace at death" gave the same number as the question
without "at death". The lexer knew "at the death" and "death overs" but not "at death", and phase
is the lexer's alone, so the filter dropped without a word. This was **decision 15's failure
mode, not a parsing detail**: a confident answer to a question nobody asked.

**The same hole was much larger for names.** The lexer's gazetteer was the spike's 70 hand-typed
names, not the 964 decision 12 describes. Anyone else — Suryakumar, Jaiswal, Klaasen, Head —
vanished, and "Suryakumar Yadav against spin" answered every batter against spin, pooled. The
gazetteer is now the data: every Wikipedia title and scorecard name in `innings_player` (1,442
names for 804 players), plus a first name or surname that only one player has. Two rules keep it
honest: a name two people share (Harmeet Singh) resolves to nobody, and a unique surname that is
also an English word — More, Head, Deep, White, Hope — needs the full name, because "more than
500 balls" is not about Kiran More. The franchise list gained the five defunct teams and the old
names. ~3.5ms per question.

**The lexer had no offline check.** Its only measurement was `pnpm eval`, which needs the network
and is not a gate. `pnpm corpus` now runs `lex()` over every case and fails on any field the lexer
owns that does not match the label: people, teams, seasons, phase, overs, positions, qualifier
floor, top-N. Reverting the phase regex fails it on the reported question. Two cases were added:
`kohli-vs-left-arm-pace-at-death` and `jaiswal-vs-left-arm-pace`. `pnpm eval`: 56/62 exact, the
same six below-bar misses as step 4, nothing new.

**Batting averages missed non-striker dismissals.** `OUT` counts `player_out = batter`, and the
batter of a ball row is the striker, so a run-out at the non-striker's end belonged to nobody's
average: 567 dismissals in 19 seasons (569 non-striker outs, less 2 retired hurt). Kohli's career
average read 40.77; it is 40.42 (9,336 / 231). 54 of those batters never faced a ball, so
`innings_player` was missing those innings too. Attributing each one to the batter's last faced
ball was measured and rejected: 42% of the time that is a different bowler, which corrupts
matchups.

The fix, approved: the ETL writes one extra row per non-striker dismissal — the same ball from the
dismissed batter's end, `is_ball = false`, zero runs, not legal, not a wicket — so `OUT` finds it
with no change, and `FACED` is the one expression that had to learn `is_ball`. The bowling CTEs in
the ETL stand on `is_ball` rows so maidens cannot move. Every corpus answer was diffed before and
after: only `dismissals` and `average` changed. It is a refinement of what a ball row means, not a
fourth grain. Guarded by three new ETL asserts (571 such rows, every dismissal owned by a row
whose batter it is, Kohli 231) and two `pnpm sql` spots (Kohli 40.42, balls faced still 6,926).

**Found and left, each with the step that owns it** (all four closed in steps 5 and 6 — see
*What steps 5 and 6 built*):

- *A name the gazetteer does not know still pools silently* — "Kohly vs spin" is every batter
  against spin. The chips show no batter, and that is all. Step 6: the text box should say which
  words it did not use.
- *"CSK vs MI head to head" answers instead of declining.* It is the corpus's one unsupported
  case, and `pnpm eval` skips unsupported cases, so nothing measures what the app does with it:
  two franchise rows of batting numbers. Decision 15 says decline. Step 6, or sooner if cheap.
- *A hand-edited link with an unknown metric or filter crashes the render* instead of reaching
  the "does not fit" message: `readUrl` in `app.tsx` trusts the JSON's keys. Step 5 touches
  `Answer` anyway.
- *`ORDER BY` has no tie-break*, so rows level on the metric swap between runs — a `LIMIT 10` can
  show a different tenth row. Harmless today; step 5's ranked table should not depend on it.


## What steps 5 and 6 built

**The three views are three `if`s in `Answer`** (`src/app.tsx`), on `rows.length` and
`q.groupBy` and nothing else: one row is a stat line led by the ranked metric or the first of the
bundle, rows keyed by season are a column chart (HTML in a CSS grid since the review after step 6), anything else is the ranked table. No
view field, no model. `pnpm smoke` opens one link per view and checks the number against Node:
Kohli vs left-arm pace 1,437 as a stat line, Kohli's 2016 bar at 973 of 19, and 2024's sixes table
with Abhishek Sharma first on 42.

**Two bugs the views flushed out, neither visible in the old table:**

- *Sums were not numbers.* duckdb-wasm returns `sum()` as Arrow's 128-bit integer object, and the
  table only ever called `String()` on it, so every `runs` cell was quietly a string. The chart
  drew no bars. `db.ts` now converts it with the BigInts.
- *The answer rendered the last query's rows against the new query object* for one frame of every
  edit — the view chooser read `q` while `rows` were still the previous answer's. The result now
  carries the query it answered, and the view reads that.

**`ORDER BY` breaks ties** by name, else by key, so a `LIMIT 10` keeps the same tenth row. The
table ranks ties level (1, 2, 2, 4): Klaasen and Kohli both hit 38 sixes in 2024.

**Step 6, decision 19:**

- *Chips move as objects* (motion.dev): a new chip pops in, a removed one shrinks out, and the rest
  slide into the gap. `MotionConfig reducedMotion="user"` turns the movement off; the chart's bars,
  which morph between answers instead of a spinner, are a CSS transition under the stylesheet's
  reduced-motion rule. motion
  costs ~45KB gzipped on a ~9.4MB first visit.
- *First load is a list of steps*, not a throbber, and the text box works from the first frame: a
  question typed while the data arrives runs the moment it lands (`pnpm smoke` types that way).
- *Keyboard:* `/` reaches the text box, a chip added from the menu takes focus, and a removed chip
  hands focus back to the menu.
- *The empty state is the builder plus one example of each view*, and a declined question lands
  there too.
- *Decision 13's offer chip.* An answer between 0.5 and 0.9 that would change the object opens as a
  dashed chip with the model's first guess and its confidence; `use` rebuilds the object as if that
  answer had cleared the bar, so an accepted leaderboard group gets its top-N. The 0.90 threshold is
  unchanged. Chahal "to left- vs right-handers" comes back pooled with *one row per batter hand? 81%*
  one click away. `pnpm eval` now counts misses the offers repair: **56/62 exact, as in step 4, and 5
  of the 6 misses are one offer away** — the `batter_hand` and `bowler_kind` groups, "lowest total
  defended" reading `runs` at 0.71, and "Kohli vs leg-spin" missing its right arm at 0.88. (The
  fifth, left-handers in the powerplay, was confirmed by one call after eval's own comparison was
  fixed; a third run in five minutes hit the 403 proxy guard.) The sixth is "Compare Raina and
  Rayudu", which names no statistic, and the model says so at 1.00.

**The four issues the review left open are closed:**

- *A name the gazetteer does not know* — when the question named nobody, a word one edit from a
  player ("Kohly") gets a line saying nobody was filtered on, and a button that re-asks with the
  name. It is gated on nobody being found because 727 of 205,124 dictionary words are one edit
  from a name ("ahead", "angel"); `pnpm corpus` holds it to zero hits on the corpus.
- *"CSK vs MI head to head"* declines before any request: two franchises and head-to-head wording
  is `headToHead` in the lexer, and `pnpm corpus` checks it fires on exactly the unsupported case.
- *A hand-edited link* with an unknown name or a wrongly shaped chip declines out loud; `pnpm smoke`
  opens one.
- *`ORDER BY` tie-break*, above.

## What the review after step 6 changed

**The chart drew bars over the wrong seasons, and no check noticed.** It was an SVG drawn at a
width measured after the first render, with motion morphing each bar's path from the old layout
to the new one. The bars stopped at the old layout: Kohli's 973 label stood over 2016 while the
tallest bar stood over 2015, and 2024-26 had labels and no bars. `pnpm smoke` checked the
`data-value` attribute, which was right all along. The chart is now HTML in a CSS grid, one column
per season, with each bar a `scaleY` of its column, so there is nothing to measure and a bar cannot
leave its season. It grows in with `@starting-style` and morphs with a CSS transition, and hover is
CSS as well. That removed the resize listener, the path math, the hover state and
`useReducedMotion`. `pnpm smoke` now checks that the tallest bar on screen is the 2016 one.

**Boot overlaps its two waits.** `db.ts` starts the Parquet download before instantiating the wasm
instead of after. Step 1 measured ~515ms and ~887ms, which used to add up.

**The page is a drawing sheet.** Two rails bound the column for the full height of the page, a
rule opens each section, crosshairs mark where they meet, and the gutters carry the sheet number
and name. All of it is borders and pseudo-elements in `ui.css`. There are no webfonts (system sans
and mono) and there is a light scheme.

**Nothing jumps.** The builder row keeps its height while boot runs in it. The answer sheet
reserves its space, so boot, the examples and an answer swap without moving the footer. Every note
(model unreachable, unknown name, pooled chip, broken link) has one slot above the answer instead
of pushing the chips down. The Ask button has a fixed width, so "Reading…" moves nothing. The
empty state keeps its examples while a question is read and only changes its sentence.

**Motion is quieter.** Chips fade from 0.96 over 180ms with ease-out, leave in 100ms and slide over
220ms with ease-in-out, with no spring and no bounce, because they are edited dozens of times a
session. Press feedback is a CSS `:active` at 0.97 instead of a 0.9 `whileTap`. motion is now used
only for chips, which is the one thing CSS cannot do (exit and FLIP). A new kind of answer fades
in once, and the same kind updating in place does not animate.

**Left alone on purpose:** the sixteen explicit `WHERE` lines in `sql.ts` (a data-driven loop
would be shorter and harder to read against `pnpm sql`'s asserts), and JSON in the hash (since replaced by
`src/link.ts`).

## What the charts pass added (2026-09-23)

Asked for directly: a comparison of two batters should be a picture, not two rows of numbers.
Decision 11 held unchanged — the view is still the shape of the result — and gained a fourth `if`.
The views moved to `src/views.tsx`, so `app.tsx` is the chips and the state.

- **Two or three rows, no top-N, is a comparison.** "Kohli vs Rohit", Ashwin against Jadeja,
  Chahal to left- and right-handers, pace against spin. A radar gives the shape and a table gives
  every number, with a bar per cell against the larger of the row; the table's header is the
  legend. Each spoke runs from zero to the larger value, and outward is always "more", even for
  economy, because flipping one spoke would make the shape lie about the number beside it. Below
  three statistics (a team's matches and win %) there is no radar, only the table.
- **Three is the cap**, because overlaid series past three cannot be told apart by a colour-blind
  reader. The palette (`--s1..3` in `ui.css`) was run through the dataviz validator against both
  schemes, all pairs. A fourth row is the ranked table.
- **Colour follows the entity, never its rank.** The series run in the order the question named
  them, else by key, so re-ranking Kohli and Rohit by strike rate does not repaint them.
- **A rate by season is a line.** `rate: true` on a metric in `query.ts` (the ratios, and
  `highest_score`) means it does not add up across rows, so bars would imply a stack that is not
  there. Its axis hugs the values; a total's bars still start at zero.
- **The ranked column is drawn** as a bar from zero against the leader, so first to tenth reads
  without arithmetic. For economy the leader has the shortest bar: a length, not a score.
- **A batter's stat line says where the runs came from**: sixes, fours, and the rest, as one
  stacked bar. It appears wherever the row has `fours` and `sixes`, and nowhere else.

**Motion.** Bars and meters grow from zero with `@starting-style` and morph with a CSS
transition; the line wipes in with a clip; the radar grows out of its centre and morphs between
answers with motion's `d`, since no CSS animates a path in Safari. `MotionConfig` leaves `d` alone
under reduced motion, so the radar reads `useReducedMotion` itself. Bar scales are a `--k` custom
property rather than an inline `transform`, so `@starting-style` stays in the same cascade as the
rule it starts. `pnpm smoke` checks the line and the comparison, in named order, against Node.

**The theme toggle, and the white flash.** The logo was `href="./"`, a full reload, and until
`ui.css` arrived the browser painted its own white. Now `index.html` sets `color-scheme` and the
paper colour before any stylesheet, and applies a saved theme before first paint; the logo clears
the question in place (a modified click still opens a tab). Every token in `ui.css` is one
`light-dark()`, so a theme is one `data-theme` attribute, which the toggle writes and remembers,
crossfading with a view transition. `pnpm smoke` checks both.

**First load shows real progress.** On a throttled 10 Mbps connection the boot steps sat on their
first line for ~30s with nothing moving, which reads as frozen. A bar under the steps now counts
real bytes: the Parquet as `db.ts` streams it, and the wasm through duckdb's instantiation
callback. The denominator is built in by `vite.config.ts`, because a compressed response's
`content-length` is the compressed size while the bytes counted are decompressed. duckdb reports
the wasm in bursts, so the bar can hold for a few seconds before it moves; it never runs ahead. Not
a spinner — decision 19 still holds — it says how far along, not merely that something is
happening.

**`vercel.json` caches `/assets/` for a year, immutable.** Everything there has a content hash in
its name, including the 7.8MB wasm, so a repeat visit makes no request for it at all. The Parquet
in `/data/` is not hashed and keeps Vercel's default of revalidating.

## What first use found (2026-09-26)

The build order said stop and use it. Using it produced eight reports, and three of them were one
missing idea.

**Season by season is its own field, not a group.** "Kohli vs Rohit strike rate over the seasons"
needs one row per batter *per season*, and `groupBy` holds one key. So two batters on the season
chart came back as one pooled line, splitting them jumped to a radar, and "over the seasons" came
back as a career figure. `bySeason` on the query combines with any group; `season` left `GROUP_BY`,
and an old `groupBy: "season"` link still opens. With a top-N it is the top N of *each* season — a
`QUALIFY` window, since `LIMIT` cuts the whole answer — so "most runs each season" is the Orange Cap
list. ponytail: "most runs in a single season" (Kohli's 973 *and* Warner's 848, both 2016) is a
different question — the top N of all batter-seasons — and is not expressible yet. The lexer owns
the cue ("over the seasons", "season by season", "each year"), and "over the last 3 seasons" still
pools; `pnpm corpus` holds both.

**The answer draws the other half of its question.** A stat line or a comparison has a season chart
beneath it, and a season chart has the seasons summed beneath it: the same query with `bySeason`
flipped, run by `app.tsx` beside the first, a few milliseconds each. Decision 11 is unchanged — the
view is still the shape of the rows. The season chart takes up to three series (a line each for a
rate, bars side by side for a total, colours by entity), and buttons above it pick the statistic,
which is the query's metric, so the chips and the link follow.

**A ranked list gets its defaults as chips — `settle` in `sql.ts`.** "Best bowler against Kohli" came
back as every bowler in alphabetical order, and when ranked, Kohli's "toughest" bowler was one who
had bowled him a single dot ball. Three rules, filled in once when a chip or the text box reshapes a
question and never by the compiler, so each one is a chip that can be changed or removed:

- A named player's opponents with no statistic are ranked by **that player's strike rate** — bowler
  rows lowest first, since the best bowler against Kohli is the one he scored slowest off. This is a
  batter's strike rate, not a bowler's balls-per-wicket, which is its own metric now
  (`bowling_strike_rate`).
- A rate needs a **floor**: 10 balls for a matchup, 60 (ten overs) for an open leaderboard, decided
  with the owner. Without it the best overseas spinner against left-handers was an 8-ball spell.
- A leaderboard is capped at ten rows; each season's, at its leader.

In the text box, a floor or a direction on one named player now implies his opponents: "Kohli has
worst strike rate against, min 20 balls" is one row per bowler, because a qualifier on one row ranks
nothing. `pnpm corpus` fails any label that is missing a default `settle` would give it.

**A table heading re-ranks, through the query.** Pressing a statistic sets the metric, and pressing
it again turns the direction round; the chips follow. Sorting the ten rows on screen would still be
the top ten by something else — a quietly wrong answer. A box finds a name in any table over twelve
rows; it hides rows and leaves the ranks alone.

**Smaller:** `balls_per_six` (asked for by name; outside the display bundle, via a new `asked`
flag, so the stat line does not grow a column). A second player added from a chip splits rather
than pools. An example fills the text box with its question. The name picker was a `<datalist>`,
whose highlighted suggestion Chrome drew over the placeholder; it is an ARIA combobox now. A team
innings shows its season and opponent, never a match id.

**Two wrong numbers, found by cataloguing questions rather than by any report.** `fifties` counted
every hundred as a fifty too (Kohli 77; it is 68). And a tie has no `winner` in Cricsheet — the
super-over winner is `eliminator` — so 16 wins belonged to nobody in `win_pct`, `result` and every
"defended" or "chased". The ETL coalesces them; its 18th assert holds washed-out matches at 9.

**The page is one sheet.** The sheet names, the gutter numbers and the rule between the question and
the answer are gone — they cut the page in half and said nothing to a reader — and so is the SQL,
which nobody asking in English wants. The footer is one quiet line, because ODC-BY requires the
attribution.

**Feedback: a button, not a board.** Decided with the owner after weighing GitHub Discussions (public
and votable, but the code repo is private and every voter needs a GitHub account) against analytics
events (Vercel's are Pro-only). "Not what you asked? Tell us" posts the question, the link and an
optional note to a Google Form the owner holds — no account, no server — once per question per
browser. `FEEDBACK_FORM` in `app.tsx` holds the form's pre-filled link; empty, the button hides.
The form must be published to "anyone with the link" — a draft form answers 401 and drops every
response without the browser being able to tell. The
form's endpoint is public, so junk can reach the owner's sheet but no one else sees it; the upgrade
is a Turnstile token behind one serverless function.

**Measured, and it bears on decision 17:** `pnpm eval` after `pnpm smoke` was refused wholesale — the
same 403 proxy guard as step 4, from one sequential run a few minutes after three ordinary calls.
The corpus and SQL checks cover every rule above offline; the eval of the new descriptions is still
owed.

**Not built, and discussed instead** (from a catalogue of ~40 common questions): a `stage` filter,
`venue` and `opponent` filters, a player-innings group, innings-grain bowling counts, fielding, and
the match-level questions. All of them were then asked for — see *What the second pass added*.

## What the second pass added (2026-09-27)

Asked for directly, from the catalogue above. Every item landed without a fourth grain.

**Three filters on columns every row already had.** `stage` (league, playoffs, final — Cricsheet
names no stage for a league game and six for a knockout), `venue` (the 36 grounds, and what people
call them: "the Chinnaswamy", "Chepauk", "Kotla"; a city only where it has one ground and names no
franchise), and `opponent`, the other half of `team`. A franchise after "against", "vs" or
"facing" is the opponent; any other is the subject's side. The lexer owns all three.

**The head-to-head is answered.** "CSK vs MI head to head" was the one declined question for two
build steps. It is `team: [CSK]`, `opponent: [MI]`: CSK's record in those matches. `pnpm sql`
holds it to the match table — 41 played, 20 won. Nothing in the corpus declines now; decision 15
still covers a question the classifier cannot fill at all.

**One row per player's innings** (`player_innings`) lists single scores and single spells:
Gayle's 175 first, and Joseph's 6/12 above Tanvir's 6/14, because `wickets` breaks ties on fewer
runs conceded (`then` on the metric). `highest_score` could only give each batter his best once.
"Figures" is the lexer's: it always means wickets in one spell.

**Innings-grain counts:** maidens, four-fors (exactly four, the scorecard's 4w), five-fors, ducks
(a retired-hurt nought is not one). The innings grain knows only the player's own side, so a
bowler's team there is `team`, and "hundreds against pace" declines — it never saw the bowlers.

**Fielding** is a third side a named player can be on: `fielder` filter and group, `catches` and
`stumpings`. A caught-and-bowled named no fielder, so the ETL writes the bowler in — 410 catches
were nobody's. Catches by fielder add up to every catch; `pnpm sql` checks it.

**Titles, wins, tosses and the award stand on ball rows.** The ETL copies the toss and the player
of the match onto every ball, as it did `winner`, rather than wiring the match table into the
compiler. `titles` (CSK 5, MI 5), `wins`, `tosses_won`, `toss_win_pct` grouped by `toss_decision`
(fielding first after winning the toss has won 54% of decided matches), and `awards` one row per
player of the match (de Villiers 25). An award is only counted per award winner (`needs` on the
metric), so "Kohli's awards" declines rather than counting matches Kohli batted in.

**Found by the cross-checks, and left with a ponytail:** a side's matches are the ones it batted
in, so 6 washed-out games where a side never batted are missing from its matches and tosses — at
most one per team; wins and titles cannot move. `pnpm sql` asserts the 6.

**The empty state starts from ten questions**, one per thing the app can now do — a rivalry, two
lines by season, a matchup, the records, each season's leader, the toss, a ground, balls per six,
balls per wicket — built through `settle`, so each is the object its own words would give.

**Measured:** `pnpm eval` 78/89 exact, 7 more one click away, 99.2% right above the bar, every new
filter 100%. Three misses on the new questions were fixed deterministically afterwards and checked
by replaying the model's recorded answers (an individual innings' `highest_score` is its `runs`;
the toss group's one statistic; "figures"); one description was sharpened (an overseas spinner is
not an overseas batter), which only the next live run can measure.

## What the charts-everywhere pass added (2026-09-27)

Asked for directly: a head-to-head as a pie, any number of players drawn rather than tabled, and a
graph wherever a graph says something. Decision 11 is unchanged: still four views, chosen by the
rows, and each gained a picture.

- **A side's record is a pie, and it leads.** One franchise in `team`, and the team bundle, draws
  won, lost and no result as a donut above the numbers: "CSK vs MI" is 20 to 21 of 41. Colour
  follows the side (the team named first is the first colour, the opponent the second, a washout
  grey). A pie cannot tell 20 from 21 by eye, so every slice has its count and share beside it.
  It needed `losses`: matches minus wins counts a no-result as a loss, which is the quietly wrong
  number this app exists to avoid. `pnpm sql` holds it to the match table (MI 21).
- **Any number of named players is a comparison.** "Kohli vs Rohit" is still a radar and two
  coloured columns. Four, five, up to sixteen players added from the chips used to fall to the
  ranked table; now they are a comparison too. Past three, the radar and the season chart become
  small multiples (a panel each, every panel on the same axis, in the accent), because a fourth
  overlaid colour cannot be told apart by a colour-blind reader and the three-colour cap stands. A
  rate's panel keeps the other players as faint lines behind its own, so each panel says who and
  where they stand. Sixteen panels covers every franchise, so "wins each season by team" with the
  top chip removed is fifteen small bar charts.
- **A short ranked list is drawn as bars above its table**: the top ten, the record innings (Gayle
  175, "v Pune Warriors · 2013" beside him), each season's leader (19 bars, a season each), the
  best figures read as 6/12. Thirty rows is the ceiling; past it the in-cell bar stays. A
  comparison with fewer than three statistics (bat or field after the toss) has no radar shape,
  so its lead statistic is two bars instead.
- **Each season's leader is ranked, never a season chart.** With a top-N, `bySeason` is a list per
  season whoever leads it; before, three seasons with the same leader drew it as a line.

`comparable()` in `views.tsx` is the one definition of "rows the question asked to see side by
side", and `app.tsx` asks it before fetching the seasons it draws underneath. `pnpm smoke` checks
the pie, five panels in named order, four radars, the record innings and each season's leader.

## Five colours, and the year in a record innings (2026-09-27)

- **Five series share one chart before it becomes panels.** Three was the cap because three was
  all that had been validated, not because the views could not draw more: every series was already
  `data-s={i}`, and the palette ended. `--s4` (wine) and `--s5` (purple) were found by searching
  OKLCH against the first three with the dataviz validator, all pairs, both schemes: worst
  colour-blind ΔE 9.2 light / 9.4 dark (the orange–green pair it already had), normal vision 18.3 /
  16.5. Yellow, the obvious fourth, sits on the orange for a deuteranope. Six named players are
  six panels, as four were before. Four or five rows the chips did not name are still the ranked
  table: `comparable` keeps "two or three of anything", which is a question about ranking, not
  about colours. With four or five columns of numbers the radar goes above the table, not beside it.
- **A long opponent gives way before the season.** "BB McCullum v Royal Challengers Bengaluru ·
  2…" hid the one thing the row needed. The opponent truncates and carries its full name as a
  `title`; the season never does. `pnpm smoke` checks every record innings shows its season.

## What the eval found (2026-09-27)

**The 403 is the address, not the pace.** One request every 15 seconds from a Jio connection:
IPv4 (Jio's carrier NAT, one shared public address) refused 6/6, IPv6 (Jio gives the device its
own) accepted 6/6. classifier.dev's "anonymous proxy traffic" guard classes that shared IPv4 exit
as a proxy and refuses every request from it, however spaced. Step 4 blamed a parallel burst and
credited "sequential" with the fix; the sequential runs that worked went over IPv6 by chance.

Node 22 races the two families and falls back to IPv4 when IPv6 takes 250ms to connect, and a
kept-alive connection then carries every later request — one slow first connect and all 89 fail.
`pnpm eval` sets `--dns-result-order=ipv6first --no-network-family-autoselection`, so it goes over
IPv6 or not at all. On a network with no IPv6 it still 403s; there the only way through is a funded
classifier.dev workspace key. A TypeSafe key is not one: classifier.dev does not accept it.

**In the app nothing changes, and nothing can.** A page cannot pick the address family of a
`fetch`; the browser's happy eyeballs already prefers IPv6, so a dual-stack phone on Jio gets
through. Someone on IPv4 only, behind an address the guard has classed as a proxy, gets the
lexer's half of every question and the line saying the model was unreachable. That is the case
decision 17's caveat asked about, and it does happen. Kept as it is, deliberately: no key, no
serverless function, no rate limit. The reversal is unchanged — a funded key behind exactly one
function, called only on `proxy_requires_payment` — and the evidence that would justify it is how
many real users see that line, which the app does not count.

**Measured:** `pnpm eval` 81/89 exact, 7 more one click away, 99.3% right above the bar with 94.0%
of answers clearing it. It is the first live run since the second pass's descriptions, which were
owed one. Of the eight misses, seven are a field left unset under the bar that an offer chip
repairs; the eighth is "Compare Raina and Rayudu", which names no statistic.

## The bar at 0.80 (2026-09-27)

`THRESHOLD` went from 0.90 to 0.80, asked for directly. The seven misses the offer chips used to
repair apply without a click, and the first run at 0.80 was 85/89 exact against 81.

**What it cost, and the fix.** Until then every miss was a field left unset; at 0.80 two answers at
0.82 set a field wrongly, and neither answer looked wrong:

- "Best economy by a wrist spinner" gained `bowler_arm: right`. Left-arm wrist spin exists, so the
  board silently lost Kuldeep Yadav and Noor Ahmad (9th and 10th of 12).
- "Which team has the most wins" gained `result: win`. The ranking held, but every side's matches
  became its wins: Mumbai 157 of 157, a 100% record.

Both were descriptions. `bowler_arm` now says plain "wrist spin" names no arm (leg-spin still
means right-arm; `kohli-vs-legspin` holds it). Telling `result` that counting wins restricts
nothing was not enough — it rose to 0.89, because its option read "won" and the question said
"wins" — so the options now say "only in matches the side won" and "only in matches the side
lost". `batter_overseas` was told a named country is not overseas, which clears the harmless
"Australian batter" miss at 0.90.

**Measured after the fix, two runs:** 87/89 and 88/89 exact, **no field set wrongly in either**,
99.1–99.2% right above the bar with 96.2–96.3% of answers clearing it. The only miss in both is
"Compare Raina and Rayudu", which names no statistic; the other, once, was "sixes in the 19th
over" at 0.79, one offer away. The 0.80–0.90 band scored 94.1% of 17 and 84.2% of 19, against
76.2% before the fix. The bar moves back if a wrong field turns up in that band that a
description cannot fix.

## What the banter run found (2026-12-11)

Before launch, 60 questions of the kind fans type — nicknames, "X vs Y" in every sense, a player for
two franchises, "in a season" — went through the exact text-box pipeline (`classify` then `compile`
then the Parquet), each answer judged by hand against the data. **33 were right, 9 partly, and 18
wrong, and not one of the 18 said so.** That is the failure this design exists to prevent, and nearly
all of it was one thing: a word the vocabulary has no slot for, or a slot that holds one value
given two, quietly dropped, with a plausible number left behind.

**After, on the same 60 (a measurement like `pnpm eval`, not a gate):** 52 right, 4 shown with a
note that names what the answer leaves out and offers the other reading, 4 declined out loud with
the reason, **0 wrong**. The four with a note are the ones whose words ask for two tables or have two
readings: Stokes's runs, wickets, strike rate and economy; Hardik against Arshdeep "runs and wickets";
Pant for DC vs LSG, where LSG might be who he played against; and Jadeja's batting and bowling for
two sides.

- **Nicknames:** sky, abd, mr 360, thala, mahi, msd, hitman, jaddu, bhuvi, gabbar, universe boss,
  maxi, russ, yuzi, kl, dk, jos, king kohli, chiku, nkr, stokesy, hettie. "ash" is left out: it is
  Ashwin and Ashton Turner. A name that is unknown is still unknown, so a word beside a player and a
  vs that is nobody ("abd vs gayle" before the fix) now says "not a player I know" instead of
  answering about the other. `nearMisses` stayed as it was: a typo check needs five letters to
  avoid reading half of English as a name, and these are three.
- **Seasons, stage:** "2022 to 2026" is a range without "between". The playoffs include the final, so
  naming both is the playoffs. "2024 vs 2025 vs 2026" is `bySeason`, a row each.
- **Two values of a one-value filter** are a split, owned by the lexer as "spin or pace" already was
  (the model offers it at 0.6–0.7, under the bar, and a dropped group pools): "powerplay vs death" is
  `groupBy: phase`, "chasing vs batting first" `groupBy: innings`, "spin vs pace" `bowler_kind`.
  A player named with two franchises is `groupBy: team` — "for DC vs LSG" reads LSG as a second side
  he played for, since a team introduced by "for" makes the next one his, and the note offers the
  other reading. Two splits in one question decline. The floor that forced one row per bowler is gone
  when the opponent is a kind of bowler: "Klaasen against spin, min 300 balls" had no bowler with 300
  balls and an empty table; a floor that removes every row now says so.
- **Season records** are `groupBy: player_season`, ranked over all of them: Sooryavanshi's 72 sixes
  in 2026, Gayle's 59 in 2012 behind. It is the ponytail in *What first use found*, closed with no
  new field; `pnpm sql` asserts both numbers. A side's record in a season declines.
- **Dots and sixes per ball:** `dot_balls` (a legal ball the bowler was charged nothing for — a leg-bye
  is a dot, as it is not in his runs conceded) and `dots_faced`. "Sixes per ball" and "balls per
  six" are `balls_per_six`, read by the lexer; the model never found it.
- **Ranked by nothing:** a list with no statistic got ten rows in key order and rendered as a top ten.
  `settle` no longer caps it, and the text box declines it: "ranked by what?".
- **Declined, with the reason:** two grounds (offers each alone — pooling them answers a third
  question), ranking grounds, two batting positions, "middle order" and the other bands the data
  does not define, league against playoffs, and a phase in front of one stat among several
  ("wickets, economy, powerplay wickets"), which a query would apply to all of them.
- **Said beside the answer:** both batting and bowling figures asked for (one table is drawn, the other
  is a click), and a role the model guessed below the bar when no statistic settles it. A role at
  any confidence used to be taken.

`pnpm corpus` holds the lexer half: 28 new cases, five of them the declines, and every supported
case must read with no conflict and no unknown rival. It also runs `classify` with the network
refused, which is enough for everything the lexer owns. ponytail: venue and batting position are
declines, not splits; a group each is the upgrade the day two grounds or two slots are asked for
often. The model's descriptions were not touched, so `pnpm eval` is unchanged and unrun.

## Build order

The two unknowns that gated everything are closed, and all six steps are done. **Stop here and use
it** before deciding anything else.

**1. The spike — DONE 2026-09-20.** Both gating unknowns closed; see *What step 1 measured*
below. Short version: no server, and the latency story holds with room to spare.

**2. Re-label the corpus — DONE 2026-09-20.** See *What step 2 found* below.

**3. Query object → chips → SQL template — DONE 2026-09-20.** See *What step 3 built*. The
product answers questions with no model in it anywhere.

**4. Wire the classifier into the text box — DONE 2026-09-23.** See *What step 4 found*. It must remain
removable — if the classifier is deleted the app still works, which is the property that keeps it
off the critical path.

**5. The three views — DONE 2026-09-23.** Stat line, ranked table, chart, chosen by result shape.
See *What steps 5 and 6 built*.

**6. Make it feel good — DONE 2026-09-23.** Decision 19. Motion on the chips, the designed first-load state, the
keyboard paths, the empty state, and decision 13's low-confidence chip. Today a below-bar answer
is dropped; step 6 opens it as a chip showing the model's first guess. This is a named step, not a polish pass that gets cut — the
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
| `docs/walkthrough/` | how it works, as ten Excalidraw canvases: an overview, then one per stage |
| `src/query.ts` | the query object and the whole vocabulary. Derived from the corpus, step 2 |
| `src/cases.ts` | the 61-question labelled corpus, re-labelled against `query.ts`. The measuring instrument |
| `src/corpus.ts` | `pnpm corpus` — every field demanded or justified, and the lexer reads every question as labelled |
| `src/sql.ts` | the query object -> one SQL string. The only place SQL is assembled |
| `src/sqlcheck.ts` | `pnpm sql` — compiles all 61 questions and runs them against the real Parquet |
| `src/app.tsx` | the chips and the URL. Steps 3 and 6 |
| `src/link.ts` | the query object <-> the address (`?batter=virat-kohli&...`), and the name lists it reads against. Checked by `pnpm corpus` |
| `src/views.tsx` | the four views, chosen by result shape. Step 5, the charts pass and charts everywhere |
| `src/smoke.ts` | `pnpm smoke` — drives the built app in headless Chrome: a check per view, against Node |
| `src/db.ts` | duckdb-wasm and the three Parquet files, booted once |
| `src/ui.css`, `index.html` | the clothes. Motion is in `app.tsx`; decision 19 is step 6 |
| `src/etl.ts` | the ETL. Its 21 reconciliation asserts are its whole test suite |
| `src/lexer.ts` | the deterministic extractor. Its gazetteer is the data; its check is the lexer half of `pnpm corpus` |
| `src/classify.ts` | free text -> the query object: lexer, one classifier.dev call, plain code. Step 4 |
| `src/eval.ts` | `pnpm eval` — the 61 through `classify()`, scored on the object, with calibration |
| `src/bench.ts`, `spike.html` | step 1's latency measurements, in Node and in a page |

`src/contract.ts`, `src/questions.ts`, `src/tracks.ts`, `src/eval.ts`, `src/score.ts` and
`results/` were deleted in step 2 — all six encoded the dead 27-field shape. The eval harness was
rebuilt against the new object in step 4 as the new `src/eval.ts`.

If the walkthrough and `NOTES.md` disagree, `NOTES.md` wins.
