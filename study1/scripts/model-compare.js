// Phase 7b-0: basic comparison of feedback generation models. Does NOT touch the database. No LLM judging: the
// researcher reads the feedback and decides.
//   npm run model-compare -- --probe                 which temperature / reasoning-effort settings the API accepts (tiny calls)
//   npm run model-compare                            plan only: calls and estimated cost, nothing is spent
//   npm run model-compare -- --run [--answers a,b] [--resume <dir>] [--out <dir>]
//   npm run model-compare -- --mock                  offline fake model, to look at the report (no API calls)
//   npm run model-compare -- --run --prompts v3.2 --only gpt-6.1-terra@none --answers p1_q2,p2_q2 --variants a=v3.2:v3.2,b=v1:generic
//                                                    Phase 7b-1d: Stage 2 label variants of one model. Variant = <name>=<prompt folder for Stage 2>:<labels>
//                                                    (labels as in lib/pipeline.js buildContext: "v3.2" or "generic"). Stage 1 comes
//                                                    from --prompts and is run once per answer, shared by every variant; the report blinds the variants.
// Inputs: src/corpus.js q2 answers (researcher_made) + ../experiment/inputs/pilot_q2.json (pilot_real, optional).
// Same prompts, tie-breaking, temperatures (Stage 1 = 0, Stage 2 = 0.3), retry and timeout as lib/llm.js; only the model
// (and reasoning effort) changes. Every API call's full parameters are recorded in results.json.
// Output: ~/dev/study1-model-compare/<stamp>/{results.json, blind_key.json, report.html}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import OpenAI from "openai";
import { LLM } from "../lib/config.js";
import { withRetries, isTransientStatus, retryAfterMs } from "../lib/retry.js";
import { STAGE1 as APP_STAGE1, STAGE2 as APP_STAGE2 } from "../prompts.js";
import { ELEMENTS, parseStage1, selectStrong, selectWeak, buildContext, extractFeedback } from "../lib/pipeline.js";
import { STAGE1_TEMP, STAGE2_TEMP } from "../lib/llm.js";
const BASELINE = "gpt-4o"; // the app model until Phase 7b-1f (the app now runs gpt-6.1-terra, effort none: lib/llm.js)
import { CORPUS } from "../src/corpus.js";
import { QUESTIONS, CONDITIONS } from "../src/questions.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: {
  probe: { type: "boolean" }, run: { type: "boolean" }, mock: { type: "boolean" },
  answers: { type: "string" }, prompts: { type: "string" }, only: { type: "string" }, resume: { type: "string" }, out: { type: "string" }, pilot: { type: "string" }, variants: { type: "string" },
} });
const ROOT = path.join(os.homedir(), "dev", "study1-model-compare");
const PROBE_FILE = path.join(ROOT, "probe.json");
const PILOT_FILE = args.pilot || path.resolve(HERE, "../../experiment/inputs/pilot_q2.json");
// Prompt version: "app" = prompts.js as the app runs it; otherwise a folder of experiment/prompts/ (e.g. v2). The app's prompts.js is never changed here.
const PROMPT_VERSION = args.prompts || "app";
const loadPrompts = () => {
  if (PROMPT_VERSION === "app") return { STAGE1: APP_STAGE1, STAGE2: APP_STAGE2 };
  const dir = path.resolve(HERE, "../../experiment/prompts", PROMPT_VERSION);
  const rd = (f) => fs.readFileSync(path.join(dir, f), "utf8").trimEnd();
  return { STAGE1: rd("stage1.md"), STAGE2: Object.fromEntries(CONDITIONS.map((c) => [c, rd(`stage2_${c}.md`)])) };
};
const { STAGE1, STAGE2 } = loadPrompts();
const VARIANTS = (args.variants || "").split(",").filter(Boolean).map((v) => {
  const [id, rest] = v.split("="), [folder, labels] = (rest || "").split(":");
  const dir = path.resolve(HERE, "../../experiment/prompts", folder === "v1" ? "" : folder);
  const rd = (f) => fs.readFileSync(path.join(dir, f), "utf8").trimEnd();
  return { id, folder, labels, ctx: { labels }, STAGE2: Object.fromEntries(CONDITIONS.map((c) => [c, rd(`stage2_${c}.md`)])) };
});
const SESSIONS = 180; // 30 blocks x 6 cells (lib/config.js SLOT_BLOCKS); one Stage 1 + one Stage 2 per session (Q2 only)

