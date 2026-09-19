/**
 * The evaluation corpus — 61 questions with fully asserted expected parses.
 *
 * Ported verbatim from askcric `test/nl-cases.ts`, which was built over the NL-reliability
 * initiative and includes real observed LLM failures (Gemini + Groq, 2026-06-27). Every `expect`
 * here is a human-asserted ground truth, which is exactly what makes this spike worth running:
 * we are not asking "does Jev look reasonable", we are scoring it against a labelled set that the
 * incumbent LLM already measurably struggles with.
 *
 * Dropped from the original: `rawDraft` and `worksBy` — both describe the deterministic normalizer
 * that repairs LLM output, which is the thing under replacement.
 */
import type { DraftInput } from "./contract";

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
  | "ambiguous-or-unsupported";

export const CATEGORIES: Category[] = [
  "matchup-subject-vs-bowlertype", "matchup-subject-vs-battertype", "matchup-attr-vs-attr",
  "leaderboard-attr-filter", "compare-vs-versus", "team-metric-collision", "phase-over",
  "composition-stacking", "temporal-recency", "rank-direction", "qualifier-recovery",
  "batting-position", "ambiguous-or-unsupported",
];

export interface Case {
  id: string;
  q: string;
  category: Category;
  /** Ground-truth parse. `null` only for genuinely unsupported questions. */
  expect: DraftInput | null;
  /** True when the engine cannot express this — the product must decline, never guess. */
  unsupported?: boolean;
  note?: string;
}

/** Terse constructor: fills the structural defaults so cases stay readable. */
const c = (p: DraftInput): DraftInput => ({
  subjects: [], compareMode: "none", metrics: [], filters: {}, grain: "career", ...p,
});

