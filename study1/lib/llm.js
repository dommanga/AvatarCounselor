// Stage 1 (assessment) + Stage 2 (feedback) OpenAI calls, shared by the dev endpoints
// (/api/assess, /api/feedback) and the participant flow (/api/session/answer).

import OpenAI from "openai";
import { LLM } from "./config.js";
import { withRetries, isTransientStatus, retryAfterMs } from "./retry.js";
import { STAGE1, STAGE2 } from "../prompts.js";
import { parseStage1, selectStrong, selectWeak, buildContext, extractFeedback } from "./pipeline.js";

export const MODEL = "gpt-6.1-terra";
export const REASONING_EFFORT = "none"; // the setting under which temperature is accepted (and the one the rubric was calibrated with)
export const STAGE1_TEMP = 0;
export const STAGE2_TEMP = 0.3;

let openai = null;
// maxRetries 0: retries are done by withRetries (below); fetch is looked up per call so tests can stub it
const client = () => (openai ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: LLM.requestTimeoutMs, fetch: (...a) => globalThis.fetch(...a) }));

// 429 / 5xx / timeouts / connection errors are retried with backoff; other 4xx (key, request) are not.
export async function complete(prompt, temperature) {
  const { value } = await withRetries(async () => {
    try {
      const r = await client().chat.completions.create({ model: MODEL, reasoning_effort: REASONING_EFFORT, temperature, messages: [{ role: "user", content: prompt }] });
      return r.choices[0].message.content.trim();
    } catch (e) {
      if (e?.status) throw Object.assign(e, { noRetry: !isTransientStatus(e.status), retryAfterMs: retryAfterMs(e.headers) });
      throw e; // no status: timeout or connection error, retried
    }
  }, { retries: LLM.retries, delays: LLM.retryDelaysMs, retryAfterCapMs: LLM.retryAfterCapMs });
  return value;
}

// -> { raw, scores, strong, weak, context }
export async function assess(question, transcript) {
  const prompt = STAGE1
    .replace("<<QUESTION>>", () => question)
    .replace("<<TRANSCRIPT>>", () => transcript);
  const raw = await complete(prompt, STAGE1_TEMP);
  const scores = parseStage1(raw);
  const strong = selectStrong(scores, transcript);
  const weak = selectWeak(scores, transcript, strong);
  const context = buildContext(question, transcript, strong, weak, scores);
  return { raw, scores, strong, weak, context };
}

// -> { raw, feedback }   raw = GROUNDING + FEEDBACK; feedback = the part the participant sees
export async function generateFeedback(context, condition) {
  const prompt = STAGE2[condition].replace("<<CONTEXT>>", () => context);
  const raw = await complete(prompt, STAGE2_TEMP);
  return { raw, feedback: extractFeedback(raw) };
}
