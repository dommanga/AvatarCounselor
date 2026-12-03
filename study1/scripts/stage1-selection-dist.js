// Phase 7b-1b step 5: which element ends up as the strength / weakness (after the app's tie-breaking) under each prompt version.
//   node --env-file-if-exists=.env --env-file-if-exists=.env.local scripts/stage1-selection-dist.js --prompts v1,v2,v3 [--models gpt-6.1-terra@none] [--repeats 3]
// Answers: the corpus Q2 answers + experiment/calibration/q2_rating_set.json, de-duplicated by id.
// Strength / weakness are chosen exactly as lib/llm.js does (selectStrong / selectWeak, seeded by the transcript).
// Output: tables on the terminal + ~/dev/study1-model-compare/selection-<stamp>/results.json. Does not touch the database or the app.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import OpenAI from "openai";
import { LLM } from "../lib/config.js";
import { withRetries, isTransientStatus, retryAfterMs } from "../lib/retry.js";
import { ELEMENTS, parseStage1, selectStrong, selectWeak } from "../lib/pipeline.js";
import { STAGE1_TEMP } from "../lib/llm.js";
import { QUESTIONS } from "../src/questions.js";
import { CORPUS } from "../src/corpus.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXP = path.resolve(HERE, "../../experiment");
const { values: a } = parseArgs({ options: { prompts: { type: "string" }, models: { type: "string" }, repeats: { type: "string" } } });
const VERSIONS = (a.prompts || "v1,v2,v3").split(",");
const MODELS = (a.models || "gpt-6.1-terra@none").split(",").map((m) => { const [model, effort] = m.split("@"); return { id: m, model, effort: effort || null }; });
const REPEATS = Number(a.repeats || 3);
const SHORT = { situation: "S", task_and_action: "TA", result: "R" };

const promptOf = (v) => fs.readFileSync(path.join(EXP, "prompts", ...(v === "v1" ? [] : [v]), "stage1.md"), "utf8").trimEnd();
const answers = new Map();
for (const c of Object.values(CORPUS)) if (c.questionId === "q2") answers.set(c.id, { id: c.id, source: "corpus", transcript: c.transcript });
for (const x of JSON.parse(fs.readFileSync(path.join(EXP, "calibration/q2_rating_set.json"), "utf8")).answers) if (!answers.has(x.id)) answers.set(x.id, x);
const set = [...answers.values()];

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: LLM.requestTimeoutMs });
async function rate(m, prompt) {
  const params = { model: m.model, ...(m.effort ? { reasoning_effort: m.effort } : {}), temperature: STAGE1_TEMP };
  const { value } = await withRetries(async () => {
    try { return await client.chat.completions.create({ ...params, messages: [{ role: "user", content: prompt }] }); }
    catch (e) { if (e?.status) throw Object.assign(e, { noRetry: !isTransientStatus(e.status), retryAfterMs: retryAfterMs(e.headers) }); throw e; }
  }, { retries: LLM.retries, delays: LLM.retryDelaysMs, retryAfterCapMs: LLM.retryAfterCapMs });
  return value.choices[0].message.content.trim();
}

const jobs = [];
for (const v of VERSIONS) for (const m of MODELS) for (const ans of set) for (let r = 1; r <= REPEATS; r++) jobs.push({ v, m, ans, r });
console.log(`${jobs.length} Stage 1 calls (${VERSIONS.join(", ")} x ${MODELS.map((x) => x.id).join(", ")} x ${set.length} answers x ${REPEATS})`);
const runs = [];
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < jobs.length) {
    const j = jobs[next++];
    const prompt = promptOf(j.v).replace("<<QUESTION>>", () => QUESTIONS.q2).replace("<<TRANSCRIPT>>", () => j.ans.transcript);
    const rec = { version: j.v, model: j.m.id, answer_id: j.ans.id, repeat: j.r };
    try {
      const s = parseStage1(await rate(j.m, prompt));
      rec.ratings = Object.fromEntries(ELEMENTS.map((e) => [e, s[e].rating]));
      const top = Math.max(...ELEMENTS.map((e) => s[e].rating)), low = Math.min(...ELEMENTS.map((e) => s[e].rating));
      rec.strong = selectStrong(s, j.ans.transcript);
      rec.weak = selectWeak(s, j.ans.transcript, rec.strong);
      rec.tie = { strong: ELEMENTS.filter((e) => s[e].rating === top).length > 1, weak: ELEMENTS.filter((e) => e !== rec.strong && s[e].rating === low).length > 1 };
    } catch (e) { rec.error = String(e?.message || e); }
    runs.push(rec);
  }
}));

