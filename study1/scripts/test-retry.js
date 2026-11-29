// Retry behaviour of the external calls with fake HTTP responses (no network, no database):
// 429 / 5xx / network errors are retried with exponential backoff and Retry-After (capped); other 4xx are not;
// after the last attempt the error reaches the caller (the session flow then applies its rule, e.g. tts_error).
//   npm run test:retry

import { TTS, LLM } from "../lib/config.js";
import { synthesize } from "../lib/tts.js";
import { complete } from "../lib/llm.js";
import { withRetries, retryAfterMs } from "../lib/retry.js";

let passed = 0, failed = 0;
const check = (name, ok, info = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? `  (${info})` : ""}`); };

process.env.ELEVENLABS_API_KEY = "fake"; process.env.OPENAI_API_KEY = "fake";
TTS.retryDelaysMs = [100, 300]; TTS.retryAfterCapMs = 400;
LLM.retryDelaysMs = [10, 20]; LLM.retryAfterCapMs = 400;

// script: one entry per request, in order: a status number, "net" (connection error) or { status, headers }
const realFetch = globalThis.fetch;
let script = [], calls = [];
const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.includes("elevenlabs.io") && !u.includes("openai.com")) return realFetch(url, init);
  calls.push({ at: Date.now(), host: u.includes("openai") ? "openai" : "tts" });
  const step = script.shift() ?? 200;
  if (step === "net") throw new TypeError("fetch failed");
  const { status, headers } = typeof step === "number" ? { status: step, headers: {} } : step;
  if (status !== 200) return new Response("simulated", { status, headers });
  if (u.includes("openai")) return new Response(JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: " 안녕 " }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
  return new Response(MP3, { status: 200, headers: { "request-id": "r1" } });
};
const play = async (steps, fn) => {
  script = [...steps]; calls = [];
  const t0 = Date.now();
  try { return { ok: await fn(), ms: Date.now() - t0, n: calls.length }; } catch (e) { return { err: e, ms: Date.now() - t0, n: calls.length }; }
};
const tts = () => synthesize("테스트 문장");

// ---------- ElevenLabs ----------
let r = await play([429, 429, 200], tts);
check("TTS: 429, 429, then success -> retried, 3 attempts", r.ok?.attempts === 3 && r.n === 3 && r.ok.audio.length === MP3.length);
r = await play([503, 200], tts);
check("TTS: transient 503 -> retried once", r.ok?.attempts === 2 && r.n === 2);
r = await play(["net", 200], tts);
check("TTS: connection error -> retried", r.ok?.attempts === 2 && r.n === 2);
r = await play([500, 200], tts);
check("TTS: backoff waits before the retry (first delay 100 ms)", r.ms >= 95, `${r.ms} ms`);
r = await play([429, 429, 200], tts);
const gaps = [calls[1].at - calls[0].at, calls[2].at - calls[1].at];
check("TTS: exponential backoff: the second wait is longer than the first (100 -> 300 ms)", gaps[0] >= 95 && gaps[1] >= 290 && gaps[1] > gaps[0], gaps.join(" / ") + " ms");
r = await play([{ status: 429, headers: { "retry-after": "1" } }, 200], tts);
check("TTS: Retry-After longer than the cap is cut to the cap (400 ms), not 1 s", r.ok?.attempts === 2 && r.ms >= 390 && r.ms < 900, `${r.ms} ms`);
r = await play([{ status: 429, headers: { "retry-after": "0" } }, 200], tts);
check("TTS: a short Retry-After never shortens the scheduled wait", r.ok?.attempts === 2 && r.ms >= 95, `${r.ms} ms`);
r = await play([429, 429, 429, 200], tts);
check("TTS: 429 every time -> gives up after 3 attempts, the error carries 429 and the attempt count", r.err && r.n === 3 && r.err.attempts === 3 && /429/.test(r.err.message) && r.err.status === 429);
r = await play([500, 500, 500], tts);
check("TTS: 5xx every time -> gives up after 3 attempts", r.err && r.n === 3 && r.err.attempts === 3);
r = await play([401, 200], tts);
check("TTS: 401 is not retried (1 request)", r.err && r.n === 1 && r.err.attempts === 1);
r = await play([422, 200], tts);
check("TTS: 422 is not retried", r.err && r.n === 1);

// ---------- OpenAI ----------
const llm = () => complete("p", 0);
r = await play([{ status: 429, headers: { "retry-after-ms": "10" } }, 200], llm);
check("OpenAI: 429 then success -> retried, content returned (trimmed)", r.ok === "안녕" && r.n === 2);
r = await play([500, 502, 200], llm);
check("OpenAI: transient 5xx twice then success (3 requests)", r.ok === "안녕" && r.n === 3);
r = await play(["net", 200], llm);
check("OpenAI: connection error -> retried", r.ok === "안녕" && r.n === 2);
r = await play([429, 429, 429, 200], llm);
check("OpenAI: 429 every time -> gives up after 3 requests (the SDK's own retries are off)", r.err && r.n === 3 && r.err.status === 429);
r = await play([500, 500, 500], llm);
check("OpenAI: 5xx every time -> 3 requests, then the error", r.err && r.n === 3);
r = await play([401, 200], llm);
check("OpenAI: 401 is not retried", r.err && r.n === 1);
r = await play([{ status: 429, headers: { "retry-after": "30" } }, 200], llm);
check("OpenAI: a long Retry-After is capped (400 ms)", r.ok === "안녕" && r.ms >= 390 && r.ms < 1500, `${r.ms} ms`);

// ---------- helpers ----------
check("Retry-After parsing: seconds, retry-after-ms, HTTP date, missing", retryAfterMs(new Headers({ "retry-after": "2" })) === 2000 && retryAfterMs({ "retry-after-ms": "250" }) === 250
  && retryAfterMs(new Headers({ "retry-after": new Date(Date.now() + 5000).toUTCString() })) > 3000 && retryAfterMs(new Headers()) === null);
const w = await withRetries(async (n) => { if (n < 3) throw new Error("x"); return n; }, { retries: 2, delays: [1] });
check("withRetries: plain errors are retried too, value and attempts returned", w.value === 3 && w.attempts === 3);

globalThis.fetch = realFetch;
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
