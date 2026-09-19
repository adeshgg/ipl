# AskCric v2 — Phase 0 spike

**One question: is Jev accurate enough to replace the LLM in the NL→query step?**

Nothing else is built yet. No database, no engine, no UI. If the answer here is no, the rest of the
rebuild changes shape, so this runs first.

## The claim under test

AskCric's LLM step turns a question into a `CricQuery`. That looks like a generation problem, but
almost none of it is: entities are a gazetteer lookup, numbers are regexes, and everything left is a
struct of small enums. The claim is that the remaining work decomposes into **27 bounded decisions**
a classifier can make in one forward pass.

```
question
  │
  ├─▶ lexer (src/lexer.ts) ── free, deterministic, no network
  │     • masks 964-player universe → <PLAYER_1>, <TEAM_1>
  │     • extracts seasons, over windows, batting positions, qualifier floors, top-N
  │
  └─▶ classifier (src/questions.ts) ── 27 typed questions, ONE call
        family · metric · direction · grain · compareMode · subjectRole
        phase · stage · inningsContext · resultContext · tossContext · dismissalKind
        5 subject-attribute filters · 5 opponent-attribute filters
        matchupSplit · matchInsight · unsupported
```

Nothing goes to the classifier that the lexer can do for free. That split is the design, and the
report scores both halves separately.

## The corpus

61 questions with hand-asserted expected parses, ported verbatim from askcric `test/nl-cases.ts`.
It is not a friendly set — it was built from **real observed LLM failures** (Gemini and Groq,
2026-06-27), including dropped qualifier floors, flipped rank direction, stale "last 3 seasons"
windows, and dropped batting positions. Two cases are genuinely unsupported and the only correct
behaviour is to decline.

## Running it

```bash
pnpm install
# put AI_GATEWAY_API_KEY in .env  (Vercel dashboard → AI Gateway → API Keys)

pnpm eval -- --dry                 # print every payload, call nothing, score the lexer
pnpm eval                          # Jev, all 61 cases
pnpm eval -- --track jev,llm-eval,generate-object   # the three-way
pnpm eval -- --category matchup-subject-vs-bowlertype
pnpm eval -- --raw                 # masking off, to measure what masking buys
```

## The three tracks

All three answer the **same** question set with the **same** option descriptions, so the only
variable is the model and the calling primitive.

| track | model | primitive | what it represents |
|---|---|---|---|
| `jev` | `typesafe-ai/jev` | `experimental_evaluate` | the bet |
| `jev-direct` | `jev-latest` | plain HTTP to `api.typesafe.ai` | same bet, no Vercel dependency (needs `TYPESAFE_API_KEY`) |
| `llm-eval` | `anthropic/claude-haiku-4.5` | `experimental_evaluate` | **currently broken** — the Gateway rejects LLMs as evaluation models; needs a direct Anthropic key. See NOTES.md §6.2 |
| `generate-object` | `google/gemini-2.5-flash` | `generateObject` | today's AskCric approach |

`llm-eval` is the control that matters. If it beats Jev by a lot, the bet is wrong. If Jev matches it
at a fraction of the latency, the bet is right. If **both** beat `generate-object`, the win was the
decomposition, not the model — and that is worth knowing either way.

## Reading the output

Four things, in order of how much they should move your decision:

1. **Escalation gate.** At threshold T: how much traffic takes the fast path, and how accurate it is
   there. This is the shape of the system you would actually ship.
2. **Calibration.** Accuracy bucketed by reported confidence. If 0.9+ answers are right ~90% of the
   time, the gate above is trustworthy and low-confidence questions can escalate to an LLM instead of
   silently answering the wrong question. If calibration is flat, the confidence number is decoration
   and the whole design falls back to "just use an LLM".
3. **Weakest decisions.** Which of the 27 fields break. Usually a fixable option description, not a
   model failure — the `metric` field with ~50 options is the one most likely to want splitting into
   a two-stage family→metric call.
4. **Exact parse.** The headline, but the least actionable.

## Decision rule, written down before seeing the numbers

- **Go** — Jev within ~5 points of `llm-eval` on field accuracy, calibration monotonic, and a gate at
  T≈0.9 keeps ≥70% of traffic on the fast path.
- **Go, restructured** — accuracy is carried by one or two fields (almost certainly `metric`). Split
  those hierarchically and re-run before deciding.
- **No go** — calibration is flat, or Jev trails `llm-eval` by a wide margin on the opponent-vs-subject
  fields. Those are the distinction the whole corpus turns on; a classifier that cannot make it is
  not a classifier for this problem.

## Known gaps

- The gazetteer is ~70 hand-written names, not the 964-name index built from the database. A miss is
  non-fatal (the name stays unmasked). The real resolver already exists in askcric `src/resolver.ts`.
- The corpus has no season-grain cases, so `grain` is only tested for over-firing.
- `generate-object` returns no per-field probability. That absence is the finding, not a bug.

## Status

**Nothing is decided yet.** The Jev run is blocked on Vercel AI Gateway paid credits — the free tier
rate-limits every model to roughly zero throughput. `NOTES.md` is the full decision log: what we
learned, what we chose provisionally, what is still open, and what to do first next session.
