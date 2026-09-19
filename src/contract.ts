/**
 * The query contract, trimmed to what the spike needs.
 *
 * Ported by hand from askcric `src/schema.ts` + `src/draft.ts`. This is deliberately NOT a copy of
 * the Zod schema: the spike only measures whether a classifier can fill the *decision* fields, so
 * we keep the vocabulary and drop the runtime validation. The real v2 contract comes later.
 */

// ── Vocabulary ───────────────────────────────────────────────────────────────
export type Role = "batter" | "bowler" | "fielder" | "team";
export type CompareMode = "none" | "versus" | "compare";
export type Grain = "career" | "season";
export type Phase = "powerplay" | "middle" | "death";
export type Stage = "league" | "playoff" | "final";
export type InningsContext = "first" | "second";
export type ResultContext = "win" | "loss";
export type TossContext = "won" | "lost";
export type DismissalKind = "caught" | "bowled" | "lbw" | "run_out" | "stumped" | "hit_wicket";
export type OutcomeType = "normal" | "tie" | "no_result";
export type Hand = "left" | "right";
export type BowlingKind = "pace" | "spin";
export type SpinType = "finger" | "wrist";
export type MatchupSplit = "batter_hand" | "bowler_type" | "phase" | "season" | "over";
export type MatchInsight = "toss" | "innings_order";

/** Which aggregation family a metric belongs to — drives the hierarchical metric question. */
export type MetricFamily = "batting" | "bowling" | "fielding" | "team" | "special";

interface MetricDef {
  family: MetricFamily;
  /** true when a LOWER number is the better one (economy, averages) — sets natural sort direction. */
  lowerBetter?: boolean;
  /** Terse gloss shown to the classifier as the option description. Keep under ~10 words. */
  desc: string;
}

export const METRICS = {
  // ── batting ──
  runs:                { family: "batting", desc: "runs scored by a batter" },
  balls_faced:         { family: "batting", desc: "balls faced by a batter" },
  average:             { family: "batting", desc: "batting average (runs per dismissal)" },
  strike_rate:         { family: "batting", desc: "batting strike rate (runs per 100 balls)" },
  fours:               { family: "batting", desc: "fours hit by a batter" },
  sixes:               { family: "batting", desc: "sixes hit by a batter" },
  dot_pct:             { family: "batting", desc: "percentage of balls faced that were dots", lowerBetter: true },
  boundary_pct:        { family: "batting", desc: "percentage of balls hit for four or six" },
  fifties:             { family: "batting", desc: "number of fifty-plus scores" },
  hundreds:            { family: "batting", desc: "number of centuries" },
  highest_score:       { family: "batting", desc: "an individual batter's highest single innings score" },
  dismissals:          { family: "batting", desc: "times the batter was out" },
  not_outs:            { family: "batting", desc: "innings the batter finished not out" },
  // ── bowling ──
  wickets:             { family: "bowling", desc: "wickets taken by a bowler" },
  runs_conceded:       { family: "bowling", desc: "runs conceded by a bowler" },
  balls_bowled:        { family: "bowling", desc: "balls bowled by a bowler" },
  economy:             { family: "bowling", lowerBetter: true, desc: "economy rate (runs conceded per over)" },
  bowling_average:     { family: "bowling", lowerBetter: true, desc: "bowling average (runs conceded per wicket)" },
  bowling_strike_rate: { family: "bowling", lowerBetter: true, desc: "bowling strike rate (balls per wicket)" },
  best_innings_wkts:   { family: "bowling", desc: "best bowling figures in one innings" },
  three_wkt_hauls:     { family: "bowling", desc: "number of three-wicket innings" },
  four_wkt_hauls:      { family: "bowling", desc: "number of four-wicket innings" },
  five_wkt_hauls:      { family: "bowling", desc: "number of five-wicket innings" },
  // ── fielding ──
  catches:              { family: "fielding", desc: "catches taken in the field" },
  runout_contributions: { family: "fielding", desc: "run-outs the fielder took part in" },
  stumpings:            { family: "fielding", desc: "stumpings by a wicketkeeper" },
  fielding_dismissals:  { family: "fielding", desc: "total fielding dismissals (catches + stumpings + run-outs)" },
  // ── team (franchise career totals) ──
  matches:             { family: "team", desc: "matches played by a franchise" },
  wins:                { family: "team", desc: "matches won by a franchise" },
  losses:              { family: "team", desc: "matches lost by a franchise" },
  win_pct:             { family: "team", desc: "a franchise's win percentage" },
  team_runs:           { family: "team", desc: "runs scored by a franchise across all matches" },
  team_fours:          { family: "team", desc: "fours hit by a franchise across all matches" },
  team_sixes:          { family: "team", desc: "sixes hit by a franchise across all matches" },
  team_wickets:        { family: "team", desc: "wickets taken by a franchise across all matches" },
  team_economy:        { family: "team", lowerBetter: true, desc: "a franchise's overall economy rate" },
  // ── team, single-innings records ──
  team_innings_runs:   { family: "team", desc: "a team's total in ONE innings (highest/lowest team total)" },
  team_innings_fours:  { family: "team", desc: "fours by a team in ONE innings" },
  team_innings_sixes:  { family: "team", desc: "sixes by a team in ONE innings" },
  // ── special modes (routed before role resolution) ──
  partnership_runs:    { family: "special", desc: "runs in a single batting partnership/stand" },
  century_stands:      { family: "special", desc: "number of hundred-run partnerships by a pair" },
  fifty_stands:        { family: "special", desc: "number of fifty-run partnerships by a pair" },
  win_streak:          { family: "special", desc: "consecutive wins by a team" },
  loss_streak:         { family: "special", desc: "consecutive losses by a team" },
  fifty_plus_streak:   { family: "special", desc: "consecutive fifty-plus scores by a batter" },
  innings:             { family: "special", desc: "number of innings played" },
  dot_balls:           { family: "special", desc: "count of dot balls" },
  player_of_match:     { family: "special", desc: "Player of the Match awards" },
} as const satisfies Record<string, MetricDef>;

