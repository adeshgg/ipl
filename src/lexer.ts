/**
 * The deterministic layer — everything the classifier should NEVER see.
 *
 * Two jobs, both pure and free:
 *   1. MASK entities. 964 IPL players exceed any choice-option limit, and a gazetteer + fuzzy match
 *      over a small static universe already beats an LLM at this (askcric `src/resolver.ts`). Masking
 *      also makes the classifier's job strictly easier: it never needs to know who Bumrah is, only
 *      that a <PLAYER> sits on the bowling side of an opponent cue.
 *   2. EXTRACT numerics. Seasons, over windows, batting positions, qualifier floors and top-N are
 *      regex work. In askcric these live in `src/normalize.ts` as repair passes over LLM output;
 *      here they are promoted to the primary extractor.
 *
 * SPIKE SCOPE: the gazetteer below is a hand-written list of ~70 well-known IPL players, NOT the
 * 964-name index built from the database. It is deliberately not derived from the corpus answers.
 * A miss is non-fatal — the name simply stays unmasked.
 */
import type { MetricFamily, MetricId, Phase } from "./contract";

/** Latest season present in the dataset. Everything relative ("this season") anchors to this. */
export const LATEST_SEASON = 2026;
export const EARLIEST_SEASON = 2008;

const PLAYERS = [
  "Virat Kohli", "Rohit Sharma", "MS Dhoni", "AB de Villiers", "David Warner", "Chris Gayle",
  "Suresh Raina", "Ambati Rayudu", "Andre Russell", "Glenn Maxwell", "Jasprit Bumrah",
  "Yuzvendra Chahal", "Rashid Khan", "Mitchell Starc", "Ravichandran Ashwin", "Ravindra Jadeja",
  "KL Rahul", "Shikhar Dhawan", "Rishabh Pant", "Hardik Pandya", "Krunal Pandya", "Bhuvneshwar Kumar",
  "Sunil Narine", "Dwayne Bravo", "Kieron Pollard", "Shane Watson", "Gautam Gambhir", "Robin Uthappa",
  "Piyush Chawla", "Amit Mishra", "Lasith Malinga", "Harbhajan Singh", "Sanju Samson", "Shreyas Iyer",
  "Faf du Plessis", "Quinton de Kock", "Jos Buttler", "Jonny Bairstow", "Kane Williamson",
  "Trent Boult", "Kagiso Rabada", "Pat Cummins", "Mohammed Shami", "Mohammed Siraj", "Deepak Chahar",
  "Axar Patel", "Washington Sundar", "Kuldeep Yadav", "Varun Chakravarthy", "Rahul Tewatia",
  "Shubman Gill", "Ishan Kishan", "Prithvi Shaw", "Ruturaj Gaikwad", "Devdutt Padikkal",
  "Nicholas Pooran", "Marcus Stoinis", "Liam Livingstone", "Sam Curran", "Ben Stokes",
  "Yusuf Pathan", "Irfan Pathan", "Virender Sehwag", "Sachin Tendulkar", "Rahul Dravid",
  "Adam Gilchrist", "Brendon McCullum", "Shaun Marsh", "Michael Hussey", "Murali Vijay",
  "Manish Pandey", "Dinesh Karthik", "Wriddhiman Saha", "Umesh Yadav", "Jaydev Unadkat",
];

/** Surname-or-shortform → the full name it stands for. Mirrors what the real alias index does. */
const SHORT_FORMS: Record<string, string> = {
  kohli: "Virat Kohli", rohit: "Rohit Sharma", dhoni: "MS Dhoni", warner: "David Warner",
  gayle: "Chris Gayle", raina: "Suresh Raina", rayudu: "Ambati Rayudu", russell: "Andre Russell",
  maxwell: "Glenn Maxwell", bumrah: "Jasprit Bumrah", chahal: "Yuzvendra Chahal", rashid: "Rashid Khan",
  starc: "Mitchell Starc", ashwin: "Ravichandran Ashwin", jadeja: "Ravindra Jadeja", pant: "Rishabh Pant",
  dhawan: "Shikhar Dhawan", narine: "Sunil Narine", pollard: "Kieron Pollard", malinga: "Lasith Malinga",
  samson: "Sanju Samson", buttler: "Jos Buttler", boult: "Trent Boult", rabada: "Kagiso Rabada",
  cummins: "Pat Cummins", shami: "Mohammed Shami", siraj: "Mohammed Siraj", gill: "Shubman Gill",
  sehwag: "Virender Sehwag", tendulkar: "Sachin Tendulkar", gilchrist: "Adam Gilchrist",
};

const FRANCHISES: Record<string, string> = {
  csk: "Chennai Super Kings", mi: "Mumbai Indians", rcb: "Royal Challengers Bengaluru",
  kkr: "Kolkata Knight Riders", srh: "Sunrisers Hyderabad", dc: "Delhi Capitals",
  rr: "Rajasthan Royals", pbks: "Punjab Kings", gt: "Gujarat Titans", lsg: "Lucknow Super Giants",
  "chennai super kings": "Chennai Super Kings", "mumbai indians": "Mumbai Indians",
  "royal challengers bengaluru": "Royal Challengers Bengaluru",
  "royal challengers bangalore": "Royal Challengers Bengaluru",
  "kolkata knight riders": "Kolkata Knight Riders", "sunrisers hyderabad": "Sunrisers Hyderabad",
  "delhi capitals": "Delhi Capitals", "rajasthan royals": "Rajasthan Royals",
  "punjab kings": "Punjab Kings", "gujarat titans": "Gujarat Titans",
  "lucknow super giants": "Lucknow Super Giants",
};

