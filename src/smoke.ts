/**
 * `pnpm smoke` — the app's one runnable check, in a real browser.
 *
 * `pnpm sql` proves the compiler returns the right number under Node. This proves the same query
 * returns the same number after going through duckdb-wasm, React and the URL — which is the part
 * no amount of type-checking can tell you, and the part that was shipped unverified once already.
 *
 * It drives the Chrome that is already installed (CHROME_PATH overrides), so there is no
 * second browser to download. SMOKE_PORT moves the preview server off 4173.
 */
import { existsSync } from "node:fs";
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

const server = await preview({ preview: { port: Number(process.env.SMOKE_PORT ?? 4173), strictPort: true } });
const base = server.resolvedUrls!.local[0]!;
// ponytail: --no-sandbox only on CI, where the runner is a throwaway container; locally Chrome keeps its sandbox.
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
const page = await browser.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(String((e as Error).message ?? e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

/** Waits for the selector, or prints what the page said instead and stops. */
const wait = (sel: string) =>
  page.waitForSelector(sel, { timeout: 60_000 }).catch(async () => {
    console.error(`\nnothing matched ${sel}. The page said:\n${await page.$eval("body", (e) => e.innerText)}\n`);
    await browser.close();
    await server.close();
    process.exit(1);
  });
const digits = (s: string | undefined) => s?.replace(/,/g, "");
/** A fresh page per link: a hash-only goto is a same-document navigation, and a check could read the last answer. */
const open = async (url: string) => { await page.goto("about:blank"); await page.goto(url); };

/** The stat line, keyed by the labels the user actually sees. */
const statLine = async () => {
  await wait(".stat dl");
  return page.$$eval(".stat dl > div", (ds) =>
    Object.fromEntries(ds.map((d) => [d.querySelector("dt")!.textContent!, d.querySelector("dd")!.textContent!])));
};
/** The ranked table's whole first row, keyed by its column headings. */
const firstRow = async () => {
  await wait(".answer > .scroll table tbody tr");
  return page.$$eval(".answer > .scroll table", ([t]) => {
    const head = [...t!.querySelectorAll("thead th")].map((h) => h.textContent!);
    const cells = [...t!.querySelectorAll("tbody tr:first-child td")].map((c) => c.textContent!);
    return Object.fromEntries(head.map((h, i) => [h, cells[i]!]));
  });
};
const typeAndAsk = async (text: string) => {
  await page.goto(base);
  await wait(".ask input");
  await page.type(".ask input", text);
  await page.keyboard.press("Enter");
};

// ── the four views, one each: chosen by the rows, never by the classifier ───────────────────
// One row -> a stat line. The same question `pnpm sql` runs, all the way through the browser.
await open(base + link({ filters: { batter: [KOHLI], bowler_arm: "left", bowler_kind: "pace" } }));
const kohli = await statLine();
check("one row is a stat line, and matches Node", digits(kohli.runs) === "1437" && !(await page.$(".answer > .scroll")),
  `runs=${kohli.runs}, expected 1437`);
check("the answer says what one row means",
  (await page.$eval(".count", (e) => e.textContent!)).includes("everything that matched"));

// Beside it, the same question season by season: a chart under the stat line.
await wait(".stat ~ .chart .bar");
check("a stat line draws its seasons underneath", (await page.$$(".chart .bar")).length === 19);

// Rows keyed by season -> a chart, one bar per season played. The link is written the old way, as
// `groupBy: "season"`, which must still open on the same answer now that it is `bySeason`.
await open(base + link({ filters: { batter: [KOHLI] }, groupBy: "season" as never }));
await wait(".chart .bar");
const bars = await page.$$eval(".chart .bar", (ps) => ps.length);
const y2016 = await page.$eval('.chart [data-season="2016"]', (g) => g.getAttribute("data-value"));
check("rows keyed by season are a chart", bars === 19 && y2016 === "973", `${bars} bars, 2016 = ${y2016}, expected 19 and 973`);
// Drawn, not just labelled: once the bars have grown, the tallest one on screen is 2016's. An SVG
// drawn at a stale width once kept the right data-value on bars that stood over the wrong season.
await new Promise((r) => setTimeout(r, 600));
const tallest = await page.$$eval(".chart .bar", (bs) => bs
  .map((b) => ({ season: b.closest("li")!.dataset.season, h: b.getBoundingClientRect().height }))
  .sort((a, b) => b.h - a.h)[0]!.season);
check("the tallest bar stands over its season", tallest === "2016", `tallest bar is over ${tallest}`);

// A rate by season is a line, not bars: nineteen dots, and no bar anywhere.
await open(base + link({ filters: { batter: [KOHLI] }, bySeason: true, metric: "strike_rate" }));
await wait(".chart.is-line .dot");
const line = await page.$$eval(".chart .dot", (ds) => ds.length);
const sr2016 = await page.$eval('.chart [data-season="2016"]', (g) => g.getAttribute("data-value"));
check("a rate by season is a line", line === 19 && sr2016 === "152.03" && !(await page.$(".chart .bar")),
  `${line} dots, 2016 = ${sr2016}, expected 19 and 152.03`);

// Two batters season by season -> two lines, in the order they were named, and their totals below.
// Reported: this came back as one pooled line, because `groupBy` could hold only one of the two.
await open(base + link({ filters: { batter: [KOHLI, ROHIT] }, groupBy: "batter", metric: "strike_rate", bySeason: true }));
await wait(".chart.is-many .dot");
const lines = await page.$$eval(".chart .line path", (ps) => ps.map((p) => p.getAttribute("data-s")));
const kohli16 = await page.$eval('.chart [data-season="2016"] .values b[data-s="0"]', (b) => b.textContent);
const key = await page.$$eval(".chart .key span", (ss) => ss.map((x) => x.textContent));
check("two batters by season are two lines, and their totals",
  lines.join() === "0,1" && kohli16 === "152.03" && key.join() === "V Kohli,RG Sharma" && Boolean(await page.$(".together .versus")),
  `lines ${lines.join()}, Kohli 2016 ${kohli16}, key ${key.join(" / ")}`);

// Two named rows, no top-N -> the comparison: a radar and the numbers, in the order they were named.
await open(base + link({ filters: { batter: [KOHLI, ROHIT] }, groupBy: "batter", metric: "strike_rate" }));
await wait(".compare .radar .series");
const names = await page.$$eval(".versus thead th[data-s]", (hs) => hs.map((h) => h.textContent));
const runs = await page.$$eval(".versus tbody tr", (rs) => [...rs.find((r) => r.querySelector("th")!.textContent === "runs")!
  .querySelectorAll("td")].map((d) => d.textContent!.replace(/,/g, "")));
check("two named rows are a comparison, in the order they were named",
  (await page.$$(".radar .series")).length === 2 && names.join() === "V Kohli,RG Sharma" && runs.join() === "9336,7329",
  `${names.join(" / ")}, runs ${runs.join(" / ")}`);
await wait(".compare ~ .chart .dot");
check("a comparison draws its seasons underneath", (await page.$$(".compare ~ .chart .line path")).length === 2);

// Up to five named players share one chart, a colour each, in the order they were named.
const SIX = [KOHLI, ROHIT, "4a8a2e3b", "dcce6f09", "1dc12ab9", "c4487b84"];
await open(base + link({ filters: { batter: SIX.slice(0, 5) }, groupBy: "batter", metric: "strike_rate", bySeason: true }));
await wait(".chart.is-many .dot");
const five = await page.$$eval(".chart.is-many .line path", (ps) => ps.map((p) => p.getAttribute("data-s")));
const fiveKey = await page.$$eval(".chart .key span", (ss) => ss.map((x) => x.textContent));
check("five batters by season are five lines, a colour each, in the order they were named",
  five.join() === "0,1,2,3,4" && fiveKey.join() === "V Kohli,RG Sharma,MS Dhoni,DA Warner,SK Raina",
  `lines ${five.join()}, key ${fiveKey.join(" / ")}`);
await open(base + link({ filters: { batter: SIX.slice(0, 5) }, groupBy: "batter", metric: null }));
await wait(".compare .radar .series");
check("five named batters are one radar with five shapes",
  (await page.$$(".radar .series[data-s]")).length === 5 && !(await page.$(".compare.is-panels")));

// Past five, a panel each on one scale, not a sixth colour and not a table.
await open(base + link({ filters: { batter: SIX }, groupBy: "batter", metric: "strike_rate", bySeason: true }));
await wait(".chart.is-panels .panel .dot");
const panels = await page.$$eval(".chart.is-panels .panel", (ps) => ps.map((p) => p.querySelector("h4")!.textContent));
const own = await page.$$eval(".chart.is-panels .panel .line path:not(.ghost)", (ps) => ps.length);
const k16 = await page.$eval('.chart.is-panels .panel [data-season="2016"]', (g) => g.getAttribute("data-value"));
check("six batters by season are six panels, in the order they were named",
  panels.join() === "V Kohli,RG Sharma,MS Dhoni,DA Warner,SK Raina,AB de Villiers" && own === 6 && k16 === "152.03",
  `${panels.join(" / ")}, ${own} lines, Kohli 2016 ${k16}`);
await open(base + link({ filters: { batter: SIX }, groupBy: "batter", metric: null }));
await wait(".compare.is-panels .radar .series");
check("six named batters are a comparison with a radar each",
  (await page.$$(".radars .radar")).length === 6 && (await page.$$(".versus thead th.name")).length === 6);

// A head-to-head is a pie of the matches, leading its numbers: 20 to CSK, 21 to MI, no washouts.
await open(base + link({ filters: { team: ["Chennai Super Kings"], opponent: ["Mumbai Indians"] } }));
await wait(".record .donut .part");
const slices = await page.$$eval(".record li", (ls) => ls.map((l) => `${l.querySelector("span")!.textContent} ${l.querySelector("b")!.textContent}`));
check("a head-to-head leads with its pie", slices.join() === "Chennai Super Kings won 20,Mumbai Indians won 21" &&
  (await page.$$(".record .donut .part")).length === 2, slices.join(" / "));

// A short ranked list is drawn as bars above the table: the record innings, each season's leader.
await open(base + link({ groupBy: "player_innings", metric: "runs", limit: 10, having: { metric: "balls_faced", min: 10 } }));
await wait(".hbars li");
const record = await page.$$eval(".hbars li", (ls) => ls.map((l) => `${l.querySelector(".who")!.firstChild!.textContent} ${l.querySelector("b")!.textContent}`));
check("the highest scores are bars, Gayle's 175 first", record.length === 10 && record[0] === "CH Gayle 175", record[0]);
// Reported: "v Royal Challengers Bengaluru · 2…" — a long opponent must give way before the season.
const clipped = await page.$$eval(".hbars .who", (ws) => ws.filter((w) => {
  const when = w.querySelector(".when")?.getBoundingClientRect();
  return when && when.right > w.getBoundingClientRect().right + 0.5;
}).map((w) => w.textContent));
check("every record innings shows its season", clipped.length === 0, clipped.join(" / "));
await open(base + link({ groupBy: "batter", metric: "runs", bySeason: true, limit: 1 }));
await wait(".hbars li");
const caps = await page.$$eval(".hbars li", (ls) => ls.map((l) => l.textContent!));
check("each season's leader is a bar per season", caps.length === 19 && caps.includes("2016V Kohli973"),
  `${caps.length} bars, ${caps.find((c) => c.startsWith("2016"))}`);

// Anything else -> the ranked table. Level on 38 sixes, Klaasen and Kohli break by name.
await open(base + link({ filters: { season: [2024] }, groupBy: "batter", metric: "sixes", limit: 10 }));
const top = await firstRow();
const rows = await page.$$eval(".answer > .scroll tbody tr", (r) =>
  r.map((x) => [...x.querySelectorAll("td")].slice(0, 2).map((c) => c.textContent).join(" ")));
check("a leaderboard is the ranked table", top["#"] === "1" && top.batter === "Abhishek Sharma" && top.sixes === "42" &&
  rows.length === 10 && rows[1] === "2 H Klaasen" && rows[2] === "2 V Kohli",
  `${JSON.stringify(top)}, ${rows.length} rows, then ${rows[1]} / ${rows[2]}`);

// A heading re-ranks the table through the query — the chip follows — and again turns it round.
await page.click('.answer > .scroll th button[title="rank by runs"]');
await page.waitForFunction(() => document.querySelector("th.sorted")?.textContent?.startsWith("runs"), { timeout: 10_000 }).catch(() => {});
const chip = await page.$eval('[data-chip="metric"] select', (e) => (e as HTMLSelectElement).value);
const byRuns = (await firstRow()).batter;
await page.click('.answer > .scroll th.sorted button');
await page.waitForFunction(() => document.querySelector('[data-chip="dir"]'), { timeout: 10_000 }).catch(() => {});
const order = await page.$eval('[data-chip="dir"] select', (e) => (e as HTMLSelectElement).value).catch(() => "none");
check("a table heading re-ranks through the chips, and again turns it round",
  chip === "runs" && byRuns === "V Kohli" && order === "asc", `chip ${chip}, first ${byRuns}, order ${order}`);

// The best bowler against Kohli, over at least ten balls — never the man who bowled him one dot.
// Through the example, which builds it the way a chip or the text box does.
await open(base);
await wait(".examples button");
await page.click(".examples li:nth-child(3) button");
const tough = await firstRow();
check("a named batter's opponents are ranked by his strike rate, with a floor",
  tough.bowler === "Azhar Mahmood" && Number(tough["balls faced"]) >= 10 && Boolean(await page.$('[data-chip="at least"]')),
  JSON.stringify(tough));

// ── the same question, typed — through the real classifier, from a real browser origin ────────
// Typed before the data is in, so it also proves the question waits rather than being dropped.
await typeAndAsk("Virat Kohli vs left-arm pacers");
const typed = await statLine();
check("typing it gives the same answer", digits(typed.runs) === "1437",
  `runs=${typed.runs}${await page.$(".hint[role=status]") ? " — the model was unreachable" : ""}`);

// ── what the text box declines, and what it admits it did not use ────────────────────────────
// A head-to-head answers now: CSK's record with MI, 41 matches — the number the match table gives.
await typeAndAsk("CSK vs MI head to head");
const h2h = await statLine();
check("a head-to-head is a team against an opponent", digits(h2h.matches) === "41" && digits(h2h.wins) === "20",
  `matches ${h2h.matches}, wins ${h2h.wins}`);
// The best figures are a list of single spells, ranked by wickets and then by fewer runs.
await open(base + link({ groupBy: "player_innings", metric: "wickets", limit: 10 }));
const spell = await firstRow();
check("the best figures are single spells, 6/12 first",
  spell.bowler === "AS Joseph" && spell.wickets === "6" && spell["runs conceded"] === "12", JSON.stringify(spell));
await typeAndAsk("Kohly vs spin");
await page.waitForFunction(() => document.body.innerText.includes("Kohly"), { timeout: 60_000 }).catch(() => {});
check("a misspelt name is admitted, not pooled silently",
  (await page.$$eval(".hint", (hs) => hs.map((h) => h.textContent).join(" "))).includes("ask about Virat Kohli"));

// ── a hand-edited link declines out loud instead of crashing the render ──────────────────────
await open(base + `#${encodeURIComponent(JSON.stringify({ filters: { batter: "x" }, metric: "nope" }))}`);
await wait(".decline");
check("a broken link declines", (await page.$eval(".decline", (e) => e.textContent!)).includes("not in the vocabulary"));

// ── the keyboard path to the text box ────────────────────────────────────────────────────────
await page.goto(base);
await wait(".builder");
await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
await page.keyboard.press("/");
check('"/" reaches the text box', await page.evaluate(() => document.activeElement?.getAttribute("name") === "q"));

// ── the logo starts over without a reload, and the theme sticks ──────────────────────────────
// A reload repainted the page white before the stylesheet landed; the logo no longer reloads.
await open(base + link({ filters: { batter: [KOHLI] } }));
await wait(".stat");
await page.evaluate(() => { (window as unknown as { alive: boolean }).alive = true; });
await page.click(".brand");
await wait(".empty");
check("the logo clears the question without reloading",
  await page.evaluate(() => (window as unknown as { alive?: boolean }).alive === true && location.href === location.origin + "/"));
const before = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
await page.click(".theme");
await page.waitForFunction((b) => getComputedStyle(document.body).backgroundColor !== b, { timeout: 5_000 }, before).catch(() => {});
await page.reload();
await wait(".builder");
check("the theme toggle flips the page and survives a reload",
  await page.evaluate((b) => getComputedStyle(document.body).backgroundColor !== b && localStorage.getItem("theme") !== null, before));
await page.evaluate(() => localStorage.removeItem("theme"));

// ── the search a person actually types ───────────────────────────────────────────────────────
// Somebody else's chip, because a batter already chosen is correctly not offered again.
await open(base + link({ filters: { batter: [ROHIT] } }));
await wait('[data-chip="batter"] [role="combobox"]');
for (const typed of ["Virat Kohli", "Sooryavanshi", "Suryavanshi", "Yuzvendra"]) {
  await page.$eval('[data-chip="batter"] [role="combobox"]', (e) => (e as HTMLInputElement).focus());
  await page.keyboard.type(typed);
  await page.waitForSelector('[role="option"]', { timeout: 3_000 }).catch(() => {});
  const offered = await page.$$eval('[role="listbox"] [role="option"]', (os) => os.map((o) => o.textContent!)).catch(() => []);
  // Clear it the way a person does, so the next name starts from nothing.
  await page.$eval('[data-chip="batter"] [role="combobox"]', (e) => (e as HTMLInputElement).select());
  await page.keyboard.press("Backspace");
  check(`"${typed}" is findable`, offered.length > 0, "nothing offered");
  await page.keyboard.press("Escape");
}
// Picking a second batter from the chip splits them — a line each, not one pooled line.
await open(base + link({ filters: { batter: [KOHLI] }, bySeason: true, metric: "strike_rate" }));
await wait('[data-chip="batter"] [role="combobox"]');
await page.click('[data-chip="batter"] [role="combobox"]');
await page.keyboard.type("rohi");
await page.waitForSelector('[role="option"]', { timeout: 3_000 }).catch(() => {});
await page.keyboard.press("ArrowDown");
await page.keyboard.press("ArrowUp");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelectorAll(".chart .line path").length === 2, { timeout: 10_000 }).catch(() => {});
check("a second batter from the chip is a second line",
  (await page.$$(".chart .line path")).length === 2 && Boolean(await page.$('[data-chip="groupBy"]')) &&
  (await page.$eval('[data-chip="batter"] [role="combobox"]', (e) => (e as HTMLInputElement).value)) === "");

// ── an example says itself in the text box ───────────────────────────────────────────────────
await page.goto(base);
await wait(".examples button");
await page.click(".examples li:nth-child(2) button");
await wait(".chart");
check("an example fills the text box with its question",
  (await page.$eval(".ask input", (e) => (e as HTMLInputElement).value)) === "Kohli vs Rohit strike rate over the seasons");

// ── a question being read holds the answer's place instead of leaving the last answer under it ──
// The classifier is held for two seconds. During the wait the old numbers must be gone and the
// skeleton there; after it, the new answer and no skeleton. A chip edit answers in milliseconds
// and must never show the skeleton at all.
await open(base + link({ filters: { batter: [KOHLI] } }));
const oldRuns = (await statLine()).runs!;
await page.setRequestInterception(true);
const slow = (r: import("puppeteer-core").HTTPRequest) =>
  r.url().includes("classifier.dev") ? void setTimeout(() => r.continue().catch(() => {}), 2_000) : void r.continue().catch(() => {});
page.on("request", slow);
await page.type(".ask input", "CSK vs MI head to head");
await page.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 700));
const during = await page.evaluate((old) => ({
  skeleton: Boolean(document.querySelector(".sk")), answer: Boolean(document.querySelector(".answer")),
  old: document.querySelector(".answer-area")!.textContent!.includes(old),
}), oldRuns);
check("while a question is read, a skeleton holds the answer's place and the old answer is gone",
  during.skeleton && !during.answer && !during.old, JSON.stringify(during));
