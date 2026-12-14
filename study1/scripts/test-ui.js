// Browser test: serves the app locally (static files + the /api/session handler) against a scratch database
// branch and drives it with headless Chrome over the DevTools protocol. A fake microphone stands in for the
// mic and SpeechRecognition is stubbed; the feedback is a real LLM call. Checks the participant flow and that
// every survey block renders as defined in survey_items.json (item order, groups, anchors, bold, inputs).
//   npm run test:ui -- --host <neon endpoint id of the dev branch> [--full] [--audio]
//   --full   also lets the thinking time (THINK_TIME_MS) run out (auto start) and the answer limit (ANSWER_MAX_MS) pass (auto submit)
//   --skip-admin  leave out the /admin section (G)
//   --shots <dir>  also save a screenshot of every participant screen of the text flow (and the voice screen) at 1440 and 1280 px
//                  wide (scenario and instructions also at 1024 px), numbered in flow order
//   --audio  upload the recorded chunks (needs Blob credentials in the environment); they are purged afterwards
// The voice-condition part (section D) needs ELEVENLABS_API_KEY and Blob credentials, otherwise it is skipped.
// Chrome: CHROME_PATH, default the macOS install.

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { THINK_TIME_MS, ANSWER_MAX_MS } from "../lib/config.js";
import { consentVersionLabel } from "../src/consent.js";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: { full: { type: "boolean", default: false }, audio: { type: "boolean", default: false }, "admin-only": { type: "boolean", default: false }, "skip-admin": { type: "boolean", default: false }, shots: { type: "string" } } });
process.env.AUDIO_UPLOAD_ENABLED = args.audio ? "true" : "false"; // read by lib/config.js at import time

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { requireTestDb } = await import("./cli.js");
requireTestDb();
const { createHarness, sleep, dbRetries } = await import("./test-lib.js");
const { default: handler } = await import("../api/session/[action].js");
const adminHandler = (await import("../api/admin/[action].js")).default;
const researcherHandler = (await import("../api/researcher/[action].js")).default;
const externalHandler = (await import("../api/external/[action].js")).default;
const { SURVEY, PHASES } = await import("../lib/survey.js");
const { conditionalText, rangeOf, anchorsOf, optionsOf, otherLabelOf } = await import("../src/survey-shared.js");
const { COPY } = await import("../src/copy.js");
const { QUESTIONS } = await import("../src/questions.js");
const { OE_MIN_CHARS, TEST_OVERRIDES } = await import("../lib/config.js");
const { missingCopyKeys } = await import("./check-copy.js");

const H = createHarness();
const { sql, check } = H;
const UI_BATCHES = ["UIAM", "UIAP", "UIAT"]; // (UIAT: a kind of an earlier version) // batches this test creates through /admin
await sql`DELETE FROM batches WHERE batch_id = ANY(${UI_BATCHES}::text[])`;
// This test's own participant ids (UI-*, UIA-*, harness batch TEST) and the links it issues through /admin (batch UIAT).
// A run that died before its cleanup leaves them behind, and a rerun would collide with them: remove those first.
await H.removeLeftovers(await sql`SELECT id, participant_id FROM sessions WHERE (participant_id ~ '^UIA?-' AND batch_id = 'TEST') OR batch_id IN ('UIAT', 'UIAM', 'UIAP')`);
const haveBlob = !!(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
let ttsRequests = 0; // ElevenLabs requests made by the handler in this process
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => { if (String(url).includes("api.elevenlabs.io")) ttsRequests++; return realFetch(url, init); };
const PORT = 3123, DEBUG = 9333;
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "study1-chrome-"));

// ---------- local server: static files + /api/session/* + /s/* -> index.html ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
const server = http.createServer(async (rq, rs) => {
  const url = new URL(rq.url, "http://localhost");
  const route = url.pathname.startsWith("/api/session/") ? handler : url.pathname.startsWith("/api/admin/") ? adminHandler : url.pathname.startsWith("/api/researcher/") ? researcherHandler : url.pathname.startsWith("/api/external/") ? externalHandler : null;
  if (route) {
    const chunks = [];
    for await (const c of rq) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const json = (rq.headers["content-type"] || "").includes("application/json");
    const req = {
      method: rq.method, headers: rq.headers, cookies: Object.fromEntries((rq.headers.cookie || "").split(/;\s*/).filter(Boolean).map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)])), query: { action: url.pathname.split("/").pop(), ...Object.fromEntries(url.searchParams) },
      body: json ? JSON.parse(raw.toString() || "{}") : undefined, async *[Symbol.asyncIterator]() { yield raw; },
    };
    const headers = {};
    const res = {
      code: 200, status(c) { this.code = c; return this; }, setHeader(k, v) { headers[k] = v; },
      json(d) { rs.writeHead(this.code, { ...headers, "content-type": "application/json" }); rs.end(JSON.stringify(d)); },
      end(buf) { rs.writeHead(this.code, headers); rs.end(buf); }, // the spoken feedback (mp3)
    };
    try { await route(req, res); } catch (e) { rs.writeHead(500); rs.end(String(e)); }
    return;
  }
  const file = url.pathname.startsWith("/s/") || url.pathname === "/" ? "/index.html" : url.pathname === "/admin" ? "/admin.html" : url.pathname;
  const p = path.join(ROOT, file);
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { rs.writeHead(404); return rs.end("not found"); }
  rs.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream", "referrer-policy": "no-referrer" });
  fs.createReadStream(p).pipe(rs);
}).listen(PORT);

// ---------- Chrome + CDP ----------
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${DEBUG}`, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
  "--autoplay-policy=no-user-gesture-required", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore" });
for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${DEBUG}/json/version`); break; } catch { await sleep(200); } }

