/**
 * The query object -> one SQL string. Decision 5, and the only place SQL is assembled.
 *
 *   SELECT {group}, {metrics} FROM {grain} WHERE {filters}
 *   GROUP BY {group} HAVING {qualifier} ORDER BY {sort} LIMIT {n}
 *
 * Cricket correctness is not in here — it is in `METRICS[...].sql`. This file decides only which
 * slot each piece of the query object fills and what the grain calls each column, and it refuses
 * out loud when the grain has no such column rather than inventing one.
 *
 * Values arrive from the URL (decision 7), so nothing is trusted: strings are escaped and numbers
 * must be integers.
 *
 * Its check is `pnpm sql`, which compiles all 61 corpus questions and runs them.
 */
import {
  GROUP_BY, METRICS, exprOf, grainOf, naturalDir,
  type Filters, type MetricFamily, type MetricId, type Query,
} from "./query";

const words = (s: string) => s.replace(/_/g, " ");
const str = (v: string) => `'${v.replaceAll("'", "''")}'`;
const int = (v: number) => {
  if (!Number.isInteger(v)) throw new Error(`expected a whole number, got ${v}`);
  return String(v);
};

/**
 * `innings_player` carries some of the same facts under other names, and the rest not at all —
 * it has no ball, so it has no over, no phase, and no opposing player. One row is one person, so
 * its attributes are that person's own: a bowler's arm on a bowling question, and on a batting one
 * nothing, because "hundreds against left-arm pace" is about the bowlers faced, which this grain
 * never saw. A name missing from here is a question the grain cannot answer, and `col` says so.
 */
const PLAIN_AT_INNINGS = ["match_id", "innings", "season", "position", "venue", "stage"];
const OWN_AT_INNINGS: Record<string, string> = {
  batter: "person_id", batter_name: "name", batter_hand: "batting_hand",
  batter_nat: "nationality", batter_overseas: "overseas",
  bowler: "person_id", bowler_name: "name", bowler_arm: "bowling_arm", bowler_kind: "bowling_kind",
  bowler_spin: "bowling_spin", bowler_overseas: "overseas",
};

/**
 * Which side the question is about. It picks the display bundle — decision 8: "a person in
 * `batter` means batting columns" — and it resolves `team` and `result`, which both mean "the
 * side the subject was playing for".
 *
 * A named person outranks an attribute, which is why "Kohli vs left-arm pace" is a batting
 * question even though two of its three filters describe the bowler. Only when nobody is named
 * does the count of attributes decide, which is what makes "how do off-spinners do against
 * lefties" a bowling question.
 */
export const roleOf = (q: Query): MetricFamily => {
  const f = q.filters;
  if (q.metric) return METRICS[q.metric].family;
  if (f.batter) return "batting";
  if (f.bowler) return "bowling";
  if (f.fielder) return "fielding";
  const byGroup = ({
    batter: "batting", bowler: "bowling", player_innings: "batting", fielder: "fielding",
    team: "team", team_innings: "team", player_of_match: "award", toss_decision: "toss",
  } as const)[q.groupBy as string];
  if (byGroup) return byGroup;
  // `batter_hand` and `bowler_kind` are deliberately not listed: grouping on an attribute says
  // nothing about whose attribute it is. "Spin against left- vs right-handers" splits the
  // opponent, "do left-handers score faster" splits the subject, and only the filters tell them
  // apart — which is what the count below does.
  const keys = Object.keys(f);
  const n = (p: string) => keys.filter((k) => k.startsWith(p)).length;
  // Sides and nothing about players — "CSK vs MI", "RCB in 2016" — is a team's record.
  if ((f.team || f.opponent) && !n("bowler") && !n("batter")) return "team";
  return n("bowler") > n("batter") ? "bowling" : "batting";
};

/**
 * The columns that get displayed: every metric at this grain that belongs to the subject's role,
 * plus whatever the question sorts by. A static bundle, never absent, never a judgement call —
 * decision 8. Declaration order in `METRICS` is the column order.
 */