await page.waitForFunction(() => document.querySelector(".stat h2")?.textContent?.includes("Chennai"), { timeout: 30_000 }).catch(() => {});
await page.waitForFunction(() => !document.querySelector(".sk"), { timeout: 5_000 }).catch(() => {});
check("then the new answer replaces it", !(await page.$(".sk")) && digits((await statLine()).matches) === "41");
page.off("request", slow);
await page.setRequestInterception(false);

await open(base + link({ filters: { season: [2024] }, groupBy: "batter", metric: "sixes", limit: 10 }));
await firstRow();
await page.evaluate(() => {
  const w = window as unknown as { sawSkeleton: boolean };
  w.sawSkeleton = false;
  new MutationObserver(() => { if (document.querySelector(".sk")) w.sawSkeleton = true; })
    .observe(document.body, { childList: true, subtree: true });
});
await page.select('[data-chip="metric"] select', "runs");
await page.waitForFunction(() => document.querySelector("th.sorted")?.textContent?.startsWith("runs"), { timeout: 10_000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 400));
check("a chip edit never shows the skeleton", !(await page.evaluate(() => (window as unknown as { sawSkeleton: boolean }).sawSkeleton)));

// ── two batters in one chip are pooled, say so, and can be split ─────────────────────────────
await open(base + link({ filters: { batter: [KOHLI, ROHIT] } }));
await wait(".hint button");
await wait(".answer");
check("a pooled chip admits it", (await page.$eval(".hint", (e) => e.textContent!)).includes("added together"));
const pooledFirst = Boolean(await page.$(".stat"));
// A DOM click, not a mouse one: on a slow runner the chips above are still animating in, the hint
// moves under the pointer, and the click lands beside the button (failed in CI once, 2026-12-11).
await page.$eval(".hint button", (b) => (b as HTMLButtonElement).click());
await page.waitForFunction(() => document.querySelectorAll(".versus thead th[data-s]").length === 2, { timeout: 30_000 })
  .catch(() => {});
