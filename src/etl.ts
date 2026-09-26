/**
 * Cricsheet JSON + the enrichment CSV -> three Parquet files. Runs once, offline, no model.
 *
 * TypeScript walks the nested JSON (the one thing SQL is bad at) and emits flat NDJSON.
 * DuckDB does the rest: it reads the CSV correctly (quoted fields with commas), joins the
 * person attributes onto every ball, derives the innings_player grain with a GROUP BY, and
 * writes the Parquet. That split is why there is no CSV parser and no second walk in here.
 *
 * Its test is the reconciliation asserts at the bottom. `pnpm etl` is the whole test suite.
 */
import { appendFileSync, readdirSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

const RAW = "data/raw/ipl_json";
const ENRICHMENT = "data/enrichment/person_enrichment.csv";
const OUT = "public/data";

/**
 * Franchises that were renamed. 19 raw names -> the 15 the reconciliation expects.
 *
 * Renames only. Deccan Chargers and Sunrisers Hyderabad are deliberately NOT merged: the Deccan
 * franchise was terminated and the Hyderabad slot re-auctioned, so they are two teams, which is
 * also how broadcasters count them. Same for Gujarat Lions vs Titans, and Pune Warriors vs
 * Rising Pune Supergiant. See CONTEXT.md.
 */
const TEAMS: Record<string, string> = {
  "Delhi Daredevils": "Delhi Capitals",
  "Kings XI Punjab": "Punjab Kings",
  "Royal Challengers Bangalore": "Royal Challengers Bengaluru",
  "Rising Pune Supergiants": "Rising Pune Supergiant",
};

/** Grounds that were renamed. Everything else collapses on the pre-comma prefix alone. */
const VENUES: Record<string, string> = {
  "Feroz Shah Kotla": "Arun Jaitley Stadium",
  "Sardar Patel Stadium": "Narendra Modi Stadium",
  "Punjab Cricket Association Stadium": "Punjab Cricket Association IS Bindra Stadium",
  "Sheikh Zayed Stadium": "Zayed Cricket Stadium",
  "Subrata Roy Sahara Stadium": "Maharashtra Cricket Association Stadium",
};

/** Cricsheet writes the same ground five ways: ", City" suffixes and inconsistent dots. */
const venue = (raw: string): string => {
  const name = raw.split(",")[0]!.replace(/\./g, " ").replace(/\s+/g, " ").trim();
  return VENUES[name] ?? name;
};

const team = (raw: string): string => TEAMS[raw] ?? raw;

/** A bowler is credited only with these. Run outs and retirements are not their wicket. */
const BOWLER_WICKETS = "('bowled','caught','caught and bowled','lbw','stumped','hit wicket')";

interface Ball { [k: string]: string | number | boolean | null }

// ---------------------------------------------------------------------------------------------
// 1 · Walk the JSON
// ---------------------------------------------------------------------------------------------

const tmp = join(tmpdir(), `askcric-etl-${process.pid}`);
mkdirSync(tmp, { recursive: true });
const ballsFile = join(tmp, "deliveries.ndjson");
const matchesFile = join(tmp, "matches.ndjson");

let buffer: string[] = [];
const flush = (file: string) => {
  if (buffer.length) appendFileSync(file, buffer.join("\n") + "\n");
  buffer = [];
};
const emit = (file: string, row: unknown) => {
  buffer.push(JSON.stringify(row));
  if (buffer.length >= 50_000) flush(file);
};

const files = readdirSync(RAW).filter((f) => f.endsWith(".json"));
console.log(`reading ${files.length} match files…`);

const matchRows: unknown[] = [];
for (const file of files) {
  const m = JSON.parse(readFileSync(join(RAW, file), "utf8"));
  const info = m.info;
  const id = file.replace(".json", "");
  const people: Record<string, string> = info.registry.people;
  // Cricsheet's `season` is "2007/08" for IPL 2008 and "2020/21" for IPL 2020. The year the
  // first ball was bowled is right for all 19 seasons; the label is not.
  const date: string = info.dates[0];
  const season = Number(date.slice(0, 4));
  const ground = venue(info.venue);
  const stage: string | null = info.event?.stage ?? null;
  const scheduled: number = info.overs ?? 20;
  // Denormalised onto every ball because three corpus questions need it and none of them are
  // match-grain questions: "lowest total successfully defended" (batted first AND won) and
  // "best team win percentage". Decision 2's rule is to add a column back when a query needs
  // one, and a dictionary-encoded team name repeated 295k times costs almost nothing.
  //
  // A tie has no `winner`: Cricsheet names the side that won the super over `eliminator` instead,
  // and the points table counts that as a win. Without it 16 wins belonged to nobody.
  const decided = info.outcome.winner ?? info.outcome.eliminator;
  const winner: string | null = decided ? team(decided) : null;
  // The same rule, for the toss and the player of the match: "which team has won the most tosses",
  // "does the toss winner win", "most player of the match awards" all stand on ball rows, beside
  // `winner`, instead of opening a fourth thing for the compiler to join.
  const match = {
    toss_winner: team(info.toss.winner), toss_decision: info.toss.decision as string,
    player_of_match: info.player_of_match?.[0] ? people[info.player_of_match[0]] ?? null : null,
    player_of_match_name: (info.player_of_match?.[0] ?? null) as string | null,
  };

  matchRows.push({
    match_id: id, season, date, venue: ground, city: info.city ?? null, stage,
    team1: team(info.teams[0]), team2: team(info.teams[1]),
    toss_winner: team(info.toss.winner), toss_decision: info.toss.decision,
    winner: info.outcome.winner ? team(info.outcome.winner) : null,
    result_type: info.outcome.winner ? (info.outcome.by?.runs != null ? "runs" : "wickets")
                                     : (info.outcome.result ?? null),
    margin: info.outcome.by?.runs ?? info.outcome.by?.wickets ?? null,
    method: info.outcome.method ?? null,
    eliminator: info.outcome.eliminator ? team(info.outcome.eliminator) : null,
    player_of_match: info.player_of_match?.[0] ? people[info.player_of_match[0]] ?? null : null,
    player_of_match_name: info.player_of_match?.[0] ?? null,
  });

  m.innings.forEach((inn: any, i: number) => {
    const isSuper = !!inn.super_over;
    const batting = team(inn.team);
    const bowling = team(info.teams.find((t: string) => t !== inn.team) ?? inn.team);
    // Powerplay overs come from the innings itself, so rain-shortened games stay correct.
    const pp: Array<[number, number]> = (inn.powerplays ?? []).map(
      (p: any) => [Math.floor(p.from), Math.floor(p.to)] as [number, number],
    );
    const order: string[] = []; // batting position = order of first appearance at the crease

    for (const o of inn.overs ?? []) {
      o.deliveries.forEach((d: any, bi: number) => {
        for (const n of [d.batter, d.non_striker]) if (!order.includes(n)) order.push(n);
        const w = d.wickets?.[0] ?? null; // measured: no ball in the dataset has two wickets
        const x = d.extras ?? {};
        const ball = {
          match_id: id, season, date, venue: ground, stage, is_super_over: isSuper, winner, ...match,
          innings: i + 1, batting_team: batting, bowling_team: bowling,
          over: o.over, ball: bi + 1,
          phase: isSuper ? null
               : pp.some(([f, t]) => o.over >= f && o.over <= t) ? "powerplay"
               : o.over >= scheduled - 4 ? "death" : "middle",
          is_ball: true, is_legal: !x.wides && !x.noballs,
          batter: people[d.batter] ?? null, batter_name: d.batter,
          position: order.indexOf(d.batter) + 1,
          bowler: people[d.bowler] ?? null, bowler_name: d.bowler,
          runs_batter: d.runs.batter, wides: x.wides ?? 0, noballs: x.noballs ?? 0,
          byes: x.byes ?? 0, legbyes: x.legbyes ?? 0, penalty: x.penalty ?? 0,
          runs_total: d.runs.total,
          is_wicket: !!w, dismissal_kind: w?.kind ?? null,
          player_out: w ? people[w.player_out] ?? null : null,
          // ponytail: 532 wickets list two fielders — run-outs with an assist — and we keep the
          // first. Catches and stumpings have one, so they are exact; widen to a LIST column the
          // day someone asks for run-outs and wants the assist counted. A caught-and-bowled names
          // no fielder at all, so the bowler is written in: 410 catches would otherwise be nobody's.
          ...(() => {
            const f = w?.kind === "caught and bowled" ? d.bowler : w?.fielders?.[0]?.name ?? null;
            return { fielder: f ? people[f] ?? null : null, fielder_name: f };
          })(),
        };
        emit(ballsFile, ball);
        // A non-striker who is run out is dismissed on a ball they did not face, so the row above
        // belongs to the striker and the dismissal to nobody's average — 569 of them outside super
        // overs. This row is the same ball seen from the dismissed batter's end: their id and
        // position, that ball's bowler, over and phase, and nothing a count of balls, runs or
        // wickets could pick up. `is_ball` keeps it out of balls faced. CONTEXT.md, Ball grain.
        if (w && w.player_out !== d.batter) {
          if (!order.includes(w.player_out)) order.push(w.player_out);
          emit(ballsFile, {
            ...ball, is_ball: false, is_legal: false, is_wicket: false,
            batter: people[w.player_out] ?? null, batter_name: w.player_out,
            position: order.indexOf(w.player_out) + 1,
            runs_batter: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0, penalty: 0, runs_total: 0,
          });
        }
      });
    }
  });
}
flush(ballsFile);
for (const r of matchRows) emit(matchesFile, r);
flush(matchesFile);

// ---------------------------------------------------------------------------------------------
// 2 · Join, aggregate, write Parquet
// ---------------------------------------------------------------------------------------------

mkdirSync(OUT, { recursive: true });
const conn = await (await DuckDBInstance.create(":memory:")).connect();
const run = (sql: string) => conn.run(sql);
const one = async (sql: string) => {
  const [row] = await (await conn.run(sql)).getRowObjects();
  return Object.fromEntries(Object.entries(row!).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]));
};

