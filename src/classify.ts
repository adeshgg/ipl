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
import { lex, nearMisses, qualifierMetric, type Mention, type People } from "./lexer";
// app.tsx imports this file once and nothing else of the text box, so the type travels with it.
export type { People };
import {
  GROUP_BY, METRICS, grainOf, naturalDir,
  type Filters, type GroupBy, type MetricId, type Query,
} from "./query";
import { listOf, roleOf, settle } from "./sql";

const URL = "https://classifier.dev/v1/classify";
/**
 * Below this an answer is not applied and the field stays unset. Measured by `pnpm eval` across
 * three runs: 99.7% correct above 0.95, 49/50 at 0.90-0.95, and under 60% below 0.90. Raising it
 * to 0.95 was tried and cost 7 exact parses for one error — and a dropped filter is not safe
 * either: "Rohit vs spin" without the spin is Rohit's career line, the original reported bug.
 * Lowered from 0.90 on 2026-09-27: two answers at 0.82 then set wrong filters, fixed in their
 * descriptions, and two runs after were 87 and 88 of 89 exact with none (*The bar at 0.80*).
 * The 0.5-0.8 band is decision 13's job: a chip that opens showing the alternatives.
 */
export const THRESHOLD = 0.8;

/**
 * The gazetteer, read out of the Parquet: both spellings, because Cricsheet writes "V Kohli" and
 * the enrichment writes Wikipedia titles. The title's disambiguator — "Steve Smith (cricketer)" —
 * is not part of anyone's name. A name two people share (there is one: Harmeet Singh) comes back
 * with no id, so it stays unmasked instead of silently becoming the wrong person.
 */
export const PEOPLE_SQL = `
  SELECT name, CASE WHEN count(DISTINCT id) = 1 THEN any_value(id) END AS id, bool_and(bowls) AS bowls FROM (
    SELECT DISTINCT regexp_replace(full_name, ' \\(.*\\)$', '') AS name, person_id AS id
    FROM innings_player WHERE full_name IS NOT NULL
    UNION SELECT DISTINCT name, person_id FROM innings_player) n
  JOIN (SELECT person_id, sum(balls_bowled) > sum(balls) AS bowls FROM innings_player GROUP BY person_id) r
    ON r.person_id = n.id
  GROUP BY name`;
