/**
 * The deterministic layer — everything the classifier should NEVER see.
 *
 * Two jobs, both pure and free:
 *   1. MASK entities. 804 IPL players exceed any choice-option limit, and a gazetteer over a small
 *      static universe already beats a model at this. Masking also makes the classifier's job
 *      strictly easier: it never needs to know who Bumrah is, only that a <PLAYER> sits on the
 *      bowling side of an opponent cue.
 *   2. EXTRACT numerics. Seasons, over windows, batting positions, qualifier floors and top-N are
 *      regex work, promoted here to the primary extractor.
 *
 * The player gazetteer is the data itself (`People`, read out of the Parquet), not a list typed in
 * here: a name missing from it does not fail, it vanishes, and "Suryakumar Yadav against spin"
 * quietly becomes every batter against spin. Its check is the lexer half of `pnpm corpus`.
 */
import type { MetricFamily, MetricId, Phase } from "./query";

/** Latest season present in the dataset. Everything relative ("this season") anchors to this. */
export const LATEST_SEASON = 2026;
export const EARLIEST_SEASON = 2008;

/**
 * Every name a player goes by in the data — the Wikipedia title and the Cricsheet scorecard name —
 * to their person id, or to null when two people share it. Null is never guessed at.
 */
export type People = Record<string, string | null>;

/** What people call someone that the data cannot know. Each must resolve to a name in `People`. */
const SHORT_FORMS: Record<string, string> = {
  kohli: "Virat Kohli", virat: "Virat Kohli", rohit: "Rohit Sharma", dhoni: "MS Dhoni",
  warner: "David Warner", gayle: "Chris Gayle", raina: "Suresh Raina", rayudu: "Ambati Rayudu",
  russell: "Andre Russell", maxwell: "Glenn Maxwell", bumrah: "Jasprit Bumrah",
  chahal: "Yuzvendra Chahal", rashid: "Rashid Khan", starc: "Mitchell Starc",
  ashwin: "Ravichandran Ashwin", jadeja: "Ravindra Jadeja", pant: "Rishabh Pant",
  dhawan: "Shikhar Dhawan", narine: "Sunil Narine", pollard: "Kieron Pollard",
  malinga: "Lasith Malinga", samson: "Sanju Samson", buttler: "Jos Buttler", boult: "Trent Boult",
  rabada: "Kagiso Rabada", cummins: "Pat Cummins", shami: "Mohammed Shami", siraj: "Mohammed Siraj",
  gill: "Shubman Gill", sehwag: "Virender Sehwag", tendulkar: "Sachin Tendulkar",
  gilchrist: "Adam Gilchrist",
  // What fans call them. Only names no other word in a question can be: "sky" is Suryakumar, "ash"
  // is left out because it is Ashwin and Ashton Turner both. "kl" is KL Rahul; the data also holds
  // a KL Nagarkoti, whom nobody calls that.
  sky: "Suryakumar Yadav", abd: "AB de Villiers", "mr 360": "AB de Villiers", thala: "MS Dhoni",
  mahi: "MS Dhoni", msd: "MS Dhoni", hitman: "Rohit Sharma", jaddu: "Ravindra Jadeja",
  bhuvi: "Bhuvneshwar Kumar", gabbar: "Shikhar Dhawan", "universe boss": "Chris Gayle",
  maxi: "Glenn Maxwell", russ: "Andre Russell", yuzi: "Yuzvendra Chahal", kl: "KL Rahul",
  dk: "Dinesh Karthik", jos: "Jos Buttler", "king kohli": "Virat Kohli", chiku: "Virat Kohli",
  nkr: "Nitish Kumar Reddy", stokesy: "Ben Stokes", hettie: "Shimron Hetmyer",
};

/**
 * A first name or surname that only one player has is enough on its own — "Jaiswal", "Klaasen" —
 * unless it is also a word a question might use. Unique IPL surnames include More, Head, Deep,
 * White and Hope, and "more than 500 balls" must not be about Kiran More. The full name still works.
 */
