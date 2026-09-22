/**
 * `pnpm smoke` — the app's one runnable check, in a real browser.
 *
 * `pnpm sql` proves the compiler returns the right number under Node. This proves the same query
 * returns the same number after going through duckdb-wasm, React and the URL — which is the part
 * no amount of type-checking can tell you, and the part that was shipped unverified once already.
 *
 * It drives the Chrome that is already installed (CHROME_PATH overrides), so there is no second
 * browser to download.
 */
import { preview } from "vite";
import puppeteer from "puppeteer-core";
import type { Query } from "./query";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KOHLI = "ba607b88", ROHIT = "740742ef";
const link = (q: Partial<Query>) =>
  `#${encodeURIComponent(JSON.stringify({ filters: {}, groupBy: null, metric: null, ...q }))}`;

const problems: string[] = [];
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) problems.push(`${label}${detail ? ` — ${detail}` : ""}`);
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
};

const server = await preview({ preview: { port: 4173, strictPort: true } });
const base = server.resolvedUrls!.local[0]!;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(String((e as Error).message ?? e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

/** The whole first row, keyed by the column headings the user actually sees. */
const firstRow = async () => {
  await page.waitForSelector("table tbody tr", { timeout: 60_000 }).catch(async () => {
    console.error(`\nno table appeared. The page said:\n${await page.$eval("body", (e) => e.innerText)}\n`);
    await browser.close();
    await server.close();
    process.exit(1);
  });
  return page.$$eval("table", ([t]) => {
    const head = [...t!.querySelectorAll("thead th")].map((h) => h.textContent!);
    const cells = [...t!.querySelectorAll("tbody tr:first-child td")].map((c) => c.textContent!);
    return Object.fromEntries(head.map((h, i) => [h, cells[i]!]));
  });
};

// ── the same question `pnpm sql` runs, all the way through the browser ───────────────────────
await page.goto(base + link({ filters: { batter: [KOHLI], bowler_arm: "left", bowler_kind: "pace" } }));
const kohli = await firstRow();
check("Kohli vs left-arm pace matches Node", kohli.runs === "1437", `runs=${kohli.runs}, expected 1437`);
check("the answer says what one row means",
  (await page.$eval(".count", (e) => e.textContent!)).includes("everything that matched"));

// ── the same question, typed — through the real classifier, from a real browser origin ────────
await page.goto(base);
await page.waitForSelector(".ask input", { timeout: 60_000 });
await page.type(".ask input", "Virat Kohli vs left-arm pacers");
await page.keyboard.press("Enter");
const typed = await firstRow();
check("typing it gives the same answer", typed.runs === "1437",
  `runs=${typed.runs}${await page.$(".hint[role=status]") ? " — the model was unreachable" : ""}`);

// ── the search a person actually types ───────────────────────────────────────────────────────
// Somebody else's chip, because a batter already chosen is correctly not offered again.
await page.goto(base + link({ filters: { batter: [ROHIT] } }));
await page.waitForSelector("#dl-batter option", { timeout: 60_000 });
const searchable = await page.$$eval("#dl-batter option", (os) => os.map((o) => o.value));
for (const typed of ["Virat Kohli", "Vaibhav Sooryavanshi", "Yuzvendra"])
  check(`"${typed}" is findable`, searchable.some((v) => v.toLowerCase().includes(typed.toLowerCase())));

// ── two batters in one chip are pooled, say so, and can be split ─────────────────────────────
await page.goto(base + link({ filters: { batter: [KOHLI, ROHIT] } }));
await page.waitForSelector(".hint button", { timeout: 60_000 });
check("a pooled chip admits it", (await page.$eval(".hint", (e) => e.textContent!)).includes("added together"));
const before = await page.$$eval("tbody tr", (r) => r.length);
await page.click(".hint button");
await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 2, { timeout: 30_000 })
  .catch(() => {});
const after = await page.$$eval("tbody tr", (r) => r.length);
check("splitting gives one row each", before === 1 && after === 2, `${before} row then ${after} rows`);

check("no console errors", errors.length === 0, errors.join(" | "));

await browser.close();
await server.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log("\nok — the browser gives the same answer as Node, and the chips behave.\n");
