/**
 * Free text -> the query object. Build order step 4, and the only place a model is used.
 *
 * Decision 10 and the CLAUDE.md brief: this file must stay removable. `app.tsx` imports it in one
 * place; delete both and the chips still answer everything. It never picks the UI (decision 11)
 * and never writes SQL (ADR 0002) — it fills the same object a chip fills, and nothing else.
 *
 * The lexer runs first and owns what it can (decision 12): names, seasons, over windows, phase,
 * batting positions, qualifier floors and top-N. None of those is asked of the model. What is
 * left is the part that genuinely needs reading English — which side each named person is on,
 * which attributes are mentioned, what one row of the answer means, and what it is ranked by.
 *
 * Its check is `pnpm eval`, which runs every corpus question through here.
 */
import { headToHead, lex, nearMisses, qualifierMetric, type Mention, type People } from "./lexer";
// app.tsx imports this file once and nothing else of the text box, so the type travels with it.
export type { People };
import {
  METRICS, grainOf, naturalDir,
  type Filters, type GroupBy, type MetricId, type Query,
} from "./query";

const URL = "https://classifier.dev/v1/classify";
/**
 * Below this an answer is not applied and the field stays unset. Measured by `pnpm eval` across
 * three runs: 99.7% correct above 0.95, 49/50 at 0.90-0.95, and under 60% below 0.90. Raising it
 * to 0.95 was tried and cost 7 exact parses for one error — and a dropped filter is not safe
 * either: "Rohit vs spin" without the spin is Rohit's career line, the original reported bug.
 * The 0.6-0.9 band is decision 13's job: a chip that opens showing the alternatives.
 */
export const THRESHOLD = 0.9;

/**
 * The gazetteer, read out of the Parquet: both spellings, because Cricsheet writes "V Kohli" and
 * the enrichment writes Wikipedia titles. The title's disambiguator — "Steve Smith (cricketer)" —
 * is not part of anyone's name. A name two people share (there is one: Harmeet Singh) comes back
 * with no id, so it stays unmasked instead of silently becoming the wrong person.
 */
export const PEOPLE_SQL = `
  SELECT name, CASE WHEN count(DISTINCT id) = 1 THEN any_value(id) END AS id FROM (
    SELECT DISTINCT regexp_replace(full_name, ' \\(.*\\)$', '') AS name, person_id AS id
    FROM innings_player WHERE full_name IS NOT NULL
    UNION SELECT DISTINCT name, person_id FROM innings_player)
  GROUP BY name`;
export const peopleFrom = (rows: Record<string, unknown>[]): People =>
  Object.fromEntries(rows.map((r) => [String(r.name), r.id == null ? null : String(r.id)]));

// ── what the model is asked ──────────────────────────────────────────────────────────────────
interface Dim { labels: string[]; instructions: string }
const NONE = "none";

/** An enum question, with the option descriptions folded into the instructions — the wire has no slot for them. */
const pick = (instructions: string, options: Record<string, string>): Dim => ({
  labels: [...Object.keys(options), NONE],
  instructions: `${instructions} Options: ${Object.entries(options).map(([k, d]) => `${k} = ${d}`).join("; ")}; ` +
                `${NONE} = the question does not mention this.`,
});

/**
 * The attribute filters, keyed by the `Filters` field each one writes. Option descriptions are the
 * whole accuracy lever on a zero-shot classifier (NOTES, *What the spike measured*), so the cricket
 * vocabulary — "quicks", "orthodox", "leg-spin is right-arm wrist-spin" — lives here.
 */
const ATTRIBUTES = {
  batter_hand: pick("Does the question restrict to left-handed or right-handed batters — whether they are the ones measured or the ones being bowled to? If it contrasts BOTH hands, answer none.", {
    left: "left-handed batters, left-handers, lefties", right: "right-handed batters, right-handers",
  }),
  bowler_arm: pick("Does the question restrict to bowlers of one arm? Off-spin and leg-spin are both right-arm; left-arm orthodox and left-arm pace are left-arm.", {
    left: "left-arm bowlers, left-arm pace, left-arm spin, left-arm orthodox",
    right: "right-arm bowlers, off-spin, off-spinners, leg-spin, leg-spinners",
  }),
  bowler_kind: pick("Does the question restrict to pace or to spin bowling? If it contrasts pace AND spin, answer none.", {
    pace: "pace, fast bowlers, quicks, seamers, seam", spin: "spin, spinners, off-spin, leg-spin, orthodox, wrist spin",
  }),
  bowler_spin: pick("Does the question name a kind of spin? Plain 'spin' or 'left-arm spin' names no kind — answer none.", {
    finger: "finger spin — off-spin, off-spinners, left-arm orthodox", wrist: "wrist spin — leg-spin, leg-spinners, chinaman",
  }),
  batter_nat: pick("Does the question restrict to batters of one nationality?", Object.fromEntries(
    ["India", "Australia", "South Africa", "England", "West Indies", "New Zealand", "Sri Lanka", "Pakistan",
     "Afghanistan", "Bangladesh"].map((c) => [c, `batters from ${c}`]))),
  batter_overseas: pick("Does the question restrict to overseas (non-Indian) batters or players?", {
    yes: "overseas batters, overseas players, foreign players",
  }),
  bowler_overseas: pick("Does the question restrict to overseas (non-Indian) bowlers?", {
    yes: "overseas bowlers, overseas spinners, overseas pacers, foreign bowlers",
  }),
  innings: pick("Does the question restrict to batting first or chasing?", {
    first: "batting first, setting a total, defending", second: "chasing, batting second",
  }),
  result: pick("Does the question restrict to matches the side won or lost?", {
    win: "won, successfully defended, successful chase", loss: "lost, failed chase",
  }),
} satisfies Partial<Record<keyof Filters, Dim>>;

