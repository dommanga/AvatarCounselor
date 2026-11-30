// Intonation consistency check: the same feedback text is spoken several times (default 4), for two texts, with the
// configured TTS model and voice settings. Saves the takes and an index.html to listen through them. No database.
//   npm run voice-consistency [-- --takes 4] [--results <voice-eval results.json>] [--out <dir>]
// Texts: two of the spoken feedback texts of an earlier `npm run voice-eval` run (the newest one by default): the first run of
// each of the stances `direct` and `reversing` whose length is close to the median. Needs ELEVENLABS_API_KEY.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { TTS } from "../lib/config.js";
import { synthesize, mp3DurationSeconds } from "../lib/tts.js";

const { values: args } = parseArgs({ options: { takes: { type: "string", default: "4" }, results: { type: "string" }, out: { type: "string" } } });
const TAKES = Number(args.takes);
if (!process.env.ELEVENLABS_API_KEY) { console.error("ELEVENLABS_API_KEY is not set"); process.exit(1); }

const root = path.join(os.homedir(), "dev", "study1-voice-samples");
const results = args.results || fs.readdirSync(root).filter((d) => /^\d{8}-\d{4}/.test(d) && fs.existsSync(path.join(root, d, "results.json"))).sort().map((d) => path.join(root, d, "results.json")).at(-1);
if (!results) { console.error("no earlier voice-eval results.json found (npm run voice-eval first, or pass --results)"); process.exit(1); }
const runs = JSON.parse(fs.readFileSync(results, "utf8")).runs.filter((r) => r.ok && r.spoken);
const lens = runs.map((r) => r.chars).sort((a, b) => a - b), med = lens[lens.length >> 1];
const pick = (stance) => runs.filter((r) => r.stance === stance).sort((a, b) => Math.abs(a.chars - med) - Math.abs(b.chars - med))[0];
const TEXTS = [{ id: "A", ...pick("direct") }, { id: "B", ...pick("reversing") }];

const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-");
const OUT = args.out || path.join(root, `${stamp}-consistency`);
fs.mkdirSync(OUT, { recursive: true });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const out = [];
let chars = 0;
for (const t of TEXTS) {
  for (let k = 1; k <= TAKES; k++) {
    const v = await synthesize(t.spoken);              // the production path: configured model, voice, settings, retries
    const file = `text${t.id}_take${k}.mp3`;
    fs.writeFileSync(path.join(OUT, file), v.audio);
    chars += [...t.spoken].length;
    out.push({ text: t.id, take: k, file, audio_seconds: mp3DurationSeconds(v.audio), bytes: v.audio.length, latency_ms: v.latency_ms, attempts: v.attempts, request_id: v.request_id });
    console.log(`text ${t.id} take ${k}: ${out.at(-1).audio_seconds.toFixed(2)} s, ${v.latency_ms} ms`);
  }
}
const spread = (id) => { const x = out.filter((o) => o.text === id).map((o) => o.audio_seconds); return { min: Math.min(...x), max: Math.max(...x), range: Math.max(...x) - Math.min(...x) }; };
const meta = { made: new Date().toISOString(), source_results: results, tts: { model_id: TTS.modelId, voice_id: TTS.voiceId, voice_name: TTS.voiceName, voice_settings: TTS.voiceSettings, output_format: TTS.outputFormat, language_code: TTS.languageCode },
  texts: TEXTS.map((t) => ({ id: t.id, stance: t.stance, answer: t.answer, chars: t.chars, spoken: t.spoken })), takes: out, spread: { A: spread("A"), B: spread("B") }, characters_synthesized: chars };
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(meta, null, 2));
fs.writeFileSync(path.join(OUT, "index.html"), `<!doctype html><meta charset="utf-8"><title>TTS consistency</title>
<style>body{font:15px/1.6 -apple-system,"Apple SD Gothic Neo",sans-serif;max-width:860px;margin:24px auto;padding:0 16px}h2{margin-top:32px}audio{display:block;margin:4px 0 14px;width:100%}.t{background:#f5f6f8;padding:10px 12px;border-radius:4px}table{border-collapse:collapse}td,th{padding:2px 10px;text-align:right;border-bottom:1px solid #e3e5e8}code{font-size:12px}</style>
<h1>같은 문장, 여러 번 (억양 일관성)</h1>
<p>모델 <b>${esc(TTS.modelId)}</b>, 목소리 <b>${esc(TTS.voiceName)}</b> (<code>${esc(TTS.voiceId)}</code>), 설정 <code>${esc(JSON.stringify(TTS.voiceSettings))}</code>, 형식 <code>${esc(TTS.outputFormat)}</code>.</p>
${TEXTS.map((t) => `<h2>문장 ${t.id} <small>(${esc(t.stance)}, ${t.chars}자)</small></h2><div class="t">${esc(t.spoken)}</div>
<table><tr><th>take</th><th>길이(초)</th><th>지연(ms)</th></tr>${out.filter((o) => o.text === t.id).map((o) => `<tr><td>${o.take}</td><td>${o.audio_seconds.toFixed(2)}</td><td>${o.latency_ms}</td></tr>`).join("")}</table>
<p>길이 범위: ${spread(t.id).min.toFixed(2)}–${spread(t.id).max.toFixed(2)}초 (차이 ${spread(t.id).range.toFixed(2)}초)</p>
${out.filter((o) => o.text === t.id).map((o) => `<div>take ${o.take}</div><audio controls preload="none" src="${o.file}"></audio>`).join("")}`).join("")}`);
console.log(`\n${OUT}\n${chars} characters synthesized`);