const NOT_A_NAME = new Set([
  "auk", "baby", "basil", "blessing", "bond", "brook", "butt", "cutting", "deep", "dole", "dunk",
  "harsh", "head", "hinge", "holder", "hope", "junior", "lad", "little", "love", "more", "pat",
  "price", "prince", "ray", "rob", "root", "rusty", "salt", "tare", "wade", "white",
]);

/** Needle (lower-cased) -> the player it names. Built once per `People`. */
const gazetteers = new WeakMap<People, Map<string, { canonical: string; id: string }>>();
function gazetteer(people: People) {
  const hit = gazetteers.get(people);
  if (hit) return hit;
  // The longest name a person goes by is the one to show: "Virat Kohli" over "V Kohli".
  const canonical = new Map<string, string>();
  for (const [name, id] of Object.entries(people))
    if (id && name.length > (canonical.get(id)?.length ?? 0)) canonical.set(id, name);
  const out = new Map<string, { canonical: string; id: string }>();
  for (const [name, id] of Object.entries(people))
    if (id) out.set(name.toLowerCase(), { canonical: canonical.get(id)!, id });
  for (const [short, name] of Object.entries(SHORT_FORMS)) {
    const id = people[name];
    if (id && !out.has(short)) out.set(short, { canonical: canonical.get(id)!, id });
  }
  // A shared name makes its own words shared too: "Harmeet" must not pick one of the two.
  const owners = new Map<string, Set<string | null>>();
  for (const [name, id] of Object.entries(people)) {
    const t = name.toLowerCase().split(" ");
    for (const w of new Set([t[0]!, t.at(-1)!]))
      if (w.length >= 3 && !NOT_A_NAME.has(w)) (owners.get(w) ?? owners.set(w, new Set()).get(w)!).add(id);
  }
  for (const [w, ids] of owners) {
    const [id] = ids;
    if (id && ids.size === 1 && !out.has(w)) out.set(w, { canonical: canonical.get(id)!, id });
  }
  gazetteers.set(people, out);
  return out;
}

/** All 15 franchises, their old names, and what people call them. Value = the canonical name. */
const FRANCHISES: Record<string, string> = {
  csk: "Chennai Super Kings", mi: "Mumbai Indians", rcb: "Royal Challengers Bengaluru",
  kkr: "Kolkata Knight Riders", srh: "Sunrisers Hyderabad", dc: "Delhi Capitals",
  rr: "Rajasthan Royals", pbks: "Punjab Kings", gt: "Gujarat Titans", lsg: "Lucknow Super Giants",
  kxip: "Punjab Kings", "kings xi punjab": "Punjab Kings", "delhi daredevils": "Delhi Capitals",
  "royal challengers bangalore": "Royal Challengers Bengaluru",
  "rising pune supergiants": "Rising Pune Supergiant",
  ...Object.fromEntries([
    "Chennai Super Kings", "Deccan Chargers", "Delhi Capitals", "Gujarat Lions", "Gujarat Titans",
    "Kochi Tuskers Kerala", "Kolkata Knight Riders", "Lucknow Super Giants", "Mumbai Indians",
    "Pune Warriors", "Punjab Kings", "Rajasthan Royals", "Rising Pune Supergiant",
    "Royal Challengers Bengaluru", "Sunrisers Hyderabad",
  ].map((t) => [t.toLowerCase(), t])),
};

/**
 * All 36 grounds as the ETL names them, and what people call them. A city stands in for its ground
 * only when it has one IPL ground and names no franchise: "in Dubai" is a place, "for Chennai" is a
 * team, and Mumbai has had three grounds.
 */
