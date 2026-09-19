/**
 * The decision set — AskCric's parse, decomposed into independent typed questions.
 *
 * This is the whole bet, stated as code. The claim under test is that `CricQuery` is not one
 * open-ended generation problem but ~27 small, bounded judgements that a classifier can make in
 * one forward pass. Entities and numerics are NOT here — the lexer owns those.
 *
 * Every option description is doing real work: Jev is zero-shot over the options we define, so the
 * cricket vocabulary ("quicks", "orthodox", "at the death") has to live in the criteria text. This
 * file is the equivalent of askcric's system prompt, but declarative and per-field.
 */
import {
  METRIC_IDS, METRICS, QUERY_FAMILIES, familyOf, isLowerBetter,
  type DraftInput, type MetricFamily,
} from "./contract";
import type { Case } from "./cases";
import type { LexResult } from "./lexer";

type Choice = { type: "choice"; instructions: string; criteria: Record<string, string> };
type Bool = { type: "boolean"; instructions: string; criteria?: Record<"true" | "false", string> };
export type Question = Choice | Bool;

const NONE = "the question does not mention this at all";

/** Shorthand for "this enum, plus an explicit none". */
const opt = (o: Record<string, string>): Record<string, string> => ({ ...o, none: NONE });

// ── The opponent-vs-subject distinction, stated once and reused ──────────────
// Half the corpus turns on this. "left-handers with the most sixes" describes WHO is being measured;
// "Bumrah against left-handers" describes WHO THEY FACED. Same words, different slot.
const OPPONENT_RULE =
  "Only answer with an attribute when it describes the OPPOSITION — the side being faced, signalled " +
  "by 'vs', 'versus', 'against', 'facing', or 'bowling to'. If the attribute instead describes the " +
  "players being measured or ranked (e.g. 'most sixes by left-handers'), answer none.";

const SUBJECT_RULE =
  "Only answer with an attribute when it describes the players BEING MEASURED or ranked. If it " +
  "describes the opposition they faced (after 'vs', 'against', 'facing'), answer none.";

