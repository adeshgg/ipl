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

export type TrackName = "jev" | "jev-direct" | "llm-eval" | "generate-object";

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
  "llm-eval": process.env.LLM_EVAL_MODEL ?? "anthropic/claude-haiku-4.5",
  "generate-object": process.env.LLM_OBJECT_MODEL ?? "google/gemini-2.5-flash",
};

export function runTrack(track: TrackName, lex: LexResult, raw: string, mask: boolean): Promise<TrackRun> {
  switch (track) {
    case "generate-object": return runGenerateObject(MODELS[track], lex, raw, mask);
    case "jev-direct":      return runJevDirect(MODELS[track], lex, raw, mask);
    default:                return runEvaluate(MODELS[track], lex, raw, mask);
  }
}