const GROUNDS: Record<string, string[]> = {
  "Wankhede Stadium": ["wankhede"], "Eden Gardens": ["eden"],
  "M Chinnaswamy Stadium": ["chinnaswamy", "chinnaswamy stadium"],
  "Arun Jaitley Stadium": ["kotla", "feroz shah kotla", "arun jaitley"],
  "MA Chidambaram Stadium": ["chepauk", "chidambaram"],
  "Rajiv Gandhi International Stadium": ["uppal", "rajiv gandhi stadium"],
  "Sawai Mansingh Stadium": ["sawai mansingh", "sms stadium"],
  "Punjab Cricket Association IS Bindra Stadium": ["mohali", "pca stadium", "is bindra"],
  "Narendra Modi Stadium": ["motera", "narendra modi"], "Maharashtra Cricket Association Stadium": ["mca stadium", "gahunje"],
  "Dubai International Cricket Stadium": ["dubai"], "Zayed Cricket Stadium": ["abu dhabi", "sheikh zayed", "zayed"],
  "Dr DY Patil Sports Academy": ["dy patil"], "Bharat Ratna Shri Atal Bihari Vajpayee Ekana Cricket Stadium": ["ekana"],
  "Sharjah Cricket Stadium": ["sharjah"], "Brabourne Stadium": ["brabourne"],
  "Himachal Pradesh Cricket Association Stadium": ["dharamsala", "dharamshala", "hpca"],
  "Maharaja Yadavindra Singh International Cricket Stadium": ["mullanpur"],
  "Dr Y S Rajasekhara Reddy ACA-VDCA Cricket Stadium": ["vizag", "visakhapatnam"],
  "Kingsmead": ["durban"], "SuperSport Park": ["centurion"], "Saurashtra Cricket Association Stadium": ["rajkot"],
  "Holkar Cricket Stadium": ["holkar", "indore"], "Barsapara Cricket Stadium": ["barsapara", "guwahati"],
  "Shaheed Veer Narayan Singh International Stadium": ["raipur"], "New Wanderers Stadium": ["wanderers", "johannesburg"],
  "JSCA International Stadium Complex": ["ranchi"], "Barabati Stadium": ["barabati", "cuttack"],
  "St George's Park": ["port elizabeth", "gqeberha"], "Newlands": ["cape town"], "Nehru Stadium": [],
  "Green Park": ["kanpur"], "Vidarbha Cricket Association Stadium": ["nagpur"],
  "De Beers Diamond Oval": ["kimberley"], "Buffalo Park": ["east london"], "OUTsurance Oval": ["bloemfontein"],
};
const VENUES: Record<string, string> = Object.fromEntries(Object.entries(GROUNDS)
  .flatMap(([g, aka]) => [g, ...aka].map((a) => [a.toLowerCase(), g])));

/**
 * `id` is what the filter holds: a person id, or a franchise's or ground's canonical name. A
 * franchise just after "against", "vs" or "facing" is the side played against — `opponent` — and
 * any other is the subject's own: "Kohli against CSK", "CSK vs MI", "most runs for RCB".
 */
export interface Mention {
  text: string; canonical: string; id: string; kind: "player" | "franchise" | "venue"; placeholder: string;
  side?: "team" | "opponent";
}
export interface Masked { masked: string; mentions: Mention[] }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A franchise just after "against" or "vs" is the side played against. Except that "Pant for DC vs
 * LSG" and "Samson for CSK 2023 vs RR 2025" put two sides he played FOR on either side of the vs:
 * a team already introduced by "for" makes the next one his too.
 */
function sideOf(question: string, h: { start: number }, earlier: { start: number; end: number; kind: string }[]) {
  if (!/\b(?:against|vs\.?|v|versus|facing|playing)\s+(?:the\s+)?$/i.test(question.slice(0, h.start))) return "team";
  const p = earlier.filter((e) => e.kind === "franchise").at(-1);
  const forP = p && /\bfor\s+(?:the\s+)?$/i.test(question.slice(0, p.start));
  return forP && /^[\s\d,]*(?:vs\.?|versus|v)\s+(?:the\s+)?$/i.test(question.slice(p.end, h.start)) ? "team" : "opponent";
}

/**
 * Replace every recognised player/franchise mention with a positional placeholder.
 *
 * Two passes, because numbering must follow the SENTENCE, not the match order: "Compare Raina and
 * Rayudu" has to yield <PLAYER_1>=Raina. Longest needle wins an overlap, so "Rohit Sharma" beats
 * the bare "rohit" short form.
 */