export const QUESTIONS = {
  // ── route ──────────────────────────────────────────────────────────────────
  family: {
    type: "choice",
    instructions:
      "This is a question about Indian Premier League (IPL) cricket statistics. Which kind of " +
      "result does it ask for? Pick the single best route.",
    criteria: QUERY_FAMILIES,
  },

  unsupported: {
    type: "boolean",
    instructions:
      "The engine can compute player, team, fielding, partnership, streak, milestone and matchup " +
      "statistics from ball-by-ball data. Does this question ask for something OUTSIDE that?",
    criteria: {
      true:
        "It needs a win/loss head-to-head ledger between two specific teams, OR a ranked " +
        "leaderboard whose numbers are pooled against an opponent type (e.g. 'best economy by an " +
        "overseas spinner AGAINST left-handers' — ranking and opponent-pooling at once), OR data " +
        "outside IPL history such as live scores, predictions, auctions, or commentary.",
      false: "It is an ordinary statistic, leaderboard, comparison, or matchup the engine can compute.",
    },
  },

  // ── what is being measured ─────────────────────────────────────────────────
  metricFamily: {
    type: "choice",
    instructions: "Which family of statistic does the question measure?",
    criteria: opt({
      batting: "a batter's output: runs, average, strike rate, fours, sixes, fifties, hundreds",
      bowling: "a bowler's output: wickets, economy, bowling average, runs conceded, hauls",
      fielding: "catches, stumpings, run-outs",
      team: "a franchise's record or total: wins, win percentage, team runs, team totals",
      special: "partnerships, streaks, Player of the Match awards, innings counts",
    }),
  },

  metric: {
    type: "choice",
    instructions:
      "Which single statistic does the question rank by or ask about? If it names no specific " +
      "statistic (e.g. 'how does X do against spin?'), answer none.",
    criteria: opt(Object.fromEntries(METRIC_IDS.map((m) => [m, METRICS[m].desc]))),
  },

  direction: {
    type: "choice",
    instructions:
      "Does the question want the numerically HIGHEST or the numerically LOWEST value of that " +
      "statistic? Judge the number, not whether it sounds positive: 'best economy' and 'most " +
      "economical' both want the LOWEST economy; 'worst economy' wants the highest.",
    criteria: opt({
      highest_most: "the largest value — most, highest, top, best when a bigger number is better",
      lowest_least: "the smallest value — least, lowest, fewest, worst when a bigger number is worse, or best economy/average",
    }),
  },

  grain: {
    type: "choice",
    instructions: "Does the question want one total, or a breakdown with one row per IPL season?",
    criteria: {
      career: "a single combined figure over the whole period asked about",
      season: "explicitly per-season, year by year, or a trend across seasons",
    },
  },

  // ── subjects ───────────────────────────────────────────────────────────────
  compareMode: {
    type: "choice",
    instructions:
      "How many named people or teams are being set against each other, and how? Placeholders like " +
      "<PLAYER_1> and <TEAM_1> stand for names that were removed.",
    criteria: {
      none: "no comparison — zero or one named subject",
      versus: "exactly one named BATTER against one named BOWLER — a batter-vs-bowler head-to-head",
      compare: "two or more named subjects in the SAME role, shown side by side",
    },
  },

  subjectRole: {
    type: "choice",
    instructions:
      "What role are the NAMED subjects (<PLAYER_n>, <TEAM_n>) being measured in? If nobody is " +
      "named — a pure leaderboard — answer none.",
    criteria: opt({
      batter: "measured for their batting",
      bowler: "measured for their bowling",
      fielder: "measured for catches, stumpings or run-outs",
      team: "the named subject is a franchise, not a person",
      mixed: "one named batter AND one named bowler, faced off against each other",
    }),
  },

  // ── match-context filters ──────────────────────────────────────────────────
  phase: {
    type: "choice",
    instructions: "Does the question restrict to a named phase of the innings?",
    criteria: opt({
      powerplay: "the powerplay — overs 1 to 6, the first six overs, the field-restriction overs",
      middle: "the middle overs — roughly overs 7 to 15",
      death: "the death overs — the last five overs, overs 16 to 20, 'at the death'",
    }),
  },

  stage: {
    type: "choice",
    instructions: "Does the question restrict to a stage of the tournament?",
    criteria: opt({
      league: "league stage / group stage / regular season only",
      playoff: "playoffs, qualifiers, eliminators",
      final: "the final only",
    }),
  },

  inningsContext: {
    type: "choice",
    instructions: "Does the question restrict to which innings the subject's team batted in?",
    criteria: opt({
      first: "batting first, setting a target, defending a total",
      second: "batting second, chasing, run-chases",
    }),
  },

  resultContext: {
    type: "choice",
    instructions: "Does the question restrict to matches the subject's team won or lost?",
    criteria: opt({ win: "in wins / winning causes / successful defences", loss: "in losses / losing causes" }),
  },

  tossContext: {
    type: "choice",
    instructions: "Does the question restrict to whether the subject's own team won or lost the toss?",
    criteria: opt({ won: "after winning the toss", lost: "after losing the toss" }),
  },

  dismissalKind: {
    type: "choice",
    instructions: "Does the question restrict to one way of getting out?",
    criteria: opt({
      caught: "caught, including caught and bowled", bowled: "bowled", lbw: "leg before wicket",
      run_out: "run out", stumped: "stumped", hit_wicket: "hit wicket",
    }),
  },

  // ── attributes of the players BEING MEASURED ───────────────────────────────
  filterBattingHand: {
    type: "choice",
    instructions: `Are the players being measured restricted by batting hand? ${SUBJECT_RULE}`,
    criteria: opt({ left: "left-handed batters, lefties, southpaws", right: "right-handed batters" }),
  },
  filterBowlingArm: {
    type: "choice",
    instructions: `Are the players being measured restricted by bowling arm? ${SUBJECT_RULE}`,
    criteria: opt({ left: "left-arm bowlers", right: "right-arm bowlers" }),
  },
  filterBowlingKind: {
    type: "choice",
    instructions: `Are the players being measured restricted to pace or spin? ${SUBJECT_RULE}`,
    criteria: opt({
      pace: "pace, fast, quick, quicks, seam, seamers, medium pacers",
      spin: "spin, spinners, any kind of spin bowling",
    }),
  },
  filterSpinType: {
    type: "choice",
    instructions: `Are the spinners being measured restricted to finger- or wrist-spin? ${SUBJECT_RULE}`,
    criteria: opt({
      finger: "finger spin — off-spin, off-break, offies, left-arm orthodox",
      wrist: "wrist spin — leg-spin, leg-break, googly, chinaman",
    }),
  },
  filterOrigin: {
    type: "choice",
    instructions: `Are the players being measured restricted to Indian or overseas players? ${SUBJECT_RULE}`,
    criteria: opt({ overseas: "overseas, foreign, non-Indian players", indian: "Indian players" }),
  },
  filterNationality: {
    type: "choice",
    instructions: `Are the players being measured restricted to one specific national team? ${SUBJECT_RULE}`,
    criteria: opt({
      india: "Indian", australia: "Australian", england: "English", south_africa: "South African",
      new_zealand: "New Zealander", west_indies: "West Indian", sri_lanka: "Sri Lankan",
      afghanistan: "Afghan", bangladesh: "Bangladeshi", pakistan: "Pakistani",
    }),
  },

  // ── attributes of the OPPOSITION being faced ───────────────────────────────
  oppBowlerArm: {
    type: "choice",
    instructions: `Which arm do the OPPOSING BOWLERS being faced bowl with? ${OPPONENT_RULE} ` +
      "Note: off-spin and left-arm orthodox imply an arm even when it is not said; leg-spin is right-arm, chinaman is left-arm.",
    criteria: opt({ left: "left-arm bowlers are being faced", right: "right-arm bowlers are being faced" }),
  },
  oppBowlerKind: {
    type: "choice",
    instructions: `Are the OPPOSING BOWLERS being faced pace or spin? ${OPPONENT_RULE} ` +
      "If the question sets pace AND spin against each other as two sides of a comparison, answer none.",
    criteria: opt({
      pace: "facing pace, fast bowling, quicks, seamers",
      spin: "facing spin of any kind, including off-spin, leg-spin, orthodox",
    }),
  },
  oppBowlerSpinType: {
    type: "choice",
    instructions:
      "If spin is being faced, is the KIND of spin named explicitly? Answer none unless the " +
      "question uses a word that pins it down. Plain 'spin' or 'left-arm spin' does NOT pin it " +
      `down — only named styles do. ${OPPONENT_RULE}`,
    criteria: opt({
      finger: "facing finger spin — off-spin, off-break, left-arm orthodox",
      wrist: "facing wrist spin — leg-spin, googly, chinaman",
    }),
  },
  oppBatterHand: {
    type: "choice",
    instructions: `Which hand do the OPPOSING BATTERS being bowled to bat with? ${OPPONENT_RULE} ` +
      "If the question asks about left- AND right-handers as two sides of a comparison, answer none.",
    criteria: opt({ left: "bowling to left-handers", right: "bowling to right-handers" }),
  },
  oppBatterOrigin: {
    type: "choice",
    instructions: `Are the OPPOSING BATTERS being bowled to restricted to Indian or overseas players? ${OPPONENT_RULE}`,
    criteria: opt({ overseas: "bowling to overseas/foreign batters", indian: "bowling to Indian batters" }),
  },

  matchupSplit: {
    type: "choice",
    instructions:
      "Does the question ask for a COMPARISON ACROSS BUCKETS rather than one pooled number — i.e. " +
      "does it name two or more opponent types and ask which is better, or ask for a breakdown?",
    criteria: opt({
      batter_hand: "compares performance against left-handers vs right-handers",
      bowler_type: "compares performance against pace vs spin",
      phase: "breaks the answer down by phase of the innings",
      season: "breaks the answer down by season",
      over: "breaks the answer down by over number",
    }),
  },

  matchInsight: {
    type: "choice",
    instructions: "Does the question ask about a league-wide match-outcome pattern rather than any player or team?",
    criteria: opt({
      toss: "whether winning the toss helps you win the match",
      innings_order: "whether batting first or chasing wins more often",
    }),
  },
} as const satisfies Record<string, Question>;

