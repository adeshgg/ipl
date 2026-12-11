/**
 * The query object — the entire application state. Text fills it, chips fill it, a link fills it.
 * Everything downstream only reads it.
 *
 * Built by walking the 61 corpus questions and writing down what each one actually needs
 * (build order step 2). The rule, from NOTES.md: a field or enum value exists only because a real
 * question demanded it. Anything here without a corpus case carries a `why` and is printed as
 * undemanded by `pnpm corpus`. Nothing gets added "for later" — a filter is one line in `Filters`
 * and one line in the compiler, so later can add its own.
 */

/** One row of the source table. Declared by the metric, never chosen by a classifier. */
export type Grain = "deliveries" | "innings_player";

export type Hand = "left" | "right";
export type BowlerKind = "pace" | "spin";
export type SpinType = "finger" | "wrist";
export type Phase = "powerplay" | "middle" | "death";

/**
 * A condition that removes rows. Note that `batter_hand` means the same column whether it
 * describes who you are asking about or who they faced — the subject-versus-opponent distinction
 * lives entirely in `groupBy`. See CONTEXT.md.
 */
export interface Filters {
  /** Person ids. A list because "Kohli vs Rohit" is two subjects, not a comparison mode. */
  batter?: string[];
  bowler?: string[];
  batter_hand?: Hand;
  batter_nat?: string;
  batter_overseas?: boolean;
  /** Batting position, 1-indexed. An opener is [1, 2]. */
  position?: number[];
  bowler_arm?: Hand;
  bowler_kind?: BowlerKind;
  bowler_spin?: SpinType;
  bowler_overseas?: boolean;
  season?: number[];
  phase?: Phase;
  /** Inclusive, 1-indexed as a human says it: the 19th over is [19, 19]. */
  over?: [number, number];
  /** Franchise names, canonical. Filters the side the subject was playing for. */
  team?: string[];
  /**
   * Franchise names: the side the subject played AGAINST, the other half of `team`. "CSK vs MI head
   * to head" is `team: [CSK]` and `opponent: [MI]` — CSK's record in those matches, no new mode.
   */
  opponent?: string[];
  /** Ground names, canonical: the ETL folds 60 raw strings into 36. */
  venue?: string[];
  /** League games, the playoffs (every knockout, the final among them), or the final alone. */
  stage?: "league" | "playoffs" | "final";
  /** Person ids of the fielder or keeper credited with a catch or a stumping. */
  fielder?: string[];
  /** 1 = batting first, 2 = chasing. */
  innings?: 1 | 2;
  /** Did the side the subject was playing for win. */
  result?: "win" | "loss";
}

/**
 * What one row of the ANSWER means. This one field carries the whole subject-versus-opponent
 * distinction, and it absorbed both `compareMode` and `matchupSplit` from the old 27-field shape:
 * "Kohli versus Bumrah" is two filters and no group, "Compare Ashwin and Jadeja" is a bowler
 * filter holding two ids and `groupBy: "bowler"`.
 */
/**
 * `list` marks a group whose rows are a list to rank — a leaderboard, capped at ten by `settle` —
 * rather than a split into a few named parts. `own` is the filter holding that group's named ids:
 * with ids in it the rows are a comparison of those, with none a leaderboard of everyone.
 */