// USD per 1M tokens. Source: OpenAI model pages (developers.openai.com/api/docs/models/<id>), checked 2026-11-30.
const MODELS = [
  { id: BASELINE, efforts: [null], price: { in: 2.5, cached: 1.25, out: 10 }, note: "Phase 7b-1f 전까지의 앱 모델(기준선). OpenAI 모델 페이지에서 Deprecated로 표시됨" },
  { id: "gpt-6-luna", efforts: ["none", "low"], price: { in: 0.10, cached: 0.01, out: 0.50 } },
  { id: "gpt-6.1-terra", efforts: ["none", "low"], price: { in: 1, cached: 0.05, out: 5 } },
  { id: "gpt-6.2-sol", efforts: ["none", "low"], price: { in: 2, cached: 0.1, out: 10 }, note: "reasoning.effort none을 API가 거부한다고 문서에 명시" },
];
const PROBE_EFFORTS = ["none", "low", "medium"]; // medium only informs the "can never keep temperature" verdict

// ---------- statistics ----------
const sorted = (xs) => [...xs].sort((a, b) => a - b);
const median = (xs) => { if (!xs.length) return null; const s = sorted(xs); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pctl = (xs, p) => (xs.length ? sorted(xs)[Math.ceil(p * xs.length) - 1] : null); // nearest rank
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const ms = (t0) => Math.round(performance.now() - t0);

// ---------- OpenAI ----------
let openai = null;
const client = () => (openai ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: LLM.requestTimeoutMs }));
const retryOpts = { retries: LLM.retries, delays: LLM.retryDelaysMs, retryAfterCapMs: LLM.retryAfterCapMs };

// One chat completion, exactly like lib/llm.js complete() plus model / reasoning_effort. Never throws: -> { ok, ... }.
// `temperature` undefined = not sent. latency_ms = the successful attempt; total_ms includes failed attempts and waits.
async function callModel(cfg, prompt, temperature, mockKind) {
  const params = { model: cfg.model, ...(cfg.effort ? { reasoning_effort: cfg.effort } : {}), ...(temperature != null ? { temperature } : {}) };
  const base = { params, messages_sha256: sha(prompt), prompt_chars: [...prompt].length };
  const t0 = performance.now();
  if (args.mock) return { ...base, ...mockCall(cfg, prompt, mockKind), total_ms: 0 };
  try {
    const { value, attempts } = await withRetries(async () => {
      const s = performance.now();
      try {
        const r = await client().chat.completions.create({ ...params, messages: [{ role: "user", content: prompt }] });
        return { r, ms: ms(s) };
      } catch (e) {
        if (e?.status) throw Object.assign(e, { noRetry: !isTransientStatus(e.status), retryAfterMs: retryAfterMs(e.headers) });
        throw e;
      }
    }, retryOpts);
    const r = value.r;
    return { ...base, ok: true, text: (r.choices[0].message.content || "").trim(), latency_ms: value.ms, total_ms: ms(t0), attempts,
      finish_reason: r.choices[0].finish_reason, usage: r.usage, response_model: r.model, response_id: r.id };
  } catch (e) {
    return { ...base, ok: false, error: String(e?.error?.message || e?.message || e), status: e?.status ?? null, attempts: e?.attempts ?? 1, total_ms: ms(t0) };
  }
}

