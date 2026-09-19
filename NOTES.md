# AskCric v2 — decision log

**Status: nothing here is finalized.** This is the record of one working session (2026-09-19). Every
decision below is provisional and several are explicitly blocked on evidence we could not yet
collect. Read this before touching anything; it exists so the next session does not re-derive it.

---

## 0. Where we are

Phase 0 of a possible rebuild: a spike that asks one question — **can a classifier replace the LLM
in the NL→query step?** Nothing else is built. No database, no engine, no UI.

| | state |
|---|---|
| Deterministic lexer | built, **100% on all 5 numeric fields across 59/59 cases** |
| 27-question decision set | built, typechecks, dry-run verified |
| Corpus (61 asserted cases) | ported verbatim from askcric `test/nl-cases.ts` |
| Jev track | **blocked** — Vercel Gateway free tier rate-limits it to ~0 calls |
| `generate-object` baseline | ran 4 of 61 before throttling; 95.4% field accuracy |
| `llm-eval` track | **broken by design** — see §6 |
| Go / no-go decision | **not made** |

---

## 1. What Jev actually is

From the launch post and docs (typesafe.ai, docs.typesafe.ai, Vercel AI Gateway):

- A **"System One model"** — built for fast structured decisions, not generation. Max output tokens
  is literally **0**; it emits typed values plus probability distributions, never text.
- Three primitives: **Noul** (yes/no + P(true)), **Choice** (pick one from a set you define, get the
  full distribution), **Score** (ordered rubric). Options are defined at call time — **no
  fine-tuning, zero-shot over your schema**.
- **Many questions in one call.** Their cookbook runs 13 questions in one request at ~10x the speed
  and ~12x the cost of separate calls.
- Claims: 70–500ms end to end, 40–200x faster than frontier LLMs on comparable tasks, $0.042/MTok
  input, output tokens free, cardinality up to 255 per choice, 32k context.
- Training method is called RLCD (Reinforcement Learning for Calibrated Decisions). No published
  parameter count, architecture, benchmarks, or training-data source — the FAQ has
  "Where does our training data come from?" as an *unanswered* header.

**Why it is fast:** no autoregressive decode loop. An LLM pays a full forward pass per output token,
serialized. Jev does one forward pass and emits all answers at once — so latency doesn't scale with
how many questions you ask, and there are no output tokens to meter.

**Does it reason?** No. No chain of thought, nowhere to put one. Fixed compute budget per call. That
is a scope restriction, not a free upgrade: it works for judgements a competent human makes at a
glance, and will not do multi-step derivation or planning.

**Where the intelligence comes from:** (a) the forward pass itself — semantic understanding lives in
the weights, autoregression is what *extends* it over serial steps, not what creates it; (b) almost
certainly distillation from a frontier teacher (the unanswered training-data question is the tell).

**Caveat to carry forward:** "can't hallucinate" means *can't emit an off-schema value*. It can still
be confidently wrong. Type safety ≠ correctness. Do not repeat their framing uncritically.

---

## 2. The central architectural decision (provisional)

The first instinct was "classify the question into a preset of query types." **That was rejected.**
`CricQuery` is compositional — 50 metrics × 25 filter fields × 4 roles × 3 compare modes × 5 special
modes. It cannot be enumerated as templates; you'd handle the demos and fall off a cliff on the tail.

**What we're testing instead:** don't classify the *question* into a query — decompose the *query
object* into ~27 independent small decisions and ask them all in one call. `QueryDraft` already has
exactly this shape. Every field fits inside the 255-option limit with room to spare.

```
question
  │
  ├─▶ [A] LEXER — free, deterministic, offline
  │     entity masking (964-name gazetteer → <PLAYER_1>)
  │     seasons · over windows · batting positions · qualifier floors · top-N
  │
  ├─▶ [B] CLASSIFIER — 27 typed questions, one call
  │     family · metric · direction · grain · compareMode · subjectRole
  │     6 context filters · 5 subject attributes · 5 opponent attributes
  │     matchupSplit · matchInsight · unsupported
  │
  ├─▶ [C] ASSEMBLE + GATE
  │     Zod-validate; drop fields the family doesn't permit
  │     min(confidence) low → ask the user, or escalate to an LLM
  │
  └─▶ [D] COMPILE → SQL → rows → present   (ported, not rewritten in the spike)
```

