/**
 * Phase 0 spike runner.
 *
 *   pnpm eval                          # Jev only, all 61 cases
 *   pnpm eval -- --track jev,llm-eval,generate-object
 *   pnpm eval -- --category matchup-subject-vs-bowlertype
 *   pnpm eval -- --limit 5 --dry       # print the exact payload, call nothing
 *   pnpm eval -- --raw                 # skip entity masking, to measure what masking buys
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { CASES, CATEGORIES, type Case, type Category } from "./cases";
import { lex } from "./lexer";
import { QUESTIONS, buildState, expectedAnswers, FIELD_KEYS } from "./questions";
import { MODELS, runTrack, type TrackName } from "./tracks";
import { report, scoreCase, scoreLexer, lexerReport, type CaseResult } from "./score";

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name: string) => argv.includes(`--${name}`);

const tracks = (flag("track") ?? "jev").split(",").map((s) => s.trim()) as TrackName[];
const mask = !has("raw");
const dry = has("dry");
const concurrency = Number(flag("concurrency") ?? 4);
const limit = Number(flag("limit") ?? 0);
const category = flag("category") as Category | undefined;

if (category && !CATEGORIES.includes(category)) {
  console.error(`unknown category '${category}'. one of:\n  ${CATEGORIES.join("\n  ")}`);
  process.exit(1);
}

let cases: Case[] = category ? CASES.filter((c) => c.category === category) : CASES;
if (limit > 0) cases = cases.slice(0, limit);

// ── dry run: show exactly what goes over the wire ────────────────────────────
if (dry) {
  const cs = cases[0]!;
  console.log("QUESTIONS sent (one call, every question):\n");
  console.log(JSON.stringify(QUESTIONS, null, 2).slice(0, 2400) + "\n  … truncated\n");
  console.log(`${FIELD_KEYS.length} questions per call.\n`);
  for (const c of cases) {
    const l = lex(c.q);
    console.log(`── ${c.id}`);
    console.log(`   raw      ${c.q}`);
    console.log(`   state    ${JSON.stringify(buildState(l, c.q, mask))}`);
    console.log(`   lexer    seasons=${JSON.stringify(l.seasons)} overs=${JSON.stringify(l.overRange)} pos=${JSON.stringify(l.battingPositions)} qual=${JSON.stringify(l.qualifier)} limit=${l.limit}`);
    console.log(`   expected ${JSON.stringify(expectedAnswers(c))}`);
    console.log();
  }
  console.log(lexerReport(scoreLexer(cases)));
  process.exit(0);
}

// ── run ──────────────────────────────────────────────────────────────────────
/** Simple bounded-concurrency map — the gateway is fine with a handful in flight. */
async function mapLimit<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= items.length) return;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

async function main() {
  const needsGateway = tracks.some((t) => t !== "jev-direct" && t !== "classifier-dev");
  if (needsGateway && !process.env.AI_GATEWAY_API_KEY) {
    console.error("AI_GATEWAY_API_KEY is not set. Put it in .env, or run --track jev-direct with TYPESAFE_API_KEY.");
    process.exit(1);
  }
  if (tracks.includes("jev-direct") && !process.env.TYPESAFE_API_KEY) {
    console.error("TYPESAFE_API_KEY is not set (needed for --track jev-direct).");
    process.exit(1);
  }

  console.log(`\nAskCric v2 · Phase 0 spike`);
  console.log(`${cases.length} cases · ${FIELD_KEYS.length} decisions each · masking ${mask ? "on" : "off"}`);
  console.log(lexerReport(scoreLexer(cases)));

  mkdirSync("results", { recursive: true });

  for (const track of tracks) {
    process.stdout.write(`\nrunning ${track} (${MODELS[track]}) `);
    const results: CaseResult[] = await mapLimit(cases, concurrency, async (cs) => {
      const run = await runTrack(track, lex(cs.q), cs.q, mask);
      process.stdout.write(run.error ? "!" : ".");
      return scoreCase(cs, run);
    });
    process.stdout.write("\n");
    console.log(report(track, MODELS[track], results));
    writeFileSync(`results/${track}.json`, JSON.stringify(results, null, 2));
  }

  console.log(`\nraw results written to results/\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