export const GROUP_BY = {
  batter: { column: "batter", label: "batter_name", list: true, own: "batter", why: null },
  bowler: { column: "bowler", label: "bowler_name", list: true, own: "bowler", why: null },
  /**
   * `team` is the side the SUBJECT played for, exactly like the `team` filter — so it reads as
   * `batting_team` on a batting question and `bowling_team` on a bowling one. `sql.ts` resolves it.
   */
  team: { column: "team", label: null, list: true, own: "team", why: null },
  /** One row = one team's innings. Highest team total, most sixes in an innings. */
  team_innings: { column: "match_id, innings", label: "team", list: true, why: null },
  /**
   * One row = one player's innings: a single score, a single spell. The highest individual scores
   * and the best figures are a list of these, where `highest_score` could only give each batter his
   * best once. `player` is the batter on a batting question and the bowler on a bowling one.
   */
  player_innings: { column: "match_id, innings, player", label: "player_name", list: true, why: null },
  fielder: { column: "fielder", label: "fielder_name", list: true, own: "fielder", why: null },
  player_of_match: { column: "player_of_match", label: "player_of_match_name", list: true, why: null },
  /** Powerplay against death: "powerplay vs death" names two values of a filter that holds one. */
  phase: { column: "phase", label: null, why: null },
  /** 1 = batting first, 2 = chasing. */
  innings: { column: "innings", label: null, why: null },
  /**
   * One row = one player's season, ranked across all of them: "most sixes in a season" is Gayle's
   * 59 in 2012 and Sooryavanshi's 72 in 2026 side by side, which `bySeason` with a top-N cannot
   * say — that is the top N of each season.
   */
  player_season: { column: "player, season", label: "player_name", list: true, why: null },
  batter_hand: { column: "batter_hand", label: null, why: null },
  bowler_kind: { column: "bowler_kind", label: null, why: null },
  toss_decision: { column: "toss_decision", label: null, why: null },
} as const;
// Season is not in here. It is `bySeason` on the query, because it combines with any group above:
// "Kohli vs Rohit, season by season" is one row per batter per season, and a single `groupBy`
// could only ever say one of the two — which is how two batters' lines came back pooled.
export type GroupBy = keyof typeof GROUP_BY;

/**
 * Whose numbers these are, which picks the display bundle and the side `team` means. The lexer needs
 * it to read "minimum 1000 balls" — see `qualifierMetric`. `toss` and `award` are about matches,
 * each its own bundle so a player-of-the-match list is not padded with toss columns.
 */
export type MetricFamily = "batting" | "bowling" | "fielding" | "team" | "toss" | "award";

interface MetricDef {
  /** The aggregate expression, over whatever rows survived the WHERE. See `EXPRESSIONS` below. */
  sql: string;
  grain: Grain;
  family: MetricFamily;
  /**
   * What the metric means when one row of the answer is a whole team rather than one player.
   * Extras belong to the team and to no batter, so a team total is NOT the sum of its batters'
   * runs — Sunrisers Hyderabad's record 287 in 2024 is 272 off the bat plus 15 extras.
   */
  asTeam?: string;
  /** true when a LOWER number is better — economy, averages. Sets the natural sort direction. */
  lowerBetter?: boolean;
  /**
   * A ratio or a maximum: it does not add up across rows. Nine seasons of strike rate are not a
   * stack of anything, so a season chart draws a rate as a line and a total as bars.
   */
  rate?: true;
  /** Shown to the classifier as the option description, and to the user on the chip. */
  desc: string;
  /** Left out of the display bundle: shown only when asked for, so a stat line stays readable. */
  asked?: true;
  /** Rows level on this metric are ordered by fewer of that one: 6/12 above 6/14. */
  then?: string;
  /** Only means something when one row is this group: an award is counted per award winner. */
  needs?: GroupBy;
  /** Non-null only when no corpus question demands it. Printed by `pnpm corpus`. */
  why?: string;
}

/**
 * EXPRESSIONS. Cricket correctness lives here, written once, and nowhere else — `sql.ts` decides
 * only where each piece lands in the template.
 *
 * Every one is an aggregate over the rows that survived the WHERE, which is what makes a metric
 * mean the same thing as a career total, as a matchup, and as one cell of a leaderboard.
 *
 * The counterintuitive definitions are all from CONTEXT.md: an average divides by dismissals and
 * not by innings, balls faced exclude wides but count no-balls, a bowler is charged wides and
 * no-balls but not byes, leg-byes or penalties, and a run-out is nobody's wicket. Super overs are
 * excluded in the WHERE rather than here, because they are rows and not arithmetic.
 */
/** `is_ball` is false only on a non-striker's dismissal row, which no one faced. See etl.ts. */
const FACED = "count(*) FILTER (is_ball AND wides = 0)";
/**
 * Retired hurt is not a dismissal, so it must not divide an average. Retired out is one. A run-out
 * at the non-striker's end counts because the ETL gives it a row whose batter is the one dismissed.
 */
const OUT = "count(*) FILTER (player_out = batter AND dismissal_kind <> 'retired hurt')";
const WKTS = "count(*) FILTER (dismissal_kind IN " +
             "('bowled', 'caught', 'caught and bowled', 'lbw', 'stumped', 'hit wicket'))";
