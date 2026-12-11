/**
 * The corpus check. `pnpm corpus`.
 *
 * Step 2's rule, from NOTES.md: an enum value exists only because a real question demanded it.
 * This turns that from a good intention into a build failure. It walks the labelled cases,
 * counts what each field and value is actually used for, and fails on anything in `query.ts`
 * that no question asked for and that carries no written reason.
 *
 * It also catches the ways a hand-written label goes quietly wrong: a redundant sort direction,
 * a qualifier at a different grain from the metric, a limit on a query that returns one row.
 *
 * And it holds the lexer to the labels, offline: every field the lexer owns — who is named, the
 * teams, seasons, phase, overs, positions, qualifier floor and top-N — must come out of the
 * question exactly as labelled. A phrase the lexer does not know drops a filter without a word,
 * so this is the check that catches it; `pnpm eval` needs the network and is not a gate.
 */
import { DuckDBInstance } from "@duckdb/node-api";
import { CASES, CATEGORIES, byCategory } from "./cases";
import { PEOPLE_SQL, classify, peopleFrom } from "./classify";
import { lex, nearMisses } from "./lexer";
import {
  FILTER_FIELDS, GROUP_BY, METRICS, naturalDir, grainOf,
  type FilterField, type GroupBy, type MetricId, type Query,
} from "./query";
import { settle } from "./sql";
import { OPTION_SQL, fromSearch, optionsFrom, toSearch } from "./link";

const problems: string[] = [];
const fail = (id: string, msg: string) => problems.push(`${id}: ${msg}`);

// ── Demand: who asked for what ───────────────────────────────────────────────────────────────
const demand = {
  filter: new Map<FilterField, string[]>(),
  groupBy: new Map<GroupBy, string[]>(),
  metric: new Map<MetricId, string[]>(),
  bySeason: [] as string[],
};
const note = <K>(m: Map<K, string[]>, k: K, id: string) => m.set(k, [...(m.get(k) ?? []), id]);

for (const cs of CASES) {
  if (cs.unsupported !== true && cs.expect === null) fail(cs.id, "expect is null but not marked unsupported");
  if (cs.unsupported === true && cs.expect !== null) fail(cs.id, "marked unsupported but carries an expect");
  const q = cs.expect;
  if (!q) continue;

  for (const k of Object.keys(q.filters) as FilterField[]) {
    if (!FILTER_FIELDS.includes(k)) fail(cs.id, `filter "${k}" is not in FILTER_FIELDS`);
    note(demand.filter, k, cs.id);
  }
  if (q.groupBy) note(demand.groupBy, q.groupBy, cs.id);
  if (q.bySeason) demand.bySeason.push(cs.id);
  if (q.metric) note(demand.metric, q.metric, cs.id);
  if (q.having) note(demand.metric, q.having.metric, cs.id);

  // A qualifier that stands on a different table than the metric cannot be a HAVING clause.
  if (q.having && METRICS[q.having.metric].grain !== grainOf(q))
    fail(cs.id, `having.metric "${q.having.metric}" is ${METRICS[q.having.metric].grain}, query grain is ${grainOf(q)}`);
  if (q.having && !q.metric) fail(cs.id, "has a qualifier but no metric to rank by");
  // `dir` exists only to invert the metric's natural direction. Setting it to the natural one
  // means the label is asserting something the compiler would do anyway.
  if (q.dir && q.metric && q.dir === naturalDir(q.metric))
    fail(cs.id, `dir "${q.dir}" is already the natural direction of ${q.metric} — leave it null`);
  if (q.dir && !q.metric) fail(cs.id, "has a dir but no metric");
  if (q.limit != null && q.groupBy === null) fail(cs.id, "has a limit but no groupBy, so it returns one row");
  if (q.metric === null && q.groupBy === null && Object.keys(q.filters).length === 0)
    fail(cs.id, "is entirely empty — nothing would run");
  // The defaults a ranked list gets are chips, so a label must already carry them.
  const settled = settle(q);
  if (JSON.stringify(settled) !== JSON.stringify(q))
    fail(cs.id, `is missing the defaults it would be given: ${JSON.stringify(settled)}`);
}

