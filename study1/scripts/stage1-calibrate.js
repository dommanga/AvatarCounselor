// Phase 7b-1a step 3: compare Stage 1 ratings of prompt versions with the researcher's ratings (experiment/calibration/).
//   npm run stage1-calibrate -- --prompts v1,v2_q2only [--models gpt-4o,gpt-6.1-terra@none] [--repeats 3]
//     [--ratings experiment/calibration/researcher_ratings_v3.csv] [--set <rating set json>]   (defaults: researcher_ratings.csv, q2_rating_set.json;
//     the pilot check of experiment/calibration/out_of_sample_plan.md passes the pilot set from analysis/private/ and its ratings)
// A prompt version is a folder of experiment/prompts/ ("v1" = the folder itself, what the app runs today).
// Same call as lib/llm.js (Stage 1 temperature 0, same retry/timeout); only the model and the prompt text come from the arguments.
// Output: ~/dev/study1-model-compare/calibration-<stamp>/results.json + tables on the terminal. Does not touch the database or the app.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import OpenAI from "openai";
import { LLM } from "../lib/config.js";
import { withRetries, isTransientStatus, retryAfterMs } from "../lib/retry.js";
import { ELEMENTS, parseStage1 } from "../lib/pipeline.js";
import { STAGE1_TEMP } from "../lib/llm.js";
import { QUESTIONS } from "../src/questions.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXP = path.resolve(HERE, "../../experiment");
const { values: a } = parseArgs({ options: { prompts: { type: "string" }, models: { type: "string" }, repeats: { type: "string" }, out: { type: "string" }, ratings: { type: "string" }, set: { type: "string" } } });
const VERSIONS = (a.prompts || "v1,v2_q2only").split(",");
const MODELS = (a.models || "gpt-4o,gpt-6.1-terra@none").split(",").map((m) => { const [model, effort] = m.split("@"); return { id: m, model, effort: effort || null }; });
const REPEATS = Number(a.repeats || 3);
const SHORT = { situation: "S", task_and_action: "TA", result: "R" };

const promptOf = (v) => fs.readFileSync(path.join(EXP, "prompts", ...(v === "v1" ? [] : [v]), "stage1.md"), "utf8").trimEnd();
const fromRoot = (p) => path.resolve(EXP, "..", p);
const set = JSON.parse(fs.readFileSync(a.set ? fromRoot(a.set) : path.join(EXP, "calibration/q2_rating_set.json"), "utf8")).answers;
const human = Object.fromEntries(fs.readFileSync(a.ratings ? fromRoot(a.ratings) : path.join(EXP, "calibration/researcher_ratings.csv"), "utf8").trim().split("\n").slice(1)
  .map((l) => { const [id, S, TA, R] = l.replace(/"/g, "").split(","); return [id, { situation: +S, task_and_action: +TA, result: +R }]; }));
if (set.some((x) => !human[x.id])) { console.error("the researcher ratings do not cover the rating set"); process.exit(1); }

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: LLM.requestTimeoutMs });
async function rate(m, prompt) {
  const params = { model: m.model, ...(m.effort ? { reasoning_effort: m.effort } : {}), temperature: STAGE1_TEMP };
  const { value } = await withRetries(async () => {
    try { return await client.chat.completions.create({ ...params, messages: [{ role: "user", content: prompt }] }); }
    catch (e) { if (e?.status) throw Object.assign(e, { noRetry: !isTransientStatus(e.status), retryAfterMs: retryAfterMs(e.headers) }); throw e; }
  }, { retries: LLM.retries, delays: LLM.retryDelaysMs, retryAfterCapMs: LLM.retryAfterCapMs });
  return { params, text: value.choices[0].message.content.trim(), usage: value.usage };
}

const mean = (xs) => (xs.length ? xs.reduce((p, q) => p + q, 0) / xs.length : null);
const runs = [];
const jobs = [];
for (const v of VERSIONS) for (const m of MODELS) for (const ans of set) for (let r = 1; r <= REPEATS; r++) jobs.push({ v, m, ans, r });
console.log(`${jobs.length} Stage 1 calls (${VERSIONS.join(", ")} x ${MODELS.map((x) => x.id).join(", ")} x ${set.length} answers x ${REPEATS})`);
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < jobs.length) {
    const j = jobs[next++];
    const prompt = promptOf(j.v).replace("<<QUESTION>>", () => QUESTIONS.q2).replace("<<TRANSCRIPT>>", () => j.ans.transcript);
    const rec = { version: j.v, model: j.m.id, answer_id: j.ans.id, repeat: j.r };
    try {
      const c = await rate(j.m, prompt); Object.assign(rec, { params: c.params, usage: c.usage, raw: c.text });
      const s = parseStage1(c.text); rec.ratings = Object.fromEntries(ELEMENTS.map((e) => [e, s[e].rating]));
    } catch (e) { rec.error = String(e?.message || e); }
    runs.push(rec);
  }
}));

// ---- comparison with the researcher: per element and overall
function compare(rs) {
  const rows = [];
  for (const e of [...ELEMENTS, "all"]) {
    const d = rs.filter((r) => r.ratings).flatMap((r) => (e === "all" ? ELEMENTS : [e]).map((x) => r.ratings[x] - human[r.answer_id][x]));
    rows.push({ element: e === "all" ? "전체" : SHORT[e], n: d.length, exact: mean(d.map((x) => +(x === 0))), within1: mean(d.map((x) => +(Math.abs(x) <= 1))), mean_diff: mean(d), mae: mean(d.map(Math.abs)) });
  }
  return rows;
}
const table = {};
for (const v of VERSIONS) for (const m of MODELS) table[`${v} | ${m.id}`] = compare(runs.filter((r) => r.version === v && r.model === m.id));
const f = (x, d = 2) => (x == null ? "–" : x.toFixed(d)), pc = (x) => (x == null ? "–" : Math.round(x * 100) + "%");
for (const [k, rows] of Object.entries(table)) {
  console.log(`\n${k}   (diff = 모델 − 연구자; +면 후함)`);
  for (const r of rows) console.log(`  ${r.element.padEnd(3)} n=${String(r.n).padEnd(3)} 정확일치 ${pc(r.exact).padStart(4)}  ±1 ${pc(r.within1).padStart(4)}  평균차 ${(r.mean_diff >= 0 ? "+" : "") + f(r.mean_diff)}  MAE ${f(r.mae)}`);
}
// per answer: researcher vs mean model rating
for (const v of VERSIONS) for (const m of MODELS) {
  console.log(`\n${v} | ${m.id} — 답변별 (연구자 S/TA/R → 모델 평균 S/TA/R)`);
  for (const ans of set) {
    const rs = runs.filter((r) => r.version === v && r.model === m.id && r.answer_id === ans.id && r.ratings);
    console.log(`  ${ans.id.padEnd(9)} ${ELEMENTS.map((e) => human[ans.id][e]).join("/")}  →  ${ELEMENTS.map((e) => f(mean(rs.map((r) => r.ratings[e])), 1)).join("/")}   (${rs.length}회)`);
  }
}
const failed = runs.filter((r) => r.error).length;
const dir = a.out || path.join(os.homedir(), "dev", "study1-model-compare", `calibration-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-")}`);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify({ versions: VERSIONS, models: MODELS, repeats: REPEATS, human, table, runs }, null, 2));
console.log(`\n호출 실패 ${failed}건 · 저장: ${dir}/results.json`);
