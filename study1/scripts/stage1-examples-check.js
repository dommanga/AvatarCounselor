// Phase 7b-1b: do the Stage 1 examples of a prompt version reproduce their own stated ratings?
//   node --env-file-if-exists=.env --env-file-if-exists=.env.local scripts/stage1-examples-check.js --prompts v3 [--models gpt-6.1-terra@none] [--repeats 3]
// Each example is rated with a prompt that leaves that example out (so the model cannot copy its own answer key);
// the stated rating is what the example's Output block says. Same call settings as scripts/stage1-calibrate.js.
import fs from "node:fs";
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
const { values: a } = parseArgs({ options: { prompts: { type: "string" }, models: { type: "string" }, repeats: { type: "string" } } });
const V = a.prompts || "v3";
const MODELS = (a.models || "gpt-6.1-terra@none").split(",").map((m) => { const [model, effort] = m.split("@"); return { id: m, model, effort: effort || null }; });
const REPEATS = Number(a.repeats || 3);

const full = fs.readFileSync(path.join(EXP, "prompts", ...(V === "v1" ? [] : [V]), "stage1.md"), "utf8").trimEnd();
const blocks = [...full.matchAll(/# EXAMPLE (\d+)\n[\s\S]*?(?=# EXAMPLE \d+\n|# NOW RATE THIS ANSWER)/g)];
const examples = blocks.map((m) => ({
  n: m[1], block: m[0],
  transcript: m[0].match(/Transcript:\n"([\s\S]*?)"\n/)[1],
  stated: parseStage1(m[0].match(/Output:\n(\{[\s\S]*?\n\})/)[1]),
}));

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: LLM.requestTimeoutMs });
async function rate(m, prompt) {
  const params = { model: m.model, ...(m.effort ? { reasoning_effort: m.effort } : {}), temperature: STAGE1_TEMP };
  const { value } = await withRetries(async () => {
    try { return await client.chat.completions.create({ ...params, messages: [{ role: "user", content: prompt }] }); }
    catch (e) { if (e?.status) throw Object.assign(e, { noRetry: !isTransientStatus(e.status), retryAfterMs: retryAfterMs(e.headers) }); throw e; }
  }, { retries: LLM.retries, delays: LLM.retryDelaysMs, retryAfterCapMs: LLM.retryAfterCapMs });
  return value.choices[0].message.content.trim();
}

for (const m of MODELS) for (const ex of examples) {
  // leave this example out; renumber nothing (the numbers are only headings)
  const prompt = full.replace(ex.block, "").replace("<<QUESTION>>", () => QUESTIONS.q2).replace("<<TRANSCRIPT>>", () => ex.transcript);
  const stated = ELEMENTS.map((e) => ex.stated[e].rating).join("/");
  const got = [], misses = [];
  for (let r = 0; r < REPEATS; r++) {
    try {
      const s = parseStage1(await rate(m, prompt));
      const verbatim = ELEMENTS.every((e) => !s[e].quote || ex.transcript.includes(s[e].quote));
      got.push(ELEMENTS.map((e) => s[e].rating).join("/") + (verbatim ? "" : " (인용 불일치)"));
      for (const e of ELEMENTS) if (s[e].rating !== ex.stated[e].rating) misses.push(`    ${e} ${s[e].rating}: "${s[e].quote}"`);
    } catch (e) { got.push("오류: " + String(e?.message || e).slice(0, 80)); }
  }
  console.log(`${V} | ${m.id} | 예시 ${ex.n}: 서술 ${stated}  →  모델 ${got.join(", ")}`);
  if (misses.length) console.log([...new Set(misses)].join("\n"));
}