const after = await page.$$eval(".versus thead th[data-s]", (r) => r.length);
check("splitting turns one stat line into a side-by-side", pooledFirst && after === 2, `stat line ${pooledFirst}, then ${after} series`);

// Every answer can be reported. Opened, never sent: the form belongs to the owner.
await open(base + link({ filters: { batter: [KOHLI] } }));
await wait(".report button");
await page.click(".report button");
check("an answer can be reported", Boolean(await page.$(".report.open input")));

// ── sharing: an answer can be shared, and what is posted says only what the rows say ─────────
// A desktop without a share sheet copies the link. Headless Chrome may have one, so take it away.
await browser.defaultBrowserContext().overridePermissions(new URL(base).origin, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
await page.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, "share", { value: undefined }));
const BUMRAH = "462411b3";
await open(base + link({ filters: { batter: [KOHLI], bowler: [BUMRAH] } }));
await wait(".share button.act");
check("the share button renders on an answer", Boolean(await page.$(".share button.act")));
await page.click(".share button.act");
await page.waitForFunction(() => document.querySelector(".share [role=status]")?.textContent === "Link copied", { timeout: 5_000 }).catch(() => {});
const copied = await page.evaluate(() => navigator.clipboard.readText().then((t) => t === location.href && t.includes("?batter=")));
check("with no share sheet, Share copies the link and says so",
  copied && (await page.$eval(".share [role=status]", (e) => e.textContent)) === "Link copied");