const pc = (k, n) => (n ? Math.round((100 * k) / n) + "%" : "–");
const summary = {};
for (const v of VERSIONS) for (const m of MODELS) {
  const rs = runs.filter((r) => r.version === v && r.model === m.id && r.ratings);
  const n = rs.length;
  const dist = Object.fromEntries(ELEMENTS.map((e) => [SHORT[e], [1, 2, 3, 4, 5].map((k) => rs.filter((r) => r.ratings[e] === k).length)]));
  const strong = Object.fromEntries(ELEMENTS.map((e) => [SHORT[e], rs.filter((r) => r.strong === e).length]));
  const weak = Object.fromEntries(ELEMENTS.map((e) => [SHORT[e], rs.filter((r) => r.weak === e).length]));
  const ties = { strong: rs.filter((r) => r.tie.strong).length, weak: rs.filter((r) => r.tie.weak).length };
  // skew: with three elements an even split is 33 %; flag a share of 60 % or more, or 10 % or less
  const skew = (c) => Object.entries(c).filter(([, k]) => k / n >= 0.6 || k / n <= 0.1).map(([e, k]) => `${e} ${pc(k, n)}`);
  summary[`${v} | ${m.id}`] = { n, dist, strong, weak, ties, skew: { strong: skew(strong), weak: skew(weak) } };
  console.log(`\n${v} | ${m.id}   (n=${n} 회, 답변 ${set.length}개 x ${REPEATS})`);
  console.log("  점수 분포 (1/2/3/4/5):  " + Object.entries(dist).map(([e, d]) => `${e} ${d.join("/")}`).join("   "));
  console.log("  strong:  " + Object.entries(strong).map(([e, k]) => `${e} ${k} (${pc(k, n)})`).join("   ") + `   동점 처리 ${ties.strong}회`);
  console.log("  weak:    " + Object.entries(weak).map(([e, k]) => `${e} ${k} (${pc(k, n)})`).join("   ") + `   동점 처리 ${ties.weak}회`);
  const flags = [...summary[`${v} | ${m.id}`].skew.strong.map((x) => "strong " + x), ...summary[`${v} | ${m.id}`].skew.weak.map((x) => "weak " + x)];
  console.log("  치우침 (≥60% 또는 ≤10%): " + (flags.length ? flags.join(", ") : "없음"));
}
console.log("\n답변별 strong/weak (3회 중; 버전별)");
for (const ans of set) {
  const cells = VERSIONS.map((v) => {
    const rs = runs.filter((r) => r.version === v && r.answer_id === ans.id && r.ratings);
    const tally = (k) => Object.entries(rs.reduce((o, r) => ((o[SHORT[r[k]]] = (o[SHORT[r[k]]] || 0) + 1), o), {})).map(([e, c]) => (c === rs.length ? e : `${e}×${c}`)).join("·");
    return `${v} ${tally("strong")}/${tally("weak")}`;
  });
  console.log(`  ${ans.id.padEnd(9)} ${cells.join("   ")}`);
}
const failed = runs.filter((r) => r.error).length;
const out = path.join(os.homedir(), "dev/study1-model-compare", "selection-" + new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15));
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "results.json"), JSON.stringify({ versions: VERSIONS, models: MODELS, repeats: REPEATS, answers: set.map((x) => x.id), summary, runs }, null, 2));
console.log(`\n호출 실패 ${failed}건 · 저장: ${path.join(out, "results.json")}`);