const json = (f: string) => `read_json('${f}', format='newline_delimited', sample_size=-1, ignore_errors=false)`;

await run(`CREATE TABLE enr AS SELECT person_id, batting_hand, bowling_arm, bowling_kind,
             bowling_spin_type, bowling_style, nationality, nationality <> 'India' AS overseas,
             -- Cricsheet only ever writes "V Kohli". Nobody searches for that, so the chips need
             -- the name a person would type; 774 of the 804 who have played have one.
             enwiki_title AS full_name
           FROM read_csv_auto('${ENRICHMENT}')`);

// Every ball carries both players' attributes already flattened on. No JOIN at query time.
await run(`CREATE TABLE deliveries AS SELECT
    d.match_id, d.season, d.date::DATE AS date, d.venue, d.stage, d.is_super_over, d.winner,
    d.toss_winner, d.toss_decision, d.player_of_match, d.player_of_match_name,
    d.innings, d.batting_team, d.bowling_team, d.over, d.ball, d.phase, d.is_ball, d.is_legal,
    d.batter, d.batter_name, ba.batting_hand AS batter_hand, ba.nationality AS batter_nat,
    ba.overseas AS batter_overseas, d.position,
    d.bowler, d.bowler_name, bo.bowling_arm AS bowler_arm, bo.bowling_kind AS bowler_kind,
    bo.bowling_spin_type AS bowler_spin, bo.bowling_style AS bowler_style,
    bo.nationality AS bowler_nat, bo.overseas AS bowler_overseas,
    d.runs_batter, d.wides, d.noballs, d.byes, d.legbyes, d.penalty, d.runs_total,
    d.is_wicket, d.dismissal_kind, d.player_out, d.fielder, d.fielder_name
  FROM ${json(ballsFile)} d
  LEFT JOIN enr ba ON ba.person_id = d.batter
  LEFT JOIN enr bo ON bo.person_id = d.bowler`);