// ── The lexer: what it owns, it must get exactly right ───────────────────────────────────────
const conn = await (await DuckDBInstance.create(":memory:")).connect();
for (const t of ["deliveries", "innings_player"])
  await conn.run(`CREATE VIEW ${t} AS SELECT * FROM read_parquet('public/data/${t}.parquet')`);
const people = peopleFrom(await (await conn.run(PEOPLE_SQL)).getRowObjects());
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sorted = (xs: string[] | undefined) => (xs?.length ? [...xs].sort() : null);
let lexed = 0;
for (const cs of CASES) {
  const q = cs.expect;
  if (!q) continue;
  const lx = lex(cs.q, people);
  const f = q.filters;
  const got: Record<string, [unknown, unknown]> = {
    people: [sorted(lx.mentions.filter((m) => m.kind === "player").map((m) => m.id)),
             sorted([...(f.batter ?? []), ...(f.bowler ?? []), ...(f.fielder ?? [])])],
    team: [sorted(lx.mentions.filter((m) => m.kind === "franchise" && m.side === "team").map((m) => m.id)), sorted(f.team)],
    opponent: [sorted(lx.mentions.filter((m) => m.side === "opponent").map((m) => m.id)), sorted(f.opponent)],
    venue: [sorted(lx.mentions.filter((m) => m.kind === "venue").map((m) => m.id)), sorted(f.venue)],
    stage: [lx.stage, f.stage],
    season: [lx.seasons, f.season], phase: [lx.phaseHint, f.phase], over: [lx.overRange, f.over],
    position: [lx.battingPositions, f.position],
    // Unsaid, a floor is the default a ranked list gets, which `settle` fills and the label carries.
    "at least": [lx.qualifier?.value ?? settle({ ...q, having: null }).having?.min, q.having?.min],
    "season by season": [lx.bySeason, q.bySeason ?? false],
  };
  // Unsaid, a top-N is ten, or each season's leader; only a leaderboard applies it.
  // The splits the lexer owns: the words say it, and the label's group says the same.
  got["phase split"] = [lx.phaseSplit, q.groupBy === "phase"];
  got["innings split"] = [lx.inningsSplit, q.groupBy === "innings"];
  got["kind split"] = [lx.kindSplit, q.groupBy === "bowler_kind"];
  got["season record"] = [lx.seasonRecord, q.groupBy === "player_season"];
  got["sixes per ball"] = [lx.sixRate, q.metric === "balls_per_six"];
  // Nothing in a question the vocabulary holds may read as a conflict or as a word that is nobody.
  got.conflicts = [lx.conflicts, []];
  got["unknown rival"] = [lx.rival, null];
  if (q.limit != null) got.top = [lx.limit ?? (q.bySeason ? 1 : 10), q.limit];
  // A superlative on a role, when the lexer hears one, must be the role the rows are.
  if (lx.ranked) got["ranked role"] = [lx.ranked, q.groupBy];
  if (lx.figures) got.figures = [["player_innings", "wickets"], [q.groupBy, q.metric]];
  const wrong = Object.entries(got).filter(([, [a, b]]) => !same(a, b));
  for (const [k, [a, b]] of wrong) fail(cs.id, `the lexer read ${k} as ${JSON.stringify(a ?? null)}, labelled ${JSON.stringify(b ?? null)}`);
  if (!wrong.length) lexed++;
}

// A question marked `conflict` is one the lexer refuses on its own, before any model is asked.
for (const cs of CASES)
  if (cs.conflict && !lex(cs.q, people).conflicts.length) fail(cs.id, "the lexer found nothing to decline");

