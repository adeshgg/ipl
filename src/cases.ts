/**
 * The evaluation corpus — 89 questions with hand-asserted query objects.
 *
 * The questions came from askcric `test/nl-cases.ts` and include real observed LLM failures
 * (Gemini + Groq, 2026-06-27). The QUESTIONS are the asset; the labels are not. These were
 * re-labelled against the new query object on 2026-09-20 (build order step 2) and the old
 * 27-field parses are gone.
 *
 * This is the only instrument that can tell us whether the fixed vocabulary is too limiting.
 * It works in exactly one direction: a field exists in `src/query.ts` because a case below
 * demanded it, never the other way round. `pnpm corpus` enforces that.
 *
 * What re-labelling changed, and it is the headline of step 2:
 *   - `compareMode` and `matchupSplit` are gone. Both were `groupBy` all along, and both were
 *     the worst-scoring fields in the spike (78.0% and 72.9%).
 *   - The twelve `team_*` metrics are gone. `team_sixes` is `sixes` with `groupBy: "team"`.
 *   - `overseas-spinner-vs-lhb-econ` was unsupported and is now ordinary.
 *   - `csk-vs-mi-h2h` was the one question the vocabulary could not express, until an `opponent`
 *     filter arrived on 2026-09-27. Every question here is expressible now.
 */
import type { Query } from "./query";

/** Person ids, as they appear in the data. The lexer resolves prose to these; see `src/lexer.ts`. */
const P = {
  kohli: "ba607b88", rohit: "740742ef", dhoni: "4a8a2e3b", warner: "dcce6f09",
  russell: "bbd41817", maxwell: "b681e71e", abd: "c4487b84", bumrah: "462411b3",
  chahal: "57ee1fde", rashid: "5f547c8b", starc: "3fb19989", ashwin: "495d42a5",
  jadeja: "fe93fd9d", raina: "1dc12ab9", rayudu: "70d205c9", jaiswal: "6c19c6e5",
  sooryavanshi: "470f446b",
  // Added with the banter run, 2026-12-11.
  sky: "271f83cd", gayle: "db584dad", gabbar: "0a476045", kl: "b17e2f24", dk: "c03f1114",
  buttler: "99b75528", bhuvi: "2e81a32d", stokes: "e087956b", hetmyer: "48a1d7b7", nkr: "aad0c365",
  head: "12b610c2", narine: "9d430b40", green: "eaa76d3c", samson: "a4cc73aa", pant: "919a3be2",
  klaasen: "235c2bb6",
} as const;

/** The latest season in the data. Everything relative ("this season") anchors here. */
export const LATEST_SEASON = 2026;

export type Category =
  | "matchup-subject-vs-bowlertype"
  | "matchup-subject-vs-battertype"
  | "matchup-attr-vs-attr"
  | "leaderboard-attr-filter"
  | "compare-vs-versus"
  | "team-metric-collision"
  | "phase-over"
  | "composition-stacking"
  | "temporal-recency"
  | "rank-direction"
  | "qualifier-recovery"
  | "batting-position"
  | "season-by-season"
  | "opponent-split"
  | "stage-venue-opponent"
  | "single-innings"
  | "fielding"
  | "match-level"
  | "ambiguous-or-unsupported"
  | "banter";

export const CATEGORIES: Category[] = [
  "matchup-subject-vs-bowlertype", "matchup-subject-vs-battertype", "matchup-attr-vs-attr",
  "leaderboard-attr-filter", "compare-vs-versus", "team-metric-collision", "phase-over",
  "composition-stacking", "temporal-recency", "rank-direction", "qualifier-recovery",
  "batting-position", "season-by-season", "opponent-split",
  "stage-venue-opponent", "single-innings", "fielding", "match-level", "ambiguous-or-unsupported", "banter",
];

export interface Case {
  id: string;
  q: string;
  category: Category;
  /** Ground truth. `null` only where the vocabulary genuinely cannot express the question. */
  expect: Query | null;
  /** True when the app must decline visibly rather than guess. Decision 15. */
  unsupported?: boolean;
  /** The lexer alone must refuse it: two values of a one-value filter, a band the data does not define. */
  conflict?: true;
  note?: string;
}

/** Terse constructor so the cases stay readable: everything not named is absent. */
const c = (p: Partial<Query>): Query => ({ filters: {}, groupBy: null, metric: null, ...p });

/** A ranked list. Every leaderboard in the corpus wants ten rows. */
const top = (p: Partial<Query>): Query => c({ limit: 10, ...p });