await run(`CREATE TABLE matches AS SELECT * REPLACE (date::DATE AS date) FROM ${json(matchesFile)}`);

/*
 * One row = one player, one innings. Batters and bowlers in the same innings are disjoint sets
 * (you cannot bat and bowl in the same innings), so this is a full outer join that never matches
 * — it is a union that keeps the shared key columns honest.
 *
 * Centuries, fifties, highest score and five-fors are properties of THIS row. No ball knows it
 * was part of a century, which is the entire reason this grain exists.
 */
await run(`CREATE TABLE innings_player AS
  WITH d AS (SELECT * FROM deliveries WHERE NOT is_super_over),  -- CONTEXT.md: super overs are
  bat AS (                                                       -- excluded from every statistic
    SELECT match_id, innings, batter AS person_id, any_value(batter_name) AS name,
           any_value(batting_team) AS team, any_value(bowling_team) AS opponent,
           sum(runs_batter) AS runs,
           count(*) FILTER (is_ball AND wides = 0) AS balls,  -- faced: no wides, no run-out rows
           count(*) FILTER (runs_batter = 4) AS fours,
           count(*) FILTER (runs_batter = 6) AS sixes,
           min(position) AS position
    FROM d GROUP BY 1, 2, 3),
  outs AS (
    SELECT match_id, innings, player_out AS person_id, any_value(dismissal_kind) AS dismissal_kind
    FROM d WHERE player_out IS NOT NULL GROUP BY 1, 2, 3),
  overs AS (
    SELECT match_id, innings, bowler, over,
           sum(runs_total - byes - legbyes - penalty) AS conceded,  -- not the bowler's fault
           count(*) FILTER (NOT is_legal) AS illegal
    FROM d WHERE is_ball GROUP BY 1, 2, 3, 4),
  bowl AS (
    SELECT d.match_id, d.innings, d.bowler AS person_id, any_value(d.bowler_name) AS name,
           any_value(d.bowling_team) AS team, any_value(d.batting_team) AS opponent,
           count(*) FILTER (d.is_legal) AS balls_bowled,
           sum(d.runs_total - d.byes - d.legbyes - d.penalty) AS runs_conceded,
           count(*) FILTER (d.dismissal_kind IN ${BOWLER_WICKETS}) AS wickets
    FROM d WHERE d.is_ball GROUP BY 1, 2, 3),
  maid AS (
    SELECT match_id, innings, bowler AS person_id, count(*) AS maidens
    FROM overs WHERE conceded = 0 AND illegal = 0 GROUP BY 1, 2, 3)
  SELECT
    coalesce(bat.match_id, bowl.match_id) AS match_id,
    coalesce(bat.innings, bowl.innings) AS innings,
    coalesce(bat.person_id, bowl.person_id) AS person_id,
    coalesce(bat.name, bowl.name) AS name,
    coalesce(bat.team, bowl.team) AS team,
    coalesce(bat.opponent, bowl.opponent) AS opponent,
    m.season, m.date, m.venue, m.stage,
    e.batting_hand, e.bowling_arm, e.bowling_kind, e.bowling_spin_type AS bowling_spin,
    e.bowling_style, e.nationality, e.overseas, e.full_name,
    bat.runs, bat.balls, bat.fours, bat.sixes, bat.position,
    outs.dismissal_kind IS NOT NULL AS dismissed, outs.dismissal_kind,
    bowl.balls_bowled, bowl.runs_conceded, bowl.wickets, coalesce(maid.maidens, 0) AS maidens
  FROM bat FULL OUTER JOIN bowl USING (match_id, innings, person_id)
  LEFT JOIN outs USING (match_id, innings, person_id)
  LEFT JOIN maid USING (match_id, innings, person_id)
  LEFT JOIN matches m ON m.match_id = coalesce(bat.match_id, bowl.match_id)
  LEFT JOIN enr e ON e.person_id = coalesce(bat.person_id, bowl.person_id)`);