export interface Mention { text: string; canonical: string; kind: "player" | "franchise"; placeholder: string }
export interface Masked { masked: string; mentions: Mention[] }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replace every recognised player/franchise mention with a positional placeholder.
 *
 * Two passes, because numbering must follow the SENTENCE, not the match order: "Compare Raina and
 * Rayudu" has to yield <PLAYER_1>=Raina. Longest needle wins an overlap, so "Rohit Sharma" beats
 * the bare "rohit" short form.
 */
export function maskEntities(question: string): Masked {
  const needles: { pattern: string; canonical: string; kind: Mention["kind"] }[] = [
    ...PLAYERS.map((p) => ({ pattern: p, canonical: p, kind: "player" as const })),
    ...Object.entries(SHORT_FORMS).map(([k, v]) => ({ pattern: k, canonical: v, kind: "player" as const })),
    ...Object.entries(FRANCHISES).map(([k, v]) => ({ pattern: k, canonical: v, kind: "franchise" as const })),
  ].sort((a, b) => b.pattern.length - a.pattern.length);

  // pass 1 — find every match, keeping the longest at each overlapping span
  type Hit = { start: number; end: number; text: string; canonical: string; kind: Mention["kind"] };
  const hits: Hit[] = [];
  const overlaps = (a: Hit, b: Hit) => a.start < b.end && b.start < a.end;

  for (const n of needles) {
    const re = new RegExp(`\\b${escapeRe(n.pattern)}\\b`, "gi");
    for (const m of question.matchAll(re)) {
      const hit: Hit = {
        start: m.index, end: m.index + m[0].length, text: m[0],
        canonical: n.canonical, kind: n.kind,
      };
      if (hits.some((h) => overlaps(h, hit) || h.canonical === hit.canonical)) continue;
      hits.push(hit);
    }
  }

  // pass 2 — number left to right, then splice back to front so indices stay valid
  hits.sort((a, b) => a.start - b.start);
  const counters = { player: 0, franchise: 0 };
  const mentions: Mention[] = hits.map((h) => ({
    text: h.text, canonical: h.canonical, kind: h.kind,
    placeholder: h.kind === "player" ? `<PLAYER_${++counters.player}>` : `<TEAM_${++counters.franchise}>`,
  }));

  let masked = question;
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i]!;
    masked = masked.slice(0, h.start) + mentions[i]!.placeholder + masked.slice(h.end);
  }
  return { masked, mentions };
}

// ── Numeric extraction ───────────────────────────────────────────────────────
const range = (lo: number, hi: number) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
const clampSeason = (y: number) => Math.min(Math.max(y, EARLIEST_SEASON), LATEST_SEASON);

/** Resolve every season phrase we support to a concrete, inclusive year list. */
export function extractSeasons(q: string): number[] | null {
  const l = q.toLowerCase();

  const between = l.match(/\bbetween\s+(20\d{2})\s+(?:and|to|-|–)\s+(20\d{2})\b/);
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
export function extractPhase(q: string): Phase | null {
  const l = q.toLowerCase();
  if (/\bpowerplay\b|\bfirst\s+(six|6)\s+overs\b|\bfirst\s+6\b/.test(l)) return "powerplay";
  if (/\bdeath\s+overs?\b|\bat\s+the\s+death\b|\blast\s+(five|5)\s+overs\b|\bfinal\s+(five|5)\s+overs\b/.test(l)) return "death";
  if (/\bmiddle\s+overs?\b/.test(l)) return "middle";
  return null;
}

const ORDINAL_OVER = /\b(\d{1,2})(?:st|nd|rd|th)\s+over\b/;

/** A literal 1-based inclusive over window, or null when the question names a phase instead. */
export function extractOverRange(q: string): [number, number] | null {
  const l = q.toLowerCase();
  if (extractPhase(l)) return null;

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

/** Explicit "top N" / "N best". Absent means the engine default of 10. */
export function extractLimit(q: string): number {
  const m = q.toLowerCase().match(/\b(?:top|best|first)\s+(\d{1,3})\b/);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n >= 1 && n <= 200 ? n : 10;
}

export interface LexResult {
  masked: string;
  mentions: Mention[];
  seasons: number[] | null;
  overRange: [number, number] | null;
  phaseHint: Phase | null;
  battingPositions: number[] | null;
  qualifier: QualifierSpan | null;
  limit: number;
}

export function lex(question: string): LexResult {
  const { masked, mentions } = maskEntities(question);
  return {
    masked, mentions,
    seasons: extractSeasons(question),
    overRange: extractOverRange(question),
    phaseHint: extractPhase(question),
    battingPositions: extractBattingPositions(question),
    qualifier: extractQualifier(question),
    limit: extractLimit(question),
  };
}