const consoleIssues = [];
async function newPage() {
  const t = await (await fetch(`http://localhost:${DEBUG}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let n = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
    if (m.method === "Runtime.exceptionThrown") consoleIssues.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleIssues.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 200)}`);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++n; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  await send("Runtime.enable"); await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); // layout checks (widths, one-row scales) need a fixed desktop size
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expression, timeoutMs = 15000, label = expression) => {
    const t0 = Date.now();
    for (;;) {
      try { if (await ev(expression)) return true; } catch { /* page navigating */ }
      if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for: ${label}`);
      await sleep(200);
    }
  };
  const screen = (id) => `(() => { const s = document.getElementById("${id}"); return !!s && !s.classList.contains("hidden"); })()`;
  const click = (id) => ev(`document.getElementById("${id}").click()`);
  const reloadTo = async (screenId) => {
    await sleep(1200); // events are sent in the background: let the last click reach the server before leaving
    await ev(`window.__old = 1`);
    await send("Page.reload");
    await waitFor(`window.__old === undefined && document.readyState === "complete"`, 20000, "fresh document");
    await waitFor(screen(screenId), 20000, `${screenId} after reload`);
    await sleep(400);
  };
  const resize = (width, height = 900) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  return { send, ev, waitFor, screen, click, reloadTo, resize, close: () => ws.close() };
}

// screenshots of the screen on display (--shots): the full page height at each desktop width
let shotSeq = 0;
async function shot(pg, name, { narrow = false } = {}) {
  if (!args.shots) return;
  fs.mkdirSync(args.shots, { recursive: true });
  const n = String(++shotSeq).padStart(2, "0");
  await sleep(250); // the fade between screens
  for (const w of narrow ? [1440, 1280, 1024] : [1440, 1280]) {
    await pg.resize(w, 900);
    await sleep(150);
    const h = await pg.ev(`Math.ceil(document.documentElement.scrollHeight)`);
    await pg.resize(w, Math.min(Math.max(900, h), 7000));
    await sleep(150);
    const { data } = await pg.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(args.shots, `${n}-${name}-${w}.png`), Buffer.from(data, "base64"));
  }
  await pg.resize(1280, 900);
}

// keeps the page's Audio elements reachable and makes the first play() of every page load fail, like a browser that wants a click
const AUDIO_STUB = `(() => {
  const RealAudio = window.Audio, realPlay = HTMLMediaElement.prototype.play;
  let first = true;
  window.__audios = [];
  window.Audio = function (...a) { const el = new RealAudio(...a); window.__audios.push(el); return el; };
  window.Audio.prototype = RealAudio.prototype;
  HTMLMediaElement.prototype.play = function () { if (first) { first = false; return Promise.reject(new DOMException("blocked", "NotAllowedError")); } return realPlay.call(this); };
})();`;

const STUB = `(() => {
  class FakeSR {
    constructor() { this.onresult = this.onend = this.onerror = this.onstart = null; this._t = null; this._running = false; this._life = 0; }
    start() {
      if (this._running) throw new Error("already started");
      this._running = true; this._life = 0;
      setTimeout(() => this.onstart && this.onstart(), 0);
      this._t = setInterval(() => {
        this._life++;
        const ans = (() => { const el = document.getElementById("p-answering"); return !!el && !el.classList.contains("hidden"); })();
        const text = !ans ? (window.__micText || "오늘은 하늘이 맑고 바람이 시원하게 붑니다") : "제가 이끌어서 끝까지 해낸 동아리 행사 기획 경험을 말씀드리겠습니다 " + (++window.__segCount);
        const r = [{ transcript: text }]; r.isFinal = true;
        this.onresult && this.onresult({ resultIndex: 0, results: [r] });
        if (ans && this._life === 3 && !window.__ended) { window.__ended = true; clearInterval(this._t); this._running = false; this.onend && this.onend(); } // the browser ends recognition on silence
      }, 700);
    }
    stop() { clearInterval(this._t); this._running = false; setTimeout(() => this.onend && this.onend(), 30); }
  }
  window.__segCount = 0;
  window.SpeechRecognition = window.webkitSpeechRecognition = FakeSR;
})();`;

// ---------- survey screens ----------
// answers every item of the displayed block; overrides: { item_id: value }. AT items get their correct value.
const fillExpr = (overrides = {}) => `(() => { const ov = ${JSON.stringify(overrides)};
  for (const el of document.querySelectorAll("#p-surveyItems .evalitem")) {
    const id = el.dataset.item, label = (el.querySelector(".qlabel") || {}).textContent || "";
    const radios = [...el.querySelectorAll("input[type=radio]")], checks = [...el.querySelectorAll("input[type=checkbox]")];
    const num = el.querySelector("input.numinput"), ta = el.querySelector("textarea");
    const set = (input, v) => { input.value = v; input.dispatchEvent(new Event("input", { bubbles: true })); };
    if (num) set(num, "25");
    else if (ta) set(ta, "테스트 응답을 입력합니다.");
    else if (radios.length) { let pick = radios[0]; const want = id in ov ? String(ov[id]) : id === "AT1" ? "2" : id === "AT2" ? "8" : null; if (want !== null) pick = radios.find((r) => r.value === want) || pick; pick.click(); }
    else if (checks.length) checks[0].click();
  } })()`;

const plain = (s) => String(s ?? "").replace(/\*\*/g, "");
const DOM_EXPR = `(() => ({
  progress: document.getElementById("p-surveyProgress").textContent,
  index: Number(document.getElementById("p-surveyProgress").dataset.index), barShown: !document.querySelector("#p-survey .progressbar").classList.contains("hidden"),
  title: document.getElementById("p-surveyTitle").classList.contains("hidden") ? "" : document.getElementById("p-surveyTitle").textContent,
  instruction: document.getElementById("p-surveyInstr").classList.contains("hidden") ? "" : document.getElementById("p-surveyInstr").textContent,
  nodes: [...document.querySelectorAll("#p-surveyItems > *")].map((el) => el.classList.contains("evalitem") ? {
    t: "item", id: el.dataset.item, label: (el.querySelector(".qlabel") || {}).textContent || "", strong: el.querySelectorAll(".qlabel strong").length,
    hint: (el.querySelector(".hint") || {}).textContent || "",
    pills: [...el.querySelectorAll(".pill")].map((p) => p.textContent),
    anchors: [...el.querySelectorAll(".anchor")].filter((a) => a.textContent).map((a) => ({ text: a.textContent, value: Number(a.dataset.value) })),
    scale: (() => { // one row: [left label] circles (numbers above) [right label]
      const sc = el.querySelector(".scale"); if (!sc) return null;
      const R = (e) => e.getBoundingClientRect(), cy = (b) => b.top + b.height / 2;
      const l = R(sc.querySelector(".anchor.left")), rr = R(sc.querySelector(".anchor.right")), m = [...sc.querySelectorAll(".mark")].map(R), n = [...sc.querySelectorAll(".pill")].map(R);
      return { oneRow: m.every((b) => Math.abs(cy(b) - cy(m[0])) < 1) && Math.abs(cy(l) - cy(m[0])) < 14 && Math.abs(cy(rr) - cy(m[0])) < 14,
        order: l.right <= m[0].left && m[m.length - 1].right <= rr.left,
        numbersAbove: n.every((b, k) => b.bottom <= m[k].top + 1 && Math.abs(b.left + b.width / 2 - (m[k].left + m[k].width / 2)) < 1) };
    })(),
    options: [...el.querySelectorAll(".choice span")].map((s) => s.textContent), kind: (el.querySelector(".choice input") || {}).type || "",
    num: !!el.querySelector("input.numinput"), numMax: (el.querySelector("input.numinput") || {}).maxLength, textarea: !!el.querySelector("textarea"),
    placeholder: (el.querySelector("textarea") || {}).placeholder || "", otherBox: !!el.querySelector(".othertext"),
  } : { t: el.className.split(" ")[0], text: el.textContent }),
}))()`;

// differences between the rendered block and survey_items.json + the session's stored order
function expectBlock(phase, block, order, dom, values) {
  const bad = [];
  if (dom.instruction !== (block.instruction ?? "")) bad.push(`instruction "${dom.instruction}"`);
  if (dom.title !== (block.title ?? "")) bad.push("title");
  const items = new Map(block.items.map((i) => [i.id, i]));
  const groups = new Map((block.groups || []).map((g) => [g.id, g]));
  const expectSeq = [];
  if (block.stem) expectSeq.push(`blockstem:${plain(block.stem)}`);
  let last;
  for (const id of order) {
    const it = items.get(id);
    if (it.group !== last) { const st = groups.get(it.group)?.stem; if (st) expectSeq.push(`groupstem:${plain(st)}`); last = it.group; }
    expectSeq.push(`item:${id}`);
  }
  const gotSeq = dom.nodes.map((n) => (n.t === "item" ? `item:${n.id}` : `${n.t}:${n.text}`));
  if (gotSeq.join("\n") !== expectSeq.join("\n")) bad.push(`sequence ${gotSeq.join(" > ")} != ${expectSeq.join(" > ")}`);
  for (const n of dom.nodes.filter((x) => x.t === "item")) {
    const it = items.get(n.id);
    if (!it) continue;
    const type = it.type ?? "likert";
    const text = it.conditional ? conditionalText(it, values) : (it.text ?? "");
    if (n.label !== plain(text)) bad.push(`${n.id} label "${n.label}"`);
    if (n.strong !== (String(text).match(/\*\*(.+?)\*\*/g) || []).length) bad.push(`${n.id} bold x${n.strong}`);
    if (n.hint !== (it.hint ?? "")) bad.push(`${n.id} hint`);
    if (type === "likert" || type === "semantic") {
      const [min, max] = rangeOf(it, block);
      const want = Array.from({ length: max - min + 1 }, (_, k) => String(min + k));
      if (n.pills.join() !== want.join()) bad.push(`${n.id} pills ${n.pills}`);
      const anchors = Object.entries(anchorsOf(it, block)).map(([v, t]) => ({ text: plain(t), value: Number(v) }));
      if (JSON.stringify(n.anchors) !== JSON.stringify(anchors)) bad.push(`${n.id} anchors ${JSON.stringify(n.anchors)}`);
      if (!(n.scale.oneRow && n.scale.order && n.scale.numbersAbove)) bad.push(`${n.id} scale layout ${JSON.stringify(n.scale)}`);
    } else if (type === "single" || type === "multi") {
      if (n.options.join("|") !== optionsOf(it).join("|") || n.kind !== (type === "single" ? "radio" : "checkbox")) bad.push(`${n.id} options ${n.options}`);
      if (n.otherBox !== !!otherLabelOf(it)) bad.push(`${n.id} other box`);
    } else if (type === "number") {
      if (!n.num || n.numMax !== String(rangeOf(it, block)[1]).length) bad.push(`${n.id} number input`);
    } else if (type === "text") {
      if (!n.textarea || n.placeholder !== COPY.surveyTextPlaceholder(OE_MIN_CHARS)) bad.push(`${n.id} textarea "${n.placeholder}"`);
    }
  }
  return bad;
}

// Walks survey blocks of one phase until `until` is true: checks each rendered block, fills and submits it.
// overrides apply to matching items; onBlock(blockId, page) runs extra checks while the block is shown.
async function runSurvey(p, phase, stored, until, { overrides = {}, values = {}, onBlock, shotPrefix } = {}) {
  const blocks = SURVEY[phase];
  for (let guard = 0; guard < 12; guard++) {
    await p.waitFor(`${p.screen("p-survey")} || (${until})`, 25000, `${phase} survey block or next screen`);
    if (await p.ev(until)) return;
    const dom = await p.ev(DOM_EXPR);
    const idx = dom.index;
    const block = blocks[idx];
    const bad = expectBlock(phase, block, stored[phase][block.block], dom, values);
    const label = COPY.surveyOf(phase);
    check(`${block.block}: renders as defined`, bad.length === 0 && dom.progress === label && !/\d/.test(dom.progress) && dom.barShown === (phase !== "mid"), bad.slice(0, 3).join("; ") || dom.progress);
    if (onBlock) await onBlock(block.block, p);
    if (shotPrefix) await shot(p, `${shotPrefix}-${block.block}`);
    await p.ev(fillExpr(overrides));
    await p.click("p-surveyNext");
    await p.waitFor(`document.getElementById("p-surveyProgress").dataset.index !== ${JSON.stringify(String(dom.index))} || document.getElementById("p-surveyProgress").textContent !== ${JSON.stringify(dom.progress)} || !${p.screen("p-survey")}`, 25000, "block saved");
    for (const it of block.items) if (it.id in overrides) values[it.id] = overrides[it.id];
  }
}

// Opens a prepared session (consented through the API, at the scenario stage) in a new page and plays through scenario ->
// answer instructions -> question -> a short answer -> the self-rating screen. -> the page
async function openAndAnswer(session, extraScripts = []) {
  const pg = await newPage();
  await pg.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
  for (const source of extraScripts) await pg.send("Page.addScriptToEvaluateOnNewDocument", { source });
  await pg.send("Page.navigate", { url: `http://localhost:${PORT}/s/${session.token}` });
  await pg.waitFor(pg.screen("p-scenario"), 20000, "scenario after the resume");
  await pg.click("p-scenarioNext");
  await pg.waitFor(pg.screen("p-qguide"), 5000, "answer instructions");
  await pg.click("p-qguideStart");
  await pg.waitFor(pg.screen("p-question"), 5000, "question screen");
  await pg.click("p-startBtn");
  await pg.waitFor(`!document.getElementById("p-answering").classList.contains("hidden")`, 10000, "answering panel");
  await sleep(4500);
  await pg.click("p-doneBtn");
  await pg.waitFor(`${pg.screen("p-survey")} && document.getElementById("p-surveyProgress").textContent === ${JSON.stringify(COPY.surveyProgress.mid)}`, 30000, "self-rating");
  return pg;
}
// a consented session in the text condition, moved up to the scenario stage and handed over to a new page
async function textSessionAtScenario(pid) {
  const x = await H.started(pid, { modality: "text" });
  for (const t of ["device_test_done", "survey_pre_submitted", "notice_confirmed", "scenario_shown"]) await x.T.event(t); // (H.started has passed the microphone test)
  await x.T.release();
  return x;
}
async function waitRow(table, sessionId) {
  for (let i = 0; i < 30; i++) {
    const [r] = await sql.query(`SELECT * FROM ${table} WHERE session_id = $1`, [sessionId]);
    if (r) return r;
    await sleep(200);
  }
  return null;
}

const storedOrder = async (id) => (await sql`SELECT survey_order FROM sessions WHERE id = ${id}`)[0].survey_order;

async function toQuestion(p, token, sessionId) {
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
  await p.send("Page.navigate", { url: `http://localhost:${PORT}/s/${token}` });
  await p.waitFor(p.screen("p-consent"), 20000, "consent screen");
  await shot(p, "consent");
  check("tab title is 면접 연습 and no 'AI 면접 코치' header on the page", (await p.ev(`document.title`)) === "면접 연습" && !(await p.ev(`document.body.innerText.includes("AI 면접 코치")`)));
  // consent screen: version label on top, no pdf hyperlink, the download note, no floating button yet
  check("consent screen: version label at the top left, no PDF hyperlink, floating [동의서] still hidden", (await p.ev(`document.querySelector("#p-consentDoc .cver")?.textContent`)) === consentVersionLabel()
    && !(await p.ev(`!!document.querySelector('#p-consent a[href*=".pdf"], #p-consent a[download]')`)) && (await p.ev(`document.getElementById("p-consentFloat").classList.contains("hidden")`)));
  check("consent screen: the note says the file downloads on [동의합니다] and later from the top right", (await p.ev(`document.querySelector("#p-consent .consentnote").textContent`)) === plain(COPY.consentDownloadNote)
    && /동의합니다.*내려받아집니다/.test(COPY.consentDownloadNote) && /오른쪽 위/.test(COPY.consentDownloadNote));
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), "study1-dl-"));
  await p.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl }).catch(() => p.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dl }));
  const [{ participant_id: dlPid }] = await sql`SELECT participant_id FROM sessions WHERE id = ${sessionId}`;
  const dlFile = path.join(dl, COPY.consentFileName(dlPid));
  const gotFile = async () => { for (let i = 0; i < 50; i++) { if (fs.existsSync(dlFile) && fs.statSync(dlFile).size > 1000) return fs.readFileSync(dlFile); await sleep(200); } return null; };
  await p.ev(`document.querySelector('input[name="p-withdrawData"][value="use"]').click(); document.querySelector('input[name="p-notify"][value="yes"]').click(); document.getElementById("p-consentAgree").click();`);
  await p.click("p-consentBtn");
  await p.waitFor(p.screen("p-device"), 20000, "device test");
  await shot(p, "device-speaker");
  const first = await gotFile();
  check("[동의합니다]: the consent is recorded and the form downloads at once (연구참여동의서_<참가자번호>.pdf)", !!first && first.subarray(0, 5).toString() === "%PDF-",
    first ? `${first.length} bytes` : "no file");
  check("after consent: the floating [동의서] button is shown", !(await p.ev(`document.getElementById("p-consentFloat").classList.contains("hidden")`))
    && (await p.ev(`document.getElementById("p-consentFloat").textContent`)) === COPY.consentFloatBtn);
  fs.rmSync(dlFile, { force: true });
  await p.click("p-consentFloat");
  const again = await gotFile();
  check("the floating [동의서] button downloads the form again", !!again && again.subarray(0, 5).toString() === "%PDF-", again ? `${again.length} bytes` : "no file");
  await sql`UPDATE sessions SET modality = 'text' WHERE id = ${sessionId}`; // flow B is the text condition; its cell came from the slot sequence
  // speaker: a play / stop icon button and a level bar; [다음] is enabled by the first play, stopping is optional
  check("speaker wording", (await p.ev(`document.querySelector("#p-spkStep p").textContent`)) === plain(COPY.speakerGuide) && !COPY.speakerGuide.includes("["));
  const spk = () => p.ev(`({ state: document.getElementById("p-spkPlay").dataset.state, label: document.getElementById("p-spkPlay").getAttribute("aria-label"), text: document.getElementById("p-spkPlay").textContent.trim(),
    nextShown: !document.getElementById("p-spkNext").classList.contains("hidden"), nextDisabled: document.getElementById("p-spkNext").disabled, level: Math.max(0, ...[...document.querySelectorAll("#p-spkVu .vubars span")].map((e) => parseFloat(e.style.height) || 0)), on: document.querySelectorAll("#p-spkVu .vubars span.on").length })`);
  const before = await spk();
  check("before playing: a play icon button (no text), [다음] shown but disabled", before.state === "stopped" && before.label === COPY.speakerPlay && before.text === "" && before.nextShown && before.nextDisabled && before.level <= 14 && before.on === 0);
  await p.click("p-spkPlay");
  await sleep(500);
  await shot(p, "device-speaker-playing");
  let peak = 0;
  let onSeen = 0;
  for (let k = 0; k < 14; k++) { await sleep(120); const x = await spk(); peak = Math.max(peak, x.level); onSeen = Math.max(onSeen, x.on); }
  const playing = await spk();
  check("while playing: a stop icon, [다음] already enabled, the sound bars follow the output (taller, accent colour while there is sound)", playing.state === "playing" && playing.label === COPY.speakerStop && playing.nextShown && !playing.nextDisabled && peak > 25 && onSeen > 0, `peak ${peak}%, bars on ${onSeen}`);
  const vuGeo = await p.ev(`(() => { const R = (e) => e.getBoundingClientRect(), v = document.getElementById("p-spkVu"), box = document.getElementById("p-spkStep"), bars = [...v.querySelectorAll(".vubars span")], rv = R(v), rb = R(box), land = R(document.querySelector("#p-device .landing"));
    return { bars: bars.length, icon: !!v.querySelector("svg.vuicon"), tall: bars.every((b) => R(b).height >= R(b).width), narrow: rv.width <= land.width / 4 + 0.5, centered: Math.abs(rv.left + rv.width / 2 - (rb.left + rb.width / 2)) < 3, w: Math.round(rv.width), land: Math.round(land.width),
      accent: getComputedStyle(bars[3]).backgroundColor, grey: getComputedStyle(bars[0]).backgroundColor }; })()`);
  check("speaker test: 5-7 vertical bars beside the speaker icon, centred, at most a quarter of the content width", vuGeo.bars >= 5 && vuGeo.bars <= 7 && vuGeo.icon && vuGeo.narrow && vuGeo.centered, JSON.stringify(vuGeo));
  await p.click("p-spkPlay");
  await sleep(1500);
  const stopped = await spk();
  check("after stopping: play icon again, [다음] stays enabled, the sound bars fall back to grey", stopped.state === "stopped" && stopped.label === COPY.speakerPlay && !stopped.nextDisabled && stopped.level <= 14 && stopped.on === 0, `level ${stopped.level}%`);
  await p.click("p-spkPlay"); await sleep(600); // a second play, ended by [다음]
  await p.click("p-spkNext");
  check("[다음] while the tone plays goes on to the microphone", await p.ev(`document.getElementById("p-spkStep").classList.contains("hidden") && !document.getElementById("p-micStep").classList.contains("hidden")`));
  await p.click("p-micAllow");
  await p.waitFor(`!document.getElementById("p-micTest").classList.contains("hidden")`, 8000, "mic test panel");
  await shot(p, "device-mic");
  // [다음] is there but off until an attempt recognizes at least MIC_TEST_MIN_CHARS non-whitespace characters; retrying is unlimited
  const micNext = () => p.ev(`({ shown: !document.getElementById("p-micNext").classList.contains("hidden"), disabled: document.getElementById("p-micNext").disabled })`);
  const micBefore = await micNext();
  check("microphone test: [다음] is shown but disabled before any attempt", micBefore.shown && micBefore.disabled);
  await p.ev(`window.__micText = "하늘 맑"`); // 3 characters without spaces
  await p.click("p-micAction"); await sleep(1600); await p.click("p-micAction");
  await p.waitFor(`document.getElementById("p-micAction").textContent === ${JSON.stringify(COPY.micRetry)} && !document.getElementById("p-micAction").disabled`, 8000, "short mic result");
  await p.ev(`document.getElementById("p-micNext").click()`); // a click on a disabled button does nothing
  await sleep(600);
  const tooShort = { next: await micNext(), status: await p.ev(`document.getElementById("p-micStatus").textContent`), done: (await sql`SELECT count(*)::int AS n FROM events WHERE session_id = ${sessionId} AND type = 'device_test_done'`)[0].n };
  check("microphone test: a result under the minimum keeps [다음] disabled and says so; nothing goes on", tooShort.next.disabled && tooShort.status === COPY.micTooShort && tooShort.done === 0, JSON.stringify(tooShort));
  await p.ev(`window.__micText = undefined`);
  await p.click("p-micAction"); await sleep(1600); await p.click("p-micAction"); // the retry, as often as needed
  await p.waitFor(`!document.getElementById("p-micNext").disabled`, 8000, "mic result");
  const micText = await p.ev(`document.getElementById("p-micResult").textContent`);
  check("microphone test: after a result of enough characters [다음] is enabled", !(await micNext()).disabled && [...micText].filter((c) => !/\s/.test(c)).length >= 10);
  await p.click("p-micNext");
  return micText;
}