export type FieldKey = keyof typeof QUESTIONS;
export const FIELD_KEYS = Object.keys(QUESTIONS) as FieldKey[];

// ── State ────────────────────────────────────────────────────────────────────
export function buildState(lex: LexResult, raw: string, useMask: boolean) {
  return {
    domain: "Indian Premier League (IPL) cricket statistics, seasons 2008-2026",
    question: useMask ? lex.masked : raw,
    named_subjects: lex.mentions.map((m) => ({ placeholder: m.placeholder, kind: m.kind })),
  };
}

// ── Ground truth ─────────────────────────────────────────────────────────────
const SPECIAL_FAMILY: Record<string, string> = {
  partnership_runs: "partnership", century_stands: "partnership", fifty_stands: "partnership",
  win_streak: "streak", loss_streak: "streak", fifty_plus_streak: "streak",
  player_of_match: "pom",
};
const NATIONALITY_OPTION: Record<string, string> = {
  India: "india", Australia: "australia", England: "england", "South Africa": "south_africa",
  "New Zealand": "new_zealand", "West Indies": "west_indies", "Sri Lanka": "sri_lanka",
  Afghanistan: "afghanistan", Bangladesh: "bangladesh", Pakistan: "pakistan",
};

/** The route a draft implies. Mirrors how `compileQuery` dispatches across its 15 paths. */
export function familyOfDraft(d: DraftInput): string {
  if (d.matchInsight) return "match_context";
  if (d.milestone) return "milestone";
  if (d.matchup) return "matchup";
  const by = d.rank?.by ?? d.metrics?.[0];
  if (by && SPECIAL_FAMILY[by]) return SPECIAL_FAMILY[by]!;
  if (by && by.startsWith("team_innings_")) return "team_innings_record";
  if (d.compareMode === "versus") return "head_to_head";
  if (d.compareMode === "compare") return "compare";
  if (d.rank) return "leaderboard";
  if (d.subjects?.length) return "player_stat";
  return "leaderboard";
}

