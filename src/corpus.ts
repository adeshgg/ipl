/**
 * The corpus check. `pnpm corpus`.
 *
 * Step 2's rule, from NOTES.md: an enum value exists only because a real question demanded it.
 * This turns that from a good intention into a build failure. It walks the 61 labelled cases,
 * counts what each field and value is actually used for, and fails on anything in `query.ts`
 * that no question asked for and that carries no written reason.
 *
 * It also catches the ways a hand-written label goes quietly wrong: a redundant sort direction,
 * a qualifier at a different grain from the metric, a limit on a query that returns one row.
 */
import { CASES, CATEGORIES, byCategory } from "./cases";
import {
  FILTER_FIELDS, GROUP_BY, METRICS, naturalDir, grainOf,
  type FilterField, type GroupBy, type MetricId,
} from "./query";

const problems: string[] = [];
const fail = (id: string, msg: string) => problems.push(`${id}: ${msg}`);

// ── Demand: who asked for what ───────────────────────────────────────────────────────────────
const demand = {
  filter: new Map<FilterField, string[]>(),
  groupBy: new Map<GroupBy, string[]>(),
  metric: new Map<MetricId, string[]>(),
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
}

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

console.log("\ndemand — how many of the 61 questions need each thing");
for (const [kind, m] of [["filter", demand.filter], ["groupBy", demand.groupBy], ["metric", demand.metric]] as const) {
  console.log(`  ${kind}`);
  for (const [k, cs] of [...m].sort((a, b) => b[1].length - a[1].length))
    console.log(`    ${String(k).padEnd(18)} ${String(cs.length).padStart(2)}  ${bar(cs.length)}`);
}

if (undemanded.length) {
  console.log("\nundemanded — in the vocabulary, asked for by nobody");
  for (const u of undemanded) {
    console.log(`  ${u.kind} ${u.name}`);
    if (u.why) console.log(`      reason: ${u.why.replace(/\s+/g, " ")}`);
    else fail(`${u.kind} ${u.name}`, "nothing demands it and it carries no `why` — delete it or justify it");
  }
}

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
