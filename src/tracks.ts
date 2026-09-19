/**
 * The three tracks under comparison. All three answer the SAME question set, so the numbers are
 * directly comparable and the only variable is the model and the calling primitive.
 *
 *   jev             — experimental_evaluate against typesafe-ai/jev (the bet)
 *   llm-eval        — experimental_evaluate against an LLM evaluation model (same questions, slow model)
 *   generate-object — generateObject against an LLM with an equivalent Zod schema (today's AskCric)
 *
 * The `generate-object` schema is derived from the same QUESTIONS map, so the LLM sees the same
 * option names and the same descriptions. Anything less would be a straw man.
 */
import { experimental_evaluate as evaluate, generateObject } from "ai";
import { z } from "zod";
import { QUESTIONS, FIELD_KEYS, buildState, type FieldKey } from "./questions";
import type { LexResult } from "./lexer";

export type TrackName = "jev" | "jev-direct" | "classifier-dev" | "llm-eval" | "generate-object";

export interface Answer { value: string; confidence: number | null }
export interface TrackRun {
  answers: Partial<Record<FieldKey, Answer>>;
  ms: number;
  inputTokens: number | null;
  outputTokens: number | null;
  error?: string;
}

const optionsOf = (k: FieldKey): string[] => {
  const q = QUESTIONS[k];
  return q.type === "boolean" ? ["yes", "no"] : Object.keys(q.criteria);
};

/** Normalise an SDK answer into {value, confidence} regardless of question type. */
function normalise(k: FieldKey, raw: unknown): Answer {
  const a = raw as { choice?: string; probabilities?: Record<string, number>; probability?: number };
  if (QUESTIONS[k].type === "boolean") {
    const p = typeof a.probability === "number" ? a.probability : 0;
    return { value: p >= 0.5 ? "yes" : "no", confidence: Math.max(p, 1 - p) };
  }
  const choice = a.choice ?? "none";
  return { value: choice, confidence: a.probabilities?.[choice] ?? null };
}

async function runEvaluate(model: string, lex: LexResult, raw: string, mask: boolean): Promise<TrackRun> {
  const started = performance.now();
  try {
    const res = await evaluate({
      model,
      state: buildState(lex, raw, mask),
      // The SDK's question map is exactly our decision set — no per-track tailoring.
      questions: QUESTIONS as unknown as Record<string, never>,
    });
    const answers: Partial<Record<FieldKey, Answer>> = {};
    for (const k of FIELD_KEYS) {
      const a = (res.answers as Record<string, unknown>)[k];
      if (a != null) answers[k] = normalise(k, a);
    }
    return {
      answers,
      ms: performance.now() - started,
      inputTokens: res.usage?.inputTokens ?? null,
      outputTokens: res.usage?.outputTokens ?? null,
    };
  } catch (e) {
    return { answers: {}, ms: performance.now() - started, inputTokens: null, outputTokens: null,
             error: e instanceof Error ? e.message : String(e) };
  }
}

/** The same decision set expressed as a Zod object, for the generateObject baseline. */
function buildSchema() {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const k of FIELD_KEYS) {
    const q = QUESTIONS[k];
    const opts = optionsOf(k) as [string, ...string[]];
    const described =
      q.type === "boolean"
        ? `${q.instructions} Answer 'yes' or 'no'.`
        : `${q.instructions} Options: ${Object.entries(q.criteria).map(([o, d]) => `${o} = ${d}`).join("; ")}`;
    shape[k] = z.enum(opts).describe(described);
  }
  return z.object(shape);
}
const SCHEMA = buildSchema();

const SYSTEM =
  "You convert a natural-language IPL cricket question into a set of classification decisions. " +
  "Answer every field. Use 'none' whenever the question does not mention that aspect — do not " +
  "guess, and do not carry an attribute from one slot to another. Placeholders like <PLAYER_1> " +
  "stand for names that were removed; treat them as named subjects whose identity does not matter.";