### Sub-decisions made

**2.1 Entities never reach the model.** 964 players exceed any option limit, and a gazetteer + fuzzy
match over a static universe already beats an LLM at this (askcric `src/resolver.ts`, proven by
`test/resolver.test.ts`). Masking also makes classification strictly easier — the model needs to know
a `<PLAYER>` sits on the bowling side of an opponent cue, not who they are. `--raw` measures the
delta; **not yet measured.**

**2.2 Numbers never reach the model either.** Seasons, over windows, positions, qualifier floors and
top-N are regexes. In askcric these exist as *repair passes over LLM output* (`src/normalize.ts`,
11 passes); here they're promoted to the primary extractor. **This is the strongest result so far —
100%, free, including four cases that were real observed LLM failures.**

**2.3 `direction` replaced `rank.dir`.** Asking "does this want the numerically highest or lowest
value?" sidesteps the observed polarity bug entirely ("best economy" wants the *lowest* number).
`rank.dir` is then derived against the metric's natural direction — pure function, no model.

**2.4 One flat call, not a hierarchy — for now.** The `metric` question carries ~50 options and is
the most likely accuracy sink. Splitting into family→metric costs a second round trip, so it's worth
paying only if the data says so. `metricFamily` is asked *alongside* `metric` precisely so conditional
accuracy is measurable from a single run. **Undecided, pending data.**

**2.5 Calibration is the real product win, not speed.** AskCric's north star is "never quietly answer
a different question." Today `needsConfirmation` fires only on *entity* ambiguity. Per-field
probabilities extend that to *intent* ambiguity. You cannot build this on a generating LLM — its
output carries no honest uncertainty. If calibration turns out flat, the whole design collapses back
to "just use an LLM," which is why the escalation-gate table is the decisive output.

---

## 3. Storage: DuckDB over Postgres (leaning, not locked)

295,732 deliveries is small. DuckDB is columnar OLAP, would beat Postgres on these aggregations,
embeds in-process (no Docker, no pool, no `DATABASE_URL`), and ships as one committed ~30MB file.

**Cost:** read-only wall #4 changes shape — from a DB role with `GRANT SELECT` to a read-only
connection handle. That is a genuinely weaker wall. Walls #1–#3 (unrepresentable writes, compiler
emits only SELECT/WITH, keyword allowlist) are unaffected.

**Open:** build on Postgres first so old-vs-new differential testing is trivial, then swap? Or go
straight to DuckDB and diff via exported fixtures?

## 4. Ingestion: TypeScript, no scraping (user decision)

Confirmed by the user this session:
- Source data already exists — Cricsheet JSON (1,243 matches) **plus** the committed enrichment CSV
  (`data/enrichment/person_enrichment.csv`). The Wikidata/Wikipedia scrape is **done and must not be
  re-run**; just merge the CSV in.
- The ETL is to be **strictly TypeScript**. The existing `etl/*.py` (ingest, canonical, enrich) gets
  reimplemented, not ported wholesale.
- Reconciliation targets to hold: 1,243 matches · 2,514 innings · 295,732 deliveries · 14,705 wickets
  · 964 people · 36 venues · 15 franchises · 19 seasons. Sanity: Kohli 9,336 runs, Chahal 233 wickets,
  SRH 287 in 2024. After enrichment: 866 batting hands · 798 bowling styles · 896 nationalities.

**Not started.** Deliberately sequenced after the spike.

## 5. The engine (`src/compiler.ts`) — undecided

1,133 lines, 15 compile paths, held in place by `test/golden.ts` (543 lines). This is the crown
jewels *and* the part the user reports having lost the thread on. Options on the table, none chosen:

- **(a) Rewrite per family, diffed against the old engine on the same DB** — slowest, but you end up
  genuinely owning the cricket rules, with zero correctness regression. Differential testing against
  the running system is what makes rewriting 1,133 lines of semantics safe rather than reckless.
- **(b) Port as-is** — fastest, but the opaque part stays opaque.
- **(c) Port the 4 core families, rewrite the 5 special paths** (matchup_agg, milestone, partnership,
  streak, team_innings) — that's where most of the opacity lives.

**This was never answered. It is the biggest open decision in the rebuild.**

---

## 6. Blockers hit this session