for (const t of ["deliveries", "innings_player", "matches"])
  await run(`COPY ${t} TO '${OUT}/${t}.parquet' (FORMAT parquet, COMPRESSION zstd)`);

// ---------------------------------------------------------------------------------------------
// 3 · The test: the reconciliation numbers
// ---------------------------------------------------------------------------------------------

const checks: Array<[string, number, number]> = [];
const check = async (label: string, sql: string, expected: number) =>
  checks.push([label, Number(Object.values(await one(sql))[0]), expected]);

await check("matches", `SELECT count(*) FROM matches`, 1243);
await check("innings", `SELECT count(DISTINCT (match_id, innings)) FROM deliveries`, 2514);
await check("deliveries", `SELECT count(*) FROM deliveries WHERE is_ball`, 295732);
await check("non-striker outs", `SELECT count(*) FROM deliveries WHERE NOT is_ball`, 571);  // 569 outside super overs
// Every dismissal belongs to the batter it happened to, on a row where they are the batter.
await check("outs without owner", `SELECT count(*) FILTER (is_ball AND player_out IS NOT NULL)
             - count(*) FILTER (player_out = batter) FROM deliveries`, 0);
await check("wickets", `SELECT count(*) FROM deliveries WHERE is_wicket`, 14705);
await check("people", `SELECT count(*) FROM enr`, 964);
await check("venues", `SELECT count(DISTINCT venue) FROM matches`, 36);
await check("franchises", `SELECT count(*) FROM (SELECT team1 t FROM matches UNION SELECT team2 FROM matches)`, 15);
await check("seasons", `SELECT count(DISTINCT season) FROM matches`, 19);
await check("batting hands", `SELECT count(batting_hand) FROM enr`, 866);
await check("bowling styles", `SELECT count(bowling_style) FROM enr`, 798);
await check("nationalities", `SELECT count(nationality) FROM enr`, 896);
await check("Kohli dismissals", `SELECT count(*) FROM deliveries WHERE player_out = 'ba607b88'
             AND batter = player_out AND dismissal_kind <> 'retired hurt' AND NOT is_super_over`, 231);