const intent = new URL(await page.$eval(".share a.act", (a) => (a as HTMLAnchorElement).href));
const where = await page.evaluate(() => location.href);
check("Post on X carries the verdict and the encoded link",
  intent.origin + intent.pathname === "https://x.com/intent/post" && intent.searchParams.get("url") === where &&
  intent.searchParams.get("text") === "Virat Kohli vs Jasprit Bumrah: 159 runs, 108 balls faced, 5 dismissals, strike rate 147.22. Reviewed on Fan DRS" &&
  (await page.$eval(".share a.act", (a) => a.getAttribute("target"))) === "_blank", intent.search);
// X takes no image from a link, so Post on X puts a picture of the answer on the clipboard. Kept
// off the network: the link goes nowhere, and the click still copies. A blank picture is a few KB.
await page.$eval(".share a.act", (a) => a.setAttribute("href", "about:blank"));
await page.click(".share a.act");
await page.bringToFront();
await page.waitForFunction(() => document.querySelector(".share .paste")?.textContent?.startsWith("Picture copied"), { timeout: 10_000 }).catch(() => {});
const pictured = await page.evaluate(async () => {
  const item = (await navigator.clipboard.read()).find((i) => i.types.includes("image/png"));
  if (!item) return null;
  const png = await item.getType("image/png"), bitmap = await createImageBitmap(png);
  return { bytes: png.size, width: bitmap.width };
}).catch((e) => String(e));
check("Post on X copies a picture of the answer, and says to paste it", typeof pictured === "object" && pictured !== null &&
  pictured.width === 1760 && pictured.bytes > 50_000 &&
  Boolean(await page.$eval(".share .paste", (e) => e.textContent?.startsWith("Picture copied"))), JSON.stringify(pictured));