**6.1 Vercel AI Gateway billing.** Two walls, in order:
1. *"AI Gateway requires a valid credit card on file"* — cleared by adding a card.
2. *"Free tier requests on this model are rate-limited. Upgrade to paid credits"* — **still
   blocking.** Affects every model, not just Jev: the Gemini baseline throttled after 4 of 61 cases,
   and a single isolated Jev call is refused. **Needs a paid top-up.** The full three-way run is
   ~122 calls at ~130 input tokens each — cents, not dollars.

**6.2 The `llm-eval` control track does not work through the Gateway.**
*"Model 'anthropic/claude-haiku-4.5' is a language model, not an evaluation model."* Vercel exposes
only Jev via `experimental_evaluate`. Running the identical question set through an LLM requires
`anthropic.evaluationModel(...)` from `@ai-sdk/anthropic` and a direct `ANTHROPIC_API_KEY`.

This matters more than it looks: `llm-eval` was the control separating **"Jev is good"** from
**"the decomposition is good"** — very different implications for the rebuild. Fallback is that
`generate-object` already answers the identical 27 fields with identical descriptions, so it *is* a
decomposition control; the only loss is per-field probability, which LLMs don't give honestly anyway.
**Undecided: wire the real track with a direct Anthropic key, or drop it.**

---

## 7. Results so far

**Deterministic lexer — complete, 100%:**
```
seasons 59/59 · overRange 59/59 · battingPositions 59/59 · minQualifier 59/59 · limit 59/59
```
Includes four cases that were *real observed LLM failures* (Gemini + Groq, 2026-06-27): a stale
"last 3 seasons" window, a dropped `minQualifier`, a dropped `battingPositions`, and range endpoints
instead of the full list. **AskCric currently pays a model for accuracy that is free.** This finding
is independent of how Jev scores and already justifies the lexer/classifier split.

**Gemini `generate-object`, 4 of 61 cases:** 95.4% field accuracy, 0/4 exact.

Both failure modes were informative, and **one was our bug, not the model's**:

- `metricFamily: batting ≠ none` (×4) — **our ground truth was wrong.** It derived `metricFamily`
  purely from a named metric, so "Virat Kohli vs left-arm pacers" expected `none`. Gemini said
  `batting`, which is right: when no metric is named the family is implied by the subject's role.
  **Fixed** — now falls back to `subjectRole`.
- `oppBowlerSpinType: finger ≠ none` — the model read "left-arm spin" as orthodox/finger. Defensible
  cricket, but the contract deliberately distinguishes plain "left-arm spin" (`spinType` unset) from
  "left-arm orthodox" (`finger`). **Fixed by tightening the option description**, not by blaming the
  model.

The pattern to carry forward: when a field scores badly, **redesign the question before doubting the
model.** Option descriptions are the entire accuracy lever on a zero-shot classifier.

---

## 8. Decision rule, written before seeing the numbers

Recorded up front so it can't be rationalised after the fact:

- **Go** — Jev within ~5 points of the LLM control on field accuracy, calibration monotonic, and a
  gate at T≈0.9 keeps ≥70% of traffic on the fast path.
- **Go, restructured** — accuracy is carried by one or two fields (almost certainly `metric`). Split
  those hierarchically and re-run before deciding.
- **No go** — calibration is flat, or Jev trails badly on the opponent-vs-subject fields. That
  distinction is what the whole corpus turns on; a classifier that can't make it isn't a classifier
  for this problem.

---

## 9. Next session — do these in order

1. **Top up Vercel credits**, then `pnpm eval -- --track jev,generate-object`. Everything else waits
   on this number.
2. Decide the `llm-eval` control: direct Anthropic key, or drop it.
3. Read the report in this order: escalation gate → calibration → weakest fields → exact parse.
4. Run `--raw` to measure what entity masking is worth.
5. Only then: answer §5 (engine port vs rewrite) and §3 (Postgres-first vs straight to DuckDB).

## 10. Known gaps in the spike itself

- Gazetteer is ~70 hand-written names, not the 964-name DB index. A miss is non-fatal (name stays
  unmasked). Real resolver already exists in askcric `src/resolver.ts`.
- Corpus has **no season-grain cases**, so `grain` is only tested for over-firing. Worth adding.
- `generate-object` returns no per-field probability. That absence is the finding, not a bug.
- Cold-call latency through the Gateway vs the 70–500ms claimed direct: **unmeasured.**