// ---------- probe: what does the API accept? ----------
async function probe() {
  if (!process.env.OPENAI_API_KEY) { console.error("OPENAI_API_KEY is not set"); process.exit(1); }
  const prompt = "'확인'이라고만 답하세요.";
  const results = [];
  for (const m of MODELS) {
    for (const effort of m.efforts[0] === null ? [null] : PROBE_EFFORTS) {
      for (const temperature of [undefined, 0, 0.3]) {
        const params = { model: m.id, ...(effort ? { reasoning_effort: effort } : {}), ...(temperature != null ? { temperature } : {}) };
        let row;
        try {
          const r = await client().chat.completions.create({ ...params, messages: [{ role: "user", content: prompt }], max_completion_tokens: 400 });
          row = { ok: true, status: 200, finish_reason: r.choices[0].finish_reason, reasoning_tokens: r.usage?.completion_tokens_details?.reasoning_tokens ?? null, response_model: r.model };
        } catch (e) { row = { ok: false, status: e?.status ?? null, error: String(e?.error?.message || e?.message || e) }; }
        results.push({ model: m.id, effort, temperature: temperature ?? null, params, ...row });
        console.log(`  ${m.id.padEnd(14)} effort=${String(effort).padEnd(6)} temp=${String(temperature ?? "-").padEnd(3)} -> ${row.ok ? "OK" : `REJECTED ${row.status}: ${row.error}`}`);
      }
    }
  }
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(PROBE_FILE, JSON.stringify({ probed_at: new Date().toISOString(), results }, null, 2));
  console.log(`\nprobe saved: ${PROBE_FILE}`);
}

const loadProbe = () => {
  if (args.mock) return mockProbe();
  if (!fs.existsSync(PROBE_FILE)) { console.error(`No probe result. Run first:  npm run model-compare -- --probe`); process.exit(1); }
  return JSON.parse(fs.readFileSync(PROBE_FILE, "utf8"));
};

// -> { configs, excluded }. temperature rule: use 0 / 0.3 wherever the API accepts them; otherwise leave it out and say so.
function resolveConfigs(probeData) {
  const find = (model, effort, temperature) => probeData.results.find((r) => r.model === model && r.effort === effort && r.temperature === temperature);
  const configs = [], excluded = [];
  for (const m of MODELS) {
    const keepsAt = (effort) => find(m.id, effort, 0)?.ok && find(m.id, effort, 0.3)?.ok;
    const testedEfforts = m.efforts[0] === null ? [null] : PROBE_EFFORTS;
    const anyKeeps = testedEfforts.some((e) => find(m.id, e, null)?.ok && keepsAt(e));
    for (const effort of m.efforts) {
      const bare = find(m.id, effort, null);
      const id = effort ? `${m.id}@${effort}` : m.id;
      if (!bare?.ok) { excluded.push({ id, model: m.id, effort, reason: bare ? `API 거부: ${bare.error}` : "probe 결과 없음" }); continue; }
      const keeps = !!keepsAt(effort);
      configs.push({
        id, model: m.id, effort, price: m.price,
        temperature: keeps ? { stage1: STAGE1_TEMP, stage2: STAGE2_TEMP } : null,
        temperature_note: keeps ? `Stage 1 = ${STAGE1_TEMP}, Stage 2 = ${STAGE2_TEMP} 적용` : "temperature 미적용(이 설정에서 API가 거부)",
        param_unmaintainable_model: !anyKeeps, // no probed setting of this model accepts temperature
        note: m.note || null,
      });
    }
  }
  return { configs, excluded };
}