const SHAPE = {
  groupBy: pick("What does one row of the answer mean? One named player's record, a batter-against-bowler head-to-head, or everything that matches pooled into one figure is none.", {
    batter: "one row per batter — any batting leaderboard (most runs, most sixes, best strike rate, however it is filtered: by left-handers, by openers, in an over or a phase), or named batters compared side by side",
    bowler: "one row per bowler — any bowling leaderboard (most wickets, best economy, most runs conceded, the most economical bowler, however it is filtered: by a kind of spinner, overseas, in an over or a phase), or named bowlers compared side by side",
    team: "one row per franchise — which team has the most or best of something",
    team_innings: "one row per single team innings — a team total, the highest or lowest total, the most sixes in one innings",
    batter_hand: "left-handers and right-handers side by side — the question names both hands",
    bowler_kind: "pace and spin side by side — the question names both, as in 'spin or pace'",
    season: "one row per season, year by year",
  } satisfies Record<GroupBy, string>),
  metric: pick("Which single statistic does the question rank by or ask for? 'How does X do against Y' names none.",
    Object.fromEntries(Object.entries(METRICS).map(([m, d]) => [m, d.desc]))),
  dir: pick("Does the question want the WORST end of that statistic — the opposite of what is normally good? 'Best economy', 'most economical', 'most runs' and 'highest total' are none.", {
    reversed: "worst economy, worst average, lowest total, fewest runs",
  }),
};

/**
 * The question stays masked (the other answers must not lean on who a player is — "Bumrah vs
 * left-handers" says nothing about pace), but the side a player is on often only follows from
 * knowing them: "Kohli vs Rohit" is two batters and "Kohli vs Bumrah" is not. So this one
 * dimension is told the name. Dimensions are isolated from each other, so it does not leak.
 */
const roleDim = (m: Mention): Dim => ({
  labels: ["batter", "bowler"],
  instructions: `${m.placeholder} is ${m.canonical}. In this question, is ${m.placeholder} being measured as a batter or as a bowler? ` +
                "Set against a kind of batter — left-handers, Indian batters — they are the bowler. " +
                "Set against a kind of bowling — pace, spin, left-arm — they are the batter. " +
                "Otherwise it is what that player is known for.",
});

// ── the answer, back into the object ─────────────────────────────────────────────────────────
export interface Answer { label: string; confidence: number }
/** An answer under the bar that the chips offer instead of dropping. Decision 13. */
export interface Maybe { key: string; label: string; confidence: number }
export interface Classified {
  query: Query; answers: Record<string, Answer>; mentions: Mention[]; error?: string;
  /** Words one typo from a player, asked about only when the question named nobody. */
  unknown: { word: string; canonical: string }[];
  maybe: Maybe[];
  /** The same question, as if these `maybe` keys had cleared the bar. */
  accept(keys: string[]): Query;
}

/**
 * The floor for offering a below-bar answer. Under 0.60 the spike measured 34% correct, so an
 * offer there is more often wrong than right; 0.5-0.9 is where step 4's six misses all sat.
 */
const OFFER = 0.5;

/** A value the model may write, per filter. Anything not listed is written as the label itself. */
const VALUE: Record<string, Record<string, unknown>> = {
  batter_overseas: { yes: true }, bowler_overseas: { yes: true }, innings: { first: 1, second: 2 },
};

/** A leaderboard is capped; a comparison of named people or teams is not. See `top` in cases.ts. */
const NAMED: Partial<Record<GroupBy, keyof Filters>> = { batter: "batter", bowler: "bowler", team: "team" };

