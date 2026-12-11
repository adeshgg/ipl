/**
 * `pnpm sql` — the compiler's one runnable check.
 *
 * A SQL template is exactly the kind of code that type-checks perfectly and returns a number that
 * is quietly wrong, so this has to execute rather than inspect. Every supported corpus question
 * must compile, run against the real Parquet, and come back with rows; three totals must match
 * numbers the ETL already reconciles; the two traps named in CLAUDE.md — the over off-by-one and
 * which side `result` compiles against — are asserted on the SQL text, because no answer looks
 * wrong when they break; and a question the grain cannot express must throw rather than answer.
 */
import { DuckDBInstance } from "@duckdb/node-api";
import { CASES } from "./cases";
import { compile } from "./sql";
import type { Query } from "./query";

const conn = await (await DuckDBInstance.create(":memory:")).connect();
for (const t of ["deliveries", "innings_player", "matches"])
  await conn.run(`CREATE VIEW ${t} AS SELECT * FROM read_parquet('public/data/${t}.parquet')`);

const run = async (sql: string) =>
  (await (await conn.run(sql)).getRowObjects()).map((r) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v])));

const problems: string[] = [];
const fail = (id: string, msg: string) => problems.push(`${id}: ${msg}`);

// ── every supported question compiles and runs ───────────────────────────────────────────────
console.log(`\ncompiling and running ${CASES.filter((c) => c.expect).length} questions\n`);
for (const cs of CASES) {
  if (!cs.expect) continue;
  try {
    const rows = await run(compile(cs.expect));
    if (!rows.length) fail(cs.id, "ran but returned no rows");
    const [first = {}] = rows;
    const shown = Object.entries(first).slice(0, 4).map(([k, v]) => `${k}=${v}`).join(" ");
    console.log(`  ${cs.id.padEnd(30)} ${String(rows.length).padStart(3)} rows  ${shown}`);
  } catch (e) {
    fail(cs.id, `${(e as Error).message}\n      ${compile(cs.expect).replace(/\n/g, "\n      ")}`);
  }
}

// ── totals the ETL already reconciles, reached through the compiler this time ────────────────
const KOHLI = "ba607b88", CHAHAL = "57ee1fde", ROHIT = "740742ef", VS = "470f446b";
const spots: Array<[string, Query, string, number]> = [
  ["Kohli career runs", { filters: { batter: [KOHLI] }, groupBy: null, metric: "runs" }, "runs", 9336],
  // 9336 / 231. Without the ETL's non-striker rows it reads 40.77, and those rows must not be
  // faced: the balls-faced count is the one from before they existed.
  ["Kohli career average", { filters: { batter: [KOHLI] }, groupBy: null, metric: "average" }, "average", 40.42],
  ["Kohli career balls faced", { filters: { batter: [KOHLI] }, groupBy: null, metric: null }, "balls_faced", 6926],
  ["Chahal career wickets", { filters: { bowler: [CHAHAL] }, groupBy: null, metric: "wickets" }, "wickets", 233],
  ["SRH's best 2024 total",
   { filters: { team: ["Sunrisers Hyderabad"], season: [2024] }, groupBy: "team_innings", metric: "runs", limit: 1 },
   "runs", 287],
  // 449 balls, 96 sixes. The report's own arithmetic: 20 balls and 10 sixes is 2 balls per six.
  ["Sooryavanshi balls per six", { filters: { batter: [VS] }, groupBy: null, metric: "balls_per_six" }, "balls_per_six", 4.68],
  // Season by season beside a group: Kohli's 2016 is the same 973 whether or not Rohit is beside him.
  ["Kohli 2016, beside Rohit",
   { filters: { batter: [KOHLI, ROHIT], season: [2016] }, groupBy: "batter", metric: "runs", bySeason: true },
   "runs", 973],
  ["a hundred is not a fifty", { filters: { batter: [KOHLI] }, groupBy: null, metric: "fifties" }, "fifties", 68],
];
console.log();
for (const [label, q, column, expected] of spots) {
  const got = (await run(compile(q)))[0]?.[column];
  const ok = got === expected;
  if (!ok) fail(label, `got ${got}, expected ${expected}\n      ${compile(q).replace(/\n/g, "\n      ")}`);
  console.log(`${ok ? "ok  " : "FAIL"}  ${label.padEnd(24)} ${String(got).padStart(7)}  expected ${expected}`);
}