const CONCEDED = "sum(runs_total - byes - legbyes - penalty)";
const LEGAL = "count(*) FILTER (is_legal)";
const PLAYED = "count(DISTINCT match_id)";
/** Ratios round in SQL so that no view has to own a number format to be correct. */
const ratio = (num: string, den: string, scale = 1) =>
  `round(${scale === 1 ? "" : `${scale.toFixed(1)} * `}${num} / nullif(${den}, 0), 2)`;

/** Sixes and fours are counted off the bat, all-run or not. */
const SIXES = "count(*) FILTER (runs_batter = 6)";
/** `is_ball`, because a non-striker's run-out row carries the dismissal of the ball it copies. */
const FIELDED = (kinds: string) => `count(*) FILTER (is_ball AND dismissal_kind IN (${kinds}))`;
/** A tie is won in the super over; the ETL writes that side as the winner. */
const WON = `${PLAYED} FILTER (winner = batting_team)`;

const INNINGS_GRAIN =
  "Not demanded by the 61, which are matchup-heavy. Decision 1 says innings_player exists " +
  "precisely for these, and 'most centuries by an overseas batter' is the question it exists " +
  "for. Without them the third grain has no metric at all.";

/** A metric and a grain that do not match are unrepresentable by construction. */
export const METRICS = {
  // ── batting, ball grain ──
  runs: { sql: "sum(runs_batter)", asTeam: "sum(runs_total)", grain: "deliveries", family: "batting", desc: "runs scored — by a batter, or a team's total" },
  balls_faced: { sql: FACED, grain: "deliveries", family: "batting", desc: "balls faced, excluding wides" },
  fours: { sql: "count(*) FILTER (runs_batter = 4)", grain: "deliveries", family: "batting", desc: "fours hit", why: "Batting display bundle only; no question sorts by it." },
  sixes: { sql: SIXES, grain: "deliveries", family: "batting", desc: "sixes hit" },
  dots_faced: { sql: `count(*) FILTER (is_ball AND wides = 0 AND runs_batter = 0)`, grain: "deliveries", family: "batting", asked: true,
                desc: "dot balls faced by a batter — balls faced that scored nothing off the bat" },
  dismissals: { sql: OUT, grain: "deliveries", family: "batting", desc: "times out", why: "Batting display bundle only; no question sorts by it." },
  average: { sql: ratio("sum(runs_batter)", OUT), grain: "deliveries", family: "batting", rate: true, desc: "batting average — runs per dismissal, not per innings" },
  strike_rate: { sql: ratio("sum(runs_batter)", FACED, 100), grain: "deliveries", family: "batting", rate: true, desc: "runs per 100 balls faced" },
  balls_per_six: { sql: ratio(FACED, SIXES), grain: "deliveries", family: "batting", lowerBetter: true, rate: true, asked: true,
                   desc: "balls faced per six hit — how often a batter clears the rope; lower is better" },
  // ── bowling, ball grain ──
  wickets: { sql: WKTS, grain: "deliveries", family: "bowling", then: "runs_conceded", desc: "wickets credited to the bowler, excluding run-outs — with one row per innings, the best bowling figures" },
  // A dot is a legal ball the bowler was charged nothing for, so it follows runs_conceded: a leg-bye is a dot.
  dot_balls: { sql: `count(*) FILTER (is_legal AND runs_total - byes - legbyes - penalty = 0)`, grain: "deliveries", family: "bowling", asked: true,
               desc: "dot balls bowled — legal balls with no runs conceded; for a batter's dots, use dots_faced" },
  runs_conceded: { sql: CONCEDED, grain: "deliveries", family: "bowling", desc: "runs conceded, excluding byes and leg-byes" },
  balls_bowled: { sql: LEGAL, grain: "deliveries", family: "bowling", desc: "legal balls bowled" },
  economy: { sql: ratio(CONCEDED, LEGAL, 6), grain: "deliveries", family: "bowling", lowerBetter: true, rate: true, desc: "runs conceded per over" },
  bowling_average: { sql: ratio(CONCEDED, WKTS), grain: "deliveries", family: "bowling", lowerBetter: true, rate: true, desc: "runs conceded per wicket" },
  bowling_strike_rate: { sql: ratio(LEGAL, WKTS), grain: "deliveries", family: "bowling", lowerBetter: true, rate: true,
                         desc: "a bowler's strike rate — balls bowled per wicket taken, not a batter's strike rate" },
  // ── fielding, ball grain. The first fielder named, which for a catch or a stumping is the only one ──
  catches: { sql: FIELDED("'caught', 'caught and bowled'"), grain: "deliveries", family: "fielding", desc: "catches taken, caught-and-bowled included" },
  stumpings: { sql: FIELDED("'stumped'"), grain: "deliveries", family: "fielding", desc: "stumpings by a wicketkeeper" },
  // ── team, ball grain ──
  // ponytail: a side's matches are the ones it batted in, so a game washed out before it batted is
  // missing from its matches and tosses — 6 no-results in 19 seasons, at most one per team. Wins
  // and titles cannot move: those games have no winner. The upgrade is counting each match from
  // both sides, which the one template cannot do without doubling rows; `pnpm sql` states the gap.
  matches: { sql: PLAYED, grain: "deliveries", family: "team", desc: "matches played" },
  wins: { sql: WON, grain: "deliveries", family: "team", desc: "matches won, super-over wins included" },
  // A no-result is neither, so matches minus wins is not the losses: the head-to-head's pie needs both.
  losses: { sql: `${PLAYED} FILTER (winner = bowling_team)`, grain: "deliveries", family: "team", desc: "matches lost",
            why: "A side's record reads won, lost and no result; the head-to-head draws all three, and matches minus wins would count a washout as a loss." },
  win_pct: { sql: ratio(WON, PLAYED, 100), grain: "deliveries", family: "team", rate: true, desc: "percentage of matches won" },
  titles: { sql: `${PLAYED} FILTER (stage = 'Final' AND winner = batting_team)`, grain: "deliveries", family: "team",
            desc: "IPL titles — finals won" },
  tosses_won: { sql: `${PLAYED} FILTER (toss_winner = batting_team)`, grain: "deliveries", family: "team", asked: true, desc: "tosses won" },
  // ── the toss and the award: about matches, standing on ball rows (see the ETL) ──
  decided: { sql: `${PLAYED} FILTER (winner IS NOT NULL)`, grain: "deliveries", family: "toss", desc: "matches with a result",
             why: "The toss bundle's denominator, shown beside the percentage so it can be read." },
  toss_win_pct: { sql: ratio(`${PLAYED} FILTER (winner = toss_winner)`, `${PLAYED} FILTER (winner IS NOT NULL)`, 100),
                  grain: "deliveries", family: "toss", rate: true, desc: "percentage of matches won by the side that won the toss" },
  awards: { sql: PLAYED, grain: "deliveries", family: "award", needs: "player_of_match", desc: "player of the match awards" },
  // ── innings grain — the reason the third file exists ──
  hundreds: { sql: "count(*) FILTER (runs >= 100)", grain: "innings_player", family: "batting", desc: "innings of 100 or more", why: INNINGS_GRAIN },
  // A hundred is not also a fifty: the scorecard convention, and Kohli's 68 rather than 77.
  fifties: { sql: "count(*) FILTER (runs >= 50 AND runs < 100)", grain: "innings_player", family: "batting", desc: "innings of 50 to 99", why: INNINGS_GRAIN },
  highest_score: { sql: "max(runs)", grain: "innings_player", family: "batting", rate: true, desc: "a batter's highest individual score in one innings", why: INNINGS_GRAIN },
  // A retired-hurt nought is not a duck: the batter was not out.
  ducks: { sql: "count(*) FILTER (runs = 0 AND dismissed AND dismissal_kind <> 'retired hurt')", grain: "innings_player", family: "batting", desc: "ducks — out for nought" },
  maidens: { sql: "sum(maidens)", grain: "innings_player", family: "bowling", desc: "maiden overs bowled" },
  // The scorecard's 4w and 5w columns: a five-for is not also a four-for.
  four_fors: { sql: "count(*) FILTER (wickets = 4)", grain: "innings_player", family: "bowling", desc: "four-wicket hauls — exactly four in an innings" },
  five_fors: { sql: "count(*) FILTER (wickets >= 5)", grain: "innings_player", family: "bowling", desc: "five-wicket hauls — five or more in an innings" },
  innings: { sql: "count(*) FILTER (runs IS NOT NULL)", grain: "innings_player", family: "batting", desc: "innings played",
             why: "No question ranks by it, but the lexer emits 'innings' as a qualifier noun " +
                  "(\"minimum 20 innings\"), so a qualifier on innings needs somewhere to land." },
} as const satisfies Record<string, MetricDef>;