export function maskEntities(question: string, people: People): Masked {
  const needles: { pattern: string; canonical: string; id: string; kind: Mention["kind"] }[] = [
    ...[...gazetteer(people)].map(([k, v]) => ({ pattern: k, ...v, kind: "player" as const })),
    ...Object.entries(FRANCHISES).map(([k, v]) => ({ pattern: k, canonical: v, id: v, kind: "franchise" as const })),
    ...Object.entries(VENUES).map(([k, v]) => ({ pattern: k, canonical: v, id: v, kind: "venue" as const })),
  ].sort((a, b) => b.pattern.length - a.pattern.length);

  // pass 1 — find every match, keeping the longest at each overlapping span
  type Hit = { start: number; end: number; text: string; canonical: string; id: string; kind: Mention["kind"] };
  const hits: Hit[] = [];
  const overlaps = (a: Hit, b: Hit) => a.start < b.end && b.start < a.end;

  for (const n of needles) {
    const re = new RegExp(`\\b${escapeRe(n.pattern)}\\b`, "gi");
    for (const m of question.matchAll(re)) {
      const hit: Hit = {
        start: m.index, end: m.index + m[0].length, text: m[0],
        canonical: n.canonical, id: n.id, kind: n.kind,
      };
      if (hits.some((h) => overlaps(h, hit) || h.id === hit.id)) continue;
      hits.push(hit);
    }
  }

  // pass 2 — number left to right, then splice back to front so indices stay valid
  hits.sort((a, b) => a.start - b.start);
  const counters = { player: 0, franchise: 0, venue: 0 };
  const tag = { player: "PLAYER", franchise: "TEAM", venue: "VENUE" } as const;
  const mentions: Mention[] = hits.map((h, i) => ({
    text: h.text, canonical: h.canonical, id: h.id, kind: h.kind,
    placeholder: `<${tag[h.kind]}_${++counters[h.kind]}>`,
    ...(h.kind === "franchise" && { side: sideOf(question, h, hits.slice(0, i)) }),
  }));

  let masked = question;
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i]!;
    masked = masked.slice(0, h.start) + mentions[i]!.placeholder + masked.slice(h.end);
  }
  return { masked, mentions };
}

const distance = (a: string, b: string) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
};

/**
 * Words left after masking that are one typo from a name the gazetteer knows — "Kohly". A name
 * the gazetteer misses does not fail, it vanishes, and the question quietly pools every batter;
 * this is what lets the text box say so. `pnpm corpus` holds it to no hits on the corpus.
 *
 * ponytail: 727 of 205,124 dictionary words are one edit from a name ("ahead", "angel"), so the
 * text box only asks when nobody was found. A word-frequency list would let it ask always.
 */
export function nearMisses(masked: string, people: People): { word: string; canonical: string }[] {
  const names = [...gazetteer(people)].filter(([k]) => !k.includes(" ") && k.length >= 4);
  const out: { word: string; canonical: string }[] = [];
  // One edit, same first letter, five letters or more: looser than that and "right" is Luke
  // Wright, "spinner" is Spencer Johnson and "final" is Pinal Shah.
  for (const word of new Set(masked.match(/\b[a-z]{5,}\b/gi) ?? [])) {
    const w = word.toLowerCase();
    if (NOT_A_NAME.has(w)) continue;
    const hit = names.find(([k]) => k[0] === w[0] && Math.abs(k.length - w.length) <= 1 && distance(k, w) === 1);
    if (hit) out.push({ word, canonical: hit[1].canonical });
  }
  return out;
}

/**
 * The playoffs, the final, or the league stage. "Final over" and "final five overs" are overs, not
 * a stage, and the over and phase readers own them.
 */
const stagesIn = (l: string) => ({
  final: /\bfinals?\b(?!\s+(?:over|overs|ball|balls|\d|two|three|four|five|six|ten))/.test(l),
  playoffs: /\bplay[\s-]?offs?\b|\bknock[\s-]?outs?\b|\bqualifiers?\b|\beliminators?\b/.test(l),
  league: /\bleague (?:stage|games?|matches|phase)\b|\bgroup stage\b/.test(l),
});
// The playoffs include the final, so naming both is the playoffs: "the playoffs and the final".
export function extractStage(q: string): "league" | "playoffs" | "final" | null {
  const s = stagesIn(q.toLowerCase());
  return s.playoffs ? "playoffs" : s.final ? "final" : s.league ? "league" : null;
}