await check("Kohli runs", `SELECT sum(runs_batter) FROM deliveries WHERE batter_name = 'V Kohli' AND NOT is_super_over`, 9336);
await check("Chahal wickets", `SELECT count(*) FROM deliveries WHERE bowler_name = 'YS Chahal'
             AND NOT is_super_over AND dismissal_kind IN ${BOWLER_WICKETS}`, 233);
await check("SRH 287 in 2024", `SELECT max(total) FROM (SELECT sum(runs_total) total FROM deliveries
             WHERE season = 2024 AND batting_team = 'Sunrisers Hyderabad' AND NOT is_super_over
             GROUP BY match_id, innings)`, 287);
// Every catch has a catcher — the bowler, when it was caught and bowled — and every match a toss.
await check("catches with no catcher", `SELECT count(*) FROM deliveries
             WHERE dismissal_kind IN ('caught', 'caught and bowled') AND fielder IS NULL`, 0);
await check("matches with no toss", `SELECT count(DISTINCT match_id) FROM deliveries WHERE toss_winner IS NULL`, 0);
// 19 seasons, 19 finals, 19 champions.
await check("finals won", `SELECT count(DISTINCT match_id) FROM deliveries
             WHERE stage = 'Final' AND winner IS NOT NULL`, 19);
// A tie is won in the super over, so only the 9 washed-out matches are nobody's win.
await check("matches with no winner", `SELECT count(DISTINCT match_id) FROM deliveries WHERE winner IS NULL`, 9);

const rows = await one(`SELECT (SELECT count(*) FROM innings_player) ip,
  (SELECT count(*) FROM enr WHERE person_id NOT IN (SELECT person_id FROM innings_player)) unplayed`);
console.log(`\nfiles written to ${OUT}/`);
console.log(`innings_player rows: ${rows.ip}  ·  enriched people who never took the field: ${rows.unplayed}\n`);

let failed = 0;
for (const [label, got, expected] of checks) {
  const ok = got === expected;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${label.padEnd(18)} ${String(got).padStart(7)}  expected ${expected}`);
}
rmSync(tmp, { recursive: true, force: true });
if (failed) { console.error(`\n${failed} reconciliation check(s) failed — the ETL is wrong.`); process.exit(1); }
console.log(`\nall ${checks.length} reconciliation checks passed.`);
