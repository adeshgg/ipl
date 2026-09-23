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
  type MetricFamily, type MetricId, type Query,
} from "./query";

const str = (v: string) => `'${v.replaceAll("'", "''")}'`;
const int = (v: number) => {
  if (!Number.isInteger(v)) throw new Error(`expected a whole number, got ${v}`);
  return String(v);
};

/**
 * `innings_player` carries some of the same facts under other names, and the rest not at all —
 * it has no ball, so it has no over, no phase, and no opposing bowler. A name missing from here
 * is a question that grain cannot answer, and `col` says so.
 */
const AT_INNINGS: Record<string, string> = {
  match_id: "match_id", innings: "innings", season: "season", position: "position",
  batter: "person_id", batter_name: "name", batter_hand: "batting_hand",
  batter_nat: "nationality", batter_overseas: "overseas",
  batting_team: "team", bowling_team: "opponent",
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
  if (q.groupBy === "batter") return "batting";
  if (q.groupBy === "bowler") return "bowling";
  if (q.groupBy === "team" || q.groupBy === "team_innings") return "team";
  // `batter_hand` and `bowler_kind` are deliberately not listed: grouping on an attribute says
  // nothing about whose attribute it is. "Spin against left- vs right-handers" splits the
  // opponent, "do left-handers score faster" splits the subject, and only the filters tell them
  // apart — which is what the count below does.
  const keys = Object.keys(f);
  const n = (p: string) => keys.filter((k) => k.startsWith(p)).length;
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
    .filter((m) => METRICS[m].grain === grain && METRICS[m].family === role);
  return q.metric && !ids.includes(q.metric) ? [q.metric, ...ids] : ids;
};

export function compile(q: Query): string {
  const grain = grainOf(q);
  const team = roleOf(q) === "bowling" ? "bowling_team" : "batting_team";
  /** A deliveries column name, translated to whatever this grain calls it. */
  const col = (name: string): string => {
    const d = name === "team" ? team : name;
    if (grain === "deliveries") return d;
    const at = AT_INNINGS[d];
    if (!at) throw new Error(`"${d}" has no meaning at the ${grain} grain`);
    return at;
  };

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
  if (f.innings) w.push(`${col("innings")} = ${int(f.innings)}`);
  // An abandoned match has no winner, and NULL <> x is NULL, so a loss drops it without a clause.
  if (f.result) w.push(`${col("winner")} ${f.result === "win" ? "=" : "<>"} ${col("team")}`);

  // ── SELECT and GROUP BY ────────────────────────────────────────────────────────────────────
  const g = q.groupBy ? GROUP_BY[q.groupBy] : null;
  const keys = g ? g.column.split(", ").map(col) : [];
  // A row keyed by an unknown attribute is not one of the answers the question asked for, and
  // filtering on that same column already drops those rows — 114 balls of 295,557 have no
  // batting hand on them. Grouping and filtering agree because of this line.
  w.push(...keys.map((k) => `${k} IS NOT NULL`));
  const select = [...keys];
  if (g?.label) select.push(`any_value(${col(g.label)}) AS name`);
  // One row is a team, so the metrics that count extras have to say so. See `asTeam` in query.ts.
  const teamRow = q.groupBy === "team" || q.groupBy === "team_innings";
  const metrics = bundleOf(q);
  select.push(...metrics.map((m) => `${exprOf(m, teamRow)} AS ${m}`));

  // ── ORDER BY ───────────────────────────────────────────────────────────────────────────────
  // By ordinal, not by alias: a metric can share its name with a column at this grain. Rows level
  // on the metric break by name, else by key, so a LIMIT keeps the same tenth row every run.
  const tie = g?.label ? String(keys.length + 1) : keys.map((_, i) => i + 1).join(", ");
  const sort = q.metric
    ? `${select.length - metrics.length + metrics.indexOf(q.metric) + 1} ` +
      `${q.dir ?? naturalDir(q.metric)} NULLS LAST${tie ? `, ${tie}` : ""}`
    : tie || null;

  if (q.having && METRICS[q.having.metric].grain !== grain)
    throw new Error(`qualifier "${q.having.metric}" stands on ${METRICS[q.having.metric].grain}, not ${grain}`);

  return [
    `SELECT ${select.join(", ")}`,
    `FROM ${grain}`,
    w.length ? `WHERE ${w.join(" AND ")}` : "",
    keys.length ? `GROUP BY ${keys.join(", ")}` : "",
    q.having ? `HAVING ${exprOf(q.having.metric, teamRow)} >= ${int(q.having.min)}` : "",
    sort ? `ORDER BY ${sort}` : "",
    q.limit != null ? `LIMIT ${int(q.limit)}` : "",
  ].filter(Boolean).join("\n");
}