// ---------- inputs ----------
function loadAnswers() {
  const list = CORPUS.filter((c) => c.questionId === "q2").map((c) => ({ id: c.id, source: "researcher_made", transcript: c.transcript }));
  let pilot = 0;
  if (fs.existsSync(PILOT_FILE)) {
    let d;
    try { d = JSON.parse(fs.readFileSync(PILOT_FILE, "utf8")); } catch (e) { console.error(`${PILOT_FILE}: JSON을 읽을 수 없습니다 (${e.message})`); process.exit(1); }
    const items = Array.isArray(d) ? d : d.answers;
    if (!Array.isArray(items)) { console.error(`${PILOT_FILE}: "answers" 배열이 필요합니다.`); process.exit(1); }
    const seen = new Set(list.map((a) => a.id));
    for (const [i, it] of items.entries()) {
      const id = String(it?.id ?? "").trim(), transcript = String(it?.transcript ?? "").trim();
      if (!id || !transcript) { console.error(`${PILOT_FILE}: answers[${i}]에 id와 transcript가 필요합니다.`); process.exit(1); }
      if (seen.has(id)) { console.error(`${PILOT_FILE}: id "${id}"가 중복되거나 코퍼스 id와 겹칩니다.`); process.exit(1); }
      seen.add(id); list.push({ id, source: "pilot_real", transcript }); pilot++;
    }
  }
  const only = args.answers ? new Set(args.answers.split(",")) : null;
  const picked = only ? list.filter((a) => only.has(a.id)) : list;
  return { answers: picked, pilot };
}

// ---------- cost ----------
const tokensOf = (text) => { const hangul = (text.match(/[ㄱ-ㆎ가-힣]/g) || []).length; return Math.ceil((text.length - hangul) / 4 + hangul / 1.2); };
const costOf = (price, usage) => {
  if (!usage) return null;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return ((usage.prompt_tokens - cached) * price.in + cached * price.cached + usage.completion_tokens * price.out) / 1e6;
};

function plan(configs, excluded, answers, pilotCount) {
  const nA = answers.length, calls = nA * configs.length * (2 + CONDITIONS.length);
  const s1In = tokensOf(STAGE1) + 100, s2In = Math.max(...CONDITIONS.map((c) => tokensOf(STAGE2[c]))) + 400;
  const avgT = mean(answers.map((a) => tokensOf(a.transcript))) || 0;
  const OUT1 = 350, OUT2 = 450, REASON_LOW = 800; // assumed output / reasoning tokens per call
  const per = (cfg, reason) => {
    const r = cfg.effort === "low" ? reason : 0;
    const s1 = (s1In + avgT) * cfg.price.in + (OUT1 + r) * cfg.price.out;
    const s2 = (s2In + 2 * avgT) * cfg.price.in + (OUT2 + r) * cfg.price.out;
    return (2 * s1 + CONDITIONS.length * s2) / 1e6; // per answer: Stage 1 x2, Stage 2 x3 stances
  };
  const rows = configs.map((c) => ({ id: c.id, expected: per(c, REASON_LOW) * nA, upper: per(c, REASON_LOW * 3) * nA, perAnswer: per(c, REASON_LOW) }));
  console.log(`\n=== 실행 계획 (비용은 아직 쓰이지 않음) ===`);
  console.log(`답변 ${nA}개 (researcher_made ${nA - pilotCount}, pilot_real ${pilotCount}) x 설정 ${configs.length}개 x (Stage 1 두 번 + Stage 2 ${CONDITIONS.length} stance)`);
  console.log(`예상 API 호출 수: ${calls}`);
  for (const c of configs) console.log(`  - ${c.id.padEnd(22)} ${c.temperature_note}${c.param_unmaintainable_model ? "  [파라미터 유지 불가 모델]" : ""}`);
  for (const x of excluded) console.log(`  x ${x.id.padEnd(22)} 제외: ${x.reason}`);
  console.log(`\n예상 비용(USD, 토큰 수는 글자 수로 추정; 추론 토큰은 low에서 호출당 ~${REASON_LOW}개로 가정):`);
  for (const r of rows) console.log(`  ${r.id.padEnd(22)} ~$${r.expected.toFixed(3)}  (추론 토큰이 3배면 ~$${r.upper.toFixed(3)})  답변 1개 추가당 ~$${r.perAnswer.toFixed(4)}`);
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  console.log(`  합계                   ~$${sum("expected").toFixed(2)}  (상한 추정 ~$${sum("upper").toFixed(2)})`);
  console.log(`\n실행:  npm run model-compare -- --run`);
  return { calls, expected: sum("expected"), upper: sum("upper") };
}