export const bundleOf = (q: Query): MetricId[] => {
  const grain = grainOf(q), role = roleOf(q);
  const ids = (Object.keys(METRICS) as MetricId[])
    .filter((m) => METRICS[m].grain === grain && METRICS[m].family === role && !("asked" in METRICS[m]));
  return q.metric && !ids.includes(q.metric) ? [q.metric, ...ids] : ids;
};

/** Every group key that is a list of people or innings to rank, and the filter naming its ids. */
export const listOf = (q: Query) => {
  const g = q.groupBy ? GROUP_BY[q.groupBy] : null;
  if (!g || !("list" in g)) return null;
  const own = "own" in g ? (q.filters as Filters)[g.own]?.length : 0;
  return own ? null : g;
};

/** A qualifier has to stand on the same table as the metric, so its default follows the grain. */
export const qualifierFor = (q: Query): MetricId =>
  grainOf(q) === "innings_player" ? "innings" : roleOf(q) === "bowling" ? "balls_bowled" : "balls_faced";

const OTHER = { batter: "bowler", bowler: "batter" } as const;
/**
 * Rows that are the opponents of one named player: "best bowler against Kohli" is Kohli's balls,
 * one row per bowler who bowled them. The side the group is on names nobody; the other side does.
 */
export const opponentsOf = (q: Query): boolean => {
  if (q.groupBy !== "batter" && q.groupBy !== "bowler") return false;
  const f: Filters = q.filters;
  return !f[q.groupBy]?.length && Boolean(f[OTHER[q.groupBy]]?.length);
};

/**
 * What a ranked list of players cannot do without, filled in once when a chip or the text box
 * reshapes the question — never while compiling, so every one of these is a chip the user can
 * see, change and remove.
 *
 *   - A list of a named player's opponents with no statistic is ranked by that player's strike
 *     rate — the T20 measure of who had the better of whom. Bowler rows run lowest first, since
 *     the best bowler against Kohli is the one Kohli scored slowest off.
 *   - A rate needs a floor, or one dot ball makes a bowler Kohli's toughest opponent at 0.00:
 *     10 balls for a matchup, 60 (ten overs) for an open leaderboard.
 *   - A ranked leaderboard is capped at ten rows; each season's, at its leader.
 */
export const settle = (q: Query): Query => {
  const out = { ...q };
  const leaderboard = listOf(out);
  const players = out.groupBy === "batter" || out.groupBy === "bowler" || out.groupBy === "player_innings" || out.groupBy === "player_season";
  if (opponentsOf(out) && !out.metric) {
    out.metric = "strike_rate";
    out.dir = out.groupBy === "bowler" ? "asc" : null;
  }
  // One innings' highest score is its runs, and runs brings the balls and strike rate beside it.
  if (out.groupBy === "player_innings" && out.metric === "highest_score") out.metric = "runs";
  // Batting or fielding first after the toss has one thing worth knowing: how often it won.
  if (out.groupBy === "toss_decision" && !out.metric) out.metric = "toss_win_pct";
  // One innings is a smaller sample than a career, so its floor is a matchup's.
  if (leaderboard && players && out.metric && "rate" in METRICS[out.metric] && METRICS[out.metric].grain === "deliveries" && !out.having)
    out.having = { metric: qualifierFor(out), min: opponentsOf(out) || out.groupBy === "player_innings" ? 10 : 60 };
  // Only a ranked list is capped: ten rows of a list with no statistic would be an arbitrary ten that
  // looks like a top ten. Unranked it stays whole, and the text box declines it (classify.ts).
  if (leaderboard && out.metric && out.limit == null) out.limit = out.bySeason ? 1 : 10;
  return out;
};

