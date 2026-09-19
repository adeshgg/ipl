# A fixed query vocabulary, not text-to-SQL

Status: accepted (2026-09-19)

A natural-language interface over a database in 2026 usually means handing an LLM the schema and
letting it write SQL. We are deliberately not doing that. Questions are parsed into a **query
object** drawn from a fixed vocabulary — a set of filters, one group column, a nullable metric, a
sort, and a limit — and a single SQL template compiles it. The classifier's only job is mapping
free phrasing onto that vocabulary.

## Why

**Cricket correctness is not in the schema.** Batting average divides by dismissals, not innings.
Strike-rate balls exclude wides. A bowler is charged wides and no-balls but not byes or leg-byes.
Super overs are excluded unless asked for. A model reading column names will write
`SUM(runs) / COUNT(DISTINCT innings_id)` and return a number that is plausible, well-formatted,
and wrong — and neither we nor the user will notice. For a statistics site, silently wrong is the
worst available failure mode, worse than declining and much worse than crashing.

Those rules do not disappear under text-to-SQL. They move into a prompt: unversioned, untestable,
and re-sent on every request. In the query object they are metric expressions — a few dozen lines
of TypeScript, each with a test. See `CONTEXT.md` for the definitions themselves.

**Generated SQL cannot be scored.** A query object can be compared against an expected query
object, so a labelled corpus of questions measures every change. Generated SQL has no ground truth
short of a reference implementation to diff rows against. Without the corpus we would be shipping
on impressions.

**The object is also the application state.** It sits in the URL, so answers are shareable and
bookmarkable, and it renders as editable chips, so a wrong parse is one click from fixed rather
than a re-prompt. Generated SQL supports neither.

## The cost, stated plainly

There is a ceiling. Questions the vocabulary cannot express get declined — or rather, they land on
an empty chips UI with nothing executed, so the user can build the query by hand and we learn what
is missing. Text-to-SQL has no such ceiling. We are trading reach for correctness, on the judgement
that a stats site that is sometimes silent beats one that is sometimes subtly wrong.

Security is *not* a reason for this decision, and should not be cited as one. The data is public
and lives in the user's own browser; there is no injection risk worth mentioning.

## What would reverse this

Measurement, not intuition. If the corpus shows a meaningful share of real questions falling
outside the vocabulary, add LLM-written SQL as an explicitly labelled escape hatch — rendered
distinctly, marked "generated query, check it," never mixed in with trusted answers. Do not build
it before the number exists; the ceiling is currently hypothetical, and the corpus is the
instrument that makes it real.