// ---------- run ----------
function stage1Run(call, transcript) {
  const r = { ...call };
  if (!call.ok) { r.parsed = false; return r; }
  try {
    const scores = parseStage1(call.text);
    for (const e of ELEMENTS) { const v = scores[e].rating; if (!Number.isInteger(v) || v < 1 || v > 5) throw new Error(`${e} rating이 1~5 정수가 아닙니다: ${JSON.stringify(v)}`); }
    r.parsed = true; r.scores = scores; r.ratings = ELEMENTS.map((e) => scores[e].rating);
    r.quote_violations = ELEMENTS.filter((e) => scores[e].rating >= 2 && !String(scores[e].quote || "").trim()).length;
    r.strong = selectStrong(scores, transcript); r.weak = selectWeak(scores, transcript, r.strong);
  } catch (e) { r.parsed = false; r.parse_error = String(e?.message || e); }
  return r;
}

const stage1Shared = new Map(); // variants of one model share Stage 1: base config id|answer -> promise of the two runs
async function runStage1(cfg, a) {
  const prompt1 = STAGE1.replace("<<QUESTION>>", () => QUESTIONS.q2).replace("<<TRANSCRIPT>>", () => a.transcript);
  const stage1 = [];
  for (let i = 0; i < 2; i++) stage1.push(stage1Run(await callModel(cfg, prompt1, cfg.temperature?.stage1, "s1"), a.transcript));
  return stage1;
}

async function runOne(cfg, a) {
  const question = QUESTIONS.q2;
  const v = cfg.variant ? VARIANTS.find((x) => x.id === cfg.variant) : null;
  const key = `${cfg.base_id || cfg.id}|${a.id}`;
  if (!v || !stage1Shared.has(key)) stage1Shared.set(key, runStage1(cfg, a));
  const stage1 = await stage1Shared.get(key);
  const ctxRun = stage1.findIndex((r) => r.parsed); // first parseable run feeds Stage 2
  const stage2 = {};
  for (const stance of CONDITIONS) {
    if (ctxRun < 0) { stage2[stance] = { ok: false, skipped: true, error: "Stage 1 결과를 읽을 수 없어 건너뜀" }; continue; }
    const s = stage1[ctxRun];
    const context = buildContext(question, a.transcript, s.strong, s.weak, s.scores, v?.ctx);
    const call = await callModel(cfg, (v ? v.STAGE2 : STAGE2)[stance].replace("<<CONTEXT>>", () => context), cfg.temperature?.stage2, "s2");
    if (call.ok) {
      call.feedback = extractFeedback(call.text);
      call.chars = [...call.feedback].length;
      call.format_ok = /FEEDBACK:/i.test(call.text);
    }
    stage2[stance] = call;
  }
  return { answer_id: a.id, config_id: cfg.id, context_from_run: ctxRun < 0 ? null : ctxRun + 1, stage1, stage2 };
}

// ---------- statistics for the report ----------
function agreement(pairs) { // pairs of [ratingsA, ratingsB]
  if (!pairs.length) return null;
  const el = pairs.flatMap(([a, b]) => a.map((v, i) => v === b[i]));
  return {
    n_answers: pairs.length, element_exact: mean(el.map(Number)),
    all_three_exact: mean(pairs.map(([a, b]) => Number(a.every((v, i) => v === b[i])))),
    within_one: mean(pairs.flatMap(([a, b]) => a.map((v, i) => Number(Math.abs(v - b[i]) <= 1)))),
  };
}