const bool = (b: boolean) => (b ? "yes" : "no");

/**
 * Derive the expected answer for every question from a corpus case.
 * For `unsupported` cases only the `unsupported` question is scored — there is no correct parse
 * to hold the other fields to, and the product's job there is simply to refuse.
 */
export function expectedAnswers(cs: Case): Partial<Record<FieldKey, string>> {
  if (cs.unsupported || !cs.expect) return { unsupported: bool(true) };

  const d = cs.expect;
  const f = d.filters ?? {};
  const mu = d.matchup ?? null;
  const by = d.rank?.by ?? d.metrics?.[0] ?? null;

  let direction = "none";
  if (d.rank) {
    const natural = isLowerBetter(d.rank.by) ? "asc" : "desc";
    direction = (d.rank.dir ?? natural) === "asc" ? "lowest_least" : "highest_most";
  }

  const roles = new Set((d.subjects ?? []).map((s) => s.role));
  const subjectRole =
    roles.size === 0 ? "none" : roles.size > 1 ? "mixed" : [...roles][0]!;

  // The family being measured is usually implied by the metric — but a question can name no metric
  // at all ("Kohli vs left-arm pace") and still obviously measure batting. Fall back to the role of
  // the named subject; only a metric-less, subject-less question is genuinely family-less.
  const ROLE_FAMILY: Record<string, MetricFamily> = {
    batter: "batting", bowler: "bowling", fielder: "fielding", team: "team",
  };
  const metricFamily = by ? familyOf(by) : (ROLE_FAMILY[subjectRole] ?? "none");

  const origin = (v: boolean | null | undefined) => (v == null ? "none" : v ? "overseas" : "indian");

  return {
    family: familyOfDraft(d),
    unsupported: bool(false),
    metricFamily,
    metric: by ?? "none",
    direction,
    grain: d.grain ?? "career",
    compareMode: d.compareMode ?? "none",
    subjectRole,
    phase: f.phase ?? "none",
    stage: f.stage ?? "none",
    inningsContext: f.inningsContext ?? "none",
    resultContext: f.resultContext ?? "none",
    tossContext: f.tossContext ?? "none",
    dismissalKind: f.dismissalKind ?? "none",
    filterBattingHand: f.battingHand ?? "none",
    filterBowlingArm: f.bowlingArm ?? "none",
    filterBowlingKind: f.bowlingKind ?? "none",
    filterSpinType: f.bowlingSpinType ?? "none",
    filterOrigin: origin(f.overseas),
    filterNationality: f.nationality ? (NATIONALITY_OPTION[f.nationality] ?? "none") : "none",
    oppBowlerArm: mu?.bowler?.arm ?? "none",
    oppBowlerKind: mu?.bowler?.kind ?? "none",
    oppBowlerSpinType: mu?.bowler?.spinType ?? "none",
    oppBatterHand: mu?.batter?.hand ?? "none",
    oppBatterOrigin: origin(mu?.batter?.overseas),
    matchupSplit: mu?.split ?? "none",
    matchInsight: d.matchInsight ?? "none",
  };
}

/** Fields the deterministic lexer owns, reported separately from the classifier's score. */
export const LEXER_FIELDS = ["seasons", "overRange", "battingPositions", "minQualifier", "limit"] as const;
export type LexerField = (typeof LEXER_FIELDS)[number];
