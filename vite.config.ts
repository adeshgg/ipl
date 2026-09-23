import { readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const wasm = (name: string) =>
  statSync(createRequire(import.meta.url).resolve(`@duckdb/duckdb-wasm/dist/${name}.wasm`)).size;
const parquet = readdirSync("public/data").reduce((n, f) => n + statSync(`public/data/${f}`).size, 0);

// `vite build` emits dist/ — the whole deployment. The three Parquet files ride along from
// public/, the raw Cricsheet JSON never comes near it.
//
// What a first visit downloads, as the denominator of the first-load progress bar. The response cannot supply
// it: served compressed, its content-length is the compressed size (or absent), while the bytes
// counted arriving are decompressed ones. See `boot` in db.ts.
export default defineConfig({
  plugins: [react()],
  define: { __BOOT_BYTES__: JSON.stringify({ eh: wasm("duckdb-eh"), mvp: wasm("duckdb-mvp"), parquet }) },
});