function computeStats(configs, records) {
  const by = (cid) => records.filter((r) => r.config_id === cid);
  const base = by(BASELINE);
  const baseRun1 = new Map(base.map((r) => [r.answer_id, r.stage1[0]?.parsed ? r.stage1[0].ratings : null]));
  const out = {};
  for (const c of configs) {
    const recs = by(c.id);
    const s1 = recs.flatMap((r) => r.stage1), s2 = recs.flatMap((r) => CONDITIONS.map((st) => r.stage2[st]));
    const lat = (calls) => { const xs = calls.filter((x) => x.ok).map((x) => x.latency_ms); return { n: xs.length, median: median(xs), p90: pctl(xs, 0.9) }; };
    const totals = recs.flatMap((r) => CONDITIONS.map((st) => { const s = r.stage1.find((x) => x.ok), t = r.stage2[st]; return s && t.ok ? s.latency_ms + t.latency_ms : null; })).filter((x) => x != null);
    const sessionCosts = recs.flatMap((r) => CONDITIONS.map((st) => {
      const s = r.stage1.find((x) => x.ok), t = r.stage2[st];
      const a = s && costOf(c.price, s.usage), b = t.ok && costOf(c.price, t.usage);
      return a != null && b != null ? a + b : null;
    })).filter((x) => x != null);
    const tok = (calls, f) => mean(calls.filter((x) => x.ok && x.usage).map(f));
    const repeat = agreement(recs.filter((r) => r.stage1[0]?.parsed && r.stage1[1]?.parsed).map((r) => [r.stage1[0].ratings, r.stage1[1].ratings]));
    const vs4o = c.id === BASELINE ? null : agreement(recs.flatMap((r) => {
      const b = baseRun1.get(r.answer_id);
      return b ? r.stage1.filter((x) => x.parsed).map((x) => [x.ratings, b]) : [];
    }));
    const chars = s2.filter((x) => x.ok).map((x) => x.chars);
    const perStance = Object.fromEntries(CONDITIONS.map((st) => [st, median(recs.map((r) => r.stage2[st]).filter((x) => x.ok).map((x) => x.chars))]));
    out[c.id] = {
      calls: { stage1: s1.length, stage2: s2.length, failed: [...s1, ...s2].filter((x) => !x.ok).length, retried: [...s1, ...s2].filter((x) => (x.attempts ?? 1) > 1).length },
      stage1_parse_failures: s1.filter((x) => x.ok && !x.parsed).length,
      quote_violations: s1.filter((x) => x.parsed).reduce((a, x) => a + x.quote_violations, 0),
      stage2_format_missing: s2.filter((x) => x.ok && !x.format_ok).length,
      latency_ms: { stage1: lat(s1), stage2: lat(s2), total: { n: totals.length, median: median(totals), p90: pctl(totals, 0.9) } },
      tokens_mean: { stage1_in: tok(s1, (x) => x.usage.prompt_tokens), stage1_out: tok(s1, (x) => x.usage.completion_tokens), stage2_in: tok(s2, (x) => x.usage.prompt_tokens),
        stage2_out: tok(s2, (x) => x.usage.completion_tokens), reasoning: tok([...s1, ...s2], (x) => x.usage.completion_tokens_details?.reasoning_tokens ?? 0) },
      cost_per_session_usd: mean(sessionCosts), cost_180_usd: mean(sessionCosts) == null ? null : mean(sessionCosts) * SESSIONS,
      stage1_repeat: repeat, stage1_vs_gpt4o: vs4o,
      chars: { n: chars.length, min: chars.length ? Math.min(...chars) : null, median: median(chars), p90: pctl(chars, 0.9), max: chars.length ? Math.max(...chars) : null, values: chars, median_by_stance: perStance },
    };
  }
  return out;
}

