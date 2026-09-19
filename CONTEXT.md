# CONTEXT

Shared vocabulary for AskCric v2. Glossary only — no design decisions, no implementation.
If a term here conflicts with how code or conversation uses it, the term is wrong or the code is;
resolve it and update this file.

## Data shape

### Grain
What one row means. A table's grain is the thing one row represents.

Cricket has three nested containers — a ball happens inside an innings, an innings inside a match —
so the data has exactly three grains. This list is closed. No future question adds a fourth,
because there is nothing else to nest.

### Ball grain
One row is one delivery bowled. ~295,732 rows.
Answers questions about balls: runs scored, sixes hit, dots bowled, wickets taken.

### Player-innings grain
One row is one player's performance in one innings. ~35,000 rows.
Answers questions whose subject is an innings rather than a ball: centuries, fifties, highest
score, best bowling figures, five-wicket hauls. These are not properties of any individual ball —
no ball knows it was part of a century — so they cannot be computed while standing on ball rows.

### Match grain
One row is one match. 1,243 rows.
Answers questions about results: wins, tosses, player of the match, margins.

## Query vocabulary

### Filter
A condition that removes rows. Narrows *which* deliveries, player-innings, or matches count.

### Group
The column that determines what one row of the **answer** means. Decides how the surviving rows
are bucketed.

### Subject / Opponent
Not schema concepts. Every ball row carries both a batter and a bowler with all their attributes,
so "left-handed" is the same column whether it describes who you are asking about or who they
faced.

The distinction is real but it lives entirely in reading the question, and it resolves to
**filter vs group**:

- "Kohli against left-arm pace" — `filter: bowler_arm = left, bowler_kind = pace`, no group.
- "Chahal against left- and right-handers" — `filter: bowler = chahal`, `group: batter_hand`.

Same kind of condition, different placement. A wrong answer here is a wrong `group`, not a wrong
join.

## Cricket terms with non-obvious definitions

These are the ones where the intuitive reading is wrong. Each exists in exactly one place in code.

### Legal ball
A delivery that counts toward the over. Wides and no-balls are not legal balls.

### Batting average
Runs divided by **dismissals**, not by innings. A not-out innings does not increase the divisor.

### Strike rate
Runs per 100 balls faced, where balls faced **excludes wides**.

### Economy
Runs conceded per over bowled. A bowler is charged wides and no-balls, but **not** byes or
leg-byes — those runs happen on their delivery but are not their fault.

### Super over
A tie-breaker played after a tied match. Excluded from all statistics unless explicitly asked for.