export async function classify(text: string, people: People): Promise<Classified> {
  const lx = lex(text, people);
  const players = lx.mentions.filter((m) => m.kind === "player");
  const unknown = players.length ? [] : nearMisses(lx.masked, people);
  const nothing = { filters: {}, groupBy: null, metric: null };
  // Decision 15: a question the vocabulary cannot express runs nothing, and costs no request.
  if (headToHead(text, lx.mentions))
    return { query: nothing, answers: {}, mentions: lx.mentions, unknown, maybe: [], accept: () => nothing };

  const dims: Record<string, Dim> = { ...ATTRIBUTES, ...SHAPE };
  for (const m of players) dims[m.placeholder] = roleDim(m);

  const answers: Record<string, Answer> = {};
  let error: string | undefined;
  try {
    const res = await fetch(URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: [JSON.stringify({
          domain: "Indian Premier League (IPL) cricket statistics, seasons 2008-2026",
          question: lx.masked,
        })],
        dimensions: dims,
        // "smart" re-asks low-confidence answers of an LLM, which would void the calibration.
        tier: "fast",
      }),
    });
    if (!res.ok) throw new Error(`classifier said ${res.status}: ${(await res.text()).slice(0, 160)}`);
    const body = (await res.json()) as { results?: { dimensions?: Record<string, { label: string; scores: Record<string, number> }> }[] };
    for (const [k, d] of Object.entries(body.results?.[0]?.dimensions ?? {}))
      answers[k] = { label: d.label, confidence: d.scores[d.label] ?? 0 };
  } catch (e) {
    // No model is still an answer: the lexer's half of the question goes through on its own.
    error = (e as Error).message;
  }

  /** The object, with `taken` counted as sure. Rebuilt whole, so an accepted group gets its top-N. */
  const build = (taken: string[]): Query => {
    const sure = (k: string) => {
      const a = answers[k];
      return a && a.label !== NONE && (a.confidence >= THRESHOLD || taken.includes(k)) ? a.label : null;
    };

    // ── what the lexer owns ──
    const f: Filters = {};
    if (lx.seasons) f.season = lx.seasons;
    if (lx.phaseHint) f.phase = lx.phaseHint;
    if (lx.overRange) f.over = lx.overRange;
    if (lx.battingPositions) f.position = lx.battingPositions;
    const teams = lx.mentions.filter((m) => m.kind === "franchise").map((m) => m.id);
    if (teams.length) f.team = teams;
    // A name the lexer found is certain; only its side is a judgement, so a person is never dropped
    // for a low-confidence role — the chip shows which side they landed on and one click moves them.
    for (const m of players) {
      const role = answers[m.placeholder]?.label === "bowler" ? "bowler" : "batter";
      (f[role] ??= []).push(m.id);
    }

    // ── what the model owns ──
    for (const k of Object.keys(ATTRIBUTES) as (keyof typeof ATTRIBUTES)[]) {
      const v = sure(k);
      if (v) (f as Record<string, unknown>)[k] = VALUE[k]?.[v] ?? v;
    }
    const groupBy = sure("groupBy") as GroupBy | null;
    const metric = sure("metric") as MetricId | null;
    const q: Query = { filters: f, groupBy, metric };
    if (metric && sure("dir")) q.dir = naturalDir(metric) === "desc" ? "asc" : "desc";
    if (metric && lx.qualifier) {
      const m = qualifierMetric(lx.qualifier.noun, METRICS[metric].family);
      // A qualifier on another table is not a HAVING clause; `corpus.ts` calls that a bug.
      if (m && METRICS[m].grain === grainOf(q)) q.having = { metric: m, min: lx.qualifier.value };
    }
    // Two people on one side is a comparison — decision 8, and all three corpus questions that do
    // it agree. ponytail: "Kohli and Rohit combined" would want the pool; the chip's split hint
    // runs the other way for that, so add a "together" cue the day someone asks.
    if (!q.groupBy) q.groupBy = (["batter", "bowler"] as const).find((r) => (f[r]?.length ?? 0) > 1) ?? null;
    const named = q.groupBy && NAMED[q.groupBy];
    const ids = named ? ((f[named] as unknown[] | undefined)?.length ?? 0) : 0;
    // One named person split one row each is one row: the group says nothing, so it goes.
    if (named && ids === 1) q.groupBy = null;
    if (q.groupBy === "team_innings" || (named && ids === 0)) q.limit = lx.limit;
    return q;
  };

  const query = build([]);
  const same = (a: Query, b: Query) => JSON.stringify(a) === JSON.stringify(b);
  // Only an answer that would change the object is worth a chip: a group the rules above drop is not.
  const maybe = (Object.keys({ ...ATTRIBUTES, ...SHAPE }))
    .map((key) => ({ key, ...answers[key]! }))
    .filter((a) => a.label && a.label !== NONE && a.confidence >= OFFER && a.confidence < THRESHOLD)
    .filter((a) => !same(build([a.key]), query))
    .sort((a, b) => b.confidence - a.confidence);

  return { query, answers, mentions: lx.mentions, error, unknown, maybe, accept: build };
}
