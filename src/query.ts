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
export const GROUP_BY = {
  batter: { column: "batter", label: "batter_name", why: null },
  bowler: { column: "bowler", label: "bowler_name", why: null },
  /**
   * `team` is the side the SUBJECT played for, exactly like the `team` filter — so it reads as
   * `batting_team` on a batting question and `bowling_team` on a bowling one. `sql.ts` resolves it.
   */
  team: { column: "team", label: null, why: null },
  /** One row = one team's innings. Highest team total, most sixes in an innings. */
  team_innings: { column: "match_id, innings", label: "team", why: null },
  batter_hand: { column: "batter_hand", label: null, why: null },
  bowler_kind: { column: "bowler_kind", label: null, why: null },
  season: {
    column: "season",
    label: null,
    why: "No corpus question asks for a per-season breakdown, but decision 11 routes " +
         "season-keyed results to the chart view, which would otherwise be unreachable.",
  },
} as const;
export type GroupBy = keyof typeof GROUP_BY;

/** Batting or bowling. The lexer needs it to read "minimum 1000 balls" — see `qualifierMetric`. */
export type MetricFamily = "batting" | "bowling" | "team";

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

const INNINGS_GRAIN =
  "Not demanded by the 61, which are matchup-heavy. Decision 1 says innings_player exists " +
  "precisely for these, and the diagram's worked example 4 is 'most centuries by an overseas " +
  "batter'. Without them the third grain has no metric at all.";

/** A metric and a grain that do not match are unrepresentable by construction. */
export const METRICS = {
  // ── batting, ball grain ──
  runs: { sql: "sum(runs_batter)", asTeam: "sum(runs_total)", grain: "deliveries", family: "batting", desc: "runs scored — by a batter, or a team's total" },
  balls_faced: { sql: FACED, grain: "deliveries", family: "batting", desc: "balls faced, excluding wides" },
  fours: { sql: "count(*) FILTER (runs_batter = 4)", grain: "deliveries", family: "batting", desc: "fours hit", why: "Batting display bundle only; no question sorts by it." },
  sixes: { sql: "count(*) FILTER (runs_batter = 6)", grain: "deliveries", family: "batting", desc: "sixes hit" },
  dismissals: { sql: OUT, grain: "deliveries", family: "batting", desc: "times out", why: "Batting display bundle only; no question sorts by it." },
  average: { sql: ratio("sum(runs_batter)", OUT), grain: "deliveries", family: "batting", rate: true, desc: "batting average — runs per dismissal, not per innings" },
  strike_rate: { sql: ratio("sum(runs_batter)", FACED, 100), grain: "deliveries", family: "batting", rate: true, desc: "runs per 100 balls faced" },
  // ── bowling, ball grain ──
  wickets: { sql: WKTS, grain: "deliveries", family: "bowling", desc: "wickets credited to the bowler, excluding run-outs" },
  runs_conceded: { sql: CONCEDED, grain: "deliveries", family: "bowling", desc: "runs conceded, excluding byes and leg-byes" },
  balls_bowled: { sql: LEGAL, grain: "deliveries", family: "bowling", desc: "legal balls bowled" },
  economy: { sql: ratio(CONCEDED, LEGAL, 6), grain: "deliveries", family: "bowling", lowerBetter: true, rate: true, desc: "runs conceded per over" },
  bowling_average: { sql: ratio(CONCEDED, WKTS), grain: "deliveries", family: "bowling", lowerBetter: true, rate: true, desc: "runs conceded per wicket" },
  // ── team, ball grain ──
  matches: { sql: PLAYED, grain: "deliveries", family: "team", desc: "matches played" },
  win_pct: { sql: ratio(`${PLAYED} FILTER (winner = batting_team)`, PLAYED, 100), grain: "deliveries", family: "team", rate: true, desc: "percentage of matches won" },
  // ── innings grain — the reason the third file exists ──
  hundreds: { sql: "count(*) FILTER (runs >= 100)", grain: "innings_player", family: "batting", desc: "innings of 100 or more", why: INNINGS_GRAIN },
  fifties: { sql: "count(*) FILTER (runs >= 50)", grain: "innings_player", family: "batting", desc: "innings of 50 or more", why: INNINGS_GRAIN },
  highest_score: { sql: "max(runs)", grain: "innings_player", family: "batting", rate: true, desc: "a batter's highest individual score in one innings", why: INNINGS_GRAIN },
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
   * group at all. The chip that pools says so, and offers the split.
   */
  splitBy?: GroupBy;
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
  /** The minimum qualifier: HAVING <metric> >= min. */
  having?: { metric: MetricId; min: number } | null;
  limit?: number | null;
}

/** The grain follows from the metric, so a query with no metric stands on ball rows. */
export const grainOf = (q: Query): Grain => (q.metric ? METRICS[q.metric].grain : "deliveries");
