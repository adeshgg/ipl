# CONTEXT

Shared vocabulary for Fan DRS (was AskCric v2). Glossary only — no design decisions, no implementation.
If a term here conflicts with how code or conversation uses it, the term is wrong or the code is;
resolve it and update this file.

## Data shape

### Grain
What one row means. A table's grain is the thing one row represents.

Cricket has three nested containers — a ball happens inside an innings, an innings inside a match —
so the data has exactly three grains. This list is closed. No future question adds a fourth,
because there is nothing else to nest.

### Ball grain
One row is one delivery bowled, seen from the striker's end. 295,732 rows.
Answers questions about balls: runs scored, sixes hit, dots bowled, wickets taken.

Plus one row per **non-striker dismissal** (571, `is_ball = false`): the same ball seen from the
end of the batter who was run out without facing it. It carries that batter's id and that ball's
bowler, over and phase, and zero of everything countable, so it adds a dismissal to their record
and nothing else. Without it those dismissals belong to nobody, because a ball row's batter is the
striker. Anything that counts balls faced says `is_ball`.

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

## Identity — what counts as the same thing

Cricsheet records the name a team or ground carried *at the time*, so the raw data has 19 team
strings and 60 venue strings. Both are folded to the identity a broadcaster would use, because
that is what someone asking the question means.

### Franchise
19 raw strings → **15 franchises**. A franchise keeps its identity through a rename, and a
rebranded-but-genuinely-new team does not inherit the old one's record.

| merged | because |
|---|---|
| Delhi Daredevils → Delhi Capitals | renamed 2019, same franchise |
| Kings XI Punjab → Punjab Kings | renamed 2021, same franchise |
| Royal Challengers Bangalore → Bengaluru | the city was renamed |
| Rising Pune Supergiant**s** → Supergiant | a one-letter cricsheet inconsistency |

**Deccan Chargers (2008–2012) and Sunrisers Hyderabad (2013–) are different teams**, not a rename
— the Deccan franchise was terminated and the Hyderabad slot re-auctioned. Gujarat Lions
(2016–17) and Gujarat Titans (2022–) are likewise unrelated, as are Pune Warriors (2011–13) and
Rising Pune Supergiant (2016–17).

### Ground
60 raw strings → **36 grounds**. Most of the duplication is cosmetic: `", City"` suffixes and
inconsistent dots (`M Chinnaswamy` vs `M.Chinnaswamy`), so the pre-comma prefix does the work.
Five are real renames of one physical ground: Feroz Shah Kotla → Arun Jaitley, Sardar Patel →
Narendra Modi, Punjab CA → PCA IS Bindra, Sheikh Zayed → Zayed, Subrata Roy Sahara → Maharashtra
CA.

`ponytail:` Motera is the one merge worth revisiting — the ground was demolished and rebuilt
between 2015 and 2020 at more than double the capacity, so venue stats under "Narendra Modi
Stadium" span two physically different grounds. Split it if a venue question ever turns on it.

## Cricket terms with non-obvious definitions

These are the ones where the intuitive reading is wrong. Each exists in exactly one place in code.

### Legal ball
A delivery that counts toward the over. Wides and no-balls are not legal balls.

### Batting average
Runs divided by **dismissals**, not by innings. A not-out innings does not increase the divisor,
and neither does a **retired hurt** — the batter was not out. A *retired out* is a dismissal, and so
is a **run-out at the non-striker's end**, which is why the ball grain has a row for it.

### Strike rate
Runs per 100 balls faced, where balls faced **excludes wides**.

### Economy
Runs conceded per over bowled. A bowler is charged wides and no-balls, but **not** byes or
leg-byes — those runs happen on their delivery but are not their fault.

### Super over
A tie-breaker played after a tied match. Excluded from all statistics unless explicitly asked for.
Ball rows carry `is_super_over` and every query drops them; `innings_player` has none in it at all,
because the ETL excludes them before it aggregates.

### Team total
A team's runs, **including extras**. Not the sum of its batters' runs — a wide belongs to the team
and to no batter. Sunrisers Hyderabad's record 287 in 2024 is 272 off the bat plus 15 extras.