export type MetricId = keyof typeof METRICS;

export interface FilterUi {
  /** The value is a list, so the chip holds tokens and can hold more than one of them. */
  many?: true;
  /** The value is an inclusive [from, to] pair. Only `over`. */
  pair?: true;
  /** The options are read out of the data at boot rather than listed here. */
  data?: true;
  /** ...and come back as strings, so the chip has to write numbers. Only `season`. */
  num?: true;
  options?: readonly (string | number | boolean)[];
  /**
   * The group that turns "two of these, added together" into "one row each". It is what the UI
   * offers instead of a `versus` mode, because decision 8 already deleted that field: "Kohli vs
   * Rohit" is two ids in one filter plus this group, and "Kohli vs Bumrah" is two filters and no
   * group at all. The chip that pools says so, and offers the split. Seasons split into `bySeason`.
   */
  splitBy?: GroupBy | "season";
}

const OVERS = Array.from({ length: 20 }, (_, i) => i + 1);

/**
 * The filter fields as data, which does two jobs. `pnpm corpus` proves every one is demanded by a
 * real question; and the chips are built from it, which is what decision 13 means by "the menu is
 * built from the schema". Adding a filter is one line in `Filters`, one line here and one line in
 * `sql.ts` — there is no per-field UI anywhere.
 *
 * The `satisfies` fails in both directions: a field missing from here, and a field here that
 * `Filters` does not have.
 */