/** Who has bowled more balls than he has faced: the side a name is on when the model is unsure. */
const BOWLS = new WeakMap<People, Set<string>>();
export const peopleFrom = (rows: Record<string, unknown>[]): People => {
  const people: People = Object.fromEntries(rows.map((r) => [String(r.name), r.id == null ? null : String(r.id)]));
  BOWLS.set(people, new Set(rows.filter((r) => r.bowls && r.id != null).map((r) => String(r.id))));
  return people;
};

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
  bowler_arm: pick("Does the question restrict to bowlers of one arm? Off-spin and leg-spin are both right-arm; left-arm orthodox and left-arm pace are left-arm. Plain 'wrist spin', 'wrist spinner', 'finger spin' or 'spin' names no arm — left-arm wrist spinners exist — answer none.", {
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
  batter_overseas: pick("Does the question restrict to overseas (non-Indian) batters or players? An overseas bowler, spinner or pacer is not an overseas batter — answer none. A named country — Australian, South African — is not this either: answer none.", {
    yes: "overseas batters, overseas players, foreign players",
  }),
  bowler_overseas: pick("Does the question restrict to overseas (non-Indian) bowlers?", {
    yes: "overseas bowlers, overseas spinners, overseas pacers, foreign bowlers",
  }),
  innings: pick("Does the question restrict to batting first or chasing?", {
    first: "batting first, setting a total, defending", second: "chasing, batting second",
  }),
  result: pick("Does the question look only at matches the side went on to win, or only at ones it lost? Counting results — most wins, most losses, win percentage, a side's record — looks at every match: answer none.", {
    win: "only in matches the side won — in victories, a total successfully defended, a successful chase",
    loss: "only in matches the side lost — in defeats, a failed chase",
  }),
} satisfies Partial<Record<keyof Filters, Dim>>;

/** Groups the lexer reads from the words ("powerplay vs death", "in a season"), so the model is never asked. */
type LexerOwned = "phase" | "innings" | "player_season";

const SHAPE = {
  groupBy: pick("What does one row of the answer mean? One named player's record, a batter-against-bowler head-to-head, or everything that matches pooled into one figure is none.", {
    batter: "one row per batter — any batting leaderboard (most runs, most sixes, best strike rate, however it is filtered: by left-handers, by openers, in an over or a phase), named batters compared side by side, or the batters a named bowler bowled to (who has scored most off Bumrah, the best batter against Chahal)",
    bowler: "one row per bowler — any bowling leaderboard (most wickets, best economy, most runs conceded, the most economical bowler, however it is filtered: by a kind of spinner, overseas, in an over or a phase), named bowlers compared side by side, or the bowlers a named batter faced (the best bowler against Kohli, who has dismissed Kohli most, who Kohli struggles against)",
    team: "one row per franchise — which team has the most or best of something: most titles, most wins, most tosses won",
    team_innings: "one row per single team innings — a team total, the highest or lowest total, the most sixes in one innings",
    player_innings: "one row per single player innings — the highest individual scores, the best bowling figures in an innings, the fastest innings",
    fielder: "one row per fielder or wicketkeeper — most catches, most stumpings",
    player_of_match: "one row per player of the match — most player of the match awards",
    toss_decision: "choosing to bat first and choosing to field first after winning the toss, side by side",
    batter_hand: "left-handers and right-handers side by side — the question names both hands",
    bowler_kind: "pace and spin side by side — the question names both, as in 'spin or pace'",
  } satisfies Record<Exclude<GroupBy, LexerOwned>, string>),
  metric: pick("Which single statistic does the question rank by or ask for? 'How does X do against Y' and 'the best bowler against X' name none.",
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
  labels: ["batter", "bowler", "fielder"],
  instructions: `${m.placeholder} is ${m.canonical}. In this question, is ${m.placeholder} being measured as a batter, as a bowler, or as a fielder? ` +
                "Set against a kind of batter — left-handers, Indian batters — they are the bowler. " +
                "Set against a kind of bowling — pace, spin, left-arm — they are the batter. " +
                "Catches, stumpings and wicketkeeping make them the fielder. " +
                "Otherwise it is what that player is known for.",
});

// ── the answer, back into the object ─────────────────────────────────────────────────────────
export interface Answer { label: string; confidence: number }
/** An answer under the bar that the chips offer instead of dropping. Decision 13. */
export interface Maybe { key: string; label: string; confidence: number }
/**
 * Something the text box says beside an answer, or instead of one. A `try` is another reading of the
 * same words, one click away, built the way the chips build one.
 */
export interface Note { text: string; tries?: { label: string; query: Query }[] }
export interface Classified {
  query: Query; answers: Record<string, Answer>; mentions: Mention[]; error?: string;
  /** What the answer leaves out or assumed. The answer is still drawn. */
  notes: Note[];
  /** A question it will not answer, and why. The query is empty: nothing runs. */
  declined?: Note;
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
const NAMED: Partial<Record<GroupBy, keyof Filters>> = { batter: "batter", bowler: "bowler", team: "team", fielder: "fielder" };

/** What the other side of a player's name has that this side does not. */
const BOWLER_ATTRS = ["bowler_arm", "bowler_kind", "bowler_spin", "bowler_overseas"] as const;
const BATTER_ATTRS = ["batter_hand", "batter_nat", "batter_overseas"] as const;

/**
 * The same question with its people on one side, which is the other table's worth of figures: runs
 * and strike rate are a batter's, wickets and economy a bowler's, and one question has one table.
 * A head-to-head keeps both people and changes the statistic, which picks the side.
 */
const asRole = (q: Query, role: "batter" | "bowler"): Query => {
  const f = { ...q.filters }, ids = [...(f.batter ?? []), ...(f.bowler ?? [])];
  const matchup = Boolean(f.batter?.length && f.bowler?.length);
  if (!matchup) { delete f.batter; delete f.bowler; f[role] = ids; }
  const family = role === "batter" ? "batting" : "bowling";
  const mine = q.metric && METRICS[q.metric].family === family ? q.metric : null;
  return settle({ filters: f, groupBy: !matchup && ids.length > 1 ? role : null,
                  metric: mine ?? (matchup ? (role === "batter" ? "runs" : "wickets") : null) });
};

export async function classify(text: string, people: People): Promise<Classified> {
  const lx = lex(text, people);
  const players = lx.mentions.filter((m) => m.kind === "player");
  const venues = lx.mentions.filter((m) => m.kind === "venue");
  const teams = lx.mentions.filter((m) => m.kind === "franchise" && m.side === "team");
  const unknown = players.length ? [] : nearMisses(lx.masked, people);
  // One player for two franchises is that player's record with each, one row apiece.
  const teamSplit = players.length === 1 && teams.length > 1;
  // Said before the model is asked: these need nothing it knows, and the answer would be another question.
  const early = lx.conflicts[0] ??
    ([lx.phaseSplit, lx.inningsSplit, lx.kindSplit, lx.seasonRecord, teamSplit].filter(Boolean).length > 1
      ? "That asks for two comparisons at once, and an answer can be split one way at a time. Ask one of them." : null);

  const dims: Record<string, Dim> = { ...ATTRIBUTES, ...SHAPE };
  for (const m of players) dims[m.placeholder] = roleDim(m);

  const answers: Record<string, Answer> = {};
  let error: string | undefined;
  try {
    if (early) throw new Error("not asked");
    // classifier.dev takes at most 20 questions a request, and seven named players take it past
    // that, so the rest go in a second request alongside (the free tier allows four at once).
    const all = Object.entries(dims), chunks: (typeof all)[] = [];
    for (let i = 0; i < all.length; i += 20) chunks.push(all.slice(i, i + 20));
    await Promise.all(chunks.map(async (chunk) => {
      const res = await fetch(URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-classifier-share-data": "false" },
        body: JSON.stringify({
          items: [JSON.stringify({
            domain: "Indian Premier League (IPL) cricket statistics, seasons 2008-2026",
            question: lx.masked,
          })],
          dimensions: Object.fromEntries(chunk),
          // "smart" re-asks low-confidence answers of an LLM, which would void the calibration.
          tier: "fast",
        }),
      });
      if (!res.ok) throw new Error(`classifier said ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const body = (await res.json()) as { results?: { dimensions?: Record<string, { label: string; scores: Record<string, number> }> }[] };
      for (const [k, d] of Object.entries(body.results?.[0]?.dimensions ?? {}))
        answers[k] = { label: d.label, confidence: d.scores[d.label] ?? 0 };
    }));
  } catch (e) {
    // No model is still an answer: the lexer's half of the question goes through on its own.
    error = early ? undefined : (e as Error).message;
  }

  // Which side a named person is on. A name the lexer found is certain; only its side is a judgement,
  // and a guess under the bar is not taken over what the statistics asked for say: "economy" is a
  // bowler's. A weak guess nothing else settles keeps the model's word, and says so below.
  const only = { batter: lx.families.batting && !lx.families.bowling, bowler: lx.families.bowling && !lx.families.batting };
  // Three or more named people are a side-by-side, never a three-way matchup: one the model is
  // unsure of joins the side it is sure the others are on ("…, maxi, russ, kl" is all batters).
  const sure = players.map((p) => answers[p.placeholder]).filter((a) => a && a.confidence >= THRESHOLD)
    .map((a) => (a!.label === "bowler" ? "bowler" as const : "batter" as const));
  const crowd = players.length >= 3 && sure.length && sure.every((s) => s === sure[0]) ? sure[0]! : null;
  const sideOf = (m: Mention) => {
    const a = answers[m.placeholder];
    // A keeper is a fielder only when the question is about fielding: "compare Dhoni, Karthik and
    // Buttler" is three batters, though the model, knowing them as keepers, says fielder.
    const fielding = /\b(catch|caught|stump|field|keep|run[- ]?outs?)/i.test(lx.masked);
    const label: "batter" | "bowler" | "fielder" =
      a?.label === "bowler" || (a?.label === "fielder" && fielding) ? a.label : "batter";
    if (a && a.confidence >= THRESHOLD) return { role: label, guessed: false };
    if (only.bowler) return { role: "bowler" as const, guessed: false };
    if (only.batter) return { role: "batter" as const, guessed: false };
    if (crowd) return { role: crowd, guessed: false };
    // Nothing in the words settles it, so the record does: "thala at the death" is Dhoni batting,
    // whatever a model unsure of him says. A bowler taken this way says so.
    const role = BOWLS.get(people)?.has(m.id) ? "bowler" as const : "batter" as const;
    return { role, guessed: role === "bowler" };
  };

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
    if (lx.stage) f.stage = lx.stage;
    for (const m of lx.mentions) {
      if (m.kind === "venue") (f.venue ??= []).push(m.id);
      if (m.kind === "franchise") (f[m.side === "opponent" ? "opponent" : "team"] ??= []).push(m.id);
    }
    for (const m of players) (f[sideOf(m).role] ??= []).push(m.id);

    // ── what the model owns ──
    for (const k of Object.keys(ATTRIBUTES) as (keyof typeof ATTRIBUTES)[]) {
      const v = sure(k);
      if (v) (f as Record<string, unknown>)[k] = VALUE[k]?.[v] ?? v;
    }
    // Both of two values is a split, so neither is a filter, whatever the model made of it.
    if (lx.kindSplit) delete f.bowler_kind;
    if (lx.inningsSplit) delete f.innings;
    // "Best figures" is wickets in one spell, whatever the model made of it.
    const metric = (lx.figures ? "wickets" : lx.sixRate ? "balls_per_six" : sure("metric")) as MetricId | null;
    // What the words split on is the lexer's: the model offers these under the bar and then pools them.
    const split = lx.phaseSplit ? "phase" : lx.inningsSplit ? "innings" : lx.kindSplit ? "bowler_kind"
      : lx.seasonRecord ? "player_season" : teamSplit ? "team" : null;
    const groupBy = (lx.figures ? "player_innings" : split ?? sure("groupBy")) as GroupBy | null;
    const q: Query = { filters: f, groupBy, metric };
    if (lx.bySeason && split !== "player_season") q.bySeason = true;
    const reversed = Boolean(sure("dir"));
    if (metric && reversed) q.dir = naturalDir(metric) === "desc" ? "asc" : "desc";
    if (metric && lx.qualifier) {
      const m = qualifierMetric(lx.qualifier.noun, METRICS[metric].family);
      // A qualifier on another table is not a HAVING clause; `corpus.ts` calls that a bug.
      if (m && METRICS[m].grain === grainOf(q)) q.having = { metric: m, min: lx.qualifier.value };
    }
    // Two people on one side is a comparison — decision 8, and all three corpus questions that do
    // it agree. ponytail: "Kohli and Rohit combined" would want the pool; the chip's split hint
    // runs the other way for that, so add a "together" cue the day someone asks.
    if (!q.groupBy) q.groupBy = (["batter", "bowler"] as const).find((r) => (f[r]?.length ?? 0) > 1) ?? null;
    // "Most runs each season" names nobody, so the superlative ranks people: each season's leader,
    // not the league's total for it. The model offers the group at 0.73, under the bar.
    const family = metric && METRICS[metric].family;
    if (!q.groupBy && lx.bySeason && !lx.mentions.length && (family === "batting" || family === "bowling") &&
        /\b(?:most|highest|best|lowest|fewest|least|top)\b/i.test(lx.masked))
      q.groupBy = family === "batting" ? "batter" : "bowler";
    // One named person split one row each is one row: the group says nothing, so it goes.
    const own = q.groupBy && NAMED[q.groupBy];
    if (own && (f[own] as unknown[] | undefined)?.length === 1) q.groupBy = null;
    // A floor or a direction ranks rows, and one named player's record is one row, so there must be
    // rows to rank: "Kohli's worst strike rate against, min 20 balls" is one row per bowler he faced.
    // So must "the best bowler against Kohli", whose superlative names the other side (the lexer's).
    // Not when the opponent is a kind of bowler: "Kohli against spin, min 300 balls" is one row, and
    // a floor on every bowler of it is an empty table.
    const other = f.batter?.length ? "bowler" : f.bowler?.length ? "batter" : null;
    const kinded = (other === "bowler" ? BOWLER_ATTRS : BATTER_ATTRS).some((a) => f[a] != null);
    if (other && !q.groupBy && !q.bySeason && players.length === 1 && !kinded && (q.having || q.dir || lx.ranked === other))
      q.groupBy = other;
    const named = q.groupBy && NAMED[q.groupBy];
    const ids = named ? ((f[named] as unknown[] | undefined)?.length ?? 0) : 0;
    // A top-N said out loud; unsaid, `settle` gives a leaderboard its ten, or each season its leader.
    if (lx.limit && q.groupBy && "list" in GROUP_BY[q.groupBy] && !(named && ids)) q.limit = lx.limit;
    const out = settle(q);
    // "The worst bowler against Kohli": the statistic was filled in, so "worst" turns it round here.
    if (!metric && out.metric && reversed) out.dir = out.dir === "asc" ? null : "asc";
    return out;
  };

  const built = build([]);
  const same = (a: Query, b: Query) => JSON.stringify(a) === JSON.stringify(b);

  // ── what it will not answer, and what it answers with a caveat ──
  const notes: Note[] = [];
  const kinds = (m: Mention[]) => m.map((x) => x.canonical);
  const refuse = !early && built.metric && lx.seasonRecord && METRICS[built.metric].family !== "batting" && METRICS[built.metric].family !== "bowling"
    ? "A record in a season is a player's. A side's seasons are season by season." : null;
  const unranked = !early && listOf(built) && !built.metric
    ? "That asks for a list but not what to rank it by. Name a statistic: most runs, best economy, most sixes." : null;
  const grounds = !early && venues.length > 1 ? {
    text: "Two grounds cannot be compared yet, and adding them together would answer a third question. Ask about one:",
    tries: venues.map((v) => ({ label: v.canonical, query: { ...built, filters: { ...built.filters, venue: [v.id] } } })),
  } : null;
  // A statistic the model offered under the bar is one click away, not lost with the question:
  // "lowest total successfully defended" comes back as runs at 0.79.
  const offered = answers.metric && answers.metric.label !== NONE && answers.metric.confidence >= OFFER ? answers.metric.label : null;
  const declined: Note | undefined =
    unranked && !early && !refuse && offered
      ? { text: "Not sure what this is ranked by. Did you mean:", tries: [{ label: `ranked by ${offered.replaceAll("_", " ")}`, query: build(["metric"]) }] }
      : (early || refuse || unranked) ? { text: (early ?? refuse ?? unranked)! } : grounds ?? undefined;

  if (!declined) {
    if (lx.rival)
      notes.push({ text: `“${lx.rival}” is not a player I know, so the answer leaves it out.` });
    if (teamSplit && /\bfor\s+<TEAM_\d>[\s\d,]*(?:vs\.?|versus|v)\s+<TEAM_\d>/i.test(lx.masked))
      notes.push({
        text: `Read as ${kinds(players)[0]} for each of ${kinds(teams).join(" and ")}, one row each.`,
        tries: [{ label: `for ${kinds(teams)[0]}, against ${kinds(teams)[1]}`,
                  query: settle({ ...built, groupBy: null, filters: { ...built.filters, team: [teams[0]!.id], opponent: [teams[1]!.id] } }) }],
      });
    if (lx.families.batting && lx.families.bowling && (players.length || built.metric === null)) {
      // A batter's figures and a bowler's are two tables, and one question draws one of them.
      const shown = roleOf(built) === "bowling" ? "bowler" : "batter";
      notes.push({
        text: `Batting and bowling figures are separate tables, so this shows the ${shown === "batter" ? "batting" : "bowling"} side only.`,
        tries: (["batter", "bowler"] as const).filter((r) => r !== shown || (built.filters.batter?.length && built.filters.bowler?.length))
          .map((r) => ({ label: r === "batter" ? "batting" : "bowling", query: asRole(built, r) })),
      });
    }
    for (const m of players) {
      // Said once already when the question wanted both tables.
      if (!sideOf(m).guessed || (lx.families.batting && lx.families.bowling)) continue;
      notes.push({ text: `Not sure ${m.canonical} is the bowler here. Taken as one.`, tries: [{ label: "as a batter", query: asRole(built, "batter") }] });
      break;
    }
  }

  // Only an answer that would change the object is worth a chip: a group the rules above drop is not.
  const maybe = (Object.keys({ ...ATTRIBUTES, ...SHAPE }))
    .map((key) => ({ key, ...answers[key]! }))
    .filter((a) => a.label && a.label !== NONE && a.confidence >= OFFER && a.confidence < THRESHOLD)
    .filter((a) => !same(build([a.key]), built))
    .sort((a, b) => b.confidence - a.confidence);

  const query: Query = declined ? { filters: {}, groupBy: null, metric: null } : built;
  return { query, answers, mentions: lx.mentions, error, unknown, notes, declined, maybe: declined ? [] : maybe, accept: build };
}