async function runGenerateObject(model: string, lex: LexResult, raw: string, mask: boolean): Promise<TrackRun> {
  const started = performance.now();
  try {
    const res = await generateObject({
      model,
      schema: SCHEMA,
      system: SYSTEM,
      prompt: JSON.stringify(buildState(lex, raw, mask)),
    });
    const answers: Partial<Record<FieldKey, Answer>> = {};
    for (const k of FIELD_KEYS) {
      const v = (res.object as Record<string, string>)[k];
      // generateObject gives no per-field probability — that absence is itself a finding.
      if (v != null) answers[k] = { value: v, confidence: null };
    }
    return {
      answers,
      ms: performance.now() - started,
      inputTokens: res.usage?.inputTokens ?? null,
      outputTokens: res.usage?.outputTokens ?? null,
    };
  } catch (e) {
    return { answers: {}, ms: performance.now() - started, inputTokens: null, outputTokens: null,
             error: e instanceof Error ? e.message : String(e) };
  }
}


/**
 * Jev without the Gateway — a thin client for POST /v1/systemone.
 *
 * The Vercel AI Gateway is the nicer path (one key for every track), but it refuses to serve until
 * the account has a card on file. This route needs only TYPESAFE_API_KEY, so the bet can be
 * measured independently of a billing setup. The wire format differs in one place: the direct API
 * calls a yes/no question `noul` and returns it as a bare probability.
 */
const TYPESAFE_URL = process.env.TYPESAFE_URL ?? "https://api.typesafe.ai/v1/systemone";

function toDirectQuestions(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of FIELD_KEYS) {
    const q = QUESTIONS[k];
    out[k] = q.type === "boolean"
      ? { type: "noul", instructions: q.instructions, ...(q.criteria ? { criteria: q.criteria } : {}) }
      : { type: "choice", instructions: q.instructions, criteria: q.criteria };
  }
  return out;
}
const DIRECT_QUESTIONS = toDirectQuestions();

async function runJevDirect(model: string, lex: LexResult, raw: string, mask: boolean): Promise<TrackRun> {
  const started = performance.now();
  const key = process.env.TYPESAFE_API_KEY;
  if (!key) {
    return { answers: {}, ms: 0, inputTokens: null, outputTokens: null,
             error: "TYPESAFE_API_KEY is not set (get one at typesafe.ai, or use --track jev via the Gateway)" };
  }
  try {
    const res = await fetch(TYPESAFE_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, state: buildState(lex, raw, mask), questions: DIRECT_QUESTIONS }),
    });
    if (!res.ok) {
      return { answers: {}, ms: performance.now() - started, inputTokens: null, outputTokens: null,
               error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    const body = (await res.json()) as {
      answers?: Record<string, { type?: string; choice?: string; probabilities?: Record<string, number>; confidence?: number; noul?: number }>;
      usage?: { inputTokens?: number; input_tokens?: number; outputTokens?: number; output_tokens?: number };
    };
    const answers: Partial<Record<FieldKey, Answer>> = {};
    for (const k of FIELD_KEYS) {
      const a = body.answers?.[k];
      if (a == null) continue;
      if (typeof a.noul === "number") {
        answers[k] = { value: a.noul >= 0.5 ? "yes" : "no", confidence: Math.max(a.noul, 1 - a.noul) };
      } else {
        const choice = a.choice ?? "none";
        answers[k] = { value: choice, confidence: a.probabilities?.[choice] ?? a.confidence ?? null };
      }
    }
    const u = body.usage ?? {};
    return {
      answers, ms: performance.now() - started,
      inputTokens: u.inputTokens ?? u.input_tokens ?? null,
      outputTokens: u.outputTokens ?? u.output_tokens ?? null,
    };
  } catch (e) {
    return { answers: {}, ms: performance.now() - started, inputTokens: null, outputTokens: null,
             error: e instanceof Error ? e.message : String(e) };
  }
}

export const MODELS: Record<TrackName, string> = {
  jev: process.env.JEV_MODEL ?? "typesafe-ai/jev",
  "jev-direct": process.env.JEV_DIRECT_MODEL ?? "jev-latest",
  "classifier-dev": process.env.CLASSIFIER_TIER ?? "fast",
  "llm-eval": process.env.LLM_EVAL_MODEL ?? "anthropic/claude-haiku-4.5",
  "generate-object": process.env.LLM_OBJECT_MODEL ?? "google/gemini-2.5-flash",
};

export function runTrack(track: TrackName, lex: LexResult, raw: string, mask: boolean): Promise<TrackRun> {
  switch (track) {
    case "generate-object": return runGenerateObject(MODELS[track], lex, raw, mask);
    case "jev-direct":      return runJevDirect(MODELS[track], lex, raw, mask);
    case "classifier-dev":  return runClassifierDev(MODELS[track], lex, raw, mask);
    default:                return runEvaluate(MODELS[track], lex, raw, mask);
  }
}

