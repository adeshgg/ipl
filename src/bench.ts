/**
 * Step 1's second question: is duckdb-wasm fast enough that there is nothing to wait for?
 *
 * This runs the SAME wasm binary the browser loads, via duckdb-wasm's blocking Node target,
 * so the numbers are real wasm numbers and not a native-DuckDB flattery. `spike.html` is the
 * same five queries in an actual page — open it to confirm these hold there.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";

const require = createRequire(import.meta.url);
const duckdb = require("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs");
const DIST = dirname(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs"));

const time = <T>(fn: () => T): [number, T] => {
  const t = performance.now();
  const r = fn();
  return [performance.now() - t, r];
};
const ms = (n: number) => `${n.toFixed(1)} ms`;

const [tBoot, db] = await (async () => {
  const t = performance.now();
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: resolve(DIST, "duckdb-mvp.wasm"), mainWorker: resolve(DIST, "duckdb-node-mvp.worker.cjs") },
    eh: { mainModule: resolve(DIST, "duckdb-eh.wasm"), mainWorker: resolve(DIST, "duckdb-node-eh.worker.cjs") },
  });
  const db = await duckdb.createDuckDB(
    { mvp: bundle, eh: bundle }, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
  await db.instantiate(() => {});
  return [performance.now() - t, db] as [number, any];
})();
console.log(`duckdb-wasm instantiated       ${ms(tBoot)}`);

const conn = db.connect();
const q = (sql: string) => conn.query(sql).toArray().map((r: any) => r.toJSON());
const show = (r: any) => JSON.stringify(r, (_, v) => (typeof v === "bigint" ? Number(v) : v));

let bytes = 0;
const [tReg] = time(() => {
  for (const t of ["deliveries", "innings_player", "matches"]) {
    const buf = new Uint8Array(readFileSync(`public/data/${t}.parquet`));
    bytes += buf.byteLength;
    db.registerFileBuffer(`${t}.parquet`, buf);
    conn.query(`CREATE VIEW ${t} AS SELECT * FROM read_parquet('${t}.parquet')`);
  }
});
console.log(`registered 3 parquet files     ${ms(tReg)}   ${(bytes / 1e6).toFixed(2)} MB on the wire`);
// Views are lazy, so the first touch is where the parquet actually gets decoded. Measure it.
const [tFirst] = time(() => q(`SELECT count(*) FROM deliveries`));
console.log(`first touch of deliveries      ${ms(tFirst)}\n`);

const QUERIES: Record<string, string> = {
  "GROUP BY batter · 3 filters · HAVING": `
    SELECT batter_name, sum(runs_batter) runs, count(*) FILTER (wides = 0) balls
    FROM deliveries
    WHERE NOT is_super_over AND bowler_arm = 'left' AND bowler_kind = 'pace' AND phase = 'death'
    GROUP BY 1 HAVING count(*) FILTER (wides = 0) >= 100
    ORDER BY runs DESC LIMIT 10`,
  "Kohli vs left-arm pace (stat line)": `
    SELECT sum(runs_batter) runs, count(*) FILTER (wides = 0) balls
    FROM deliveries WHERE NOT is_super_over AND batter_name = 'V Kohli'
      AND bowler_arm = 'left' AND bowler_kind = 'pace'`,
  "economy · overseas spin vs left-handers": `
    SELECT bowler_name, round(6.0 * sum(runs_total - byes - legbyes) / count(*) FILTER (is_legal), 2) economy
    FROM deliveries WHERE NOT is_super_over AND bowler_overseas AND bowler_kind = 'spin'
      AND batter_hand = 'left'
    GROUP BY 1 HAVING count(*) FILTER (is_legal) >= 300 ORDER BY economy LIMIT 10`,
  "most centuries by an overseas batter": `
    SELECT name, count(*) FILTER (runs >= 100) hundreds FROM innings_player
    WHERE overseas GROUP BY 1 HAVING count(*) FILTER (runs >= 100) > 0 ORDER BY 2 DESC LIMIT 10`,
  "runs per season (chart shape)": `
    SELECT season, sum(runs_total) runs FROM deliveries WHERE NOT is_super_over GROUP BY 1 ORDER BY 1`,
  "full scan, no filter (worst case)": `
    SELECT batter_name, sum(runs_batter) runs FROM deliveries GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
};

for (const [label, sql] of Object.entries(QUERIES)) {
  const [cold, rows] = time(() => q(sql));
  const warm: number[] = [];
  for (let i = 0; i < 20; i++) warm.push(time(() => q(sql))[0]);
  warm.sort((a, b) => a - b);
  console.log(`${label}`);
  console.log(`   cold ${ms(cold)}   warm median ${ms(warm[10]!)}   p95 ${ms(warm[19]!)}   ${rows.length} rows`);
  console.log(`   ${show(rows[0] ?? null)}\n`);
}
