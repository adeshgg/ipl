/**
 * Scoring and reporting.
 *
 * The headline number is exact-parse accuracy, but the report that actually decides the bet is the
 * CALIBRATION table. A fast classifier that is wrong 8% of the time is only useful if it KNOWS
 * which 8% — that is what lets low-confidence questions escalate to a slow model instead of
 * silently answering the wrong question, which is the one thing AskCric must never do.
 */
import { CATEGORIES, type Case, type Category } from "./cases";
import { FIELD_KEYS, expectedAnswers, type FieldKey } from "./questions";
import { familyOf } from "./contract";
import { lex as lexOf, qualifierMetric, type LexResult } from "./lexer";
import type { TrackRun } from "./tracks";

export interface FieldResult { field: FieldKey; expected: string; actual: string; correct: boolean; confidence: number | null }
export interface CaseResult {
  id: string; q: string; category: Category;
  fields: FieldResult[];
  exact: boolean;
  minConfidence: number | null;
  ms: number;
  inputTokens: number | null;
  error?: string;
}

export function scoreCase(cs: Case, run: TrackRun): CaseResult {
  const expected = expectedAnswers(cs);
  const fields: FieldResult[] = [];
  for (const f of FIELD_KEYS) {
    const exp = expected[f];
    if (exp === undefined) continue; // not scored for this case (unsupported)
    const got = run.answers[f];
    fields.push({
      field: f, expected: exp, actual: got?.value ?? "<missing>",
      correct: got?.value === exp, confidence: got?.confidence ?? null,
    });
  }
  const confs = fields.map((f) => f.confidence).filter((c): c is number => c != null);
  return {
    id: cs.id, q: cs.q, category: cs.category, fields,
    exact: fields.length > 0 && fields.every((f) => f.correct),
    minConfidence: confs.length ? Math.min(...confs) : null,
    ms: run.ms, inputTokens: run.inputTokens, error: run.error,
  };
}

// ── Deterministic-layer scoring ──────────────────────────────────────────────
const sameNums = (a: number[] | null, b: number[] | null) =>
  a == null && b == null ? true : a == null || b == null ? false : a.length === b.length && a.every((v, i) => v === b[i]);

export interface LexScore { field: string; correct: number; total: number; misses: string[] }

export function scoreLexer(cases: Case[]): LexScore[] {
  const fields = ["seasons", "overRange", "battingPositions", "minQualifier", "limit"] as const;
  const out: LexScore[] = fields.map((f) => ({ field: f, correct: 0, total: 0, misses: [] }));
  const get = (f: string) => out.find((o) => o.field === f)!;

  for (const cs of cases) {
    if (!cs.expect || cs.unsupported) continue;
    const lexed: LexResult = lexOf(cs.q);
    const ef = cs.expect.filters ?? {};

    const checks: [string, boolean][] = [
      ["seasons", sameNums(lexed.seasons, ef.seasons ?? null)],
      ["overRange", sameNums(lexed.overRange, (ef.overRange as number[] | undefined) ?? null)],
      ["battingPositions", sameNums(lexed.battingPositions, ef.battingPositions ?? null)],
      ["minQualifier", (() => {
        const by = cs.expect!.rank?.by ?? cs.expect!.metrics?.[0] ?? null;
        const got = lexed.qualifier
          ? { metric: qualifierMetric(lexed.qualifier.noun, by ? familyOf(by) : null), value: lexed.qualifier.value }
          : null;
        const exp = ef.minQualifier ?? null;
        if (got == null && exp == null) return true;
        if (got == null || exp == null) return false;
        return got.metric === exp.metric && got.value === exp.value;
      })()],
      ["limit", cs.expect.rank ? lexed.limit === (cs.expect.rank.limit ?? 10) : true],
    ];
    for (const [f, ok] of checks) {
      const rec = get(f);
      rec.total++;
      if (ok) rec.correct++;
      else rec.misses.push(cs.id);
    }
  }
  return out;
}


// ── Aggregate report ─────────────────────────────────────────────────────────
const pct = (n: number, d: number) => (d === 0 ? "  n/a" : `${((100 * n) / d).toFixed(1).padStart(5)}%`);
const bar = (n: number, d: number, w = 18) => {
  const filled = d === 0 ? 0 : Math.round((n / d) * w);
  return "█".repeat(filled) + "░".repeat(w - filled);
};
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};

const JEV_INPUT_USD_PER_MTOK = 0.042;