/**
 * Jev without a key — classifier.dev's multi-dimension endpoint.
 *
 * Same model family as the `jev` track (the service reports `jev-1.13.0`), but hosted free with no
 * account: 3,000 fast classifications/minute, 20,000/day, counted per decision, per IP. A full
 * 61-case run is 61 x 27 = 1,647 decisions, so roughly twelve full runs a day for nothing. That is
 * what unblocks the spike while the Vercel Gateway wants paid credits.
 *
 * Two fidelity differences from `jev-direct`, both deliberate and both worth remembering when
 * reading the numbers:
 *   1. The wire format has no per-option `criteria`, only one `instructions` string per dimension.
 *      The option descriptions are folded into that string in the same `option = description` form
 *      the `generate-object` baseline uses, so the model still sees every word — just not in the
 *      slot System One puts it in.
 *   2. The endpoint caps a request at 20 dimensions, so our 27 fields go in two requests. The
 *      questions are independent by construction (block-causal isolation means a question never
 *      sees a sibling), so splitting them costs accuracy nothing; it costs one extra round trip and
 *      re-encodes the state once.
 *
 * Tier is pinned to "fast" on purpose. The "smart" tier re-asks anything under 0.7 confidence of a
 * reasoning LLM, which would silently turn this track into a Jev/LLM hybrid and destroy the very
 * comparison the spike exists to make.
 */
const CLASSIFIER_URL = process.env.CLASSIFIER_URL ?? "https://classifier.dev/v1/classify";
const CLASSIFIER_MAX_DIMS = 20;

/** One dimension per field: the options as labels, the criteria folded into the instructions. */
function toDimensions(keys: FieldKey[]): Record<string, { labels: string[]; instructions: string }> {
  const out: Record<string, { labels: string[]; instructions: string }> = {};
  for (const k of keys) {
    const q = QUESTIONS[k];
    if (q.type === "boolean") {
      const c = q.criteria;
      out[k] = {
        labels: ["yes", "no"],
        instructions: c ? `${q.instructions} yes = ${c.true} no = ${c.false}` : q.instructions,
      };
    } else {
      const described = Object.entries(q.criteria).map(([o, d]) => `${o} = ${d}`).join("; ");
      out[k] = { labels: Object.keys(q.criteria), instructions: `${q.instructions} Options: ${described}` };
    }
  }
  return out;
}

const DIM_CHUNKS: FieldKey[][] = (() => {
  const chunks: FieldKey[][] = [];
  for (let i = 0; i < FIELD_KEYS.length; i += CLASSIFIER_MAX_DIMS) {
    chunks.push(FIELD_KEYS.slice(i, i + CLASSIFIER_MAX_DIMS));
  }
  return chunks;
})();

interface ClassifierDimension { label?: string; confidence?: number; scores?: Record<string, number> }

async function runClassifierDev(model: string, lex: LexResult, raw: string, mask: boolean): Promise<TrackRun> {
  const started = performance.now();
  const state = JSON.stringify(buildState(lex, raw, mask));
  const answers: Partial<Record<FieldKey, Answer>> = {};
  try {
    for (const chunk of DIM_CHUNKS) {
      const res = await fetch(CLASSIFIER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [state], dimensions: toDimensions(chunk), tier: model }),
      });
      if (!res.ok) {
        return { answers, ms: performance.now() - started, inputTokens: null, outputTokens: null,
                 error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` };
      }
      const body = (await res.json()) as { results?: { dimensions?: Record<string, ClassifierDimension> }[] };
      const dims = body.results?.[0]?.dimensions ?? {};
      for (const k of chunk) {
        const d = dims[k];
        if (d?.label == null) continue;
        answers[k] = { value: d.label, confidence: d.scores?.[d.label] ?? d.confidence ?? null };
      }
    }
    // The service bills in classifications, not tokens, so there is no token count to report.
    return { answers, ms: performance.now() - started, inputTokens: null, outputTokens: null };
  } catch (e) {
    return { answers, ms: performance.now() - started, inputTokens: null, outputTokens: null,
             error: e instanceof Error ? e.message : String(e) };
  }
}