export const CASES: Case[] = [
  // ── named BATTER vs a bowler TYPE → matchup.bowler ──────────────────────────────────────────
  { id: "kohli-vs-left-arm-pace", q: "Virat Kohli vs left-arm pacers", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "Virat Kohli", role: "batter" }], matchup: { bowler: { arm: "left", kind: "pace" } } }),
    note: "The original reported bug: the attribute gets dropped and a career line comes back." },
  { id: "rohit-vs-left-arm-pace", q: "Rohit Sharma against left-arm pace", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "Rohit Sharma", role: "batter" }], matchup: { bowler: { arm: "left", kind: "pace" } } }) },
  { id: "kohli-vs-left-arm-spin", q: "How does Kohli do against left-arm spin?", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "Kohli", role: "batter" }], matchup: { bowler: { arm: "left", kind: "spin" } } }) },
  { id: "dhoni-vs-spin", q: "MS Dhoni against spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "MS Dhoni", role: "batter" }], matchup: { bowler: { kind: "spin" } } }) },
  { id: "warner-vs-pace", q: "David Warner vs fast bowlers", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "David Warner", role: "batter" }], matchup: { bowler: { kind: "pace" } } }),
    note: "'fast bowlers' / 'quicks' / 'seamers' all map to kind:pace." },
  { id: "kohli-vs-legspin", q: "Kohli vs leg-spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "Kohli", role: "batter" }], matchup: { bowler: { arm: "right", kind: "spin", spinType: "wrist" } } }),
    note: "leg-spin = right-arm wrist-spin." },
  { id: "russell-vs-quicks", q: "Andre Russell against quicks", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "Andre Russell", role: "batter" }], matchup: { bowler: { kind: "pace" } } }) },
  { id: "maxwell-vs-wristspin", q: "Glenn Maxwell vs wrist spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "Glenn Maxwell", role: "batter" }], matchup: { bowler: { kind: "spin", spinType: "wrist" } } }) },
  { id: "rohit-vs-offspin", q: "Rohit Sharma against off-spin", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "Rohit Sharma", role: "batter" }], matchup: { bowler: { arm: "right", kind: "spin", spinType: "finger" } } }),
    note: "off-spin = right-arm finger-spin." },
  { id: "abd-vs-left-arm-orthodox", q: "AB de Villiers vs left-arm orthodox", category: "matchup-subject-vs-bowlertype",
    expect: c({ subjects: [{ name: "AB de Villiers", role: "batter" }], matchup: { bowler: { arm: "left", kind: "spin", spinType: "finger" } } }) },

  // ── named BOWLER vs a batter TYPE → matchup.batter | split ──────────────────────────────────
  { id: "bumrah-vs-lhb", q: "Bumrah's record against left-handers", category: "matchup-subject-vs-battertype",
    expect: c({ subjects: [{ name: "Bumrah", role: "bowler" }], matchup: { batter: { hand: "left" } } }) },
  { id: "chahal-vs-lhb-rhb", q: "How does Chahal bowl to left- vs right-handers?", category: "matchup-subject-vs-battertype",
    expect: c({ subjects: [{ name: "Chahal", role: "bowler" }], matchup: { split: "batter_hand" } }) },
  { id: "rashid-vs-lhb", q: "Rashid Khan against left-handed batsmen", category: "matchup-subject-vs-battertype",
    expect: c({ subjects: [{ name: "Rashid Khan", role: "bowler" }], matchup: { batter: { hand: "left" } } }) },
  { id: "starc-vs-indians", q: "Mitchell Starc against Indian batters", category: "matchup-subject-vs-battertype",
    expect: c({ subjects: [{ name: "Mitchell Starc", role: "bowler" }], matchup: { batter: { overseas: false } } }),
    note: "Opponent NATIONALITY is harder than opponent hand." },

  // ── attribute vs attribute (no named player) ────────────────────────────────────────────────
  { id: "left-arm-spin-vs-handers", q: "How does left-arm spin fare against left- vs right-handers?", category: "matchup-attr-vs-attr",
    expect: c({ matchup: { bowler: { arm: "left", kind: "spin" }, split: "batter_hand" } }) },
  { id: "left-arm-spin-vs-lhb", q: "Average economy of left-arm spin against left-handed batters", category: "matchup-attr-vs-attr",
    expect: c({ matchup: { bowler: { arm: "left", kind: "spin" }, batter: { hand: "left" } } }) },
  { id: "pace-vs-spin", q: "Pace vs spin economy in the IPL", category: "matchup-attr-vs-attr",
    expect: c({ matchup: { split: "bowler_type" } }) },
  { id: "offspin-vs-lefties", q: "How do off-spinners do against lefties?", category: "matchup-attr-vs-attr",
    expect: c({ matchup: { bowler: { arm: "right", kind: "spin", spinType: "finger" }, batter: { hand: "left" } } }) },
  { id: "spin-vs-handers", q: "Spin against left-handers vs right-handers", category: "matchup-attr-vs-attr",
    expect: c({ matchup: { bowler: { kind: "spin" }, split: "batter_hand" } }) },

  // ── NEGATIVES: the attribute is a SUBJECT filter on a leaderboard, NOT a matchup ─────────────
  { id: "lhb-most-sixes", q: "Left-handed batters with the most sixes", category: "leaderboard-attr-filter",
    expect: c({ metrics: ["sixes"], rank: { by: "sixes", limit: 10 }, filters: { battingHand: "left" } }),
    note: "NEGATIVE: no opponent cue — the attribute IS the subject." },
  { id: "left-arm-spin-most-wkts", q: "Most wickets by a left-arm spinner", category: "leaderboard-attr-filter",
    expect: c({ metrics: ["wickets"], rank: { by: "wickets", limit: 10 }, filters: { bowlingArm: "left", bowlingKind: "spin" } }) },
  { id: "wrist-best-econ", q: "Best economy by a wrist spinner with at least 1000 balls", category: "leaderboard-attr-filter",
    expect: c({ metrics: ["economy"], rank: { by: "economy", limit: 10 }, filters: { bowlingSpinType: "wrist", minQualifier: { metric: "balls_bowled", value: 1000 } } }) },
  { id: "overseas-most-runs", q: "Most runs by an overseas player", category: "leaderboard-attr-filter",
    expect: c({ metrics: ["runs"], rank: { by: "runs", limit: 10 }, filters: { overseas: true } }) },
  { id: "aus-most-runs", q: "Most runs by an Australian batter", category: "leaderboard-attr-filter",
    expect: c({ metrics: ["runs"], rank: { by: "runs", limit: 10 }, filters: { nationality: "Australia" } }) },

  // ── versus (batter+bowler) vs compare (same role) — "vs" is overloaded ───────────────────────
  { id: "kohli-vs-bumrah", q: "Kohli versus Bumrah", category: "compare-vs-versus",
    expect: c({ subjects: [{ name: "Kohli", role: "batter" }, { name: "Bumrah", role: "bowler" }], compareMode: "versus" }) },
  { id: "compare-ashwin-jadeja", q: "Compare the economy of Ashwin and Jadeja", category: "compare-vs-versus",
    expect: c({ subjects: [{ name: "Ashwin", role: "bowler" }, { name: "Jadeja", role: "bowler" }], compareMode: "compare", metrics: ["economy"] }) },
  { id: "kohli-vs-rohit", q: "Kohli vs Rohit", category: "compare-vs-versus",
    expect: c({ subjects: [{ name: "Kohli", role: "batter" }, { name: "Rohit", role: "batter" }], compareMode: "compare" }),
    note: "Two batters + 'vs' => compare, not versus." },
  { id: "csk-vs-mi-h2h", q: "CSK vs MI head to head record", category: "ambiguous-or-unsupported",
    expect: null, unsupported: true,
    note: "Team-vs-team win/loss ledger is not an engine mode. Must decline, not emit a stat comparison." },

  // ── team metric collisions ──────────────────────────────────────────────────────────────────
  { id: "team-most-sixes", q: "Team with the most sixes in the IPL", category: "team-metric-collision",
    expect: c({ metrics: ["team_sixes"], rank: { by: "team_sixes", limit: 10 } }) },
  { id: "highest-team-total", q: "Highest team total in IPL history", category: "team-metric-collision",
    expect: c({ metrics: ["team_innings_runs"], rank: { by: "team_innings_runs", limit: 10 } }) },
  { id: "most-sixes-team-innings", q: "Most sixes by a team in a single innings", category: "team-metric-collision",
    expect: c({ metrics: ["team_innings_sixes"], rank: { by: "team_innings_sixes", limit: 10 } }) },
  { id: "lowest-defended", q: "Lowest total successfully defended in the IPL", category: "team-metric-collision",
    expect: c({ metrics: ["team_innings_runs"], rank: { by: "team_innings_runs", dir: "asc", limit: 10 }, filters: { inningsContext: "first", resultContext: "win" } }) },

  // ── phase / over normalization ──────────────────────────────────────────────────────────────
  { id: "over-19", q: "Most sixes in the 19th over", category: "phase-over",
    expect: c({ metrics: ["sixes"], rank: { by: "sixes", limit: 10 }, filters: { overRange: [19, 19] } }) },
  { id: "final-over", q: "Most runs conceded in the final over", category: "phase-over",
    expect: c({ metrics: ["runs_conceded"], rank: { by: "runs_conceded", limit: 10 }, filters: { overRange: [20, 20] } }) },
  { id: "first-six-overs", q: "Most wickets in the first six overs", category: "phase-over",
    expect: c({ metrics: ["wickets"], rank: { by: "wickets", limit: 10 }, filters: { phase: "powerplay" } }),
    note: "'first six overs' == powerplay; prefer the phase enum over overRange[1,6]." },
  { id: "last-five-overs", q: "Best economy in the last five overs (min 500 balls)", category: "phase-over",
    expect: c({ metrics: ["economy"], rank: { by: "economy", limit: 10 }, filters: { phase: "death", minQualifier: { metric: "balls_bowled", value: 500 } } }),
    note: "'last five overs' = the death overs (16-20)." },

  // ── composition / stacking ──────────────────────────────────────────────────────────────────
  { id: "kohli-vs-left-arm-pace-death", q: "Kohli vs left-arm pace in the death overs", category: "composition-stacking",
    expect: c({ subjects: [{ name: "Kohli", role: "batter" }], matchup: { bowler: { arm: "left", kind: "pace" } }, filters: { phase: "death" } }) },
  { id: "lhb-most-sixes-pp", q: "Most sixes by left-handers in the powerplay", category: "composition-stacking",
    expect: c({ metrics: ["sixes"], rank: { by: "sixes", limit: 10 }, filters: { battingHand: "left", phase: "powerplay" } }) },
  { id: "rohit-vs-spin-2020", q: "Rohit vs spin in IPL 2020", category: "composition-stacking",
    expect: c({ subjects: [{ name: "Rohit", role: "batter" }], matchup: { bowler: { kind: "spin" } }, filters: { seasons: [2020] } }) },
  { id: "dhoni-vs-pace-chase", q: "Dhoni against pace while chasing", category: "composition-stacking",
    expect: c({ subjects: [{ name: "Dhoni", role: "batter" }], matchup: { bowler: { kind: "pace" } }, filters: { inningsContext: "second" } }) },

  // ── ambiguous / unsupported ─────────────────────────────────────────────────────────────────
  { id: "overseas-spinner-vs-lhb-econ", q: "Best economy by an overseas spinner against left-handers", category: "ambiguous-or-unsupported",
    expect: null, unsupported: true,
    note: "Wants a RANKED leaderboard whose numbers are POOLED against an opponent type. Two modes the engine can't combine yet." },
  { id: "kohli-vs-spin-or-pace", q: "Is Kohli better against spin or pace?", category: "ambiguous-or-unsupported",
    expect: c({ subjects: [{ name: "Kohli", role: "batter" }], matchup: { split: "bowler_type" } }),
    note: "'spin or pace?' names BOTH sides => a split, not one opponent." },

  // ── temporal / recency (latest data season = 2026) ──────────────────────────────────────────
  { id: "last-3-seasons", q: "Kohli's batting average over the last 3 seasons", category: "temporal-recency",
    expect: c({ subjects: [{ name: "Kohli", role: "batter" }], metrics: ["average"], filters: { seasons: [2024, 2025, 2026] } }) },
  { id: "since-2021", q: "Most wickets since 2021", category: "temporal-recency",
    expect: c({ metrics: ["wickets"], rank: { by: "wickets", limit: 10 }, filters: { seasons: [2021, 2022, 2023, 2024, 2025, 2026] } }) },
  { id: "between-2018-2020", q: "Best economy between 2018 and 2020 (min 500 balls)", category: "temporal-recency",
    expect: c({ metrics: ["economy"], rank: { by: "economy", limit: 10 }, filters: { seasons: [2018, 2019, 2020], minQualifier: { metric: "balls_bowled", value: 500 } } }) },
  { id: "this-season", q: "Most runs this season", category: "temporal-recency",
    expect: c({ metrics: ["runs"], rank: { by: "runs", limit: 10 }, filters: { seasons: [2026] } }) },
  { id: "last-season", q: "Most sixes last season", category: "temporal-recency",
    expect: c({ metrics: ["sixes"], rank: { by: "sixes", limit: 10 }, filters: { seasons: [2025] } }) },
  { id: "explicit-year-untouched", q: "Most runs in 2020", category: "temporal-recency",
    expect: c({ metrics: ["runs"], rank: { by: "runs", limit: 10 }, filters: { seasons: [2020] } }),
    note: "NEGATIVE: an explicit year is not a relative phrase." },
  { id: "bumrah-vs-lhb-last-two", q: "Bumrah vs left-handers in the last two seasons", category: "temporal-recency",
    expect: c({ subjects: [{ name: "Bumrah", role: "bowler" }], matchup: { batter: { hand: "left" } }, filters: { seasons: [2025, 2026] } }) },

  // ── rank direction from superlative polarity (real LLM failures) ─────────────────────────────
  { id: "best-sr-dir-desc", q: "Best batting strike rate in the IPL (minimum 500 balls faced)", category: "rank-direction",
    expect: c({ metrics: ["strike_rate"], rank: { by: "strike_rate", limit: 10 }, filters: { minQualifier: { metric: "balls_faced", value: 500 } } }),
    note: "Real LLM failure: emitted dir:asc for 'best' => returned the WORST strike rates." },
  { id: "best-economy-dir-natural", q: "Best economy rate in the IPL (minimum 500 balls bowled)", category: "rank-direction",
    expect: c({ metrics: ["economy"], rank: { by: "economy", limit: 10 }, filters: { minQualifier: { metric: "balls_bowled", value: 500 } } }) },
  { id: "worst-economy-dir-explicit", q: "Worst economy rate in the IPL (minimum 500 balls bowled)", category: "rank-direction",
    expect: c({ metrics: ["economy"], rank: { by: "economy", dir: "desc", limit: 10 }, filters: { minQualifier: { metric: "balls_bowled", value: 500 } } }) },
  { id: "most-runs-dir-natural", q: "Most runs in the IPL", category: "rank-direction",
    expect: c({ metrics: ["runs"], rank: { by: "runs", limit: 10 } }) },

  // ── minimum-qualifier recovery (real LLM failures) ──────────────────────────────────────────
  { id: "death-economy-min300-recover", q: "Most economical bowler at the death with at least 300 balls bowled", category: "qualifier-recovery",
    expect: c({ metrics: ["economy"], rank: { by: "economy", limit: 10 }, filters: { phase: "death", minQualifier: { metric: "balls_bowled", value: 300 } } }) },
  { id: "best-sr-min500-faced-recover", q: "Best batting strike rate in the IPL (minimum 500 balls faced)", category: "qualifier-recovery",
    expect: c({ metrics: ["strike_rate"], rank: { by: "strike_rate", limit: 10 }, filters: { minQualifier: { metric: "balls_faced", value: 500 } } }) },
  { id: "best-avg-bare-balls-bowling", q: "Best bowling average in the IPL (minimum 1000 balls)", category: "qualifier-recovery",
    expect: c({ metrics: ["bowling_average"], rank: { by: "bowling_average", limit: 10 }, filters: { minQualifier: { metric: "balls_bowled", value: 1000 } } }),
    note: "Bare 'balls' + a bowling metric => balls_bowled." },
  { id: "win-pct-min-matches-idempotent", q: "Best team win percentage with at least 100 matches", category: "qualifier-recovery",
    expect: c({ metrics: ["win_pct"], rank: { by: "win_pct", limit: 10 }, filters: { minQualifier: { metric: "matches", value: 100 } } }) },

  // ── batting-position recovery (real LLM failures) ───────────────────────────────────────────
  { id: "raina-rayudu-no3-recover", q: "Compare Raina and Rayudu batting at No.3 for CSK", category: "batting-position",
    expect: c({ subjects: [{ name: "Raina", role: "batter" }, { name: "Rayudu", role: "batter" }], compareMode: "compare", metrics: ["runs"], filters: { teams: ["CSK"], battingPositions: [3] } }),
    note: "Real LLM failure: kept teams:[csk] but dropped battingPositions:[3]." },
  { id: "runs-by-opener-recover", q: "Most runs by an opener in the IPL", category: "batting-position",
    expect: c({ metrics: ["runs"], rank: { by: "runs", limit: 10 }, filters: { battingPositions: [1, 2] } }) },
  { id: "death-overs-not-a-position", q: "Most runs in the death overs", category: "batting-position",
    expect: c({ metrics: ["runs"], rank: { by: "runs", limit: 10 }, filters: { phase: "death" } }),
    note: "NEGATIVE: 'death' is not a batting position." },
  { id: "no4-position-idempotent", q: "Most sixes batting at number 4", category: "batting-position",
    expect: c({ metrics: ["sixes"], rank: { by: "sixes", limit: 10 }, filters: { battingPositions: [4] } }) },
];

export function byCategory(cases: Case[] = CASES): Record<Category, Case[]> {
  const out = Object.fromEntries(CATEGORIES.map((k) => [k, [] as Case[]])) as Record<Category, Case[]>;
  for (const cs of cases) out[cs.category].push(cs);
  return out;
}