export type MetricId = keyof typeof METRICS;
export const METRIC_IDS = Object.keys(METRICS) as MetricId[];

export function isLowerBetter(m: MetricId): boolean {
  return (METRICS[m] as MetricDef).lowerBetter === true;
}
export function familyOf(m: MetricId): MetricFamily {
  return METRICS[m].family;
}

/**
 * The top-level ROUTE a question takes through the engine. In askcric this is implicit — it falls
 * out of which fields `CricQuery` happens to carry, and `compileQuery` dispatches on it across 15
 * paths. Here it is explicit and asked FIRST, because everything downstream is conditional on it.
 */
export const QUERY_FAMILIES = {
  player_stat:         "stats for one or more NAMED players, with no ranking",
  leaderboard:         "a ranked list of the top/best/most N players or teams",
  compare:             "a side-by-side comparison of two or more players in the SAME role",
  head_to_head:        "one NAMED batter against one NAMED bowler",
  matchup:             "a player or a player TYPE measured against an opponent TYPE (e.g. vs left-arm spin, vs left-handers)",
  milestone:           "fastest or first to reach a cumulative total (e.g. fastest to 1000 runs)",
  partnership:         "batting partnerships or stands between a pair of batters",
  streak:              "consecutive wins, losses, or fifty-plus scores",
  team_innings_record: "a record for ONE team innings (highest team total, most sixes in an innings)",
  match_context:       "a league-wide match-outcome pattern (toss advantage, batting first vs chasing)",
  pom:                 "Player of the Match awards",
} as const;
export type QueryFamily = keyof typeof QUERY_FAMILIES;

// ── The draft (what a parse must produce) ────────────────────────────────────
export interface DraftSubject { name: string; role: Role }

export interface DraftFilters {
  seasons?: number[] | null;
  phase?: Phase | null;
  venues?: string[] | null;
  teams?: string[] | null;
  opposition?: string[] | null;
  vsBatters?: string[] | null;
  vsBowlers?: string[] | null;
  battingPositions?: number[] | null;
  overRange?: number[] | null;
  dismissalKind?: DismissalKind | null;
  wicketNumber?: number | null;
  inningsContext?: InningsContext | null;
  resultContext?: ResultContext | null;
  tossContext?: TossContext | null;
  outcomeType?: OutcomeType | null;
  battingHand?: Hand | null;
  bowlingArm?: Hand | null;
  bowlingKind?: BowlingKind | null;
  bowlingSpinType?: SpinType | null;
  overseas?: boolean | null;
  nationality?: string | null;
  stage?: Stage | null;
  includeSuperOver?: boolean | null;
  minQualifier?: { metric: MetricId; value: number } | null;
}

export interface DraftInput {
  subjects?: DraftSubject[];
  compareMode?: CompareMode;
  metrics?: MetricId[];
  grain?: Grain;
  filters?: DraftFilters | null;
  rank?: { by: MetricId; dir?: "desc" | "asc" | null; limit?: number | null } | null;
  milestone?: { metric: "runs" | "fours" | "sixes" | "wickets"; target: number; order?: "innings" | "date" | null } | null;
  matchup?: {
    batter?: { hand?: Hand | null; overseas?: boolean | null; nationality?: string | null } | null;
    bowler?: {
      arm?: Hand | null; kind?: BowlingKind | null; spinType?: SpinType | null;
      overseas?: boolean | null; nationality?: string | null;
    } | null;
    split?: MatchupSplit | null;
  } | null;
  matchInsight?: MatchInsight | null;
}