export function report(track: string, model: string, results: CaseResult[]): string {
  const L: string[] = [];
  const ok = results.filter((r) => !r.error);
  const errored = results.filter((r) => r.error);
  const allFields = ok.flatMap((r) => r.fields);
  const exact = ok.filter((r) => r.exact).length;
  const times = ok.map((r) => r.ms);
  const tokens = ok.map((r) => r.inputTokens ?? 0).reduce((a, b) => a + b, 0);

  L.push("");
  L.push(`━━━ ${track}  (${model}) ${"━".repeat(Math.max(0, 52 - track.length - model.length))}`);
  L.push("");
  L.push(`  exact parse      ${pct(exact, ok.length)}   ${bar(exact, ok.length)}  ${exact}/${ok.length} questions fully correct`);
  L.push(`  field accuracy   ${pct(allFields.filter((f) => f.correct).length, allFields.length)}   ${bar(allFields.filter((f) => f.correct).length, allFields.length)}  ${allFields.filter((f) => f.correct).length}/${allFields.length} decisions`);
  L.push(`  latency          p50 ${quantile(times, 0.5).toFixed(0)}ms · p95 ${quantile(times, 0.95).toFixed(0)}ms · total ${(times.reduce((a, b) => a + b, 0) / 1000).toFixed(1)}s`);
  if (tokens > 0) {
    const cost = (tokens / 1_000_000) * JEV_INPUT_USD_PER_MTOK;
    L.push(`  input tokens     ${tokens.toLocaleString()} total · ${Math.round(tokens / Math.max(1, ok.length))}/question` +
      (track === "jev" ? `  (≈ $${cost.toFixed(5)} at Jev pricing)` : ""));
  }
  if (errored.length) L.push(`  ERRORS           ${errored.length} (${errored.slice(0, 2).map((e) => e.error?.slice(0, 60)).join(" | ")})`);

  // ── by category ──
  L.push("");
  L.push("  BY CATEGORY                             exact    fields");
  for (const cat of CATEGORIES) {
    const rs = ok.filter((r) => r.category === cat);
    if (!rs.length) continue;
    const fs = rs.flatMap((r) => r.fields);
    L.push(`    ${cat.padEnd(34)} ${pct(rs.filter((r) => r.exact).length, rs.length)}   ${pct(fs.filter((f) => f.correct).length, fs.length)}  ${bar(fs.filter((f) => f.correct).length, fs.length, 12)}`);
  }

  // ── weakest fields ──
  const perField = FIELD_KEYS.map((f) => {
    const fs = allFields.filter((x) => x.field === f);
    return { f, n: fs.length, c: fs.filter((x) => x.correct).length };
  }).filter((x) => x.n > 0).sort((a, b) => a.c / a.n - b.c / b.n);

  L.push("");
  L.push("  WEAKEST DECISIONS (the fields to redesign, not the model to blame)");
  for (const x of perField.slice(0, 8)) {
    if (x.c === x.n) break;
    L.push(`    ${x.f.padEnd(22)} ${pct(x.c, x.n)}  ${bar(x.c, x.n, 12)}  ${x.n - x.c} wrong`);
  }
  if (perField.every((x) => x.c === x.n)) L.push("    (none — every field perfect)");

  // ── calibration: the decisive table ──
  const withConf = allFields.filter((f) => f.confidence != null);
  if (withConf.length) {
    L.push("");
    L.push("  CALIBRATION — does it know when it is wrong?");
    L.push("    confidence      n     accuracy");
    const buckets = [[0, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 0.95], [0.95, 1.01]];
    for (const [lo, hi] of buckets) {
      const b = withConf.filter((f) => f.confidence! >= lo! && f.confidence! < hi!);
      if (!b.length) continue;
      L.push(`    ${lo!.toFixed(2)}–${hi! > 1 ? "1.00" : hi!.toFixed(2)}   ${String(b.length).padStart(5)}    ${pct(b.filter((f) => f.correct).length, b.length)}  ${bar(b.filter((f) => f.correct).length, b.length, 12)}`);
    }

    // ── the gate we would actually ship ──
    L.push("");
    L.push("  ESCALATION GATE — answer directly above T, hand the rest to an LLM");
    L.push("    T       fast-path   accuracy on    would escalate");
    L.push("            coverage    the fast path");
    for (const t of [0.7, 0.8, 0.9, 0.95]) {
      const fast = ok.filter((r) => r.minConfidence != null && r.minConfidence >= t);
      const slow = ok.length - fast.length;
      L.push(`    ${t.toFixed(2)}    ${pct(fast.length, ok.length)}      ${pct(fast.filter((r) => r.exact).length, fast.length)}         ${slow} of ${ok.length}`);
    }
  } else {
    L.push("");
    L.push("  CALIBRATION — none. This track returns no per-field probability, so a wrong answer");
    L.push("    is indistinguishable from a right one at runtime. That is the status quo.");
  }

  // ── failures ──
  const failures = ok.filter((r) => !r.exact);
  if (failures.length) {
    L.push("");
    L.push(`  FAILURES (${failures.length})`);
    for (const r of failures.slice(0, 12)) {
      const wrong = r.fields.filter((f) => !f.correct)
        .map((f) => `${f.field}: ${f.actual}≠${f.expected}${f.confidence != null ? ` (p=${f.confidence.toFixed(2)})` : ""}`);
      L.push(`    ${r.id}`);
      L.push(`      "${r.q}"`);
      for (const w of wrong) L.push(`      ✗ ${w}`);
    }
    if (failures.length > 12) L.push(`    … and ${failures.length - 12} more (see results/*.json)`);
  }
  return L.join("\n");
}

export function lexerReport(scores: LexScore[]): string {
  const L: string[] = [];
  L.push("");
  L.push("━━━ deterministic lexer (no model, no network, no cost) ━━━━━━━━━━━━━━━━━━");
  L.push("");
  for (const s of scores) {
    L.push(`  ${s.field.padEnd(20)} ${pct(s.correct, s.total)}  ${bar(s.correct, s.total, 14)}  ${s.correct}/${s.total}` +
      (s.misses.length ? `   misses: ${s.misses.slice(0, 4).join(", ")}` : ""));
  }
  return L.join("\n");
}