// ---------- report ----------
function writeReport(dir, results) {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const order = results.configs.map((c) => c.id);
  for (let i = order.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [order[i], order[j]] = [order[j], order[i]]; } // Fisher-Yates
  const key = Object.fromEntries(order.map((id, i) => [id, letters[i]]));
  fs.writeFileSync(path.join(dir, "blind_key.json"), JSON.stringify({ note: "report label -> model config", key: Object.fromEntries(Object.entries(key).map(([id, l]) => [l, id])) }, null, 2));
  const data = {
    meta: { ...results.meta, sessions: SESSIONS }, configs: results.configs, excluded: results.excluded, answers: results.answers.map((a) => ({ id: a.id, source: a.source, transcript: a.transcript })),
    records: results.records, stats: results.stats, key, stances: CONDITIONS, elements: ELEMENTS, baseline: BASELINE,
  };
  const tpl = fs.readFileSync(path.join(HERE, "model-compare-report.html"), "utf8");
  const json = JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  fs.writeFileSync(path.join(dir, "report.html"), tpl.replace("/*__DATA__*/null", () => json));
}

// ---------- mock (offline) ----------
function mockProbe() {
  const results = [];
  for (const m of MODELS) for (const effort of m.efforts[0] === null ? [null] : PROBE_EFFORTS) for (const temperature of [null, 0, 0.3]) {
    const noneRejected = m.id === "gpt-6.2-sol" && effort === "none";
    const tempOk = effort === null || effort === "none";
    results.push({ model: m.id, effort, temperature, ok: !noneRejected && (temperature === null || tempOk), error: "mock" });
  }
  return { probed_at: "mock", results };
}
function mockCall(cfg, prompt, kind) {
  const h = parseInt(sha(cfg.id + prompt).slice(0, 8), 16);
  const rnd = (n) => (h >> (n % 24)) & 7;
  const lat = 800 + (h % 4000) * (cfg.effort === "low" ? 2 : 1);
  const reasoning = cfg.effort === "low" ? 300 + (h % 900) : 0;
  const text = kind === "s1"
    ? JSON.stringify(Object.fromEntries(["SITUATION", "TASK_AND_ACTION", "RESULT"].map((e, i) => [e, { rating: 1 + (rnd(i + (cfg.id.length)) % 5), quote: "모의 인용" }])))
    : `GROUNDING: (mock)\nFEEDBACK: [${cfg.id}] 모의 피드백입니다. ${"이 문장은 보고서 화면 확인용입니다. ".repeat(3 + (h % 5))}`;
  return { ok: true, text, latency_ms: lat, attempts: 1, finish_reason: "stop", response_model: cfg.model + "-mock", response_id: "mock",
    usage: { prompt_tokens: kind === "s1" ? 1900 : 1500, completion_tokens: (kind === "s1" ? 150 : 300) + reasoning, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: reasoning } } };
}