try {
  const missingCopy = missingCopyKeys();
  check("every wording key the page uses exists in copy.js", missingCopy.length === 0, missingCopy.map((m) => m.key).join(", "));

  // ---------- G: /admin ----------
  if (!args["skip-admin"]) {
    const { lockSession } = await import("../lib/lifecycle.js");
    const { paymentFormLink } = await import("../src/copy.js");
    const adminStart = new Date().toISOString();
    const P1 = await H.started("UIA-P1");               // locked before the stimulus
    await P1.T.say(1, ""); await P1.T.say(2, "");
    const X1 = await H.started("UIA-X1");               // locked after the stimulus
    await X1.T.event("feedback_shown", "q2");
    await lockSession(X1.s.id, "resume_limit");
    await H.started("UIA-A1");                          // in progress
    await H.issue("UIA-I1");                            // never opened
    await H.issue("UIA-T1", { test: true });            // test session: hidden by default
    const pa = await newPage();
    // the admin page reloads its list 30 s after it was opened, which stops a playing recording: the voice-check playback steps
    // happen right around then, so whether they pass depends on timing. The test turns that auto refresh off.
    await pa.send("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const si = window.setInterval.bind(window); window.setInterval = (f, ms, ...a) => (ms === 30000 ? 0 : si(f, ms, ...a)); })();" });
    const rowOf = (pid) => `[...document.querySelectorAll("#ptable tr.row")].find((tr) => tr.firstElementChild.textContent.startsWith("${pid}"))`;
    const pids = () => pa.ev(`[...document.querySelectorAll("#ptable tr.row")].map((tr) => tr.firstElementChild.textContent.trim().split(" ")[0])`);
    const setVal = (id, v) => pa.ev(`(() => { const el = document.getElementById("${id}"); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await pa.send("Page.navigate", { url: `http://localhost:${PORT}/admin` });
    await pa.waitFor(pa.screen("login"), 10000, "login screen");
    check("admin: login screen first, app hidden, noindex meta", !(await pa.ev(pa.screen("app"))) && await pa.ev(`!!document.querySelector('meta[name=robots][content*=noindex]')`));
    await setVal("pw", "wrong"); await pa.ev(`document.getElementById("loginForm").requestSubmit()`);
    await pa.waitFor(`document.getElementById("loginErr").textContent.length > 0`, 10000, "login error");
    check("admin: wrong password -> message, still on the login screen", await pa.ev(pa.screen("login")));
    await setVal("pw", process.env.RESEARCHER_PASSWORD); await pa.ev(`document.getElementById("loginForm").requestSubmit()`);
    await pa.waitFor(pa.screen("app"), 10000, "app");
    await pa.waitFor(`document.querySelectorAll("#ptable tr.row").length > 0`, 10000, "participant rows");
    let ids = await pids();
    check("admin: participants listed, test sessions hidden by default", ["UIA-P1", "UIA-X1", "UIA-A1", "UIA-I1"].every((x) => ids.includes(x)) && !ids.includes("UIA-T1"));
    check("admin: left menu has the seven entries, participants active", await pa.ev(`[...document.querySelectorAll("nav.side a")].map((a) => a.textContent.trim()).join("|")`) === "참가자|발급|셀 현황|음성 확인|파기|내보내기|감사 로그");
    const badge = (pid) => pa.ev(`(${rowOf(pid)}).querySelector(".badge").textContent`);
    check("admin: status badges (진행 중 / 잠김 / 미접속)", (await badge("UIA-A1")) === "진행 중" && (await badge("UIA-P1")) === "잠김" && (await badge("UIA-I1")) === "미접속");
    await pa.ev(`(() => { const c = document.getElementById("fTest"); c.checked = true; c.dispatchEvent(new Event("change")); })()`);
    check("admin: test toggle shows the test session", (await pids()).includes("UIA-T1"));
    await pa.ev(`(() => { const c = document.getElementById("fTest"); c.checked = false; c.dispatchEvent(new Event("change")); })()`);
    check("admin: condition columns hidden by default, toggle shows them", !(await pa.ev(`!!document.querySelector('#ptable th[data-key=stance]')`))
      && (await pa.ev(`(() => { const c = document.getElementById("fCond"); c.checked = true; c.dispatchEvent(new Event("change")); return !!document.querySelector('#ptable th[data-key=stance]'); })()`)));
    await pa.ev(`document.querySelector('#quick button[data-q=locked]').click()`);
    ids = await pids();
    check("admin: quick filter 잠김", ids.includes("UIA-P1") && ids.includes("UIA-X1") && !ids.includes("UIA-A1") && !ids.includes("UIA-I1"));
    await pa.ev(`document.querySelector('#quick button[data-q=locked]').click()`);
    await pa.ev(`document.querySelector('#ptable th[data-key=participant_id]').click()`);
    const asc = (await pids()).filter((x) => x.startsWith("UIA-"));
    await pa.ev(`document.querySelector('#ptable th[data-key=participant_id]').click()`);
    const desc = (await pids()).filter((x) => x.startsWith("UIA-"));
    check("admin: sortable header toggles the order", asc.length >= 4 && JSON.stringify(asc) === JSON.stringify([...desc].reverse()) && JSON.stringify(asc) === JSON.stringify([...asc].sort()));
    // detail panel: post-exposure lock cannot be resumed
    await pa.ev(`(${rowOf("UIA-X1")}).click()`);
    await pa.waitFor(`document.getElementById("panel").classList.contains("open") && !!document.getElementById("pResume")`, 10000, "panel");
    check("admin: panel of a post-exposure lock: resume disabled with the reason shown",
      await pa.ev(`document.getElementById("pResume").disabled && /노출/.test(document.getElementById("pResume").title) && /노출/.test(document.querySelector("#panel .why").textContent)`));
    check("admin: panel timeline shows the feedback reveal and the lock", await pa.ev(`/피드백 공개/.test(document.querySelector("#panel .timeline").textContent) && /잠김/.test(document.querySelector("#panel .timeline").textContent)`));
    check("admin: condition change disabled for it too", await pa.ev(`document.getElementById("pCond").disabled`));
    // pre-exposure lock: resume with confirm + reason
    await pa.ev(`(${rowOf("UIA-P1")}).click()`);
    await pa.waitFor(`document.querySelector("#panel header strong")?.textContent === "UIA-P1"`, 10000, "panel of UIA-P1");
    check("admin: resume enabled for the pre-exposure lock", await pa.ev(`!document.getElementById("pResume").disabled`));
    await pa.ev(`window.__clip = []; navigator.clipboard.writeText = (t) => { window.__clip.push(t); return Promise.resolve(); }`);
    await pa.click("pPay");
    await pa.waitFor(`document.getElementById("pCopied").textContent.length > 0`, 5000, "copied note");
    check("admin: payment link copied with the participant id", (await pa.ev(`window.__clip[0]`)) === paymentFormLink("UIA-P1"));
    await pa.click("pResume");
    check("admin: resume opens a confirm dialog with a reason field", await pa.ev(`document.getElementById("dlg").open && !document.getElementById("dlgReasonRow").classList.contains("hidden")`));
    await pa.ev(`document.getElementById("dlgForm").requestSubmit()`);
    check("admin: empty reason refused, dialog stays open", await pa.ev(`document.getElementById("dlg").open && document.getElementById("dlgErr").textContent.length > 0`));
    await setVal("dlgReason", "UI 테스트: 마이크 문제");
    await pa.ev(`document.getElementById("dlgForm").requestSubmit()`);
    await pa.waitFor(`!document.getElementById("dlg").open`, 15000, "dialog closed");
    await pa.waitFor(`document.querySelector("#panel header .badge")?.textContent === "진행 중"`, 15000, "panel shows in progress");
    const [pr] = await sql`SELECT status FROM sessions WHERE id = ${P1.s.id}`;
    check("admin: resumed through the UI (DB + panel + audit)", pr.status === "in_progress" && (await sql`SELECT count(*)::int AS n FROM audit_log WHERE session_id = ${P1.s.id} AND action = 'resumed' AND detail ->> 'reason' = 'UI 테스트: 마이크 문제'`)[0].n === 1);
    await pa.ev(`document.getElementById("pClose").click()`);
    check("admin: panel closes", !(await pa.ev(`document.getElementById("panel").classList.contains("open")`)));
    // issue (test links: no slot, T1- numbers)
    await pa.ev(`location.hash = "#issue"`);
    await pa.waitFor(pa.screen("v-issue"), 5000, "issue view");
    await pa.waitFor(`document.querySelectorAll("#iBatchSel option").length >= 0 && !!document.getElementById("iBatchInfo").textContent`, 10000, "batch list");
    check("admin: the issue form has a batch dropdown and a 테스트 checkbox (a session property, not a batch kind)", await pa.ev(`!!document.getElementById("iTest") && document.getElementById("iTest").type === "checkbox" && !document.getElementById("iBatch") && document.getElementById("iBatchSel").tagName === "SELECT"`));
    check("admin: the new batch form offers main and pilot only", await pa.ev(`[...document.getElementById("nbKind").options].map((o) => o.value).join()`) === "main,pilot");
    // new batches through the form, one per kind; the inputs that show follow the kind
    const newBatch = async (id, kind) => {
      await pa.ev(`document.getElementById("newBatchForm").classList.contains("hidden") && document.getElementById("iNewBatchBtn").click()`);
      await setVal("nbId", id); await setVal("nbKind", kind);
      await pa.ev(`document.getElementById("newBatchForm").requestSubmit()`);
      await pa.waitFor(`document.getElementById("iBatchSel").value === ${JSON.stringify(id)}`, 10000, `batch ${id} selected`);
    };
    const fieldsShown = () => pa.ev(`({ preset: [...document.querySelectorAll(".presetonly")].every((e) => !e.classList.contains("hidden")), none: [...document.querySelectorAll(".presetonly")].every((e) => e.classList.contains("hidden")),
      pilotonly: !document.querySelector(".pilotonly").classList.contains("hidden"), shareopt: !document.querySelector(".shareopt").classList.contains("hidden"), shareauto: !document.querySelector(".shareauto").classList.contains("hidden"),
      testChecked: document.getElementById("iTest").checked, testDisabled: document.getElementById("iTest").disabled, blankDisabled: document.querySelector("#iStance option[value='']").disabled, blank: document.querySelector("#iStance option[value='']").textContent })`);
    await newBatch("UIAM", "main"); const fm = await fieldsShown();
    await pa.ev(`document.getElementById("iTest").click()`); const fmt = await fieldsShown();
    await pa.ev(`document.getElementById("iTest").click()`);
    await newBatch("UIAP", "pilot"); const fp = await fieldsShown();
    await setVal("iBatchSel", "UIAM"); const fback = await fieldsShown();
    check("admin: main batch, no 테스트 tick: the count only. With the tick: stance and modality (empty = 무작위, no slot) and an optional share link, no mode. Pilot batch: the tick is on and fixed, stance and modality are required, a mode, the share link is always used",
      fm.none && !fm.pilotonly && !fm.shareopt && !fm.shareauto && !fm.testChecked && fmt.preset && !fmt.pilotonly && fmt.shareopt && !fmt.shareauto && !fmt.blankDisabled && /무작위/.test(fmt.blank)
      && fp.preset && fp.pilotonly && fp.shareauto && !fp.shareopt && fp.testChecked && fp.testDisabled && fp.blankDisabled && !fback.testChecked && !fback.testDisabled, JSON.stringify({ fm, fmt, fp, fback }));
    await pa.ev(`document.getElementById("iNewBatchBtn").click()`);
    await setVal("nbId", "UIAM"); await pa.ev(`document.getElementById("newBatchForm").requestSubmit()`);
    await pa.waitFor(`document.getElementById("batchErr").textContent.length > 0`, 10000, "duplicate batch error");
    check("admin: a duplicate batch id is refused in the form", await pa.ev(`/이미 있는/.test(document.getElementById("batchErr").textContent)`));
    await pa.ev(`document.getElementById("nbCancel").click()`);
    check("admin: the dropdown lists the batches with their kind", await pa.ev(`[...document.getElementById("iBatchSel").options].map((o) => o.textContent).filter((t) => /^UIA[MP] /.test(t)).sort().join("|")`) === "UIAM (본 실험)|UIAP (파일럿)");
    // main: S1- numbers, no condition
    await setVal("iBatchSel", "UIAM"); await setVal("iN", "1");
    await pa.ev(`document.getElementById("issueForm").requestSubmit()`);
    await pa.waitFor(`document.querySelectorAll("#itable tbody tr").length === 1`, 15000, "issued main row");
    const mainRow = await pa.ev(`[...document.querySelectorAll("#itable tbody tr td")].map((td) => td.textContent)`);
    check("admin: issuing into a main batch gives an S1- id and a /s/ link", /^S1-\d{3}$/.test(mainRow[0]) && /\/s\/[\w-]{20,}$/.test(mainRow[1]));
    // test session in the main batch (the 테스트 box, no condition: random, no slot): T1- numbers
    await pa.ev(`document.getElementById("iTest").click()`);
    await setVal("iN", "2");
    await pa.ev(`document.getElementById("issueForm").requestSubmit()`);
    await pa.waitFor(`document.querySelectorAll("#itable tbody tr").length === 2`, 15000, "issued rows");
    const issuedRows = await pa.ev(`[...document.querySelectorAll("#itable tbody tr")].map((tr) => [...tr.children].map((td) => td.textContent))`);
    const uiaRows = await sql`SELECT id, is_test, stance, modality, batch_id FROM sessions WHERE batch_id = 'UIAM'`;
    for (const r of uiaRows) H.created.push(r.id);
    check("admin: the 테스트 box with no condition: two T1- sessions in the main batch, tests, each with a condition chosen at random (no slot)", uiaRows.filter((r) => r.is_test).length === 2 && uiaRows.filter((r) => r.is_test).every((r) => r.stance && r.modality) && uiaRows.filter((r) => !r.is_test).length === 1);
    check("admin: issue form -> result table with T1- ids and /s/ links", issuedRows.every(([id, link]) => /^T1-\d{3}$/.test(id) && /\/s\/[\w-]{20,}$/.test(link)));
    await pa.waitFor(`/세션 3개/.test(document.getElementById("iBatchInfo").textContent)`, 10000, "session count of the batch");
    check("admin: the batch's session count updates after issuing", true);
    const csvText = await pa.ev(`fetch(document.getElementById("csvDl").href).then((r) => r.text())`);
    check("admin: CSV download matches the table", csvText.split(/\r?\n/)[0] === "participant_id,link" && issuedRows.every(([id, link]) => csvText.includes(`${id},${link}`)));
    await pa.click("linksCopy");
    check("admin: bulk copy of all links", (await pa.ev(`window.__clip.at(-1)`)).split("\n").length === 2);
    // cells
    await pa.ev(`location.hash = "#cells"`);
    await pa.waitFor(`document.querySelectorAll("#ctable tbody tr").length === 4`, 10000, "cell table");
    const [{ n: inProg }] = await sql`SELECT count(*)::int AS n FROM sessions WHERE NOT is_test AND status IN ('consented','in_progress')`;
    const shown = await pa.ev(`[...document.querySelectorAll("#ctable tbody tr:last-child td:last-child .l")].map((e) => e.textContent)`);
    check("admin: cell table total in-progress equals the database", shown[0] === `진행 중 ${inProg}`, `${shown[0]} vs ${inProg}`);
    check("admin: remaining line present, emergency section folded", await pa.ev(`/목표까지 남은 인원/.test(document.getElementById("ctotals").textContent) && !document.getElementById("emergency").open`));
    await pa.ev(`document.getElementById("emergency").open = true`);
    await pa.waitFor(`document.querySelectorAll("#utable tbody tr").length > 0`, 10000, "emergency tables");
    const stamp0 = await pa.ev(`({ t: document.getElementById("cStamp").textContent, ms: window.__adminRefreshMs })`);
    check("admin: the cells view shows when it was last refreshed (small, HH:MM:SS) and the automatic refresh is every 30 s", /^마지막 갱신 \d{2}:\d{2}:\d{2}$/.test(stamp0.t) && stamp0.ms === 30000, JSON.stringify(stamp0));
    {
      // automatic refresh: a page with a short interval sees a change made in the database without any click
      const pc = await newPage();
      await pc.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__refreshMs = 1500;" });
      await pc.send("Page.navigate", { url: `http://localhost:${PORT}/admin#cells` });
      await pc.waitFor(`${pc.screen("login")} || ${pc.screen("app")}`, 10000, "app or login (refresh page)"); // the login cookie of the first admin page is shared
      if (await pc.ev(pc.screen("login"))) await pc.ev(`(() => { const el = document.getElementById("pw"); el.value = ${JSON.stringify(process.env.RESEARCHER_PASSWORD)}; document.getElementById("loginForm").requestSubmit(); })()`);
      await pc.waitFor(`document.querySelectorAll("#ctable tbody tr").length === 4 && /마지막 갱신/.test(document.getElementById("cStamp").textContent)`, 15000, "cells (refresh page)");
      const inProgOf = () => pc.ev(`document.querySelector("#ctable tbody tr:last-child td:last-child .l").textContent`);
      const [stampA, progA] = [await pc.ev(`document.getElementById("cStamp").textContent`), await inProgOf()];
      const R = await H.started("UIA-R1"); // a real session in progress: one more in the cell table
      await sql`UPDATE sessions SET status = 'in_progress' WHERE id = ${R.s.id}`;
      await pc.waitFor(`document.querySelector("#ctable tbody tr:last-child td:last-child .l").textContent !== ${JSON.stringify(progA)}`, 12000, "the cell table refreshed by itself");
      const stampB = await pc.ev(`document.getElementById("cStamp").textContent`);
      check("admin: the cells view refreshes by itself (a database change shows up, the last-refreshed time moves on)", stampA !== stampB && (await inProgOf()) !== progA, `${stampA} -> ${stampB}, ${progA} -> ${await inProgOf()}`);
      pc.close();
      await pa.send("Page.bringToFront"); // the other admin page is the one in front again (a background page does not play audio in the checks below)
      await sql`DELETE FROM admin_login_failures WHERE ts >= ${adminStart} AND ip = 'unknown'`;
    }
    // audit
    await pa.ev(`location.hash = "#audit"`);
    await pa.waitFor(`document.querySelectorAll("#atable tbody tr").length > 0`, 10000, "audit rows");
    await setVal("aPid", "UIA-P1");
    await pa.waitFor(`[...document.querySelectorAll("#atable tbody tr")].every((tr) => tr.children[3].textContent === "UIA-P1") && document.querySelectorAll("#atable tbody tr").length >= 2`, 10000, "filtered audit");
    check("admin: audit view filters by participant, newest first, shows the reason", await pa.ev(`document.querySelector("#atable tbody tr td:nth-child(3)").textContent === "resumed" && /UI 테스트/.test(document.querySelector("#atable tbody tr").textContent)`));
    // voice check
    await sql`INSERT INTO audio_chunks (session_id, question_id, attempt, seq, pathname, bytes, mime) VALUES (${P1.s.id}, 'q2', 1, 0, ${`test/${P1.s.id}/q2/a1/0.webm`}, 1234, 'audio/webm'),
      (${P1.s.id}, 'q2', 2, 0, ${`test/${P1.s.id}/q2/a2/0.webm`}, 1234, 'audio/webm'), (${X1.s.id}, 'q2', 1, 0, ${`test/${X1.s.id}/q2/a1/0.webm`}, 1234, 'audio/webm')`;
    await sql`INSERT INTO answers (session_id, question_id, attempt, transcript, status) VALUES (${P1.s.id}, 'q2', 3, '테스트 전사 문장입니다', 'done')`;
    await sql`INSERT INTO answer_segments (session_id, question_id, attempt, seq, text) VALUES (${P1.s.id}, 'q2', 1, 0, '구간 하나')`;
    await pa.ev(`location.hash = "#stt"`);
    await pa.waitFor(`[...document.querySelectorAll("#sttTable tr.row")].some((tr) => tr.textContent.includes("UIA-P1"))`, 10000, "voice check list");
    await pa.ev(`[...document.querySelectorAll("#sttTable tr.row")].find((tr) => tr.textContent.includes("UIA-P1")).click()`);
    await pa.waitFor(`document.querySelector("#panel header strong")?.textContent === "UIA-P1" && !!document.getElementById("sttSave")`, 10000, "voice check panel");
    check("voice check: audio player, STT restart count and confirmed segments in the panel", await pa.ev(`!!document.querySelector('#panel audio[src*="stt_audio"]') && /STT 재시작/.test(document.getElementById("panel").textContent) && /구간 하나/.test(document.getElementById("panel").textContent)`));
    check("voice check: the three verdict options with the temporary definitions", await pa.ev(`[...document.querySelectorAll('input[name=sttq]')].map((r) => r.value).join() === "none,minor,severe" && /의미는 유지/.test(document.getElementById("sttOpts").textContent) && /핵심 내용이 빠지거나/.test(document.getElementById("sttOpts").textContent)`));
    // playback stops: one at a time, on close, on selecting another session, on leaving the menu entry
    const wav = (() => { const n = 8000 * 10, b = Buffer.alloc(44 + n * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
      b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
      for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), 44 + i * 2); return `data:audio/wav;base64,${b.toString("base64")}`; })();
    const prime = () => pa.ev(`(() => { window.__aud = [...document.querySelectorAll("#panel audio")]; for (const el of window.__aud) { el.src = ${JSON.stringify(wav)}; el.loop = true; } return window.__aud.length; })()`);
    const playAt = async (i) => { await pa.ev(`window.__aud[${i}].play()`); await pa.waitFor(`window.__aud[${i}].currentTime > 0.25 && !window.__aud[${i}].paused`, 8000, `audio ${i} playing`); };
    const allStopped = () => pa.ev(`window.__aud.every((a) => a.paused && a.currentTime === 0)`);
    const openRow = async (pid) => {
      await pa.ev(`[...document.querySelectorAll("#sttTable tr.row")].find((tr) => tr.textContent.includes("${pid}")).click()`);
      // a closed panel keeps its old content: wait until it is open again, or the old audio elements would be primed and then replaced
      await pa.waitFor(`document.getElementById("panel").classList.contains("open") && document.querySelector("#panel header strong")?.textContent === "${pid}" && !!document.getElementById("sttSave")`, 10000, `panel of ${pid}`);
    };
    check("voice check: two recordings (attempt 1 and 2) are offered", (await prime()) === 2);
    await playAt(0); await playAt(1);
    check("voice check: playing one recording stops the other (one at a time)", await pa.ev(`window.__aud[0].paused && !window.__aud[1].paused`));
    await pa.click("pClose");
    check("voice check: closing the panel stops the audio and rewinds it", await allStopped() && !(await pa.ev(`document.getElementById("panel").classList.contains("open")`)));
    await openRow("UIA-P1"); await prime(); await playAt(0);
    await openRow("UIA-X1");
    check("voice check: selecting another session stops the audio and rewinds it", await allStopped() && !(await pa.ev(`window.__aud.some((a) => a.isConnected)`)));
    await openRow("UIA-P1"); await prime(); await playAt(1);
    await pa.ev(`location.hash = "#cells"`);
    await pa.waitFor(pa.screen("v-cells"), 5000, "cells view");
    check("voice check: going to another menu entry stops the audio, rewinds it and closes the panel", await allStopped() && !(await pa.ev(`document.getElementById("panel").classList.contains("open")`)));
    await pa.ev(`location.hash = "#stt"`);
    await pa.waitFor(`[...document.querySelectorAll("#sttTable tr.row")].some((tr) => tr.textContent.includes("UIA-P1"))`, 10000, "voice check list again");
    await openRow("UIA-P1");
    await pa.click("sttSave");
    check("voice check: saving without a verdict is refused", await pa.ev(`document.getElementById("sttMsg").textContent.length > 0`) && (await sql`SELECT stt_quality FROM sessions WHERE id = ${P1.s.id}`)[0].stt_quality === null);
    await pa.ev(`document.querySelector('input[name=sttq][value=minor]').click()`);
    await setVal("sttNote", "UI 테스트 메모");
    await pa.click("sttSave");
    await pa.waitFor(`document.getElementById("sttMsg").textContent === "저장됨"`, 10000, "verdict saved").catch(async (e) => {
      throw new Error(`${e.message}; message shown: "${await pa.ev(`document.getElementById("sttMsg").textContent`)}"`);
    });
    const [jq] = await sql`SELECT stt_quality, stt_note, stt_judged_at FROM sessions WHERE id = ${P1.s.id}`;
    check("voice check: verdict saved (quality, note, time) and the audio stays", jq.stt_quality === "minor" && jq.stt_note === "UI 테스트 메모" && jq.stt_judged_at && (await sql`SELECT count(*)::int AS n FROM audio_chunks WHERE session_id = ${P1.s.id} AND purged_at IS NULL`)[0].n === 2); // both attempts' recordings
    check("voice check: judged session leaves the list", await pa.ev(`![...document.querySelectorAll("#sttTable tr.row")].some((tr) => tr.textContent.includes("UIA-P1"))`));
    await pa.ev(`(() => { const c = document.getElementById("sttJudged"); c.checked = true; c.dispatchEvent(new Event("change")); })()`);
    await pa.waitFor(`[...document.querySelectorAll("#sttTable tr.row")].some((tr) => tr.textContent.includes("UIA-P1") && tr.textContent.includes("경미"))`, 10000, "judged shown with the toggle");
    // purge (data of withdrawn sessions: no Blob needed)
    const W1 = await H.started("UIA-W1"), W2 = await H.started("UIA-W2");
    for (const w of [W1, W2]) {
      await sql`UPDATE sessions SET status = 'abandoned', destroy_pending = true WHERE id = ${w.s.id}`;
      for (let i = 0; i < 2; i++) await sql`INSERT INTO events (id, session_id, type) VALUES (${crypto.randomUUID()}, ${w.s.id}, 'tab_hidden')`;
    }
    const w2Events = (await sql`SELECT count(*)::int AS n FROM events WHERE session_id = ${W2.s.id}`)[0].n; // including what the session recorded itself
    await pa.ev(`location.hash = "#purge"`);
    await pa.waitFor(pa.screen("v-purge"), 5000, "purge view");
    await pa.ev(`(() => { const k = document.getElementById("pKind"); k.value = "withdrawn"; k.dispatchEvent(new Event("change")); })()`);
    await pa.waitFor(`[...document.querySelectorAll("#pCand tbody tr")].some((tr) => tr.textContent.includes("UIA-W1"))`, 10000, "candidates");
    await pa.ev(`document.querySelector('input[name=pScope][value=sessions]').click()`);
    await pa.ev(`document.querySelector('input[data-pick="${W1.s.id}"]').click()`);
    await pa.click("pPreview");
    await pa.waitFor(`!document.getElementById("pPlan").classList.contains("hidden") && /1명/.test(document.getElementById("pPlanTitle").textContent)`, 10000, "preview");
    check("purge: preview lists exactly the chosen session with its expiry", await pa.ev(`document.querySelectorAll("#pPlanTable tbody tr").length === 1 && document.querySelector("#pPlanTable").textContent.includes("UIA-W1") && /까지 유효/.test(document.getElementById("pPlanExp").textContent)`));
    check("purge: execute stays disabled until the exact count is typed", await pa.ev(`document.getElementById("pExec").disabled`));
    await setVal("pCount", "2");
    check("purge: a wrong number keeps it disabled", await pa.ev(`document.getElementById("pExec").disabled`));
    await setVal("pCount", "1");
    check("purge: the right number enables it", await pa.ev(`!document.getElementById("pExec").disabled`));
    await pa.ev(`document.getElementById("pExecForm").requestSubmit()`);
    await pa.waitFor(`!document.getElementById("pResult").classList.contains("hidden") && /1명 파기/.test(document.getElementById("pResult").textContent)`, 15000, "purge result");
    const evN = async (id) => (await sql`SELECT count(*)::int AS n FROM events WHERE session_id = ${id}`)[0].n;
    check("purge: only the plan's session was purged (W1), not W2", (await evN(W1.s.id)) === 0 && (await evN(W2.s.id)) === w2Events
      && (await sql`SELECT data_purged_at FROM sessions WHERE id = ${W1.s.id}`)[0].data_purged_at !== null && (await sql`SELECT data_purged_at FROM sessions WHERE id = ${W2.s.id}`)[0].data_purged_at === null,
      `W1 events ${await evN(W1.s.id)}, W2 events ${await evN(W2.s.id)}, W1 purged ${(await sql`SELECT data_purged_at FROM sessions WHERE id = ${W1.s.id}`)[0].data_purged_at}, W2 purged ${(await sql`SELECT data_purged_at FROM sessions WHERE id = ${W2.s.id}`)[0].data_purged_at}`);
    await pa.ev(`location.hash = "#participants"`);
    await pa.waitFor(`[...document.querySelectorAll("#ptable tr.row")].some((tr) => tr.textContent.includes("UIA-W1") && tr.textContent.includes("자료 파기됨"))`, 10000, "purged badge");
    check("purge: the participant table shows the purged mark with its time", true);
    // export
    await pa.ev(`location.hash = "#export"`);
    await pa.waitFor(pa.screen("v-export"), 5000, "export view");
    check("export: the proper-noun notice is on the screen", await pa.ev(`/고유명사/.test(document.getElementById("v-export").textContent)`));
    await pa.waitFor(`document.querySelectorAll("#xBatches input[data-xb]").length > 0`, 10000, "export batches");
    check("export: the 미완료 / 테스트 / 짧은 모드 checkboxes are gone; batch checkboxes, status and mode filters and select all / none take their place",
      await pa.ev(`!document.getElementById("xIncomplete") && !document.getElementById("xShort") && !!document.getElementById("xTest") && !document.getElementById("xTest").checked && !!document.getElementById("xFStatus") && !!document.getElementById("xFMode") && !!document.getElementById("xAll") && !!document.getElementById("xNone")`));
    check("export: no list and no export button until a batch is chosen", await pa.ev(`document.getElementById("xListBox").classList.contains("hidden") && document.getElementById("xGo").disabled`));
    await pa.ev(`document.querySelector('#xBatches input[data-xb="UIAM"]').click()`);
    await pa.waitFor(`document.querySelectorAll("#xtable tbody tr.row").length === 1`, 10000, "export list (real sessions only)");
    check("export: test sessions are not listed while 테스트 세션 포함 is off (the batch has 1 real and 2 test sessions)", await pa.ev(`/^S1-/.test(document.querySelector("#xtable tbody tr.row td:nth-child(2)").textContent)`));
    await pa.ev(`document.getElementById("xTest").click()`);
    await pa.waitFor(`document.querySelectorAll("#xtable tbody tr.row").length === 3`, 10000, "export list with the test sessions");
    const xl = await pa.ev(`({ head: [...document.querySelectorAll("#xtable thead th")].map((t) => t.textContent).join("|"), checked: [...document.querySelectorAll("#xtable input[data-xp]")].every((c) => c.checked), count: document.getElementById("xCount").textContent })`);
    check("export: the sessions of the chosen batch are listed (participant_id, status, mode, condition, completed time, valid, flags), all selected", xl.head === "|participant_id|배치|상태|모드|조건|완료 시각|valid|플래그" && xl.checked && /선택 3 \/ 전체 3/.test(xl.count), JSON.stringify(xl));
    await setVal("xFMode", "short");
    check("export: the mode filter narrows the list (the sessions are full mode); the selection count stays", await pa.ev(`document.querySelectorAll("#xtable tbody tr.row").length === 0 && /선택 3 \\/ 전체 3/.test(document.getElementById("xCount").textContent)`));
    await setVal("xFMode", "");
    await pa.click("xNone");
    check("export: select none / select all", await pa.ev(`document.getElementById("xGo").disabled && /선택 0/.test(document.getElementById("xCount").textContent)`));
    await pa.click("xAll");
    await pa.ev(`document.querySelector('#xtable input[data-xp]').click()`); // leave one session out
    check("export: unchecking a session lowers the selected count", await pa.ev(`/선택 2 \\/ 전체 3/.test(document.getElementById("xCount").textContent) && !document.getElementById("xGo").disabled`));
    await pa.click("xGo");
    await pa.waitFor(`document.getElementById("dlg").open`, 5000, "reason dialog");
    check("export: with a session left out the button asks for a reason first", await pa.ev(`!document.getElementById("dlgReasonRow").classList.contains("hidden") && /빠지는 세션/.test(document.getElementById("dlgText").textContent)`));
    await pa.ev(`document.getElementById("dlgForm").requestSubmit()`);
    check("export: an empty reason is refused, the dialog stays", await pa.ev(`document.getElementById("dlg").open && document.getElementById("dlgErr").textContent.length > 0`));
    await setVal("dlgReason", "UI 테스트: 한 세션 제외");
    await pa.ev(`document.getElementById("dlgForm").requestSubmit()`);
    await pa.waitFor(`!document.getElementById("dlg").open && /\\.zip/.test(document.getElementById("xNote").textContent)`, 30000, "export download");
    check("export: the zip downloads with the reason given (2 sessions)", await pa.ev(`/study1-export-.*\\.zip.*2개 세션/.test(document.getElementById("xNote").textContent)`));
    const [xa] = await sql`SELECT detail FROM audit_log WHERE action = 'exported' AND detail ->> 'excluded_reason' = 'UI 테스트: 한 세션 제외' ORDER BY id DESC LIMIT 1`;
    check("export: the audit log has the batch, the session left out and the reason", xa?.detail.batches.join() === "UIAM" && xa.detail.excluded.length === 1 && xa.detail.sessions === 2 && xa.detail.include_test === true);
    await pa.click("xAll");
    await pa.click("xGo"); // nothing left out: no question
    await pa.waitFor(`/3개 세션/.test(document.getElementById("xNote").textContent) || document.getElementById("xErr").textContent.length > 0`, 30000, "second export download");
    check("export: with everything selected it downloads at once (3 sessions)", await pa.ev(`document.getElementById("xErr").textContent === "" && !document.getElementById("dlg").open && /3개 세션/.test(document.getElementById("xNote").textContent)`));
    check("export: the endpoint returns a zip (PK header) as an attachment", await pa.ev(`fetch("/api/admin/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ batches: ["UIAM"], include_test: true }) }).then(async (r) => { const b = new Uint8Array(await r.arrayBuffer()); return b[0] === 0x50 && b[1] === 0x4b && /attachment/.test(r.headers.get("content-disposition")); })`));
    pa.close();
    await sql`DELETE FROM admin_login_failures WHERE ts >= ${adminStart} AND ip = 'unknown'`;
    if (args["admin-only"]) throw new Error("admin-only");
  }

  // ---------- A: unsupported browser leaves the link untouched ----------
  const a = await H.issue("UI-A");
  {
    const p = await newPage();
    await p.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1", userAgentMetadata: { brands: [{ brand: "Safari", version: "17" }], mobile: true, platform: "iOS", platformVersion: "17", architecture: "", model: "", fullVersion: "17" } });
    await p.send("Page.navigate", { url: `http://localhost:${PORT}/s/${a.token}` });
    await p.waitFor(p.screen("p-blocked"), 10000, "blocked screen");
    check("unsupported browser -> Chrome-only notice", (await p.ev(`document.getElementById("p-blockedText").textContent`)) === COPY.blocked.unsupported[1]);
    const [row] = await sql`SELECT status, opened_at FROM sessions WHERE id = ${a.id}`;
    check("link state untouched (still issued, no claim)", row.status === "issued" && row.opened_at === null
      && (await sql`SELECT count(*)::int AS n FROM session_clients WHERE session_id = ${a.id}`)[0].n === 0);
    p.close();
  }

  // ---------- B: the whole flow, scores equal (7 and 7) ----------
  const b = await H.issue("UI-B");
  const p = await newPage();
  // Korean text breaks at spaces (never inside a word) and avoids a last line of one word
  const checkBreaks = async (screenId, sel, pg = p) => {
    const r = await pg.ev(`(() => { const cs = getComputedStyle(document.querySelector(${JSON.stringify(sel)}));
      return { keepAll: cs.wordBreak === "keep-all", breakWord: cs.overflowWrap === "break-word", pretty: !CSS.supports("text-wrap", "pretty") || cs.textWrap.includes("pretty") }; })()`);
    check(`${screenId}: text breaks at spaces (word-break keep-all, overflow-wrap break-word, text-wrap pretty where supported)`, r.keepAll && r.breakWord && r.pretty, JSON.stringify(r));
  };
  // the look shared by the participant screens: navy accent, flat, no emphasis animation, content width
  const checkLook = async (screenId, widthPx, pg = p) => {
    const r = await pg.ev(`(() => { const sec = document.getElementById("${screenId}"); const box = sec.querySelector(".landing") || sec; const btn = sec.querySelector("button.primary");
      const cs = btn && getComputedStyle(btn); return { width: Math.round(box.getBoundingClientRect().width), bg: cs && cs.backgroundColor, anim: cs && cs.animationName, shadow: cs && cs.boxShadow, radius: cs && parseFloat(cs.borderTopLeftRadius),
        bodyBg: getComputedStyle(document.body).backgroundColor }; })()`);
    check(`${screenId}: content ${widthPx}px wide, white page, flat navy button without animation or shadow`,
      Math.abs(r.width - widthPx) <= 1 && r.bodyBg === "rgb(255, 255, 255)" && r.bg === "rgb(30, 58, 95)" && r.anim === "none" && r.shadow === "none" && r.radius <= 8, JSON.stringify(r));
  };
  const micText = await toQuestion(p, b.token, b.id);
  check("device test: recognized sentence shown", micText.includes("하늘이 맑고"));
  let tones = [];
  for (let i = 0; i < 30; i++) { // the events are sent in the background: wait until all four have arrived
    tones = await sql`SELECT type, data FROM events WHERE session_id = ${b.id} AND type LIKE 'speaker_tone_%' ORDER BY seq`;
    if (tones.length >= 4) break;
    await sleep(200);
  }
  check("speaker starts / stops and play durations logged (the second stop came from [다음])", tones.map((e) => e.type).join() === "speaker_tone_start,speaker_tone_stop,speaker_tone_start,speaker_tone_stop"
    && tones[1].data.duration_ms >= 800 && tones[3].data.duration_ms >= 400 && tones[3].data.via === "next" && !("via" in tones[1].data), tones.filter((e) => e.type.endsWith("stop")).map((e) => e.data.duration_ms).join("/") + " ms");
  const stored = await storedOrder(b.id);
  const bValues = {};
  let smiOrderSeen;
  await runSurvey(p, "pre", stored, p.screen("p-notice"), { // after the device test the pre-survey comes first, then the notice
    values: bValues, shotPrefix: "text-pre",
    async onBlock(id, pg) {
      if (id === "pre_background") { // the "기타(직접 입력)" option opens a free-text box
        const box = (shown) => pg.ev(`!document.querySelector('.othertext').classList.contains("hidden") === ${shown}`);
        await pg.ev(`[...document.querySelectorAll('input[name="D3"]')].find((r) => r.value === "기타(직접 입력)").click()`);
        const opened = await box(true);
        await pg.ev(`document.querySelector('input[name="D3"]').click()`);
        check("D3: choosing 기타(직접 입력) shows the free-text box, another option hides it", opened && (await box(false)));
        await pg.ev(`document.getElementById("p-surveyNext").click()`); // nothing answered yet: refused
        check("an unanswered block is refused", (await pg.ev(`document.getElementById("p-surveyErr").textContent`)).includes("응답하지 않은 문항"));
      }
      if (id === "pre_ise") {
        const r = await pg.ev(`(() => { const px = (el) => parseFloat(getComputedStyle(el).fontSize); const it = document.querySelector("#p-surveyItems .evalitem");
          return { width: Math.round(document.getElementById("p-survey").getBoundingClientRect().width), instr: px(document.getElementById("p-surveyInstr")), stem: px(document.querySelector(".blockstem")), label: px(it.querySelector(".qlabel")),
            num: px(it.querySelector(".pill")), anchor: px(it.querySelector(".anchor")), points: it.querySelectorAll(".mark").length, left: it.querySelector(".anchor.left").textContent, right: it.querySelector(".anchor.right").textContent,
            bar: Math.round(parseFloat(document.getElementById("p-surveyBar").style.width)), barLabel: document.getElementById("p-surveyProgress").textContent }; })()`);
        check("survey screen: 840px wide; block instruction 18px > item 16px > scale numbers and labels 14px", r.width === 840 && r.instr === 18 && r.stem === 18 && r.label === 16 && r.num === 14 && r.anchor === 14, JSON.stringify(r));
        check("ISE: five points, labels only at the two ends (전혀 자신 없다 / 완전히 자신 있다)", r.points === 5 && r.left === "전혀 자신 없다" && r.right === "완전히 자신 있다");
        check("progress: one thin bar, filled to the block's share (2 of 3)", r.bar === 67 && r.barLabel === "사전 설문");
        await checkBreaks("survey", "#p-surveyItems .qlabel", pg);
        await checkBreaks("survey scale label", "#p-surveyItems .anchor", pg);
        await checkLook("p-survey", 840, pg);
        const sel = await pg.ev(`(() => { const r = document.querySelector('#p-surveyItems input[name="ISE1"][value="4"]'); r.click(); const mk = (v) => getComputedStyle(document.querySelector('#p-surveyItems input[name="ISE1"][value="' + v + '"] + .mark')); return { on: mk(4).backgroundColor, off: mk(3).backgroundColor, shape: mk(4).borderRadius, shadow: mk(4).boxShadow }; })()`);
        check("scale: the selected circle is filled navy, the others stay empty, no extra decoration", sel.on === "rgb(30, 58, 95)" && sel.off === "rgb(255, 255, 255)" && sel.shadow === "none", JSON.stringify(sel));
        await pg.ev(`document.querySelector('#p-surveyItems input[name="ISE1"]:checked').checked = false`);
      }
      if (id === "pre_smi") {
        smiOrderSeen = (await pg.ev(DOM_EXPR)).nodes.filter((n) => n.t === "item").map((n) => n.id);
        await pg.reloadTo("p-survey");
        const again = (await pg.ev(DOM_EXPR)).nodes.filter((n) => n.t === "item").map((n) => n.id);
        check("reload on a survey block shows the same item order", again.join() === smiOrderSeen.join());
        check("AT1 sits between the two SMI groups on screen", smiOrderSeen[4] === "AT1");
      }
    },
  });
  check("pre-survey done -> notice", await p.ev(p.screen("p-notice")));
  await shot(p, "notice");
  const notice = await p.ev(`({ title: document.querySelector("#p-notice h2").textContent, items: [...document.querySelectorAll("#p-notice li")].map((l) => l.textContent), btn: document.getElementById("p-noticeConfirm").textContent })`);
  check("notice: wording and the confirm button", notice.title === COPY.noticeTitle && notice.items.join("|") === COPY.noticeItems.map(plain).join("|") && notice.btn === COPY.noticeConfirm);
  await checkBreaks("notice", "#p-notice li");
  await checkLook("p-notice", 720);
  check("notice: the first item is the screen-leaving notice from the spec; no square brackets in the instructions",
    notice.items[0] === "실험이 끝날 때까지 이 창에서만 진행해 주세요. 진행 중 화면 이탈 여부가 기록됩니다." && !notice.items.join("").includes("["));
  await p.reloadTo("p-notice");
  check("reload on the notice -> the notice again", true);
  await p.click("p-noticeConfirm");
  await p.waitFor(p.screen("p-scenario"), 8000, "scenario after the notice");
  let noticeAt = [];
  for (let i = 0; i < 25 && !noticeAt.length; i++) { // sent in the background
    noticeAt = await sql`SELECT server_ts FROM events WHERE session_id = ${b.id} AND type = 'notice_confirmed'`;
    if (!noticeAt.length) await sleep(200);
  }
  check("notice confirmation time recorded", noticeAt.length === 1 && !!noticeAt[0].server_ts);
  const sc = await p.ev(`({ title: document.querySelector("#p-scenario h2").textContent, introHidden: document.querySelector('#p-scenario [data-copy="scenarioIntro"]').classList.contains("hidden"),
    intro: document.querySelector('#p-scenario [data-copy="scenarioIntro"]').textContent, body: document.querySelector("#p-scenario .text").textContent })`);
  check("scenario: title and body as in copy.js; the line under the title only when copy.js has one (empty -> not rendered)",
    sc.title === COPY.scenarioTitle && sc.body === COPY.scenarioBody && (COPY.scenarioIntro === "" ? sc.introHidden : !sc.introHidden && sc.intro === COPY.scenarioIntro));
  await shot(p, "scenario", { narrow: true });
  check("scenario: third sentence as in the spec", sc.body.split("\n")[2] === "주어지는 면접 질문에 답변하면, AI 코치가 그 답변에 대해 피드백을 제공합니다.");
  await checkBreaks("scenario", "#p-scenario .text");
  for (const w of [1440, 1024]) { // the wide and the narrow desktop widths keep the 720px column
    await p.resize(w);
    const bw = await p.ev(`Math.round(document.querySelector("#p-scenario .landing").getBoundingClientRect().width)`);
    check(`scenario at ${w}px: the column is ${Math.min(720, w - 40)}px wide`, Math.abs(bw - Math.min(720, w - 40)) <= 1, `${bw}px`);
  }
  await p.resize(1280);
  await p.click("p-scenarioNext");

  // answer instructions: the countdown must not run here
  await p.waitFor(p.screen("p-qguide"), 5000, "answer instructions");
  const guide = await p.ev(`({ title: document.querySelector("#p-qguide h2").textContent, items: [...document.querySelectorAll("#p-qguide li")].map((l) => l.textContent), btn: document.getElementById("p-qguideStart").textContent })`);
  check("answer instructions: wording and [시작하기]", guide.title === COPY.qguideTitle && guide.items.join("|") === COPY.qguideItems(THINK_TIME_MS, ANSWER_MAX_MS).map(plain).join("|") && guide.btn === COPY.qguideStart);
  await shot(p, "question-guide", { narrow: true });
  await checkBreaks("answer instructions", "#p-qguide li");
  const gtxt = await p.ev(`({ bold: [...document.querySelectorAll("#p-qguide li strong")].map((e) => e.textContent), text: document.getElementById("p-qguideList").textContent })`);
  check("answer instructions: buttons are bold without brackets; the times are the config's (THINK_TIME_MS, ANSWER_MAX_MS)",
    gtxt.bold.join("|") === "답변 시작|답변 완료" && !/[\[\]]/.test(gtxt.text) && gtxt.text.includes(`${THINK_TIME_MS / 1000}초 동안`) && gtxt.text.includes("최대 1분 30초이며") && ANSWER_MAX_MS === 90000 && THINK_TIME_MS === 30000, gtxt.text.slice(0, 60));
  check("the question is not on screen yet", !(await p.ev(p.screen("p-question"))));
  await sleep(3500); // time spent reading the instructions must not eat into the thinking time
  await p.click("p-qguideStart");
  await p.waitFor(p.screen("p-question"), 5000, "question screen");
  const think0 = await p.ev(`document.getElementById("p-thinkTime").textContent`);
  const thinkSec = THINK_TIME_MS / 1000;
  const clockOf = (t) => { const [m, sec] = String(t).split(":").map(Number); return m * 60 + sec; };
  check(`the countdown starts when the question appears (still 0:${thinkSec} after 3.5 s on the instructions); it shows the time left as m:ss`, /^0:(30|29)$/.test(think0) && thinkSec === 30, think0);
  const qs = await p.ev(`({ text: document.getElementById("p-questionText").textContent, visible: document.getElementById("p-question").innerText,
    label: !!document.querySelector("#p-question .who"), hint: !!document.getElementById("p-questionHint"), icons: document.querySelectorAll("#p-question img, #p-question svg:not(.vuicon), #p-question canvas").length })`);
  check("question screen: only the question in its box — no coach label or icon, no hint line", qs.text === QUESTIONS.q2 && !qs.label && !qs.hint && qs.icons === 0 && !qs.visible.includes("AI 코치"));
  check("... countdown and [답변 시작], without the long instructions or any header",
    qs.visible.includes(COPY.thinkLabel) && qs.visible.includes(COPY.answerStart) && !qs.visible.includes("주어집니다") && !/최대 \d/.test(qs.visible) && !qs.visible.includes("AI 면접 코치"));
  let flowEvents = [];
  for (let i = 0; i < 25 && !flowEvents.includes("question_shown"); i++) { // sent in the background
    flowEvents = [...new Set((await sql`SELECT type FROM events WHERE session_id = ${b.id} AND type IN ('device_test_done','survey_pre_submitted','notice_confirmed','scenario_shown','question_guide_shown','question_shown') ORDER BY seq`).map((e) => e.type))];
    if (!flowEvents.includes("question_shown")) await sleep(200);
  }
  check("event order: device test, pre-survey, notice, scenario, answer instructions, question",
    flowEvents.join() === "device_test_done,survey_pre_submitted,notice_confirmed,scenario_shown,question_guide_shown,question_shown", flowEvents.join(" > "));
  let ge = [];
  for (let i = 0; i < 25 && ge.length < 2; i++) { // events are sent in the background
    ge = await sql`SELECT type, client_ts FROM events WHERE session_id = ${b.id} AND type IN ('question_guide_shown','question_shown') ORDER BY seq`;
    if (ge.length < 2) await sleep(200);
  }
  check("events: instructions shown, then the question (3 s later)", ge.map((e) => e.type).join() === "question_guide_shown,question_shown" && Number(ge[1].client_ts) - Number(ge[0].client_ts) >= 3000);
  await sleep(3500);
  const thinkBefore = await p.ev(`document.getElementById("p-thinkTime").textContent`);
  await p.reloadTo("p-qguide");
  const [rs] = await sql`SELECT retry_used, resume_count FROM sessions WHERE id = ${b.id}`;
  check("reload on the question screen -> the instructions again, no re-answer chance spent", rs.retry_used === false && rs.resume_count === 0);
  await p.click("p-qguideStart");
  await p.waitFor(p.screen("p-question"), 5000, "question screen after the instructions");
  const thinkAfter = await p.ev(`document.getElementById("p-thinkTime").textContent`);
  check("... and the countdown starts over", clockOf(thinkAfter) > clockOf(thinkBefore), `${thinkBefore} -> ${thinkAfter}`);
  {
    // the time left: number on top, a thin grey bar under it that shrinks with it; no colour change or blinking
    const tl = () => p.ev(`(() => { const R = (id) => document.getElementById(id).getBoundingClientRect(), n = R("p-thinkTime"), b = R("p-thinkBar"), cs = getComputedStyle(document.getElementById("p-thinkBar"));
      return { text: document.getElementById("p-thinkTime").textContent, w: b.width, track: R("p-thinkBar").parentElement ? document.getElementById("p-thinkBar").parentElement.getBoundingClientRect().width : 0, under: n.bottom <= document.getElementById("p-thinkBar").parentElement.getBoundingClientRect().top + 1,
        height: document.getElementById("p-thinkBar").parentElement.getBoundingClientRect().height, bg: cs.backgroundColor, anim: cs.animationName, elapsedGone: !document.getElementById("p-elapsed"), warn: document.getElementById("p-thinkTime").classList.contains("warn") }; })()`);
    const t1 = await tl(); await sleep(3000); const t2 = await tl();
    check("thinking time: m:ss, a thin bar (<= 6px) under the number that shrinks with the time left, grey, no animation", /^0:\d\d$/.test(t1.text) && t1.under && t1.height <= 6 && t2.w < t1.w && clockOf(t2.text) < clockOf(t1.text)
      && t1.bg === t2.bg && t1.bg === "rgb(138, 147, 163)" && t1.anim === "none" && t1.elapsedGone && !t2.warn, JSON.stringify({ t1, t2 }));
  }
  await shot(p, "question-thinking");
  if (args.full) {
    const t0 = Date.now();
    await p.waitFor(`!document.getElementById("p-answering").classList.contains("hidden")`, 60000, "auto-started answer");
    check(`auto start when the thinking time ends (about ${THINK_TIME_MS / 1000} s)`, Date.now() - t0 > THINK_TIME_MS - 10_000, `${Math.round((Date.now() - t0) / 1000)} s`);
    await sleep(ANSWER_MAX_MS + 5000); // past the answer limit: submitted by itself
  } else {
    await p.click("p-startBtn");
    await p.waitFor(`!document.getElementById("p-answering").classList.contains("hidden")`, 10000, "answering panel");
    await sleep(4500); // a few segments and one recognizer restart
    await shot(p, "question-answering");
    {
      // answering: the time left (number + shrinking bar) on top, the microphone level apart from it in the middle, the button below
      const al = () => p.ev(`(() => { const R = (el) => el.getBoundingClientRect(), g = (id) => document.getElementById(id), time = g("p-remaining"), bar = g("p-answerBar").parentElement, mic = document.querySelector("#p-answering .micblock"), done = g("p-doneBtn"), cs = getComputedStyle(g("p-answerBar"));
        return { text: time.textContent, w: R(g("p-answerBar")).width, order: R(time).bottom <= R(bar).top + 1 && R(bar).bottom <= R(mic).top && R(mic).bottom <= R(done).top, meterInMic: mic.contains(g("p-micVu")), vu: (() => { const v = g("p-micVu"), bars = [...v.querySelectorAll(".vubars span")], rv = R(v), rm = R(mic), land = R(document.querySelector("#p-question .panel")); return { bars: bars.length, icon: !!v.querySelector("svg.vuicon"), narrow: rv.width <= 720 / 4 + 0.5, centered: Math.abs(rv.left + rv.width / 2 - (rm.left + rm.width / 2)) < 3, tall: bars.every((b) => R(b).height >= R(b).width) }; })(),
          peak: Math.max(...[...g("p-micVu").querySelectorAll(".vubars span")].map((b) => parseFloat(b.style.height) || 0)), bg: cs.backgroundColor, anim: cs.animationName,
          noElapsed: !g("p-elapsed") && !document.querySelector("#p-answering .rectime.warn") && !document.getElementById("p-answerLimit") }; })()`);
      const a1 = await al();
      let micPeak = a1.peak;
      for (let k = 0; k < 6; k++) { await sleep(400); micPeak = Math.max(micPeak, (await al()).peak); } // the fake microphone beeps now and then
      const a2 = await al();
      check("answering: the time left counts down from 1:30 (m:ss) with a shrinking grey bar; the microphone sound bars (5-7, beside a microphone icon, centred, at most a quarter of the width, rising with the input) sit apart below it, the button below that",
        clockOf(a1.text) <= 90 && clockOf(a1.text) >= 70 && a1.text !== a2.text && clockOf(a2.text) < clockOf(a1.text) && a2.w < a1.w && a1.order && a1.meterInMic && a1.vu.bars >= 5 && a1.vu.bars <= 7 && a1.vu.icon && a1.vu.narrow && a1.vu.centered && micPeak > 14 && a1.bg === "rgb(138, 147, 163)" && a1.bg === a2.bg && a1.anim === "none" && a1.noElapsed, JSON.stringify({ a1, a2 }));
    }
    check("transcript is not shown while answering", !(await p.ev(`document.querySelector("#p-question").textContent.includes("제가 이끌어서")`)));
    await p.click("p-doneBtn");
  }
  await p.waitFor(`${p.screen("p-survey")} && document.getElementById("p-surveyProgress").textContent === ${JSON.stringify(COPY.surveyProgress.mid)}`, 30000, "self-rating after the answer");
  await runSurvey(p, "mid", stored, p.screen("p-feedback"), { overrides: { SA_pre: 7 }, values: bValues, shotPrefix: "text-mid" });
  await p.waitFor(p.screen("p-feedback"), 90000, "feedback");
  check("feedback shown whole", (await p.ev(`document.getElementById("p-feedbackText").textContent`)).length > 20);
  await shot(p, "feedback-text");
  const coachRefs = (id) => p.ev(`({ marks: [...document.querySelectorAll("#${id} .who, #${id} h2")].map((e) => e.textContent), icons: document.querySelectorAll("#${id} img, #${id} svg, #${id} canvas").length })`);
  const tc = await coachRefs("p-feedback");
  check("text feedback screen: the coach is named once (the label above the text), no icon or image", tc.marks.length === 1 && tc.marks[0] === COPY.feedbackTitle && tc.icons === 0, tc.marks.join(" | "));
  const ftB = await waitRow("feedback_timing", b.id);
  check("text: the reveal is recorded (submit-to-reveal, ready time, loading time)", ftB?.modality === "text" && ftB.loading_ms >= 0 && ftB.reveal_after_ms >= ftB.ready_after_ms && ftB.min_wait_ms === 0,
    `ready after ${ftB?.ready_after_ms} ms, revealed after ${ftB?.reveal_after_ms} ms, loading screen ${ftB?.loading_ms} ms`);
  await sleep(500);
  await p.click("p-toSurvey");

  let oeChecked = false;
  await runSurvey(p, "post", stored, p.screen("p-debrief"), {
    overrides: { SA_post: 7 }, values: bValues, shotPrefix: "text-post",
    async onBlock(id, pg) {
      if (id === "post_oe1") {
        const label = await pg.ev(`document.querySelector("#p-surveyItems .qlabel").textContent`);
        check("OE1 wording, scores the same (7 and 7)", label === "자기평가 문항에서 처음과 피드백을 받은 후 모두 7점을 주셨습니다. 점수가 그대로인 이유는 무엇인가요?", label);
        await pg.ev(`(() => { const t = document.querySelector("textarea"); t.value = "  abcd "; t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await pg.click("p-surveyNext");
        check("an open-ended answer under 5 characters is refused", (await pg.ev(`document.querySelector("#p-surveyItems .evalitem").classList.contains("missing")`))
          && (await pg.ev(`document.getElementById("p-surveyErr").textContent`)).includes("응답하지 않은 문항") && (await pg.ev(p.screen("p-survey"))));
        oeChecked = true;
      }
    },
  });
  check("OE1 block was reached", oeChecked);
  check("post-survey submitted -> debriefing", await p.ev(p.screen("p-debrief")));
  await shot(p, "debrief");
  await checkBreaks("p-debrief", "#p-debrief .text");
  check("debriefing wording", (await p.ev(`document.querySelector("#p-debrief .text").textContent`)) === COPY.debriefBody
    && COPY.debriefBody.includes("객관적이거나 전문적인 평가가 아닙니다") && !COPY.debriefBody.includes("설계된"));
  await p.click("p-debriefConfirm");
  await p.waitFor(p.screen("p-end"), 10000, "completion screen");
  await shot(p, "end");
  const [fin] = await sql`SELECT status, valid, debriefed_at FROM sessions WHERE id = ${b.id}`;
  check("session completed + valid (AT1 and AT2 answered correctly in the page) + debriefed", fin.status === "completed" && fin.valid === true && fin.debriefed_at !== null);
  const [oe1] = await sql`SELECT value, shown_text FROM responses WHERE session_id = ${b.id} AND item_id = 'OE1'`;
  check("the wording shown for OE1 is stored with the answer", oe1.shown_text.includes("모두 7점") && oe1.value === "테스트 응답을 입력합니다.");
  const [{ n: nResp }] = await sql`SELECT count(*)::int AS n FROM responses WHERE session_id = ${b.id}`;
  check("one response per item (52), each with its display order", nResp === 52 && (await sql`SELECT count(*)::int AS n FROM responses WHERE session_id = ${b.id} AND display_order IS NULL`)[0].n === 0);
  const [ans] = await sql`SELECT transcript, client_transcript, answer_truncated FROM answers WHERE session_id = ${b.id} AND status = 'done'`;
  const segs = await sql`SELECT text FROM answer_segments WHERE session_id = ${b.id} ORDER BY attempt, seq`;
  check("answer confirmed from the saved segments (same as the browser's own text)", ans.transcript === segs.map((s) => s.text).join(" ") && ans.client_transcript === ans.transcript && ans.answer_truncated === false, `${segs.length} segments`);
  const evs = await sql`SELECT type, data FROM events WHERE session_id = ${b.id} ORDER BY seq`;
  const last = (t) => evs.filter((e) => e.type === t).at(-1)?.data;
  check("events: auto_started / auto_submitted recorded, recognizer restart logged", typeof last("answer_start")?.auto_started === "boolean" && typeof last("answer_end")?.auto_submitted === "boolean"
    && (args.full ? last("answer_start").auto_started === true && last("answer_end").auto_submitted === true : evs.some((e) => e.type === "stt_restart")));
  if (args.audio) check("audio recorded in chunks and uploaded", (await sql`SELECT count(*)::int AS n FROM audio_chunks WHERE session_id = ${b.id}`)[0].n >= 1);
  p.close();

  // ---------- C: scores differ (4 and 9): the other OE1 wording; opened at the post-survey ----------
  const c = await H.started("UI-C");
  await c.T.survey("mid", "mid_sa", { SA_pre: 4 });
  await c.T.event("next_clicked", "q2");
  await c.T.release();
  const pc = await newPage();
  await pc.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
  await pc.send("Page.navigate", { url: `http://localhost:${PORT}/s/${c.s.token}` });
  await pc.waitFor(pc.screen("p-survey"), 20000, "post-survey after a resume");
  const storedC = await storedOrder(c.s.id);
  const cValues = { SA_pre: 4 };
  await runSurvey(pc, "post", storedC, pc.screen("p-debrief"), {
    overrides: { SA_post: 9 }, values: cValues,
    async onBlock(id, pg) {
      if (id === "post_oe1") {
        const label = await pg.ev(`document.querySelector("#p-surveyItems .qlabel").textContent`);
        check("OE1 wording after a reload, scores differ (4 and 9)", label === "자기평가 문항에서 처음에는 4점, 피드백을 받은 후에는 9점을 주셨습니다. 점수가 달라진 이유는 무엇인가요?", label);
        await pg.reloadTo("p-survey"); // the page gets both scores back from the server
        check("... and still after a reload on that block", (await pg.ev(`document.querySelector("#p-surveyItems .qlabel").textContent`)) === label);
      }
    },
  });
  const [oeC] = await sql`SELECT shown_text FROM responses WHERE session_id = ${c.s.id} AND item_id = 'OE1'`;
  check("stored wording matches what the page showed", oeC.shown_text.includes("처음에는 4점, 피드백을 받은 후에는 9점"));
  pc.close();

  // ---------- E: FEEDBACK_MIN_WAIT_MS counts from the answer, not from the loading screen (value set for this test only) ----------
  {
    const MIN = 20000;
    TEST_OVERRIDES.feedback_min_wait_ms = MIN;
    try {
      const e = await textSessionAtScenario("UI-E");
      const pe = await openAndAnswer(e.s);
      await runSurvey(pe, "mid", await storedOrder(e.s.id), pe.screen("p-loading"), { overrides: { SA_pre: 5 } });
      check("min wait: the feedback is ready long before, and the page still holds it on the loading screen", await pe.ev(pe.screen("p-loading")));
      await pe.waitFor(pe.screen("p-feedback"), 60000, "feedback after the minimum wait");
      const ft = await waitRow("feedback_timing", e.s.id);
      check("min wait: revealed at the answer + FEEDBACK_MIN_WAIT_MS (not earlier, and soon after)", ft && ft.reveal_after_ms >= MIN && ft.reveal_after_ms <= MIN + 4500, `revealed after ${ft?.reveal_after_ms} ms (minimum ${MIN})`);
      check("... the delay is the wait, not the generation: ready much earlier; loading time and min wait recorded", ft.ready_after_ms < MIN - 5000 && ft.min_wait_ms === MIN && ft.loading_ms > 8000,
        `ready after ${ft?.ready_after_ms} ms, loading screen ${ft?.loading_ms} ms`);
      pe.close();
    } finally { delete TEST_OVERRIDES.feedback_min_wait_ms; }
  }

  // ---------- F: the loading screen gives up after LOADING_TIMEOUT_MS (values set for this test only) ----------
  {
    TEST_OVERRIDES.feedback_min_wait_ms = 40000; // keeps the loading screen up
    TEST_OVERRIDES.loading_timeout_ms = 4000;
    try {
      const f = await textSessionAtScenario("UI-F");
      const pf = await openAndAnswer(f.s);
      await runSurvey(pf, "mid", await storedOrder(f.s.id), pf.screen("p-loading"), { overrides: { SA_pre: 5 } });
      const t0 = Date.now();
      await pf.waitFor(pf.screen("p-blocked"), 15000, "the time-out message");
      const waited = Date.now() - t0;
      const msg = await pf.ev(`({ title: document.getElementById("p-blockedTitle").textContent, text: document.getElementById("p-blockedText").textContent })`);
      check("loading time-out: the page says to ask the researcher", msg.title === COPY.blocked.locked_error[0] && msg.text === COPY.blocked.locked_error[1] && msg.text.includes("연구자에게 문의"), msg.text);
      check("... after about LOADING_TIMEOUT_MS on the loading screen (4 s here)", waited <= 5500, `${waited} ms more after the loading screen came up`);
      let ct = [];
      for (let i = 0; i < 25 && !ct.length; i++) { ct = await sql`SELECT data FROM events WHERE session_id = ${f.s.id} AND type = 'client_timeout'`; if (!ct.length) await sleep(200); }
      check("... client_timeout is logged with the time spent loading", ct.length === 1 && ct[0].data.loading_ms >= 3900 && ct[0].data.loading_ms <= 6000, ct[0] && `${ct[0].data.loading_ms} ms`);
      check("... the session itself is not locked (the server keeps its own rules)", ["consented", "in_progress"].includes((await sql`SELECT status FROM sessions WHERE id = ${f.s.id}`)[0].status));
      await sleep(2500);
      check("... and nothing is revealed afterwards (polling stopped)", !(await pf.ev(pf.screen("p-feedback"))) && (await pf.ev(pf.screen("p-blocked"))));
      pf.close();
    } finally { delete TEST_OVERRIDES.feedback_min_wait_ms; delete TEST_OVERRIDES.loading_timeout_ms; }
  }

  // ---------- S: short mode (pilot): answering instructions -> question -> self-rating -> feedback -> end ----------
  {
    const sh = await H.issue("UI-S", { test: true, mode: "short", stance: "direct", modality: "text" });
    const ps = await newPage();
    await ps.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
    await ps.send("Page.navigate", { url: `http://localhost:${PORT}/s/${sh.token}` });
    await ps.waitFor(`${ps.screen("p-qguide")} || ${ps.screen("p-consent")} || ${ps.screen("p-device")}`, 20000, "first screen of a short-mode link");
    check("short mode: the link opens at the answering instructions (no consent, device test, pre-survey or scenario)", await ps.ev(ps.screen("p-qguide"))
      && (await ps.ev(`document.getElementById("p-consentFloat").classList.contains("hidden")`)));
    await ps.click("p-qguideStart");
    await ps.waitFor(ps.screen("p-question"), 5000, "question screen (short mode)");
    await ps.click("p-startBtn");
    await ps.waitFor(`!document.getElementById("p-answering").classList.contains("hidden")`, 10000, "answering panel (short mode)");
    await sleep(4500);
    await ps.click("p-doneBtn");
    await ps.waitFor(`${ps.screen("p-survey")} && document.getElementById("p-surveyProgress").textContent === ${JSON.stringify(COPY.surveyProgress.mid)}`, 30000, "self-rating (short mode)");
    await runSurvey(ps, "mid", await storedOrder(sh.id), `${ps.screen("p-loading")} || ${ps.screen("p-feedback")}`);
    await ps.waitFor(ps.screen("p-feedback"), 60000, "feedback (short mode)");
    check("short mode: the feedback button says 마치기", (await ps.ev(`document.getElementById("p-toSurvey").textContent`)) === COPY.shortFinish);
    await ps.click("p-toSurvey");
    await ps.waitFor(ps.screen("p-end"), 20000, "end screen (short mode)");
    check("short mode: end screen without the payment link", (await ps.ev(`document.getElementById("p-paymentLink").classList.contains("hidden")`))
      && (await ps.ev(`document.getElementById("p-endBody").textContent`)) === COPY.endShortBody);
    const [se] = await sql`SELECT status, valid, current_stage FROM sessions WHERE id = ${sh.id}`;
    const seTypes = (await sql`SELECT type FROM events WHERE session_id = ${sh.id} ORDER BY seq`).map((e) => e.type);
    check("short mode: completed in the DB; no pre-survey, scenario or post-survey on the way", se.status === "completed" && se.valid === null && se.current_stage === "done"
      && seTypes.includes("feedback_shown") && seTypes.includes("next_clicked") && !seTypes.some((t) => ["device_test_done", "survey_pre_submitted", "scenario_shown", "survey_post_submitted"].includes(t))
      && (await sql`SELECT count(*)::int AS n FROM responses WHERE session_id = ${sh.id} AND phase <> 'mid'`)[0].n === 0);
    await ps.reloadTo("p-end");
    check("short mode: reopening shows the end screen again", await ps.ev(ps.screen("p-end")));
    ps.close();
  }

  // ---------- D: voice condition ----------
  if (!haveBlob || !process.env.ELEVENLABS_API_KEY) {
    console.log("SKIP  voice condition (needs ELEVENLABS_API_KEY and Blob credentials)");
  } else {
    // a real session consented through the API and set to voice, then continued in the browser
    const d = await H.started("UI-D", { modality: "voice" });
    for (const t of ["device_test_done", "survey_pre_submitted", "notice_confirmed", "scenario_shown"]) await d.T.event(t);
    await d.T.release();
    const pd = await openAndAnswer(d.s, [AUDIO_STUB]);
    await runSurvey(pd, "mid", await storedOrder(d.s.id), `${pd.screen("p-loading")} || ${pd.screen("p-voice")}`, { overrides: { SA_pre: 5 } });
    await pd.waitFor(pd.screen("p-voice"), 120000, "voice screen (Stage 1 + 2 + TTS)");

    // the neutral screen: no text anywhere
    await pd.waitFor(`!document.getElementById("p-voicePlay").classList.contains("hidden")`, 15000, "[피드백 듣기] after the blocked autoplay");
    const [ans] = await sql`SELECT feedback FROM answers WHERE session_id = ${d.s.id} AND status = 'done'`;
    const chunks = (ans.feedback.match(/[가-힣 ]{10,}/g) || []).map((c) => c.trim()).filter((c) => c.length >= 10).slice(0, 4);
    const dom = await pd.ev(`({ html: document.documentElement.outerHTML, text: document.body.innerText, media: document.querySelectorAll("audio, video").length,
      title: document.querySelector("#p-voice h2").textContent, replay: document.getElementById("p-voiceReplay").disabled, next: document.getElementById("p-voiceNext").disabled })`);
    const voiceRects = () => pd.ev(`JSON.stringify(["p-voiceReplay", "p-voiceNext"].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }))`);
    const rectBlocked = await voiceRects(); // [피드백 듣기] is showing (autoplay refused)
    await shot(pd, "voice-before-play");
    check("voice: only the neutral line is shown, no <audio> element or controls in the page", dom.title === COPY.voiceTitle && dom.media === 0);
    const vc = await pd.ev(`({ marks: [...document.querySelectorAll("#p-voice .who, #p-voice h2")].map((e) => e.textContent), icons: document.querySelectorAll("#p-voice img, #p-voice canvas").length, svgs: document.querySelectorAll("#p-voice svg").length })`);
    if (COPY.voiceTitle !== COPY.feedbackTitle) console.log(`NOTE  the voice screen's coach line ("${COPY.voiceTitle}") differs from the text screen's label ("${COPY.feedbackTitle}")`);
    check("voice feedback screen: the coach is named once (the line), no icon or image — as many references as the text screen", vc.marks.length === 1 && vc.marks[0] === COPY.voiceTitle && vc.icons === 0 && vc.svgs === 1 && vc.marks.length === tc.marks.length);
    check("voice: the feedback text is nowhere in the DOM or the visible text", chunks.length >= 2 && chunks.every((c) => !dom.html.includes(c) && !dom.text.includes(c)), `${chunks.length} passages checked`);
    check("voice: autoplay refused -> [피드백 듣기]; replay and next are still disabled", dom.replay && dom.next);
    let evs = [];
    for (let i = 0; i < 25 && !evs.some((e) => e.type === "audio_play_blocked"); i++) { evs = await sql`SELECT type, data FROM events WHERE session_id = ${d.s.id}`; if (!evs.some((e) => e.type === "audio_play_blocked")) await sleep(200); }
    check("voice: audio_play_blocked is logged", evs.some((e) => e.type === "audio_play_blocked"));

    // play: no controls, normal speed
    await pd.click("p-voicePlay");
    await pd.waitFor(`window.__audios[0] && window.__audios[0].currentTime > 0.6 && !window.__audios[0].paused`, 15000, "playing");
    const media = await pd.ev(`({ controls: window.__audios[0].controls, rate: window.__audios[0].playbackRate, duration: window.__audios[0].duration,
      playing: document.getElementById("p-voiceStage").dataset.playing === "true", fill: parseFloat(document.getElementById("p-voiceFill").style.width) || 0, replay: document.getElementById("p-voiceReplay").disabled, next: document.getElementById("p-voiceNext").disabled })`);
    const rectPlaying = await voiceRects();
    await shot(pd, "voice-playing");
    const [fa] = await sql`SELECT audio_seconds FROM feedback_audio WHERE session_id = ${d.s.id}`;
    check("voice: plays without controls at normal speed, shows the play indicator and the progress line; replay and next wait for the end", !media.controls && media.rate === 1 && media.playing && media.fill > 0 && media.replay && media.next);
    check("voice: the length the page plays matches the recorded audio_seconds", Math.abs(media.duration - Number(fa.audio_seconds)) < 0.35, `${media.duration.toFixed(2)} s vs ${fa.audio_seconds}`);

    // leave during the playback: the stored audio again from the start, nothing generated
    await sleep(5000);
    const rowsOf = async () => (await sql`SELECT (SELECT count(*)::int FROM answers WHERE session_id = ${d.s.id}) + (SELECT count(*)::int FROM feedback_audio WHERE session_id = ${d.s.id}) AS n`)[0].n;
    const rows0 = await rowsOf(), tts0 = ttsRequests;
    await pd.reloadTo("p-voice");
    await pd.waitFor(`!document.getElementById("p-voicePlay").classList.contains("hidden")`, 20000, "[피드백 듣기] after the reload");
    await pd.click("p-voicePlay");
    await pd.waitFor(`window.__audios[0] && window.__audios[0].currentTime > 0.5 && !window.__audios[0].paused`, 15000, "playing again");
    check("voice: reload during the playback -> the same stored audio, from the beginning, nothing generated again",
      (await rowsOf()) === rows0 && ttsRequests === tts0 && (await pd.ev(`window.__audios[0].currentTime`)) < 4);

    // to the end: replay and next unlock
    await pd.waitFor(`!document.getElementById("p-voiceNext").disabled`, 100000, "the end of the playback");
    check("voice: after the first complete listening [다시 듣기] and [설문으로 넘어가기] are enabled", !(await pd.ev(`document.getElementById("p-voiceReplay").disabled`)));
    await pd.click("p-voiceReplay");
    await sleep(900);
    check("voice: [다시 듣기] plays it again from the beginning", await pd.ev(`window.__audios[0].currentTime < 2 && !window.__audios[0].paused`));
    const rectReplay = await voiceRects();
    check("voice: [다시 듣기] and [설문으로 넘어가기] stay at the same place before the first play, while playing and after the end",
      rectBlocked === rectPlaying && rectPlaying === rectReplay && JSON.parse(rectBlocked).every((r) => r[2] > 0), `${rectBlocked} | ${rectPlaying} | ${rectReplay}`);
    await pd.click("p-voiceNext");
    await pd.waitFor(`${pd.screen("p-survey")} && document.getElementById("p-surveyProgress").textContent.startsWith("사후")`, 15000, "post-survey");
    let all = [];
    for (let i = 0; i < 25; i++) { all = await sql`SELECT type, data FROM events WHERE session_id = ${d.s.id} ORDER BY seq`; if (all.some((e) => e.type === "next_clicked")) break; await sleep(200); }
    const of = (t) => all.filter((e) => e.type === t);
    check("voice events: audio_started (once per page load), progress, audio_ended with the hidden time, replay count, next with replays",
      of("audio_started").length >= 2 && of("audio_progress").length >= 2 && of("audio_ended").length >= 1 && typeof of("audio_ended")[0].data.hidden_ms === "number"
      && of("audio_replay")[0]?.data.count === 1 && of("next_clicked").at(-1)?.data.replays === 1, `started ${of("audio_started").length}, progress ${of("audio_progress").length}`);
    const listenings = []; // progress positions of each listening (a new page load starts a new one, at audio_started)
    for (const e of all) { if (e.type === "audio_started") listenings.push([]); else if (e.type === "audio_progress" && listenings.length) listenings.at(-1).push(e.data.position_s); }
    check("voice: progress shows how far each listening got (increasing, the first one cut off by the reload)",
      listenings.length >= 2 && listenings.every((l) => l.every((x, i) => i === 0 || x >= l[i - 1])) && listenings[0].length >= 1 && listenings[0].at(-1) < 20,
      listenings.map((l) => `${l.length} points, up to ${l.at(-1)} s`).join(" | "));
    check("voice: no feedback_shown (audio_started is the voice condition's feedback_shown)", of("feedback_shown").length === 0);
    const ftD = await waitRow("feedback_timing", d.s.id);
    check("voice: the reveal (audio_started) is recorded the same way as the text one", ftD?.modality === "voice" && ftD.loading_ms >= 0 && ftD.reveal_after_ms >= ftD.ready_after_ms && ftD.min_wait_ms === 0,
      `ready after ${ftD?.ready_after_ms} ms, revealed after ${ftD?.reveal_after_ms} ms`);
    pd.close();
  }
} catch (e) {
  if (e.message !== "admin-only") { console.log(`FAIL  ${e.message}`); check("test run completed without an error", false, e.message); }
} finally {
  if (consoleIssues.length) { console.log("\nbrowser console issues:"); for (const m of [...new Set(consoleIssues)].slice(0, 15)) console.log("  - " + m); }
  chrome.kill();
  server.close();
  if (args.audio) {
    try {
      const { planAudio, executePlan } = await import("../lib/purge.js");
      const pa = (await executePlan(await planAudio({ only: H.created }))).done; // only what this test made
      console.log(`purged test audio: ${pa.map((x) => `${x.participant_id}=${x.chunks}`).join(" ") || "none"}`);
    } catch (e) { console.log("audio cleanup failed:", e.message); }
  }
  await sleep(1500);
  await H.cleanup();
  await sql`DELETE FROM batches WHERE batch_id = ANY(${UI_BATCHES}::text[])`;
  await sql`DELETE FROM audit_log WHERE actor = 'admin' AND session_id IS NULL AND action IN ('batch_created') AND detail ->> 'batch_id' = ANY(${UI_BATCHES}::text[])`;
  if (dbRetries.count) console.log(`database requests retried after a dropped connection: ${dbRetries.count}`);
  fs.rmSync(profile, { recursive: true, force: true });
}
H.finish();