export const FILTER_UI = {
  batter: { many: true, data: true, splitBy: "batter" },
  bowler: { many: true, data: true, splitBy: "bowler" },
  batter_hand: { options: ["left", "right"] },
  batter_nat: { data: true },
  batter_overseas: { options: [true, false] },
  position: { many: true, options: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  bowler_arm: { options: ["left", "right"] },
  bowler_kind: { options: ["pace", "spin"] },
  bowler_spin: { options: ["finger", "wrist"] },
  bowler_overseas: { options: [true, false] },
  season: { many: true, data: true, num: true, splitBy: "season" },
  phase: { options: ["powerplay", "middle", "death"] },
  over: { pair: true, options: OVERS },
  team: { many: true, data: true, splitBy: "team" },
  opponent: { many: true, data: true },
  venue: { many: true, data: true },
  stage: { options: ["league", "playoffs", "final"] },
  fielder: { many: true, data: true, splitBy: "fielder" },
  innings: { options: [1, 2] },
  result: { options: ["win", "loss"] },
} as const satisfies Record<keyof Filters, FilterUi>;

export type FilterField = keyof typeof FILTER_UI;
export const FILTER_FIELDS = Object.keys(FILTER_UI) as FilterField[];

/**
 * The expression to use, given what one row of the answer means. Only `runs` differs, so the
 * ponytail is deliberate: a team's average and strike rate still read off the bat. Give the other
 * metrics an `asTeam` the day a team-row question turns on one.
 */
export const exprOf = (m: MetricId, teamRow: boolean): string =>
  (teamRow && (METRICS[m] as MetricDef).asTeam) || METRICS[m].sql;

/** `dir: null` means the metric's natural direction — which is why "best economy" needs no dir. */
export const naturalDir = (m: MetricId): "asc" | "desc" =>
  "lowerBetter" in METRICS[m] ? "asc" : "desc";

/**
 * The whole application state. `metric` is what you SORT by and is often absent ("Kohli vs
 * left-arm pace" names none); the columns that get displayed are a static bundle per role and are
 * never absent, so they are not in here. Decision 8.
 */
export interface Query {
  filters: Filters;
  groupBy: GroupBy | null;
  metric: MetricId | null;
  /** null = the metric's natural direction. Only "worst economy" style questions set it. */
  dir?: "asc" | "desc" | null;
  /**
   * One row per season as well as per group: the rows a season chart draws, one line per group.
   * With a top-N it is the top N of EACH season — "most runs each season" is the Orange Cap list.
   */
  bySeason?: boolean;
  /** The minimum qualifier: HAVING <metric> >= min. */
  having?: { metric: MetricId; min: number } | null;
  limit?: number | null;
}

/** The grain follows from the metric, so a query with no metric stands on ball rows. */
export const grainOf = (q: Query): Grain => (q.metric ? METRICS[q.metric].grain : "deliveries");