export function compile(q: Query): string {
  const grain = grainOf(q);
  const role = roleOf(q);
  // The subject's side, and the side across from it. A bowler and a fielder are in the field.
  const fielding = role === "bowling" || role === "fielding";
  const team = fielding ? "bowling_team" : "batting_team";
  const other = fielding ? "batting_team" : "bowling_team";
  const own = role === "bowling" ? "bowler" : "batter";
  /**
   * A deliveries column name, translated to whatever this grain calls it. Three names are about the
   * subject rather than a column: `team` is their side, `opponent` the other, `player` themselves.
   */
  const col = (name: string): string => {
    if (grain === "deliveries")
      return name === "team" ? team : name === "opponent" ? other
           : name === "player" ? own : name === "player_name" ? `${own}_name` : name;
    if (name === "team" || name === "opponent" || PLAIN_AT_INNINGS.includes(name)) return name;
    if (name === "player") return "person_id";
    if (name === "player_name") return "name";
    if (OWN_AT_INNINGS[name] && name.startsWith(own)) return OWN_AT_INNINGS[name]!;
    throw new Error(`"${words(name)}" has no meaning at the ${grain === "innings_player" ? "one-row-per-innings" : grain} grain` +
                    (OWN_AT_INNINGS[name] ? ", which knows only the player's own side" : ""));
  };
  const need = q.metric ? (METRICS[q.metric] as { needs?: string }).needs : undefined;
  if (need && q.groupBy !== need) throw new Error(`${words(q.metric!)} are counted one row per ${words(need)}`);

  // ── WHERE ──────────────────────────────────────────────────────────────────────────────────
  // A list filter that is empty is not a filter: a chip starts that way, and so can a URL.
  const f = q.filters;
  const w: string[] = [];
  // CONTEXT.md: a super over is excluded from every statistic. innings_player has none in it.
  if (grain === "deliveries") w.push("NOT is_super_over");
  if (f.batter?.length) w.push(`${col("batter")} IN (${f.batter.map(str).join(", ")})`);
  if (f.bowler?.length) w.push(`${col("bowler")} IN (${f.bowler.map(str).join(", ")})`);
  if (f.batter_hand) w.push(`${col("batter_hand")} = ${str(f.batter_hand)}`);
  if (f.batter_nat) w.push(`${col("batter_nat")} = ${str(f.batter_nat)}`);
  if (f.batter_overseas != null) w.push(`${f.batter_overseas ? "" : "NOT "}${col("batter_overseas")}`);
  if (f.position?.length) w.push(`${col("position")} IN (${f.position.map(int).join(", ")})`);
  if (f.bowler_arm) w.push(`${col("bowler_arm")} = ${str(f.bowler_arm)}`);
  if (f.bowler_kind) w.push(`${col("bowler_kind")} = ${str(f.bowler_kind)}`);
  if (f.bowler_spin) w.push(`${col("bowler_spin")} = ${str(f.bowler_spin)}`);
  if (f.bowler_overseas != null) w.push(`${f.bowler_overseas ? "" : "NOT "}${col("bowler_overseas")}`);
  if (f.season?.length) w.push(`${col("season")} IN (${f.season.map(int).join(", ")})`);
  if (f.phase) w.push(`${col("phase")} = ${str(f.phase)}`);
  // The only place the off-by-one lives: a human counts the first over as 1, the data as 0.
  if (f.over) w.push(`${col("over")} BETWEEN ${int(f.over[0] - 1)} AND ${int(f.over[1] - 1)}`);
  if (f.team?.length) w.push(`${col("team")} IN (${f.team.map(str).join(", ")})`);
  if (f.opponent?.length) w.push(`${col("opponent")} IN (${f.opponent.map(str).join(", ")})`);
  if (f.venue?.length) w.push(`${col("venue")} IN (${f.venue.map(str).join(", ")})`);
  // Cricsheet names no stage for a league game, and six names for a knockout across 19 seasons.
  if (f.stage) w.push(f.stage === "league" ? `${col("stage")} IS NULL`
                    : f.stage === "final" ? `${col("stage")} = 'Final'` : `${col("stage")} IS NOT NULL`);
  if (f.fielder?.length) w.push(`${col("fielder")} IN (${f.fielder.map(str).join(", ")})`);
  if (f.innings) w.push(`${col("innings")} = ${int(f.innings)}`);
  // An abandoned match has no winner, and NULL <> x is NULL, so a loss drops it without a clause.
  if (f.result) w.push(`${col("winner")} ${f.result === "win" ? "=" : "<>"} ${col("team")}`);

  // ── SELECT and GROUP BY ────────────────────────────────────────────────────────────────────
  const g = q.groupBy ? GROUP_BY[q.groupBy] : null;
  // A player-season is already keyed by season, so the chip adds nothing and must not repeat the key.
  const season = q.bySeason && q.groupBy !== "player_season" ? col("season") : null;
  const keys = [...(g ? g.column.split(", ").map(col) : []), ...(season ? [season] : [])];
  // A row keyed by an unknown attribute is not one of the answers the question asked for, and
  // filtering on that same column already drops those rows — 114 balls of 295,557 have no
  // batting hand on them. Grouping and filtering agree because of this line.
  w.push(...keys.map((k) => `${k} IS NOT NULL`));
  const select = [...keys];
  if (g?.label) select.push(`any_value(${col(g.label)}) AS name`);
  // An innings — a team's or a player's — is known by who it was against and when, never by its
  // match id.
  if (q.groupBy === "team_innings" || q.groupBy === "player_innings") {
    if (!season) select.push(`any_value(${col("season")}) AS season`);
    select.push(`any_value(${col("opponent")}) AS opponent`);
  }
  // One row is a team, so the metrics that count extras have to say so. See `asTeam` in query.ts.
  const teamRow = q.groupBy === "team" || q.groupBy === "team_innings";
  const metrics = bundleOf(q);
  select.push(...metrics.map((m) => `${exprOf(m, teamRow)} AS ${m}`));

  // ── ORDER BY ───────────────────────────────────────────────────────────────────────────────
  // By ordinal, not by alias: a metric can share its name with a column at this grain. Rows level
  // on the metric break by name, else by key, so a LIMIT keeps the same tenth row every run.
  // Season by season reads in season order, and each season's rows rank within it.
  // A season record's tie falls to the key too: Gayle's 2012 and 2013 are one name.
  const tie = g?.label ? [keys.length + 1, ...keys.map((_, i) => i + 1)].join(", ") : keys.map((_, i) => i + 1).join(", ");
  const dir = q.metric ? `${q.dir ?? naturalDir(q.metric)} NULLS LAST` : "";
  // Level on wickets, fewer runs conceded ranks higher: a bowler's figures read 6/12 above 6/14.
  const then = q.metric && (METRICS[q.metric] as { then?: MetricId }).then;
  const thenBy = then ? `${exprOf(then, teamRow)} ASC` : "";
  const sort = [
    season ? String(keys.indexOf(season) + 1) : "",
    q.metric ? `${select.length - metrics.length + metrics.indexOf(q.metric) + 1} ${dir}` : "",
    thenBy,
    tie,
  ].filter(Boolean).join(", ") || null;
  // A top-N season by season is the top N of each season: a window over the seasons, since LIMIT
  // can only cut the whole answer. Ordinals mean nothing in a window, so it names the expressions.
  const eachSeason = season && q.limit != null && g
    ? `QUALIFY row_number() OVER (PARTITION BY ${season} ORDER BY ` +
      `${q.metric ? `${exprOf(q.metric, teamRow)} ${dir}, ` : ""}${thenBy ? `${thenBy}, ` : ""}` +
      `${keys.filter((k) => k !== season).join(", ")}) <= ${int(q.limit)}`
    : "";

  if (q.having && METRICS[q.having.metric].grain !== grain)
    throw new Error(`qualifier "${q.having.metric}" stands on ${METRICS[q.having.metric].grain}, not ${grain}`);

  return [
    `SELECT ${select.join(", ")}`,
    `FROM ${grain}`,
    w.length ? `WHERE ${w.join(" AND ")}` : "",
    keys.length ? `GROUP BY ${keys.join(", ")}` : "",
    q.having ? `HAVING ${exprOf(q.having.metric, teamRow)} >= ${int(q.having.min)}` : "",
    eachSeason,
    sort ? `ORDER BY ${sort}` : "",
    q.limit != null && !eachSeason ? `LIMIT ${int(q.limit)}` : "",
  ].filter(Boolean).join("\n");
}
