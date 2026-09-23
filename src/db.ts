/**
 * duckdb-wasm over three Parquet files, in the browser. ADR 0001 — there is no server.
 *
 * Measured in step 1: ~515ms to instantiate the wasm, ~887ms to fetch and register 1.88MB of
 * Parquet, and 2-19ms per query afterwards. That ratio is the whole reason the UI has no spinner:
 * there is exactly one wait in the product and it happens once, here, so `boot` reports what it
 * is doing and nothing else ever has to.
 */
import * as duckdb from "@duckdb/duckdb-wasm";
// ?url lets Vite fingerprint and self-host the wasm and workers. No CDN, so "works offline" holds.
import wasmEh from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import workerEh from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";
import wasmMvp from "@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url";
import workerMvp from "@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url";

export type Cell = string | number | boolean | null;
export type Row = Record<string, Cell>;
export interface Db {
  query(sql: string): Promise<Row[]>;
}

const TABLES = ["deliveries", "innings_player", "matches"] as const;

export async function boot(say: (step: string) => void): Promise<Db> {
  say("starting the database");
  // The download does not need the database, so it runs while the wasm instantiates rather than
  // after it — the two waits step 1 measured overlap instead of adding up.
  const files = TABLES.map(async (t) => {
    const res = await fetch(`data/${t}.parquet`);
    if (!res.ok) throw new Error(`could not fetch ${t}.parquet (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  });
  // Rejections are awaited below; this only stops one landing before then from being "unhandled".
  files.forEach((f) => f.catch(() => {}));
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: wasmMvp, mainWorker: workerMvp },
    eh: { mainModule: wasmEh, mainWorker: workerEh },
  });
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(bundle.mainWorker!));
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);

  say("reading 19 seasons");
  const conn = await db.connect();
  await Promise.all(TABLES.map(async (t, i) => db.registerFileBuffer(`${t}.parquet`, await files[i]!)));
  for (const t of TABLES) await conn.query(`CREATE VIEW ${t} AS SELECT * FROM read_parquet('${t}.parquet')`);
  // The views are lazy, so the Parquet is not actually decoded until something touches it.
  // Doing it here means the first question the user asks is a warm one.
  await conn.query(`SELECT count(*) FROM deliveries`);

  return {
    async query(sql) {
      const table = await conn.query(sql);
      // Counts come back as BigInt and sums as Arrow's 128-bit integer object, neither of which
      // React renders as a number. Every figure here is well inside a double.
      return table.toArray().map((r) => Object.fromEntries(
        Object.entries(r.toJSON() as Record<string, unknown>)
          .map(([k, v]) => [k, typeof v === "bigint" || (typeof v === "object" && v !== null) ? Number(v) : v as Cell])));
    },
  };
}