for (const p of await browser.pages()) if (p !== page) await p.close();
// The address is short and readable: an old hash link opens and is rewritten to it, a new one opens
// on the same answer, and a name nobody has declines rather than being dropped.
const SHORT = base + "?batter=virat-kohli&bowler=jasprit-bumrah";
check("the link is the short form, and Post on X carries it", where === SHORT && intent.searchParams.get("url") === SHORT, where);
await open(SHORT);
const named = await statLine();
check("a link that names players opens their answer", digits(named.runs) === "159" && digits(named["balls faced"]) === "108", JSON.stringify(named));
await open(base + "?batter=virat-kolhi&bowler=jasprit-bumrah");
await wait(".decline");
check("a name nobody has declines, naming it",
  (await page.$eval(".decline", (e) => e.textContent!)).includes("virat-kolhi") && !(await page.$(".stat")));
// A ranked list names its first row, with the number that row shows.
await open(base + link({ groupBy: "batter", metric: "sixes", limit: 10 }));
const gayle = await firstRow();
await wait(".share a.act");
const said = new URL(await page.$eval(".share a.act", (a) => (a as HTMLAnchorElement).href)).searchParams.get("text");
check("a leaderboard's post names its leader and his number",
  said === `Most sixes in the IPL: Chris Gayle, ${gayle.sixes}. Reviewed on Fan DRS`, `${said} / ${gayle.sixes}`);
// A chart has no sentence worth the name, so it posts no number at all.
await open(base + link({ filters: { batter: [KOHLI] }, bySeason: true }));
await wait(".share a.act");
check("a chart's post carries no number it cannot stand behind",
  !/\d/.test(new URL(await page.$eval(".share a.act", (a) => (a as HTMLAnchorElement).href)).searchParams.get("text")!));

// ── the link preview, in the page and in the files ───────────────────────────────────────────
const meta = (sel: string) => page.$eval(sel, (e) => e.getAttribute("content")).catch(() => null);
check("the page has its link-preview tags",
  (await meta('meta[property="og:image"]')) === "https://fan-drs.adeshgg.in/og.png" &&
  (await meta('meta[name="twitter:card"]')) === "summary_large_image" &&
  existsSync("public/og.png") && existsSync("public/robots.txt") && existsSync("public/sitemap.xml"));

check("no console errors", errors.length === 0, errors.join(" | "));

await browser.close();
await server.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log("\nok — the browser gives the same answer as Node, and the chips behave.\n");