// ── Numeric extraction ───────────────────────────────────────────────────────
const range = (lo: number, hi: number) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
const clampSeason = (y: number) => Math.min(Math.max(y, EARLIEST_SEASON), LATEST_SEASON);

/** Resolve every season phrase we support to a concrete, inclusive year list. */
export function extractSeasons(q: string): number[] | null {
  const l = q.toLowerCase();

  // "2022 to 2026" is a range without a "between"; "2022 and 2026" is not, and "2020 and 2024" are two.
  const between = l.match(/\bbetween\s+(20\d{2})\s*(?:and|to|-|–)\s*(20\d{2})\b/) ??
                  l.match(/\b(20\d{2})\s*(?:to|-|–|through|thru|till|until)\s*(20\d{2})\b/);
  if (between) {
    const a = clampSeason(Number(between[1])), b = clampSeason(Number(between[2]));
    return range(Math.min(a, b), Math.max(a, b));
  }
  const since = l.match(/\b(?:since|from|after)\s+(20\d{2})\b/);
  if (since) return range(clampSeason(Number(since[1])), LATEST_SEASON);

  const lastN = l.match(/\blast\s+(\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:ipl\s+)?seasons?\b/);
  if (lastN) {
    const words: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const n = Number(lastN[1]) || words[lastN[1]!] || 0;
    if (n > 0) return range(clampSeason(LATEST_SEASON - n + 1), LATEST_SEASON);
  }
  if (/\b(this|current|latest)\s+(ipl\s+)?season\b/.test(l)) return [LATEST_SEASON];
  if (/\blast\s+(ipl\s+)?season\b/.test(l)) return [LATEST_SEASON - 1];

  const explicit = [...l.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1]))
    .filter((y) => y >= EARLIEST_SEASON && y <= LATEST_SEASON);
  return explicit.length ? [...new Set(explicit)].sort((a, b) => a - b) : null;
}

/** Phrases that name a PHASE rather than a literal over window. Checked before `extractOverRange`. */
export function extractPhases(q: string): Phase[] {
  const l = q.toLowerCase();
  return ([
    ["powerplay", /\bpower[\s-]?play\b|\bpp\b|\bfirst\s+(six|6)\s+overs\b|\bfirst\s+6\b/],
    ["middle", /\bmiddle\s+(overs?|phase)\b/],
    // Bare "death": nothing else in a cricket question is called that, and "at death" was reported
    // coming back as all 20 overs. "middle" alone is not a phase — "middle order" is a position.
    ["death", /\bdeath\b|\bslog\s+overs\b|\b(last|final)\s+(five|5)\s+overs\b/],
  ] as const).filter(([, re]) => re.test(l)).map(([p]) => p);
}
/** One phase is a filter. Two ("powerplay vs death") are a split, which `extractPhases` reports. */
export const extractPhase = (q: string): Phase | null => { const p = extractPhases(q); return p.length === 1 ? p[0]! : null; };

const ORDINAL_OVER = /\b(\d{1,2})(?:st|nd|rd|th)\s+over\b/;

