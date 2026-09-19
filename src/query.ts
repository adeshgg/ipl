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
  batter: { column: "batter", why: null },
  bowler: { column: "bowler", why: null },
  team: { column: "batting_team", why: null },
  /** One row = one team's innings. Highest team total, most sixes in an innings. */
  team_innings: { column: "match_id, innings", why: null },
  batter_hand: { column: "batter_hand", why: null },
  bowler_kind: { column: "bowler_kind", why: null },
  season: {
    column: "season",
    why: "No corpus question asks for a per-season breakdown, but decision 11 routes " +
         "season-keyed results to the chart view, which would otherwise be unreachable.",
  },
} as const;
export type GroupBy = keyof typeof GROUP_BY;

/** Batting or bowling. The lexer needs it to read "minimum 1000 balls" — see `qualifierMetric`. */
export type MetricFamily = "batting" | "bowling" | "team";

interface MetricDef {
  grain: Grain;
  family: MetricFamily;
  /** true when a LOWER number is better — economy, averages. Sets the natural sort direction. */
  lowerBetter?: boolean;
  /** Shown to the classifier as the option description, and to the user on the chip. */
  desc: string;
  /** Non-null only when no corpus question demands it. Printed by `pnpm corpus`. */
  why?: string;
}

const INNINGS_GRAIN =
  "Not demanded by the 61, which are matchup-heavy. Decision 1 says innings_player exists " +
  "precisely for these, and the diagram's worked example 4 is 'most centuries by an overseas " +
  "batter'. Without them the third grain has no metric at all.";

/**
 * Cricket correctness will live in these expressions (step 3), written once and tested once.
 * Here they carry only the grain they declare and how they sort, which is what the corpus can
 * actually assert. A metric and a grain that do not match are unrepresentable by construction.
 */
export const METRICS = {
  // ── batting, ball grain ──
  runs: { grain: "deliveries", family: "batting", desc: "runs scored by a batter" },
  balls_faced: { grain: "deliveries", family: "batting", desc: "balls faced, excluding wides" },
  fours: { grain: "deliveries", family: "batting", desc: "fours hit", why: "Batting display bundle only; no question sorts by it." },
  sixes: { grain: "deliveries", family: "batting", desc: "sixes hit" },
  dismissals: { grain: "deliveries", family: "batting", desc: "times out", why: "Batting display bundle only; no question sorts by it." },
  average: { grain: "deliveries", family: "batting", desc: "batting average — runs per dismissal, not per innings" },
  strike_rate: { grain: "deliveries", family: "batting", desc: "runs per 100 balls faced" },
  // ── bowling, ball grain ──
  wickets: { grain: "deliveries", family: "bowling", desc: "wickets credited to the bowler, excluding run-outs" },
  runs_conceded: { grain: "deliveries", family: "bowling", desc: "runs conceded, excluding byes and leg-byes" },
  balls_bowled: { grain: "deliveries", family: "bowling", desc: "legal balls bowled" },
  economy: { grain: "deliveries", family: "bowling", lowerBetter: true, desc: "runs conceded per over" },
  bowling_average: { grain: "deliveries", family: "bowling", lowerBetter: true, desc: "runs conceded per wicket" },
  // ── team, ball grain ──
  matches: { grain: "deliveries", family: "team", desc: "matches played" },
  win_pct: { grain: "deliveries", family: "team", desc: "percentage of matches won" },
  // ── innings grain — the reason the third file exists ──
  hundreds: { grain: "innings_player", family: "batting", desc: "innings of 100 or more", why: INNINGS_GRAIN },
  fifties: { grain: "innings_player", family: "batting", desc: "innings of 50 or more", why: INNINGS_GRAIN },
  highest_score: { grain: "innings_player", family: "batting", desc: "highest score in a single innings", why: INNINGS_GRAIN },
  innings: { grain: "innings_player", family: "batting", desc: "innings played",
             why: "No question ranks by it, but the lexer emits 'innings' as a qualifier noun " +
                  "(\"minimum 20 innings\"), and lexer.ts is used as-is at 59/59." },
} as const satisfies Record<string, MetricDef>;

export type MetricId = keyof typeof METRICS;

/**
 * The filter fields, as data, so `pnpm corpus` can prove every one is demanded by a question.
 * The `satisfies` plus the exhaustiveness check below keep this list and `Filters` in step.
 */
export const FILTER_FIELDS = [
  "batter", "bowler", "batter_hand", "batter_nat", "batter_overseas", "position",
  "bowler_arm", "bowler_kind", "bowler_spin", "bowler_overseas",
  "season", "phase", "over", "team", "innings", "result",
] as const satisfies readonly (keyof Filters)[];
export type FilterField = (typeof FILTER_FIELDS)[number];

/** Compile error if a field is added to `Filters` without being added above. */
const _everyFilterListed: Exclude<keyof Filters, FilterField> extends never ? true : never = true;
void _everyFilterListed;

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
