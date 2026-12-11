/**
 * duckdb-wasm over three Parquet files, in the browser. ADR 0001 — there is no server.
 *
 * Measured in step 1: ~515ms to instantiate the wasm, ~887ms to fetch and register 1.88MB of
 * Parquet, and 2-19ms per query afterwards. That ratio is the whole reason the UI has no spinner:
 * there is exactly one wait in the product and it happens once, here, so `boot` reports what it
 * is doing, and how far along the download is, and nothing else ever has to.
 */
import * as duckdb from "@duckdb/duckdb-wasm";
// ?url lets Vite fingerprint and self-host the wasm and workers. They are the fallback: the first
// choice is jsDelivr (see `boot`), which keeps the ~8MB off our bandwidth but is not required.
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

/** Written by vite.config.ts: the decompressed size of each wasm build and of the Parquet. */
declare const __BOOT_BYTES__: { eh: number; mvp: number; parquet: number };

/**
 * `say` names the step; `loaded` is how much of the download has arrived, 0 to 1, counted in real
 * bytes. The Parquet is counted here as it streams, because it lands first; duckdb reports the
 * wasm's bytes itself, in bursts rather than smoothly, so the bar moves in steps there.
 */
export async function boot(say: (step: string) => void, loaded: (fraction: number) => void): Promise<Db> {
  say("downloading the database");
  let total = __BOOT_BYTES__.eh + __BOOT_BYTES__.parquet, wasm = 0, data = 0;
  const report = () => loaded(Math.min(1, (wasm + data) / total));
  // The download does not need the database, so it runs while the wasm instantiates rather than
  // after it — the two waits step 1 measured overlap instead of adding up.
  const files = TABLES.map(async (t) => {
    const res = await fetch(`data/${t}.parquet`);
    if (!res.ok || !res.body) throw new Error(`could not fetch ${t}.parquet (${res.status})`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      data += value.byteLength;
      report();
    }
    const file = new Uint8Array(size);
    chunks.reduce((at, c) => (file.set(c, at), at + c.byteLength), 0);
    return file;
  });
  // Rejections are awaited below; this only stops one landing before then from being "unhandled".
  files.forEach((f) => f.catch(() => {}));
  // Same feature test over both sets, so both pick the same build. getJsDelivrBundles() pins the
  // installed package version, and the files are byte-identical to ours, so the byte counts hold.
  const cdn = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const own = await duckdb.selectBundle({
    mvp: { mainModule: wasmMvp, mainWorker: workerMvp },
    eh: { mainModule: wasmEh, mainWorker: workerEh },
  });
  if (own.mainModule !== wasmEh) total += __BOOT_BYTES__.mvp - __BOOT_BYTES__.eh;
  const start = async (bundle: duckdb.DuckDBBundle, remote: boolean) => {
    // A browser will not build a Worker from another origin, so the CDN's goes in through a
    // same-origin Blob that imports it.
    const url = remote ? URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`])) : bundle.mainWorker!;
    const worker = new Worker(url);
    try {
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      // A worker whose script never loads says nothing back, so instantiate alone would wait forever.
      // ponytail: a CDN that accepts the connection and then stalls still hangs the boot; add a timeout if that is seen.
      await Promise.race([
        db.instantiate(bundle.mainModule, bundle.pthreadWorker, (p) => { wasm = p.bytesLoaded; report(); }),
        new Promise<never>((_, no) => worker.addEventListener("error", () => no(new Error("worker failed to load")))),
      ]);
      return db;
    } catch (e) {
      worker.terminate();
      throw e;
    } finally {
      if (remote) URL.revokeObjectURL(url);
    }
  };
  const db = await start(cdn, true).catch(() => {
    wasm = 0; // the failed attempt's bytes must not count twice
    report();
    return start(own, false);
  });
  await Promise.all(files);
  loaded(1);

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
