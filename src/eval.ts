/**
 * `pnpm eval` — the classifier's one runnable check. Every corpus question goes through
 * `classify()` exactly as the text box sends it, and the query object that comes back is held to
 * the hand-asserted one.
 *
 * Two numbers matter, and they are different questions:
 *   - field accuracy on the FINAL object — what the user actually gets, lexer and threshold included;
 *   - calibration of the RAW model answers — whether the confidence is honest enough for
 *     `THRESHOLD` to mean anything. Decision 13 stands on this table.
 *
 * It calls classifier.dev for real: one request per question, ~14 decisions each, well inside the free
 * 20,000/day. It is a measurement, not a gate — it fails only when the classifier is unreachable.
 */
import { DuckDBInstance } from "@duckdb/node-api";
import { CASES } from "./cases";
import { PEOPLE_SQL, THRESHOLD, classify, peopleFrom, type Answer } from "./classify";
import type { Query } from "./query";

const conn = await (await DuckDBInstance.create(":memory:")).connect();
await conn.run(`CREATE VIEW innings_player AS SELECT * FROM read_parquet('public/data/innings_player.parquet')`);
const people = peopleFrom(await (await conn.run(PEOPLE_SQL)).getRowObjects());

/** The label the model should have given, derived from the labelled object. */
const LABEL: Record<string, (v: unknown) => string> = {
  batter_overseas: () => "yes", bowler_overseas: () => "yes",
  innings: (v) => (v === 1 ? "first" : "second"),
};
const expectedLabel = (dim: string, q: Query, idOf: Record<string, string>): string | null => {
  if (dim.startsWith("<PLAYER_")) {
    const id = idOf[dim];
    return q.filters.bowler?.includes(id!) ? "bowler" : q.filters.batter?.includes(id!) ? "batter" : null;
  }
  if (dim === "groupBy") return q.groupBy ?? "none";
  if (dim === "metric") return q.metric ?? "none";
  if (dim === "dir") return q.dir ? "reversed" : "none";
  const v = (q.filters as Record<string, unknown>)[dim];
  return v === undefined ? "none" : (LABEL[dim]?.(v) ?? String(v));
};

/** One comparable string per field of the object. Absent and null are the same thing. */
const fieldsOf = (q: Query): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(q.filters)) out[k] = JSON.stringify(v);
  for (const k of ["groupBy", "bySeason", "metric", "dir", "having", "limit"] as const)
    if (q[k] != null) out[k] = JSON.stringify(q[k]);
  return out;
};

const tally = new Map<string, { ok: number; n: number }>();
const raw: { a: Answer; ok: boolean }[] = [];
const misses: string[] = [];
let exact = 0, errors = 0, ms = 0, oneClick = 0;

const supported = CASES.filter((cs) => cs.expect);
console.log(`\nclassifying ${supported.length} questions (threshold ${THRESHOLD})\n`);
// One at a time: the free tier runs at most four requests per IP at once. The 403 "anonymous proxy
// traffic" guard is not about pace — it refuses a carrier's shared IPv4 address outright, which is
// why the script asks Node for IPv6 first (`package.json`). See *What the eval found* in NOTES.md.
for (const cs of supported) {
  await (async () => {
    const t = performance.now();
    const got = await classify(cs.q, people);
    ms += performance.now() - t;
    if (got.error) { errors++; misses.push(`${cs.id}: ERROR ${got.error}`); return; }

    const idOf = Object.fromEntries(got.mentions.map((m) => [m.placeholder, m.id]));
    for (const [dim, a] of Object.entries(got.answers)) {
      const want = expectedLabel(dim, cs.expect!, idOf);
      if (want !== null) raw.push({ a, ok: a.label === want });
    }

    const want = fieldsOf(cs.expect!), have = fieldsOf(got.query);
    const wrong: string[] = [];
    for (const k of new Set([...Object.keys(want), ...Object.keys(have)])) {
      const ok = want[k] === have[k];
      const t = tally.get(k) ?? { ok: 0, n: 0 };
      tally.set(k, { ok: t.ok + (ok ? 1 : 0), n: t.n + 1 });
      // The raw answer behind the miss, when a model question owns the field: "none at 0.97" and
      // "batter at 0.62, dropped" call for different fixes.
      const a = got.answers[k];
      if (!ok) wrong.push(`${k}: want ${want[k] ?? "—"}, got ${have[k] ?? "—"}` +
                          (a ? `  (model: ${a.label} ${a.confidence.toFixed(2)})` : ""));
    }
    // Decision 13: a miss the offer chips repair — one of them, or all — is a click, not a wrong answer.
    const keys = got.maybe.map((m) => m.key);
    const offered = [keys, ...keys.map((k) => [k])].some((ks) => {
      const f = fieldsOf(got.accept(ks));
      return Object.keys(f).length === Object.keys(want).length && Object.entries(want).every(([k, v]) => f[k] === v);
    });
    if (offered && wrong.length) oneClick++;
    if (wrong.length) misses.push(`${cs.id}  "${cs.q}"${offered ? "  — the offer chips fix it" : ""}\n      ${wrong.join("\n      ")}`);
    else exact++;
  })();
}

// ── report ───────────────────────────────────────────────────────────────────────────────────
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "—").padStart(6);

console.log("the final object, field by field — only fields that either side set are counted");
for (const [k, t] of [...tally].sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n))
  console.log(`  ${k.padEnd(16)} ${pct(t.ok, t.n)}  ${t.ok}/${t.n}`);

console.log("\ncalibration — raw model answers, before the threshold");
const BUCKETS = [0, 0.6, 0.8, 0.9, 0.95, 1.0001];
for (let i = 0; i < BUCKETS.length - 1; i++) {
  const inB = raw.filter(({ a }) => a.confidence >= BUCKETS[i]! && a.confidence < BUCKETS[i + 1]!);
  const ok = inB.filter((r) => r.ok).length;
  console.log(`  ${BUCKETS[i]!.toFixed(2)}–${Math.min(1, BUCKETS[i + 1]!).toFixed(2)}  ${pct(ok, inB.length)}  of ${inB.length}`);
}
const above = raw.filter(({ a }) => a.confidence >= THRESHOLD);
console.log(`  applied (≥ ${THRESHOLD})  ${pct(above.filter((r) => r.ok).length, above.length)}  of ${above.length} — ` +
            `${pct(above.length, raw.length).trim()} of all answers clear the bar`);

if (misses.length) console.log(`\nmisses\n  ${misses.join("\n  ")}`);
console.log(`\n${exact}/${supported.length} exact · ${oneClick} more one click away · ${(ms / supported.length / 1000).toFixed(2)}s per question\n`);
if (errors) { console.error(`${errors} question(s) never reached the classifier`); process.exit(1); }