// ---------- main ----------
async function main() {
  if (args.probe) { await probe(); return; }
  const resolved = resolveConfigs(loadProbe());
  const only = args.only ? new Set(args.only.split(",")) : null;
  let configs = only ? resolved.configs.filter((c) => only.has(c.id)) : resolved.configs;
  if (VARIANTS.length) {
    if (configs.length !== 1) { console.error("--variants는 모델 설정 하나(--only)와 함께 씁니다."); process.exit(1); }
    configs = VARIANTS.map((v) => ({ ...configs[0], base_id: configs[0].id, id: `${configs[0].id} [${v.id}: Stage 2 ${v.folder}, labels ${v.labels}]`, variant: v.id }));
  }
  const excluded = only ? resolved.excluded.filter((x) => only.has(x.id)) : resolved.excluded;
  const { answers, pilot } = loadAnswers();
  if (!answers.length) { console.error("답변이 없습니다."); process.exit(1); }
  if (!configs.length) { console.error("실행 가능한 설정이 없습니다."); process.exit(1); }
  const est = plan(configs, excluded, answers, pilot);
  if (!args.run && !args.mock) { if (!fs.existsSync(PILOT_FILE)) console.log(`\n(참고: 파일럿 답변 파일이 없어 코퍼스 ${answers.length}개만 포함: ${PILOT_FILE})`); return; }
  if (!args.mock && !process.env.OPENAI_API_KEY) { console.error("OPENAI_API_KEY is not set"); process.exit(1); }

  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-");
  const dir = args.resume || args.out || path.join(ROOT, args.mock ? `${stamp}-mock` : stamp);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "results.json");
  const prev = args.resume && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  if (prev && prev.meta.prompt_version !== PROMPT_VERSION) { console.error(`이어하려는 결과는 프롬프트 ${prev.meta.prompt_version}로 만들어졌습니다. --prompts ${prev.meta.prompt_version}로 실행하세요.`); process.exit(1); }
  const results = {
    meta: { started_at: prev?.meta.started_at || new Date().toISOString(), mock: !!args.mock, prompt_version: PROMPT_VERSION, baseline: BASELINE, stage1_temperature: STAGE1_TEMP, stage2_temperature: STAGE2_TEMP,
      llm_settings: LLM, estimate: est, sessions_assumed: SESSIONS, pilot_answers: pilot, prompts_sha256: { stage1: sha(STAGE1), ...Object.fromEntries(CONDITIONS.map((c) => [`stage2_${c}`, sha(STAGE2[c])])) },
      variants: VARIANTS.length ? VARIANTS.map((v) => ({ id: v.id, stage2_folder: v.folder, labels: v.labels, context_opts: v.ctx, stage2_sha256: Object.fromEntries(CONDITIONS.map((c) => [c, sha(v.STAGE2[c])])) })) : null },
    configs, excluded, answers, records: (prev?.records || []).filter((r) => [...r.stage1, ...Object.values(r.stage2)].every((c) => c.ok)), // failed records are run again
    stats: null,
  };
  if (prev) { // a resumed run may add configs: keep the earlier ones, in the same order
    const have = new Set(configs.map((c) => c.id));
    results.configs = [...prev.configs.filter((c) => !have.has(c.id)), ...configs];
    results.excluded = [...prev.excluded.filter((x) => !results.excluded.some((y) => y.id === x.id)), ...results.excluded];
  }
  const save = () => fs.writeFileSync(file, JSON.stringify(results, null, 2));
  const done = new Set(results.records.map((r) => `${r.config_id}|${r.answer_id}`));
  console.log(`\n실행 시작 -> ${dir}${prev ? ` (이어하기: ${done.size}건 완료)` : ""}`);
  await Promise.all(configs.map(async (cfg) => { // configs in parallel (different models), one answer at a time within each
    for (const a of answers) {
      if (done.has(`${cfg.id}|${a.id}`)) continue;
      const rec = await runOne(cfg, a);
      results.records.push(rec); save();
      const calls = [...rec.stage1, ...Object.values(rec.stage2)];
      console.log(`  ${cfg.id.padEnd(22)} ${a.id.padEnd(8)} ${calls.filter((c) => c.ok).length}/${calls.length} ok`);
    }
  }));
  results.meta.finished_at = new Date().toISOString();
  results.stats = computeStats(results.configs, results.records);
  save();
  writeReport(dir, results);
  const actual = results.records.reduce((a, r) => { const c = results.configs.find((x) => x.id === r.config_id); return a + [...r.stage1, ...Object.values(r.stage2)].reduce((s, x) => s + (costOf(c.price, x.usage) ?? 0), 0); }, 0);
  console.log(`\n실제 사용 비용(토큰 기준 계산): $${actual.toFixed(3)}`);
  console.log(`보고서: ${path.join(dir, "report.html")}\n대응표: ${path.join(dir, "blind_key.json")}\n원본: ${file}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