// ── the two silent traps, asserted on the text ───────────────────────────────────────────────
const contains = (label: string, q: Query, needle: string) => {
  const sql = compile(q);
  if (!sql.includes(needle)) fail(label, `expected the SQL to contain "${needle}"\n      ${sql.replace(/\n/g, "\n      ")}`);
  console.log(`${sql.includes(needle) ? "ok  " : "FAIL"}  ${label.padEnd(24)}  ${needle}`);
};
console.log();
contains("the 19th over is over 18", CASES.find((c) => c.id === "over-19")!.expect!, "over BETWEEN 18 AND 18");
contains("defending is batting", CASES.find((c) => c.id === "lowest-defended")!.expect!, "winner = batting_team");
contains("a bowler's team bowls",
  { filters: { bowler: [CHAHAL], team: ["Royal Challengers Bengaluru"] }, groupBy: null, metric: null },
  "bowling_team IN ('Royal Challengers Bengaluru')");

// Each season's top N is a window, and a LIMIT would cut the whole answer instead.
const orange = compile(CASES.find((c) => c.id === "most-runs-each-season")!.expect!);
const windowed = orange.includes("PARTITION BY season") && !orange.includes("LIMIT");
if (!windowed) fail("each season", `expected a window per season and no LIMIT\n      ${orange}`);
console.log(`${windowed ? "ok  " : "FAIL"}  each season's top N       PARTITION BY season, no LIMIT`);
const orangeRows = await run(orange);
const y2016 = orangeRows.find((r) => r.season === 2016);
const perSeason = new Set(orangeRows.map((r) => r.season)).size === orangeRows.length && orangeRows.length === 19 &&
  y2016?.name === "V Kohli" && y2016?.runs === 973;
if (!perSeason) fail("each season", `expected 19 rows, one per season, 2016 Kohli 973; got ${orangeRows.length}, ${JSON.stringify(y2016)}`);
console.log(`${perSeason ? "ok  " : "FAIL"}  one leader per season      ${orangeRows.length} rows, 2016 ${y2016?.name} ${y2016?.runs}`);

// A season record is the best player-seasons of all, ranked together: Sooryavanshi's 72 sixes in 2026
// first, Gayle's 59 in 2012 behind him — which a per-season top-N (each season's leader) never shows.
const board = await run(compile(CASES.find((c) => c.id === "season-record-sixes")!.expect!));
const tops = board[0]?.name === "V Suryavanshi" && board[0]?.season === 2026 && board[0]?.sixes === 72;
const gayle12 = board.find((r) => r.name === "CH Gayle" && r.season === 2012);
const ranked = board.every((r, i) => i === 0 || Number(board[i - 1]!.sixes) >= Number(r.sixes));
if (!tops || gayle12?.sixes !== 59 || !ranked) fail("season record", `expected 72 (2026), then Gayle's 59 (2012), highest first; got ${JSON.stringify(board.slice(0, 3))}`);
console.log(`${tops && gayle12?.sixes === 59 && ranked ? "ok  " : "FAIL"}  a season record            ${board[0]?.name} ${board[0]?.sixes} in ${board[0]?.season}, Gayle ${gayle12?.sixes} in 2012`);