/** A literal 1-based inclusive over window, or null when the question names a phase instead. */
export function extractOverRange(q: string): [number, number] | null {
  const l = q.toLowerCase();
  if (extractPhases(l).length) return null;

  const span = l.match(/\bovers?\s+(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\b/);
  if (span) {
    const a = Number(span[1]), b = Number(span[2]);
    if (a >= 1 && b <= 20 && a <= b) return [a, b];
  }
  if (/\b(final|last)\s+over\b/.test(l)) return [20, 20];
  const ord = l.match(ORDINAL_OVER);
  if (ord) { const n = Number(ord[1]); if (n >= 1 && n <= 20) return [n, n]; }
  const plain = l.match(/\bover\s+(\d{1,2})\b/);
  if (plain) { const n = Number(plain[1]); if (n >= 1 && n <= 20) return [n, n]; }
  return null;
}

/** Batting order positions. "opener" is a two-slot idiom; "death"/"middle" must never fire here. */
export function extractBattingPositions(q: string): number[] | null {
  const l = q.toLowerCase();
  if (/\bopen(?:er|ers|ing)\b/.test(l)) return [1, 2];
  const m = l.match(/\b(?:no\.?|number|position|batting at)\s*(\d{1,2})\b/);
  if (m) { const n = Number(m[1]); if (n >= 1 && n <= 11) return [n]; }
  return null;
}

/** The qualifier FLOOR. The noun is lexical; the metric it maps to depends on the query's family. */
export interface QualifierSpan { value: number; noun: "balls" | "balls_faced" | "balls_bowled" | "innings" | "matches" | "runs" }
export function extractQualifier(q: string): QualifierSpan | null {
  const l = q.toLowerCase();
  const m = l.match(/\b(?:min(?:imum)?|at least|over|more than)\s+(\d{2,6})\s*\+?\s*([a-z ]{0,20})/);
  if (!m) return null;
  const value = Number(m[1]);
  const tail = (m[2] ?? "").trim();
  if (/^balls?\s+faced/.test(tail)) return { value, noun: "balls_faced" };
  if (/^balls?\s+bowled|^deliveries\s+bowled/.test(tail)) return { value, noun: "balls_bowled" };
  if (/^balls?|^deliveries/.test(tail)) return { value, noun: "balls" };
  if (/^innings/.test(tail)) return { value, noun: "innings" };
  if (/^match/.test(tail)) return { value, noun: "matches" };
  if (/^runs/.test(tail)) return { value, noun: "runs" };
  return null;
}

/**
 * Resolve a bare qualifier noun against the family of the ranked metric — the one place the
 * deterministic layer needs an answer from the classifier. "minimum 1000 balls" means balls_faced
 * on a batting board and balls_bowled on a bowling one.
 */
export function qualifierMetric(noun: QualifierSpan["noun"], family: MetricFamily | null): MetricId | null {
  switch (noun) {
    case "balls_faced": return "balls_faced";
    case "balls_bowled": return "balls_bowled";
    case "balls": return family === "bowling" ? "balls_bowled" : family === "batting" ? "balls_faced" : null;
    case "innings": return "innings";
    case "matches": return "matches";
    case "runs": return "runs";
  }
}

/** Explicit "top N" / "N best". Null when unsaid: ten on a leaderboard, one for each season's. */
export function extractLimit(q: string): number | null {
  const m = q.toLowerCase().match(/\b(?:top|best|first)\s+(\d{1,3})\b/);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n >= 1 && n <= 200 ? n : null;
}

/**
 * "Over the seasons", "season by season", "each year": one row per season. The lexer owns it,
 * because the model read "Kohli strike rate over the seasons" as one career figure. "Over the
 * last 3 seasons" is a season filter, pooled, and must not match — nothing here allows a word
 * between the preposition and "seasons".
 */
export const extractBySeason = (q: string): boolean =>
  /\b(?:season[\s-]by[\s-]season|year[\s-](?:by|on)[\s-]year|(?:season|year)[\s-]?wise|(?:by|per|each|every|across|over the|through the|across the) (?:seasons?|years?)|over time)\b/i.test(q) ||
  // "2024 vs 2025 vs 2026" sets seasons against each other: a row each, not one pooled figure.
  /\b20\d{2}\b[^.?]{0,25}?\b(?:vs\.?|versus|or)\b[^.?]{0,25}?\b20\d{2}\b/i.test(q);

/**
 * A superlative that ranks people of one role — "the best bowler", "toughest ballers", "which
 * batters". Beside one named player on the other side it means his opponents, one row each; the
 * model read "best baller against kohli" as that at 0.89, a hair under the bar. "Batting" and
 * "bowling" are not a role noun ("best batting strike rate" ranks batters by their own numbers).
 */
export const extractRanked = (q: string): "batter" | "bowler" | null => {
  const m = q.match(/\b(?:best|worst|toughest|hardest|most|least|fewest|which|who|top)\b[^?.]*?\b(bowlers?|ballers?|batters?|batsm[ae]n)\b/i);
  return !m ? null : /^(?:bowl|ball)/i.test(m[1]!) ? "bowler" : "batter";
};

/** "Figures" is a bowler's spell, wickets then runs: "best figures", "best bowling figures". */
export const extractFigures = (q: string): boolean => /\bfigures\b/i.test(q);

// ── Splits: two values of what is one value in a filter ───────────────────────────────────────
// A filter holds one phase, one innings, one kind of bowler. "Powerplay vs death" names two, and
// keeping the first is a number that answers half a question; so the lexer owns the cue and the
// query splits on the attribute instead, as it does for "spin or pace".
const KIND = String.raw`(?:spin(?:ners?)?|pace(?:rs?)?|fast(?:\s+bowlers?)?|quicks?|seam(?:ers?)?)`;
const KINDS = new RegExp(String.raw`\b(${KIND})\s*(?:vs\.?|versus|v|or|and|/|,)\s*(${KIND})\b`);
/** "Spin vs pace", "pace or spin", "against spin and pace": both kinds named, so each gets a row. */
export const extractKindSplit = (q: string): boolean => {
  const m = q.toLowerCase().match(KINDS);
  return Boolean(m) && /^spin/.test(m![1]!) !== /^spin/.test(m![2]!);
};
/** "Chasing vs batting first": both sides of the toss's consequence, one row each. */
export const extractInningsSplit = (q: string): boolean => {
  const l = q.toLowerCase();
  return /\bchas(?:e|es|ed|ing)\b|\bbat(?:s|ted|ting)?\s+second\b|\bsecond\s+innings\b/.test(l) &&
         /\bbat(?:s|ted|ting)?\s+first\b|\bsetting\s+(?:a\s+)?(?:target|total)\b|\bdefend(?:s|ed|ing)?\b|\bfirst\s+innings\b/.test(l);
};
/**
 * "Most sixes in a season", "highest strike rate in a single IPL season": the best player-seasons
 * of all, which is not each season's leader (`bySeason`) nor a career board.
 */
export const extractSeasonRecord = (q: string): boolean =>
  /\b(?:in|during)\s+(?:a|an|one|any)\s+(?:single\s+)?(?:ipl\s+)?season\b|\bsingle[\s-](?:ipl\s+)?season\b/i.test(q);
/** "Which venue has...": a ranking of grounds, which no group here can draw. */
const extractVenueRank = (q: string): boolean =>
  /\b(?:which|what|best|worst|highest|lowest|top\s*\d*)\s+(?:venues?|grounds?|stadiums?)\b/i.test(q);
/** "Sixes per ball" and "balls per six" are one statistic, and the model reads neither. */
export const extractSixRate = (q: string): boolean =>
  /\bsixes\s+per\s+ball\b|\bballs?\s+per\s+six(?:es)?\b|\bballs?\s+(?:for|to)\s+(?:a\s+)?six\b/i.test(q);

/**
 * What a question says that no query can hold, so that answering it would be answering something
 * else. Each is a reason to decline out loud rather than a filter to keep one half of.
 */
export function conflicts(q: string): string[] {
  const l = q.toLowerCase(), out: string[] = [];
  const s = stagesIn(l);
  if (s.league && (s.playoffs || s.final))
    out.push("League games and the playoffs are two stages, and a question can name only one.");
  // A batting slot is one filter. Two of them ("opening vs in the middle order") cannot both hold,
  // and a band the data does not define ("middle order") is not a number to guess.
  const slots = new Set<string>();
  if (/\bopen(?:er|ers|ing)\b/.test(l)) slots.add("opener");
  for (const m of l.matchAll(/\b(?:no\.?|number|position|batting at)\s*(\d{1,2})\b/g)) slots.add(m[1]!);
  const band = l.match(/\b(?:top|middle|lower)[\s-]order\b|\bfinishers?\b/)?.[0];
  if (band) out.push(`“${band}” is not a batting position the data defines. Say a number, such as number 5, or openers.`);
  else if (slots.size > 1) out.push("Two batting positions cannot be compared yet. Ask about one at a time.");
  // "wickets, economy, powerplay wickets": the powerplay belongs to one stat, and a query has one phase.
  const STAT = String.raw`(?:wickets?|economy|runs|sixes|fours|strike rate|average|dot balls?|boundaries)`;
  if (new RegExp(String.raw`\b${STAT}\b[^.?]*?(?:,|\band\b)\s*(?:the\s+)?(?:power[\s-]?play|death|middle(?:\s+overs?)?)\s+(?:overs?\s+)?${STAT}\b`).test(l))
    out.push("A phase in front of one stat among several would apply to all of them. Ask the phase on its own.");
  return out;
}

/** Which tables a question's statistics come from. Batting and bowling figures are separate bundles. */
export function statFamilies(q: string) {
  // "Runs conceded" and "bowling strike rate" are bowling words with batting words inside them.
  const l = q.toLowerCase().replace(/\bruns\s+conceded\b|\bbowling\s+(?:strike rate|average)\b/g, " wickets ");
  return {
    batting: /\b(?:runs|sixes|fours|boundaries|strike rate|balls faced|centuries|fifties|hundreds|ducks|batting average)\b/.test(l),
    bowling: /\b(?:wickets?|economy|maidens|five[\s-]?fors?|dot balls)\b/.test(l),
  };
}

/**
 * Words either side of a vs/or that sit next to a player and are not one: "abd vs gayle" with the
 * nickname unknown quietly became Gayle alone. Anything a person says after "vs" that is not a name
 * is one of these, so the list is the vocabulary that can follow a player and a "vs".
 */
const NOT_A_RIVAL = new Set((
  "the a an in at on for of to when while with without against spin spinner spinners pace pacer pacers " +
  "fast quick quicks seam seamer seamers bowl bowler bowlers bowling bat batter batters batsman batsmen " +
  "batting left right lefty lefties righty righties leg off wrist finger orthodox chinaman overseas indian " +
  "indians chasing chase first second powerplay death middle opening openers opener playoffs final finals " +
  "league home away field fielding win lose won lost loss best worst better worse more less most least " +
  "high highest low lowest all any each every this last that these those").split(" "));
export function unknownRival(masked: string): string | null {
  const t = masked.replace(/<[A-Z]+_\d+>/g, "#").toLowerCase();
  for (const m of t.matchAll(/([a-z][a-z'-]*)\s+(?:vs\.?|versus|v|or)\s+#|#\s+(?:vs\.?|versus|v|or)\s+([a-z][a-z'-]*)/g)) {
    const word = (m[1] ?? m[2])!.replace(/-+$/, "");
    if (!NOT_A_RIVAL.has(word.split("-")[0]!) && word.length > 1) return word;
  }
  return null;
}

export interface LexResult {
  masked: string;
  mentions: Mention[];
  seasons: number[] | null;
  overRange: [number, number] | null;
  phaseHint: Phase | null;
  battingPositions: number[] | null;
  qualifier: QualifierSpan | null;
  limit: number | null;
  bySeason: boolean;
  ranked: "batter" | "bowler" | null;
  stage: "league" | "playoffs" | "final" | null;
  figures: boolean;
  /** Two phases named, so the answer splits on phase and no phase filters. */
  phaseSplit: boolean;
  inningsSplit: boolean;
  kindSplit: boolean;
  seasonRecord: boolean;
  sixRate: boolean;
  /** Reasons to decline, in words. */
  conflicts: string[];
  families: { batting: boolean; bowling: boolean };
  /** A word beside a player and a "vs" that is nobody. */
  rival: string | null;
}

export function lex(question: string, people: People): LexResult {
  const { masked, mentions } = maskEntities(question, people);
  return {
    masked, mentions,
    seasons: extractSeasons(question),
    overRange: extractOverRange(question),
    phaseHint: extractPhase(question),
    battingPositions: extractBattingPositions(question),
    qualifier: extractQualifier(question),
    limit: extractLimit(question),
    bySeason: extractBySeason(question),
    ranked: extractRanked(question),
    stage: extractStage(question),
    figures: extractFigures(question),
    phaseSplit: extractPhases(question).length > 1,
    inningsSplit: extractInningsSplit(question),
    kindSplit: extractKindSplit(question),
    seasonRecord: extractSeasonRecord(question),
    sixRate: extractSixRate(question),
    conflicts: [...conflicts(question),
      ...(extractVenueRank(question) && !mentions.some((m) => m.kind === "venue")
        ? ["Ranking grounds is not supported yet, and a league-wide number would answer a different question."] : [])],
    families: statFamilies(question),
    rival: unknownRival(masked),
  };
}