// The text box with no network: `classify` falls back to the lexer's half, which is enough to check
// everything the lexer owns — the splits, what it declines, what it says beside an answer.
globalThis.fetch = () => Promise.reject(new Error("offline"));
const said = async (text: string) => classify(text, people);
const offline: [string, (c: Awaited<ReturnType<typeof said>>) => unknown][] = [
  ["Pant strike rate for DC vs LSG", (c) => c.query.groupBy === "team" && c.query.filters.team?.length === 2 && c.notes.length === 1],
  ["Starc economy in the powerplay vs death", (c) => c.query.groupBy === "phase" && !c.query.filters.phase],
  ["Kohli strike rate chasing vs batting first", (c) => c.query.groupBy === "innings" && !c.query.filters.innings],
  ["Kohli strike rate against spin vs pace", (c) => c.query.groupBy === "bowler_kind" && c.query.filters.batter?.length === 1],
  ["Kohli or Rohit sixes per ball", (c) => c.query.metric === "balls_per_six"],
  ["MI wins at Chepauk vs Wankhede", (c) => c.declined?.tries?.length === 2 && !c.query.groupBy],
  ["Kohli runs in a season", (c) => c.declined?.text.startsWith("That asks for a list") === true],
  ["Kohli vs zxqvb", (c) => c.notes.some((n) => n.text.includes("zxqvb"))],
  ["most for MI in a season", (c) => c.declined?.text.startsWith("That asks for a list") === true],
  ["Stokes runs, wickets, strike rate, economy", (c) => c.notes.length === 1 && c.notes[0]!.tries?.length === 1],
  ["Kohli sixes per ball chasing vs batting first in a season", (c) => c.declined?.text.includes("two comparisons") === true],
  ["Kohli strike rate", (c) => !c.notes.length && !c.declined],
];
for (const [text, ok] of offline) if (!ok(await said(text))) fail(text, "the text box did not decide this on the lexer alone as expected");

// ── The address: every question, and every name in the vocabulary, survives the URL ──────────
// The same lists the chips offer are what a link's names are read against. Optional fields that
// are null, false or absent are the same question, so they compare as one.
const names = optionsFrom(await (await conn.run(OPTION_SQL)).getRowObjects());
const shape = (q: Query) => JSON.stringify({
  filters: q.filters, groupBy: q.groupBy ?? null, metric: q.metric ?? null,
  bySeason: q.bySeason || undefined, dir: q.dir ?? undefined, having: q.having ?? undefined, limit: q.limit ?? undefined,
});
const roundTrips = (id: string, q: Query) => {
  const url = toSearch(q, names);
  const back = fromSearch(url, names);
  if (back.bad || shape(back.q) !== shape(q)) fail(id, `does not survive its URL ${url}: ${back.bad ?? JSON.stringify(back.q)}`);
  return url.length;
};
let longest = 0;
for (const cs of CASES) if (cs.expect) longest = Math.max(longest, roundTrips(cs.id, cs.expect));
// Everyone, every ground, nationality and franchise at once, so a name two of them share would show;
// then each group and each stat, with a qualifier on it.
const every = (f: "fielder" | "venue" | "batter_nat" | "team") => names[f]!.map((o) => o.value as string);
roundTrips("every person", { filters: { batter: every("fielder"), bowler: every("fielder").reverse() }, groupBy: null, metric: null });
roundTrips("every ground, nationality and team", {
  filters: { venue: every("venue"), team: every("team"), opponent: every("team").reverse(), season: [2008, 2009, 2010, 2012, 2014, 2015, 2016, 2017, 2018, 2020, 2021, 2022, 2023] }, groupBy: null, metric: null });
for (const n of every("batter_nat")) roundTrips(n, { filters: { batter_nat: n }, groupBy: null, metric: null });
for (const g of Object.keys(GROUP_BY)) roundTrips(g, { filters: {}, groupBy: g as GroupBy, metric: null, bySeason: true });
for (const m of Object.keys(METRICS))
  roundTrips(m, { filters: { over: [19, 19] }, groupBy: null, metric: m as MetricId, dir: "asc", having: { metric: m as MetricId, min: 1.5 }, limit: 3 });
// A link that names nobody, two people, or something that is not a filter must decline, never drop.
const twins = { fielder: [{ value: "a1", label: "Jo Smith" }, { value: "b2", label: "Jo Smith" }] };
const refuses: [string, string, typeof twins | typeof names][] = [
  ["a name nobody has", "?batter=virat-kolhi", names], ["a name two people share", "?batter=jo-smith", twins],
  ["a filter that does not exist", "?batsman=virat-kohli", names], ["a team that does not exist", "?team=xyz", names],
  ["a stat that does not exist", "?stat=speed", names], ["a filter given twice", "?phase=death&phase=middle", names],
  ["a range backwards", "?season=2020-2016", names], ["a value of the wrong kind", "?phase=virat-kohli", names],
];
for (const [what, url, n] of refuses) if (!fromSearch(url, n).bad) fail(url, `a link with ${what} was not declined`);
if (toSearch({ filters: { batter: ["a1"] }, groupBy: null, metric: null }, twins) !== "?batter=jo-smith-a1") fail("twins", "a shared name is not told apart by id");