// A split adds up to the whole: Kohli's three phases are his career, and the two innings are every match.
const sumOf = async (q: Query, column: string) => (await run(compile(q))).reduce((n, r) => n + Number(r[column]), 0);
const byPhase = await sumOf({ filters: { batter: [KOHLI] }, groupBy: "phase", metric: "runs" }, "runs");
const byInnings = await sumOf({ filters: { batter: [KOHLI] }, groupBy: "innings", metric: "runs" }, "runs");
if (byPhase !== 9336 || byInnings !== 9336) fail("splits", `Kohli by phase ${byPhase}, by innings ${byInnings}, career 9336`);
console.log(`${byPhase === 9336 && byInnings === 9336 ? "ok  " : "FAIL"}  splits add up              by phase ${byPhase}, by innings ${byInnings}`);

// Kohli's toughest bowler has bowled him at least ten balls: one dot ball is not a matchup.
const tough = await run(compile(CASES.find((c) => c.id === "best-bowler-vs-kohli")!.expect!));
const floored = tough.every((r) => Number(r.balls_faced) >= 10) && tough.length === 10;
if (!floored) fail("floor", `expected 10 bowlers with at least 10 balls; got ${JSON.stringify(tough[0])}`);
console.log(`${floored ? "ok  " : "FAIL"}  the floor holds            ${tough[0]?.name} first, ${tough[0]?.balls_faced} balls at ${tough[0]?.strike_rate}`);

// ── what the match table says, reached through ball rows ─────────────────────────────────────
// Titles, a head-to-head and the toss stand on ball rows, where the ETL copied them. The match
// table is the independent source: the same numbers, asked a different way.
const via = async (label: string, q: Query, column: string, truth: string) => {
  const got = (await run(compile(q)))[0]?.[column];
  const want = (await run(truth))[0]?.n;
  const ok = got != null && got === want;
  if (!ok) fail(label, `ball rows say ${got}, the match table says ${want}\n      ${compile(q).replace(/\n/g, "\n      ")}`);
  console.log(`${ok ? "ok  " : "FAIL"}  ${label.padEnd(26)} ${String(got).padStart(6)}  match table ${want}`);
};
const CSK = "Chennai Super Kings", MI = "Mumbai Indians";
await via("CSK's titles", { filters: { team: [CSK] }, groupBy: null, metric: "titles" }, "titles",
  `SELECT count(*) n FROM matches WHERE stage = 'Final' AND winner = '${CSK}'`);
await via("CSK v MI, matches", { filters: { team: [CSK], opponent: [MI] }, groupBy: null, metric: "matches" }, "matches",
  `SELECT count(*) n FROM matches WHERE '${CSK}' IN (team1, team2) AND '${MI}' IN (team1, team2)
     AND match_id IN (SELECT match_id FROM deliveries)`);
await via("CSK v MI, CSK wins", { filters: { team: [CSK], opponent: [MI] }, groupBy: null, metric: "wins" }, "wins",
  `SELECT count(*) n FROM matches WHERE '${CSK}' IN (team1, team2) AND '${MI}' IN (team1, team2)
     AND coalesce(winner, eliminator) = '${CSK}'`);
await via("CSK v MI, MI wins", { filters: { team: [CSK], opponent: [MI] }, groupBy: null, metric: "losses" }, "losses",
  `SELECT count(*) n FROM matches WHERE '${CSK}' IN (team1, team2) AND '${MI}' IN (team1, team2)
     AND coalesce(winner, eliminator) = '${MI}'`);
// Tosses are counted in the matches a side batted in (the ponytail on `matches`): CSK won the toss
// at Lucknow in 2023 and never batted before the rain. The truth here says so rather than hiding it.
await via("tosses CSK won", { filters: { team: [CSK] }, groupBy: null, metric: "tosses_won" }, "tosses_won",
  `SELECT count(*) - 1 n FROM matches WHERE toss_winner = '${CSK}'`);
const unbatted = (await run(`SELECT count(*) n FROM (SELECT match_id FROM deliveries WHERE NOT is_super_over
                              GROUP BY 1 HAVING count(DISTINCT batting_team) < 2)`))[0]!.n;
