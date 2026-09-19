import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `vite build` emits dist/ — the whole deployment. The three Parquet files ride along from
// public/, the raw Cricsheet JSON never comes near it.
export default defineConfig({ plugins: [react()] });