// The text box's one refusal: a word one typo from a player. It may not fire on a question it has
// no business with, and must fire on the one it is for.
for (const cs of CASES) {
  const lx = lex(cs.q, people);
  for (const m of nearMisses(lx.masked, people)) fail(cs.id, `"${m.word}" read as a misspelt ${m.canonical}`);
}
const typo = nearMisses(lex("Kohly vs spin", people).masked, people)[0]?.canonical;
if (typo !== "Virat Kohli") fail("Kohly vs spin", `expected a near miss for Virat Kohli, got ${typo ?? "none"}`);

const ids = CASES.map((cs) => cs.id);
for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) fail(id, "duplicate case id");

// ── Coverage: anything in the vocabulary that no question asked for ──────────────────────────
interface Undemanded { kind: string; name: string; why: string | null }
const undemanded: Undemanded[] = [];

for (const f of FILTER_FIELDS)
  if (!demand.filter.has(f)) undemanded.push({ kind: "filter", name: f, why: null });
for (const [g, def] of Object.entries(GROUP_BY))
  if (!demand.groupBy.has(g as GroupBy)) undemanded.push({ kind: "groupBy", name: g, why: def.why });
for (const [m, def] of Object.entries(METRICS))
  if (!demand.metric.has(m as MetricId))
    undemanded.push({ kind: "metric", name: m, why: "why" in def ? def.why : null });

// ── Report ───────────────────────────────────────────────────────────────────────────────────
const bar = (n: number) => "▁".repeat(0) + "█".repeat(Math.min(n, 24));
const supported = CASES.filter((cs) => cs.expect !== null).length;

console.log(`\n${CASES.length} cases · ${supported} expressible · ${CASES.length - supported} declined\n`);

console.log("by category");
const grouped = byCategory();
for (const k of CATEGORIES) {
  const n = grouped[k].length;
  const dead = grouped[k].filter((cs) => cs.expect === null).length;
  console.log(`  ${k.padEnd(32)} ${String(n).padStart(2)}${dead ? `  (${dead} declined)` : ""}`);
}

console.log(`\ndemand — how many of the ${CASES.length} questions need each thing`);
for (const [kind, m] of [["filter", demand.filter], ["groupBy", demand.groupBy], ["metric", demand.metric]] as const) {
  console.log(`  ${kind}`);
  for (const [k, cs] of [...m].sort((a, b) => b[1].length - a[1].length))
    console.log(`    ${String(k).padEnd(18)} ${String(cs.length).padStart(2)}  ${bar(cs.length)}`);
}

if (!demand.bySeason.length) fail("bySeason", "nothing demands it — delete it");
console.log(`  bySeason           ${String(demand.bySeason.length).padStart(2)}  ${bar(demand.bySeason.length)}`);

if (undemanded.length) {
  console.log("\nundemanded — in the vocabulary, asked for by nobody");
  for (const u of undemanded) {
    console.log(`  ${u.kind} ${u.name}`);
    if (u.why) console.log(`      reason: ${u.why.replace(/\s+/g, " ")}`);
    else fail(`${u.kind} ${u.name}`, "nothing demands it and it carries no `why` — delete it or justify it");
  }
}

console.log(`\nlexer — ${lexed}/${supported} questions read exactly on every field it owns`);
console.log(`links — ${supported} questions and every name in the vocabulary survive the URL; the longest question is ${longest} characters`);

const declined = CASES.filter((cs) => cs.expect === null);
if (declined.length) {
  console.log("\ndeclined — what the vocabulary still cannot express");
  for (const cs of declined) console.log(`  ${cs.id}: ${cs.q}`);
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`\nok — every field and value in the vocabulary is demanded by a question or justified in writing.`);