if (unbatted !== 6) fail("unbatted", `${unbatted} matches where a side never batted; the ponytail on \`matches\` says 6`);
console.log(`${unbatted === 6 ? "ok  " : "FAIL"}  sides that never batted    ${unbatted}, as the ponytail says`);
await via("most player of the match", { filters: {}, groupBy: "player_of_match", metric: "awards", limit: 1 }, "awards",
  `SELECT count(*) n FROM matches GROUP BY player_of_match ORDER BY n DESC LIMIT 1`);

// Single innings, from the ball rows, against what the innings file already knows.
const top1 = async (q: Query) => (await run(compile(q)))[0]!;
const gayle = await top1({ filters: {}, groupBy: "player_innings", metric: "runs", limit: 1 });
const joseph = await top1({ filters: {}, groupBy: "player_innings", metric: "wickets", limit: 1 });
const best = (await run(`SELECT max(runs) n FROM innings_player`))[0]!.n;
const figures = gayle.runs === best && gayle.name === "CH Gayle" &&
  joseph.name === "AS Joseph" && joseph.wickets === 6 && joseph.runs_conceded === 12;
if (!figures) fail("single innings", `${JSON.stringify(gayle)} / ${JSON.stringify(joseph)}`);
console.log(`${figures ? "ok  " : "FAIL"}  one innings each           ${gayle.name} ${gayle.runs} · ${joseph.name} ${joseph.wickets}/${joseph.runs_conceded}`);

// A catch has one catcher, so catches by fielder add up to every catch outside a super over.
const caught = (await run(`SELECT count(*) n FROM deliveries WHERE is_ball AND NOT is_super_over
                            AND dismissal_kind IN ('caught', 'caught and bowled')`))[0]!.n;
const byFielder = (await run(compile({ filters: {}, groupBy: "fielder", metric: "catches" })))
  .reduce((n, r) => n + Number(r.catches), 0);
if (byFielder !== caught) fail("catches", `by fielder ${byFielder}, all catches ${caught}`);
console.log(`${byFielder === caught ? "ok  " : "FAIL"}  every catch is someone's    ${byFielder} of ${caught}`);

// The innings grain knows only the player's own side: an opponent's attribute declines.
try {
  compile({ filters: { bowler_kind: "pace" }, groupBy: "batter", metric: "hundreds" });
  fail("decline", "hundreds against pace compiled — the innings grain never saw the bowlers");
  console.log("FAIL  declines an opponent at the innings grain");
} catch {
  console.log("ok    declines visibly    an opponent's attribute at the innings grain");
}
// A bowler's own team at the innings grain is `team`, not `opponent`.
contains("a bowler's side, per innings", { filters: { team: [MI] }, groupBy: "bowler", metric: "five_fors" }, `team IN ('${MI}')`);

// A team innings is known by its opponent and season, never by its match id.
const innings = (await run(compile(CASES.find((c) => c.id === "highest-team-total")!.expect!)))[0]!;
const known = innings.opponent != null && innings.season != null;
if (!known) fail("team innings", `expected an opponent and a season; got ${JSON.stringify(innings)}`);
console.log(`${known ? "ok  " : "FAIL"}  a team innings is named    ${innings.name} v ${innings.opponent}, ${innings.season}`);

const empty = compile({ filters: { batter: [], season: [] }, groupBy: "batter", metric: "runs" });
if (empty.includes("IN ()")) fail("empty list", `compiled to a syntax error\n      ${empty}`);
console.log(`${empty.includes("IN ()") ? "FAIL" : "ok  "}  an empty chip is not a filter`);

// ── and a question the grain cannot answer declines out loud ─────────────────────────────────
try {
  compile({ filters: { phase: "death" }, groupBy: "batter", metric: "hundreds" });
  fail("decline", "a phase filter at the innings_player grain compiled instead of throwing");
  console.log("FAIL  declines visibly");
} catch {
  console.log("ok    declines visibly    phase at the innings_player grain");
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`\nok — every question the vocabulary can express compiles, runs, and reconciles.\n`);