export const CASES: Case[] = [
  // ── a named BATTER against a bowler TYPE: filters only, no group, one row ──────────────────
  { id: "kohli-vs-left-arm-pace", q: "Virat Kohli vs left-arm pacers", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.kohli], bowler_arm: "left", bowler_kind: "pace" } }),
    note: "The original reported bug: the attribute gets dropped and a career line comes back." },
  { id: "rohit-vs-left-arm-pace", q: "Rohit Sharma against left-arm pace", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.rohit], bowler_arm: "left", bowler_kind: "pace" } }) },
  { id: "kohli-vs-left-arm-spin", q: "How does Kohli do against left-arm spin?", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.kohli], bowler_arm: "left", bowler_kind: "spin" } }) },
  { id: "dhoni-vs-spin", q: "MS Dhoni against spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.dhoni], bowler_kind: "spin" } }) },
  { id: "warner-vs-pace", q: "David Warner vs fast bowlers", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.warner], bowler_kind: "pace" } }),
    note: "'fast bowlers' / 'quicks' / 'seamers' all map to bowler_kind: pace." },
  { id: "kohli-vs-legspin", q: "Kohli vs leg-spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.kohli], bowler_arm: "right", bowler_kind: "spin", bowler_spin: "wrist" } }),
    note: "leg-spin = right-arm wrist-spin. Three fields from one hyphenated word." },
  { id: "russell-vs-quicks", q: "Andre Russell against quicks", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.russell], bowler_kind: "pace" } }) },
  { id: "maxwell-vs-wristspin", q: "Glenn Maxwell vs wrist spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.maxwell], bowler_kind: "spin", bowler_spin: "wrist" } }) },
  { id: "rohit-vs-offspin", q: "Rohit Sharma against off-spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.rohit], bowler_arm: "right", bowler_kind: "spin", bowler_spin: "finger" } }),
    note: "off-spin = right-arm finger-spin." },
  { id: "jaiswal-vs-left-arm-pace", q: "Jaiswal against left-arm pace", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.jaiswal], bowler_arm: "left", bowler_kind: "pace" } }),
    note: "Added 2026-09-23. The lexer knew 70 hand-typed names, so anyone else vanished and this " +
          "answered every batter against left-arm pace, pooled. The gazetteer is the data now." },
  { id: "abd-vs-left-arm-orthodox", q: "AB de Villiers vs left-arm orthodox", category: "matchup-subject-vs-bowlertype",
    expect: c({ filters: { batter: [P.abd], bowler_arm: "left", bowler_kind: "spin", bowler_spin: "finger" } }) },

  // ── a named BOWLER against a batter TYPE. Same fields, opposite side. ──────────────────────
  { id: "bumrah-vs-lhb", q: "Bumrah's record against left-handers", category: "matchup-subject-vs-battertype",
    expect: c({ filters: { bowler: [P.bumrah], batter_hand: "left" } }) },
  { id: "chahal-vs-lhb-rhb", q: "How does Chahal bowl to left- vs right-handers?", category: "matchup-subject-vs-battertype",
    expect: c({ filters: { bowler: [P.chahal] }, groupBy: "batter_hand" }),
    note: "The whole subject-vs-opponent distinction, in one field. Same WHERE as bumrah-vs-lhb, different GROUP BY." },
  { id: "rashid-vs-lhb", q: "Rashid Khan against left-handed batsmen", category: "matchup-subject-vs-battertype",
    expect: c({ filters: { bowler: [P.rashid], batter_hand: "left" } }) },
  { id: "starc-vs-indians", q: "Mitchell Starc against Indian batters", category: "matchup-subject-vs-battertype",
    expect: c({ filters: { bowler: [P.starc], batter_nat: "India" } }),
    note: "Opponent NATIONALITY is harder than opponent hand." },

  // ── attribute against attribute, nobody named ──────────────────────────────────────────────
  { id: "left-arm-spin-vs-handers", q: "How does left-arm spin fare against left- vs right-handers?", category: "matchup-attr-vs-attr",
    expect: c({ filters: { bowler_arm: "left", bowler_kind: "spin" }, groupBy: "batter_hand" }) },
  { id: "left-arm-spin-vs-lhb", q: "Average economy of left-arm spin against left-handed batters", category: "matchup-attr-vs-attr",
    expect: c({ filters: { bowler_arm: "left", bowler_kind: "spin", batter_hand: "left" }, metric: "economy" }) },
  { id: "pace-vs-spin", q: "Pace vs spin economy in the IPL", category: "matchup-attr-vs-attr",
    expect: c({ groupBy: "bowler_kind", metric: "economy" }) },
  { id: "offspin-vs-lefties", q: "How do off-spinners do against lefties?", category: "matchup-attr-vs-attr",
    expect: c({ filters: { bowler_arm: "right", bowler_kind: "spin", bowler_spin: "finger", batter_hand: "left" } }) },
  { id: "spin-vs-handers", q: "Spin against left-handers vs right-handers", category: "matchup-attr-vs-attr",
    expect: c({ filters: { bowler_kind: "spin" }, groupBy: "batter_hand" }) },

  // ── NEGATIVES: the attribute is the SUBJECT, not an opponent. Only groupBy tells them apart. ─
  { id: "lhb-most-sixes", q: "Left-handed batters with the most sixes", category: "leaderboard-attr-filter",
    expect: top({ filters: { batter_hand: "left" }, groupBy: "batter", metric: "sixes" }),
    note: "NEGATIVE: no opponent cue — the attribute IS the subject." },
  { id: "left-arm-spin-most-wkts", q: "Most wickets by a left-arm spinner", category: "leaderboard-attr-filter",
    expect: top({ filters: { bowler_arm: "left", bowler_kind: "spin" }, groupBy: "bowler", metric: "wickets" }) },
  { id: "wrist-best-econ", q: "Best economy by a wrist spinner with at least 1000 balls", category: "leaderboard-attr-filter",
    expect: top({ filters: { bowler_kind: "spin", bowler_spin: "wrist" }, groupBy: "bowler", metric: "economy",
                  having: { metric: "balls_bowled", min: 1000 } }) },
  { id: "overseas-most-runs", q: "Most runs by an overseas player", category: "leaderboard-attr-filter",
    expect: top({ filters: { batter_overseas: true }, groupBy: "batter", metric: "runs" }) },
  { id: "aus-most-runs", q: "Most runs by an Australian batter", category: "leaderboard-attr-filter",
    expect: top({ filters: { batter_nat: "Australia" }, groupBy: "batter", metric: "runs" }) },

  // ── "vs" is overloaded. All three readings are now just filters and groupBy. ───────────────
  { id: "kohli-vs-bumrah", q: "Kohli versus Bumrah", category: "compare-vs-versus",
    expect: c({ filters: { batter: [P.kohli], bowler: [P.bumrah] } }),
    note: "Head-to-head is two filters and no group. The old `compareMode: versus` field is gone." },
  { id: "compare-ashwin-jadeja", q: "Compare the economy of Ashwin and Jadeja", category: "compare-vs-versus",
    expect: c({ filters: { bowler: [P.ashwin, P.jadeja] }, groupBy: "bowler", metric: "economy" }),
    note: "Comparison is a filter holding two ids plus a group on that same role." },
  { id: "kohli-vs-rohit", q: "Kohli vs Rohit", category: "compare-vs-versus",
    expect: c({ filters: { batter: [P.kohli, P.rohit] }, groupBy: "batter" }),
    note: "Two batters + 'vs' => both land in the same filter, so it groups. Contrast kohli-vs-bumrah." },
  { id: "csk-vs-mi-h2h", q: "CSK vs MI head to head record", category: "match-level",
    expect: c({ filters: { team: ["Chennai Super Kings"], opponent: ["Mumbai Indians"] } }),
    note: "Declined for two build steps as the one inexpressible question. It is CSK's record with " +
          "MI across the field: a `team` and an `opponent`, no OR, no new mode. A franchise after " +
          "'vs' or 'against' is the opponent; the lexer owns it." },

  // ── team metrics: all twelve old `team_*` ids collapse into groupBy ────────────────────────
  { id: "team-most-sixes", q: "Team with the most sixes in the IPL", category: "team-metric-collision",
    expect: top({ groupBy: "team", metric: "sixes" }),
    note: "Was `team_sixes`. It is `sixes` with a different group." },
  { id: "highest-team-total", q: "Highest team total in IPL history", category: "team-metric-collision",
    expect: top({ groupBy: "team_innings", metric: "runs" }),
    note: "One row = one team's innings. A finer GROUP BY key, not a fourth grain." },
  { id: "most-sixes-team-innings", q: "Most sixes by a team in a single innings", category: "team-metric-collision",
    expect: top({ groupBy: "team_innings", metric: "sixes" }) },
  { id: "lowest-defended", q: "Lowest total successfully defended in the IPL", category: "team-metric-collision",
    expect: top({ filters: { innings: 1, result: "win" }, groupBy: "team_innings", metric: "runs", dir: "asc" }),
    note: "'successfully defended' = batted first AND won. Needs match outcome on the ball row." },

  // ── phase and over normalisation ───────────────────────────────────────────────────────────
  { id: "over-19", q: "Most sixes in the 19th over", category: "phase-over",
    expect: top({ filters: { over: [19, 19] }, groupBy: "batter", metric: "sixes" }) },
  { id: "final-over", q: "Most runs conceded in the final over", category: "phase-over",
    expect: top({ filters: { over: [20, 20] }, groupBy: "bowler", metric: "runs_conceded" }) },
  { id: "first-six-overs", q: "Most wickets in the first six overs", category: "phase-over",
    expect: top({ filters: { phase: "powerplay" }, groupBy: "bowler", metric: "wickets" }),
    note: "'first six overs' == powerplay; prefer the phase enum over over: [1, 6]." },
  { id: "last-five-overs", q: "Best economy in the last five overs (min 500 balls)", category: "phase-over",
    expect: top({ filters: { phase: "death" }, groupBy: "bowler", metric: "economy",
                  having: { metric: "balls_bowled", min: 500 } }),
    note: "'last five overs' = the death overs. The ETL defines death from the innings' scheduled " +
          "overs, so rain-shortened games stay correct." },

  // ── composition: filters stack, nothing special happens ────────────────────────────────────
  { id: "kohli-vs-left-arm-pace-death", q: "Kohli vs left-arm pace in the death overs", category: "composition-stacking",
    expect: c({ filters: { batter: [P.kohli], bowler_arm: "left", bowler_kind: "pace", phase: "death" } }) },
  { id: "kohli-vs-left-arm-pace-at-death", q: "Kohli against left arm pace at death", category: "composition-stacking",
    expect: c({ filters: { batter: [P.kohli], bowler_arm: "left", bowler_kind: "pace", phase: "death" } }),
    note: "Reported 2026-09-23: 'at death' was not a phase, so this came back as all 20 overs — " +
          "the same number as the question without it." },
  { id: "lhb-most-sixes-pp", q: "Most sixes by left-handers in the powerplay", category: "composition-stacking",
    expect: top({ filters: { batter_hand: "left", phase: "powerplay" }, groupBy: "batter", metric: "sixes" }) },
  { id: "rohit-vs-spin-2020", q: "Rohit vs spin in IPL 2020", category: "composition-stacking",
    expect: c({ filters: { batter: [P.rohit], bowler_kind: "spin", season: [2020] } }) },
  { id: "dhoni-vs-pace-chase", q: "Dhoni against pace while chasing", category: "composition-stacking",
    expect: c({ filters: { batter: [P.dhoni], bowler_kind: "pace", innings: 2 } }) },

  // ── previously unsupported, now ordinary ───────────────────────────────────────────────────
  { id: "overseas-spinner-vs-lhb-econ", q: "Best economy by an overseas spinner against left-handers", category: "ambiguous-or-unsupported",
    expect: top({ filters: { bowler_overseas: true, bowler_kind: "spin", batter_hand: "left" },
                  groupBy: "bowler", metric: "economy", having: { metric: "balls_bowled", min: 60 } }),
    note: "WAS UNSUPPORTED. The old engine could not rank a leaderboard whose numbers were pooled " +
          "against an opponent type; here it is three WHERE clauses and a GROUP BY. This is the " +
          "single clearest argument that the re-shape was worth doing. The ten-over floor is the " +
          "default a rate leaderboard gets (see `settle`): without it an 8-ball spell led at 2.25." },
  { id: "kohli-vs-spin-or-pace", q: "Is Kohli better against spin or pace?", category: "ambiguous-or-unsupported",
    expect: c({ filters: { batter: [P.kohli] }, groupBy: "bowler_kind" }),
    note: "'spin or pace?' names BOTH sides => a group, not one opponent." },

  // ── temporal / recency, anchored on LATEST_SEASON ──────────────────────────────────────────
  { id: "last-3-seasons", q: "Kohli's batting average over the last 3 seasons", category: "temporal-recency",
    expect: c({ filters: { batter: [P.kohli], season: [2024, 2025, 2026] }, metric: "average" }),
    note: "Pooled over the three, not one row each — 'over the last 3 seasons', not 'by season'." },
  { id: "since-2021", q: "Most wickets since 2021", category: "temporal-recency",
    expect: top({ filters: { season: [2021, 2022, 2023, 2024, 2025, 2026] }, groupBy: "bowler", metric: "wickets" }) },
  { id: "between-2018-2020", q: "Best economy between 2018 and 2020 (min 500 balls)", category: "temporal-recency",
    expect: top({ filters: { season: [2018, 2019, 2020] }, groupBy: "bowler", metric: "economy",
                  having: { metric: "balls_bowled", min: 500 } }) },
  { id: "this-season", q: "Most runs this season", category: "temporal-recency",
    expect: top({ filters: { season: [2026] }, groupBy: "batter", metric: "runs" }) },
  { id: "last-season", q: "Most sixes last season", category: "temporal-recency",
    expect: top({ filters: { season: [2025] }, groupBy: "batter", metric: "sixes" }) },
  { id: "explicit-year-untouched", q: "Most runs in 2020", category: "temporal-recency",
    expect: top({ filters: { season: [2020] }, groupBy: "batter", metric: "runs" }),
    note: "NEGATIVE: an explicit year is not a relative phrase." },
  { id: "bumrah-vs-lhb-last-two", q: "Bumrah vs left-handers in the last two seasons", category: "temporal-recency",
    expect: c({ filters: { bowler: [P.bumrah], batter_hand: "left", season: [2025, 2026] } }) },

  // ── rank direction. `dir: null` means the metric's natural direction, which kills the bug. ──
  { id: "best-sr-dir-desc", q: "Best batting strike rate in the IPL (minimum 500 balls faced)", category: "rank-direction",
    expect: top({ groupBy: "batter", metric: "strike_rate", having: { metric: "balls_faced", min: 500 } }),
    note: "Real LLM failure: emitted dir:asc for 'best' => returned the WORST strike rates. " +
          "Under the new shape 'best' sets no dir at all, so there is nothing to get wrong." },
  { id: "best-economy-dir-natural", q: "Best economy rate in the IPL (minimum 500 balls bowled)", category: "rank-direction",
    expect: top({ groupBy: "bowler", metric: "economy", having: { metric: "balls_bowled", min: 500 } }),
    note: "Same absent dir as best-sr, and it resolves the opposite way because economy is lowerBetter." },
  { id: "worst-economy-dir-explicit", q: "Worst economy rate in the IPL (minimum 500 balls bowled)", category: "rank-direction",
    expect: top({ groupBy: "bowler", metric: "economy", dir: "desc",
                  having: { metric: "balls_bowled", min: 500 } }),
    note: "'worst' is the only thing that sets dir — it inverts the metric's natural direction." },
  { id: "most-runs-dir-natural", q: "Most runs in the IPL", category: "rank-direction",
    expect: top({ groupBy: "batter", metric: "runs" }) },

  // ── minimum-qualifier recovery (real LLM failures) ─────────────────────────────────────────
  { id: "death-economy-min300-recover", q: "Most economical bowler at the death with at least 300 balls bowled", category: "qualifier-recovery",
    expect: top({ filters: { phase: "death" }, groupBy: "bowler", metric: "economy",
                  having: { metric: "balls_bowled", min: 300 } }) },
  { id: "best-sr-min500-faced-recover", q: "Best batting strike rate in the IPL (minimum 500 balls faced)", category: "qualifier-recovery",
    expect: top({ groupBy: "batter", metric: "strike_rate", having: { metric: "balls_faced", min: 500 } }) },
  { id: "best-avg-bare-balls-bowling", q: "Best bowling average in the IPL (minimum 1000 balls)", category: "qualifier-recovery",
    expect: top({ groupBy: "bowler", metric: "bowling_average", having: { metric: "balls_bowled", min: 1000 } }),
    note: "Bare 'balls' + a bowling metric => balls_bowled." },
  { id: "win-pct-min-matches-idempotent", q: "Best team win percentage with at least 100 matches", category: "qualifier-recovery",
    expect: top({ groupBy: "team", metric: "win_pct", having: { metric: "matches", min: 100 } }) },

  // ── batting-position recovery (real LLM failures) ──────────────────────────────────────────
  { id: "raina-rayudu-no3-recover", q: "Compare Raina and Rayudu batting at No.3 for CSK", category: "batting-position",
    expect: c({ filters: { batter: [P.raina, P.rayudu], team: ["Chennai Super Kings"], position: [3] },
                groupBy: "batter", metric: "runs" }),
    note: "Real LLM failure: kept the team but dropped the position. Team names are canonical — " +
          "the ETL folds 19 raw strings into 15 franchises, so 'CSK' resolves to the full name." },
  { id: "runs-by-opener-recover", q: "Most runs by an opener in the IPL", category: "batting-position",
    expect: top({ filters: { position: [1, 2] }, groupBy: "batter", metric: "runs" }) },
  { id: "death-overs-not-a-position", q: "Most runs in the death overs", category: "batting-position",
    expect: top({ filters: { phase: "death" }, groupBy: "batter", metric: "runs" }),
    note: "NEGATIVE: 'death' is not a batting position." },
  { id: "no4-position-idempotent", q: "Most sixes batting at number 4", category: "batting-position",
    expect: top({ filters: { position: [4] }, groupBy: "batter", metric: "sixes" }) },

  // ── reported in first use, 2026-09-26 ──────────────────────────────────────────────────────
  // Season by season combines with any group, which a single `groupBy` could not say: two batters'
  // lines came back pooled into one, and "over the seasons" came back as a career figure.
  { id: "kohli-sr-over-seasons", q: "kohli strike rate over the seasons", category: "season-by-season",
    expect: c({ filters: { batter: [P.kohli] }, metric: "strike_rate", bySeason: true }),
    note: "Reported: one career figure came back. The lexer owns 'over the seasons' now." },
  { id: "kohli-vs-rohit-sr-over-seasons", q: "kohli vs rohit strike rate over the seasons", category: "season-by-season",
    expect: c({ filters: { batter: [P.kohli, P.rohit] }, groupBy: "batter", metric: "strike_rate", bySeason: true }),
    note: "Reported. One row per batter per season: a line each." },
  { id: "kohli-vs-rohit-sr", q: "kohli vs rohit strike rate", category: "compare-vs-versus",
    expect: c({ filters: { batter: [P.kohli, P.rohit] }, groupBy: "batter", metric: "strike_rate" }),
    note: "Reported wanting the lines too. The object is the comparison; the answer draws the seasons beside it." },
  { id: "most-runs-each-season", q: "Most runs each season", category: "season-by-season",
    expect: c({ groupBy: "batter", metric: "runs", bySeason: true, limit: 1 }),
    note: "Each season's leader: the top N of every season, one when unsaid. NOT 'most runs in a " +
          "single season' (Kohli's 973 and Warner's 848 are both 2016), which this cannot express." },
  // One named player's opponents, ranked. "Best" is the bowler's side of Kohli's strike rate.
  { id: "kohli-worst-sr-against", q: "kohli has worst strike rate against min 20 balls", category: "opponent-split",
    expect: top({ filters: { batter: [P.kohli] }, groupBy: "bowler", metric: "strike_rate", dir: "asc",
                  having: { metric: "balls_faced", min: 20 } }),
    note: "Reported: one career row came back. A floor ranks rows, so one named batter means one row per bowler." },
  { id: "best-bowler-vs-kohli", q: "best baller against kohli?", category: "opponent-split",
    expect: top({ filters: { batter: [P.kohli] }, groupBy: "bowler", metric: "strike_rate", dir: "asc",
                  having: { metric: "balls_faced", min: 10 } }),
    note: "Reported, typo and all: every bowler in alphabetical order. The best bowler against Kohli is " +
          "the one he scored slowest off — his strike rate, not the bowler's — over at least 10 balls." },
  { id: "sooryavanshi-balls-per-six", q: "vaibhav sooryavanshi balls per six", category: "opponent-split",
    expect: c({ filters: { batter: [P.sooryavanshi] }, metric: "balls_per_six" }),
    note: "Reported: the metric did not exist. Balls faced per six; lower is better." },
  { id: "best-bowling-sr", q: "Best bowling strike rate in the IPL (minimum 500 balls)", category: "rank-direction",
    expect: top({ groupBy: "bowler", metric: "bowling_strike_rate", having: { metric: "balls_bowled", min: 500 } }),
    note: "Balls per wicket. Not a batter's strike rate, which the report was careful to separate." },

  // ── asked for after first use, 2026-09-27 ──────────────────────────────────────────────────
  // The stage, the ground, and the side played against: three filters on columns every row had.
  { id: "finals-most-runs", q: "Most runs in IPL finals", category: "stage-venue-opponent",
    expect: top({ filters: { stage: "final" }, groupBy: "batter", metric: "runs" }) },
  { id: "playoffs-most-wickets", q: "Most wickets in the playoffs", category: "stage-venue-opponent",
    expect: top({ filters: { stage: "playoffs" }, groupBy: "bowler", metric: "wickets" }),
    note: "Every knockout: qualifiers, eliminators, the old semi-finals, the final." },
  { id: "kohli-at-chinnaswamy", q: "Kohli at the Chinnaswamy", category: "stage-venue-opponent",
    expect: c({ filters: { batter: [P.kohli], venue: ["M Chinnaswamy Stadium"] } }) },
  { id: "kohli-vs-csk", q: "Kohli against CSK", category: "stage-venue-opponent",
    expect: c({ filters: { batter: [P.kohli], opponent: ["Chennai Super Kings"] } }),
    note: "A franchise after 'against' is who he played, not who he played for." },
  // One row per player's innings: a list of single scores and single spells.
  { id: "highest-individual-scores", q: "Highest individual scores in IPL history", category: "single-innings",
    expect: top({ groupBy: "player_innings", metric: "runs" }),
    note: "Gayle's 175 first. `highest_score` gives each batter his best once; this lists innings." },
  { id: "best-bowling-figures", q: "Best bowling figures in an innings", category: "single-innings",
    expect: top({ groupBy: "player_innings", metric: "wickets" }),
    note: "Wickets, then fewer runs: Joseph's 6/12 above Tanvir's 6/14." },
  { id: "most-maidens", q: "Most maidens", category: "single-innings",
    expect: top({ groupBy: "bowler", metric: "maidens" }) },
  { id: "most-five-fors", q: "Most five-wicket hauls", category: "single-innings",
    expect: top({ groupBy: "bowler", metric: "five_fors" }) },
  { id: "most-four-fors", q: "Most four-wicket hauls", category: "single-innings",
    expect: top({ groupBy: "bowler", metric: "four_fors" }),
    note: "Exactly four, the scorecard's 4w column. A five-for is counted as a five-for only." },
  { id: "most-ducks", q: "Most ducks in the IPL", category: "single-innings",
    expect: top({ groupBy: "batter", metric: "ducks" }) },
  // The fielder, a third side a named player can be on.
  { id: "most-catches", q: "Most catches", category: "fielding",
    expect: top({ groupBy: "fielder", metric: "catches" }),
    note: "Caught-and-bowled included: the ETL writes the bowler in as the catcher." },
  { id: "most-stumpings", q: "Most stumpings by a wicketkeeper", category: "fielding",
    expect: top({ groupBy: "fielder", metric: "stumpings" }) },
  { id: "dhoni-stumpings", q: "Dhoni's stumpings", category: "fielding",
    expect: c({ filters: { fielder: [P.dhoni] }, metric: "stumpings" }) },
  // About matches, standing on ball rows: the ETL copies the toss and the award onto them.
  { id: "most-titles", q: "Which team has won the most IPL titles", category: "match-level",
    expect: top({ groupBy: "team", metric: "titles" }) },
  { id: "most-wins", q: "Which team has the most wins", category: "match-level",
    expect: top({ groupBy: "team", metric: "wins" }), note: "Super-over wins included, as the points table has them." },
  { id: "most-tosses", q: "Which team has won the most tosses", category: "match-level",
    expect: top({ groupBy: "team", metric: "tosses_won" }) },
  { id: "toss-bat-or-field", q: "Is it better to bat or field first after winning the toss", category: "match-level",
    expect: c({ groupBy: "toss_decision", metric: "toss_win_pct" }) },
  { id: "most-potm", q: "Most player of the match awards", category: "match-level",
    expect: top({ groupBy: "player_of_match", metric: "awards" }) },

  // ── what fans actually type, 2026-12-11 ─────────────────────────────────────────────────────
  // 60 questions through the real text box: 33 right, 18 wrong with no warning on any of them. Each
  // case is a shape from that run (*What the banter run found* in NOTES.md).
  { id: "nick-sky-spin", q: "sky vs spin", category: "banter",
    expect: c({ filters: { batter: [P.sky], bowler_kind: "spin" } }),
    note: "Unknown nickname: it vanished and the answer was pace against spin pooled for the whole league." },
  { id: "nick-thala-death", q: "thala at the death", category: "banter",
    expect: c({ filters: { batter: [P.dhoni], phase: "death" } }) },
  { id: "nick-hitman-pp", q: "hitman powerplay", category: "banter",
    expect: c({ filters: { batter: [P.rohit], phase: "powerplay" } }) },
  { id: "nick-jaddu-economy", q: "jaddu bowling economy", category: "banter",
    expect: c({ filters: { bowler: [P.jadeja] }, metric: "economy" }) },
  { id: "nick-abd-vs-gayle", q: "abd vs gayle", category: "banter",
    expect: c({ filters: { batter: [P.abd, P.gayle] }, groupBy: "batter" }),
    note: "Answered as Gayle alone. 'abd' was unknown and the vs did not notice." },
  { id: "nick-many-batters", q: "Compare mahi, hitman, king kohli, sky, mr 360, universe boss, gabbar, maxi, russ, kl, dk and jos",
    category: "banter",
    expect: c({ filters: { batter: [P.dhoni, P.rohit, P.kohli, P.sky, P.abd, P.gayle, P.gabbar, P.maxwell, P.russell, P.kl, P.dk, P.buttler] },
                groupBy: "batter" }),
    note: "Every batting nickname in SHORT_FORMS but 'msd', 'thala' and 'chiku', which name a person already here." },
  { id: "nick-others", q: "msd vs chiku vs stokesy vs nkr vs hettie, runs scored", category: "banter",
    expect: c({ filters: { batter: [P.dhoni, P.kohli, P.stokes, P.nkr, P.hetmyer] }, groupBy: "batter", metric: "runs" }) },
  { id: "nick-bowlers", q: "yuzi vs bhuvi economy", category: "banter",
    expect: c({ filters: { bowler: [P.chahal, P.bhuvi] }, groupBy: "bowler", metric: "economy" }) },
  { id: "range-2022-to-2026", q: "Rohit Sharma powerplay strike rate by season 2022 to 2026", category: "banter",
    expect: c({ filters: { batter: [P.rohit], phase: "powerplay", season: [2022, 2023, 2024, 2025, 2026] }, metric: "strike_rate", bySeason: true }),
    note: "Read as 2022 and 2026 only: a range needed the word 'between'." },
  { id: "playoffs-and-final", q: "Kohli vs Rohit in playoffs and the final", category: "banter",
    expect: c({ filters: { batter: [P.kohli, P.rohit], stage: "playoffs" }, groupBy: "batter" }),
    note: "The playoffs include the final, so naming both is the playoffs. It answered the final alone." },
  { id: "seasons-against-each-other", q: "Travis Head powerplay strike rate 2024 vs 2025 vs 2026", category: "banter",
    expect: c({ filters: { batter: [P.head], phase: "powerplay", season: [2024, 2025, 2026] }, metric: "strike_rate", bySeason: true }) },
  { id: "phase-vs-phase", q: "Vaibhav Sooryavanshi strike rate in the powerplay vs middle overs", category: "banter",
    expect: c({ filters: { batter: [P.sooryavanshi] }, groupBy: "phase", metric: "strike_rate" }),
    note: "Kept the powerplay and dropped the middle overs." },
  { id: "phases-and", q: "What did Starc do for DC in the powerplay and death in 2025 and 2026", category: "banter",
    expect: c({ filters: { bowler: [P.starc], team: ["Delhi Capitals"], season: [2025, 2026] }, groupBy: "phase" }) },
  { id: "chasing-vs-defending", q: "RCB wins at Chinnaswamy chasing vs batting first", category: "banter",
    expect: c({ filters: { team: ["Royal Challengers Bengaluru"], venue: ["M Chinnaswamy Stadium"] }, groupBy: "innings", metric: "wins" }) },
  { id: "spin-vs-pace-floor", q: "Klaasen strike rate against spin vs pace, min 300 balls", category: "banter",
    expect: c({ filters: { batter: [P.klaasen] }, groupBy: "bowler_kind", metric: "strike_rate", having: { metric: "balls_faced", min: 300 } }),
    note: "The model offers this split at 0.61, under the bar, so it was dropped; the floor then forced one row per bowler and none had faced 300 balls." },
  { id: "player-two-franchises", q: "Sanju Samson strike rate for CSK vs for RR", category: "banter",
    expect: c({ filters: { batter: [P.samson], team: ["Chennai Super Kings", "Rajasthan Royals"] }, groupBy: "team", metric: "strike_rate" }),
    note: "Pooled into one row: a franchise per row is what a player named with two is asking." },
  { id: "player-two-franchises-bare", q: "Rishabh Pant strike rate for DC vs LSG", category: "banter",
    expect: c({ filters: { batter: [P.pant], team: ["Delhi Capitals", "Lucknow Super Giants"] }, groupBy: "team", metric: "strike_rate" }),
    note: "LSG after a vs was the side he played against. After 'for DC' it is a second side he played for; the text box says so and offers the other reading." },
  { id: "player-two-franchises-seasons", q: "Cameron Green runs and strike rate for KKR 2026 vs for MI 2023", category: "banter",
    expect: c({ filters: { batter: [P.green], team: ["Kolkata Knight Riders", "Mumbai Indians"], season: [2023, 2026] }, groupBy: "team", bySeason: true }) },
  { id: "season-record-sixes", q: "Most sixes in a single season", category: "banter",
    expect: top({ groupBy: "player_season", metric: "sixes" }),
    note: "Answered as the career board. Gayle's 59 in 2012 and Sooryavanshi's 72 in 2026 are both on this one." },
  { id: "season-record-sr", q: "Highest strike rate in a season, min 300 balls", category: "banter",
    expect: top({ groupBy: "player_season", metric: "strike_rate", having: { metric: "balls_faced", min: 300 } }) },
  { id: "season-record-wickets", q: "Most wickets in an IPL season", category: "banter",
    expect: top({ groupBy: "player_season", metric: "wickets" }) },
  { id: "sixes-per-ball", q: "Who has hit more sixes per ball, Kohli or Rohit", category: "banter",
    expect: c({ filters: { batter: [P.kohli, P.rohit] }, groupBy: "batter", metric: "balls_per_six" }),
    note: "Balls per six, lower is better: the same order as more sixes per ball." },
  { id: "dot-balls-bowled", q: "Most dot balls bowled in IPL: Bhuvi vs Bumrah vs Narine", category: "banter",
    expect: c({ filters: { bowler: [P.bhuvi, P.bumrah, P.narine] }, groupBy: "bowler", metric: "dot_balls" }) },
  { id: "dot-balls-faced", q: "Most dot balls faced", category: "banter",
    expect: top({ groupBy: "batter", metric: "dots_faced" }) },

  // ── declined, on purpose: a question the vocabulary can only half hold ───────────────────────
  { id: "position-band", q: "Sunil Narine batting strike rate opening vs in the middle order", category: "banter", unsupported: true, conflict: true,
    expect: null, note: "Kept 'opening' and dropped the middle order, which the data has no definition of." },
  { id: "position-two", q: "Narine strike rate at number 3 vs number 4", category: "banter", unsupported: true, conflict: true, expect: null },
  { id: "stage-two", q: "Kohli runs in league games vs the playoffs", category: "banter", unsupported: true, conflict: true, expect: null },
  { id: "phase-on-one-stat", q: "Rabada vs Bhuvneshwar 2026: wickets, economy, powerplay wickets", category: "banter", unsupported: true, conflict: true,
    expect: null, note: "The powerplay went onto the whole query." },
  { id: "rank-grounds", q: "Which venue has the most sixes per ball", category: "banter", unsupported: true, conflict: true,
    expect: null, note: "Answered as one league-wide figure." },
];

export function byCategory(cases: Case[] = CASES): Record<Category, Case[]> {
  const out = Object.fromEntries(CATEGORIES.map((k) => [k, [] as Case[]])) as Record<Category, Case[]>;
  for (const cs of cases) out[cs.category].push(cs);
  return out;
}
