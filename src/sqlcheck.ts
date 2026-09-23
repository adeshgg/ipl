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
const KOHLI = "ba607b88", CHAHAL = "57ee1fde";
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
