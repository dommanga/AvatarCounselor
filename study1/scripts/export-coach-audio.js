// Downloads the coach's spoken feedback (feedback_audio mp3) of voice sessions for the acoustic analysis. Read-only:
// the database is only read and the Blob store is only read (get); nothing is deleted, overwritten or written back.
//   npm run export-coach-audio -- [--prefix test|preview|production] [--prod] [--batch W1 …] [--include-test] [--out analysis/data/coach_audio]
// --prefix is the first path segment of the Blob files (BLOB_PREFIX / VERCEL_ENV at the time they were made). Default test:
//   test        the Neon test branch + the test Blob store (.env.test is loaded here)
//   preview     the dev branch + the shared Blob store (needs Blob credentials: `vercel env pull .env.blob --environment=preview`,
//               run with node --env-file=.env --env-file=.env.blob scripts/export-coach-audio.js --prefix preview)
//   production  the main branch; needs --prod as well (same convention as the purge scripts)
// Rows taken: voice sessions whose feedback row is done, not purged, not a test session (--include-test adds them), of the
// --batch batches (default: every main batch).
// Writes <out>/<participant_id>__<question>.mp3 and .tts.txt (the exact text sent to the TTS) and <out>/manifest.csv.
// The files are research data: they stay under analysis/data/ (git-ignored), never in the repo.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs, parseEnv } from "node:util";

const { values: v } = parseArgs({ options: {
  prefix: { type: "string", default: "test" }, prod: { type: "boolean", default: false }, batch: { type: "string", multiple: true },
  "include-test": { type: "boolean", default: false }, out: { type: "string", default: "analysis/data/coach_audio" },
} });
const fail = (msg) => { console.error(msg); process.exit(1); };
const PREFIXES = { test: "test", preview: "dev", production: "main" }; // Blob prefix -> the database branch its sessions live on
if (!(v.prefix in PREFIXES)) fail(`--prefix must be one of ${Object.keys(PREFIXES).join(", ")}`);
if (v.prefix === "production" && !v.prod) fail("refusing: reading the production prefix needs --prod as well.");
if (v.prod && v.prefix !== "production") fail("refusing: --prod goes with --prefix production only.");

// The test prefix reads the test branch and the test Blob store: take them from .env.test (overriding the dev values)
if (v.prefix === "test") {
  const f = path.resolve(".env.test");
  if (!fs.existsSync(f)) fail("refusing: .env.test is missing (the test branch and test Blob store credentials).");
  Object.assign(process.env, parseEnv(fs.readFileSync(f, "utf8")));
}
const { dbEndpoint, dbRole, requireTestDb } = await import("./cli.js");
const { db } = await import("../lib/db.js");
if (v.prefix === "test") requireTestDb(); // test branch, BLOB_PREFIX test, and a Blob token of the test store only
if (dbRole() !== PREFIXES[v.prefix]) fail(`refusing: --prefix ${v.prefix} belongs to the ${PREFIXES[v.prefix]} database, DATABASE_URL points at ${dbEndpoint()} (${dbRole()}).`);

const batches = (v.batch ?? []).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
const sql = db();
const rows = await sql`
  SELECT s.id AS session_id, s.participant_id, s.batch_id, s.is_test, s.stance, s.modality, a.id AS answer_id,
         fa.question_id, fa.pathname, fa.text_tts, fa.audio_seconds, fa.model_id, fa.voice_id, fa.voice_settings, fa.output_format, fa.request_id,
         (SELECT count(*)::int FROM feedback_audio x WHERE x.session_id = fa.session_id AND x.question_id = fa.question_id) AS rows_for_question,
         (SELECT count(*)::int FROM feedback_audio x WHERE x.pathname = fa.pathname) AS rows_for_pathname
  FROM feedback_audio fa JOIN answers a ON a.id = fa.answer_id JOIN sessions s ON s.id = fa.session_id
  WHERE a.status = 'done' AND s.modality = 'voice' AND s.data_purged_at IS NULL
    AND fa.pathname LIKE ${v.prefix + "/%"}
    AND (${v["include-test"]}::boolean OR NOT s.is_test)
    AND (${batches.length === 0}::boolean AND s.batch_id IN (SELECT batch_id FROM batches WHERE kind = 'main') OR s.batch_id = ANY(${batches}::text[]))
  ORDER BY s.participant_id, fa.question_id, a.id`;
console.log(`db: ${dbEndpoint()} (${dbRole()})  prefix ${v.prefix}  batches ${batches.length ? batches.join(",") : "(every main batch)"}${v["include-test"] ? "  incl. test sessions" : ""}: ${rows.length} file(s)`);
if (!rows.length) process.exit(0);

const { get } = await import("@vercel/blob");
const out = path.resolve(v.out);
fs.mkdirSync(out, { recursive: true });
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
// hash of what shaped the voice (the settings recorded with the file), so sessions made with other settings stand out
const settingsHash = (r) => sha(JSON.stringify({ model_id: r.model_id, voice_id: r.voice_id, voice_settings: r.voice_settings, output_format: r.output_format })).slice(0, 12);
const csv = (x) => { const s = x === null || x === undefined ? "" : String(x); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const COLS = ["participant_id", "session_id", "question_id", "answer_id", "stance", "modality", "batch", "is_test", "tts_settings_hash", "model_id", "voice_id", "output_format",
  "audio_seconds_db", "request_id", "mp3_file", "mp3_bytes", "mp3_sha256", "tts_text_file", "duplicate_rows"];
const manifest = [];
let failed = 0;
for (const r of rows) {
  const stem = `${r.participant_id}__${r.question_id}`;
  const done = (extra) => manifest.push(COLS.map((c) => csv({
    participant_id: r.participant_id, session_id: r.session_id, question_id: r.question_id, answer_id: r.answer_id, stance: r.stance, modality: r.modality,
    batch: r.batch_id, is_test: r.is_test, tts_settings_hash: settingsHash(r), model_id: r.model_id, voice_id: r.voice_id, output_format: r.output_format,
    audio_seconds_db: r.audio_seconds, request_id: r.request_id, tts_text_file: `${stem}.tts.txt`,
    duplicate_rows: Math.max(r.rows_for_question, r.rows_for_pathname) > 1 ? Math.max(r.rows_for_question, r.rows_for_pathname) : "", ...extra,
  }[c])).join(","));
  try {
    const file = await get(r.pathname, { access: "private", useCache: false });
    if (!file || file.statusCode !== 200) throw new Error(`blob returned ${file?.statusCode ?? "nothing"}`);
    const bytes = Buffer.from(await new Response(file.stream).arrayBuffer());
    fs.writeFileSync(path.join(out, `${stem}.mp3`), bytes);
    fs.writeFileSync(path.join(out, `${stem}.tts.txt`), r.text_tts, "utf8");
    done({ mp3_file: `${stem}.mp3`, mp3_bytes: bytes.length, mp3_sha256: sha(bytes) });
  } catch (e) {
    failed++;
    console.error(`  ${r.participant_id} ${r.question_id}: not downloaded (${String(e.message).slice(0, 120)})`);
    done({ mp3_file: "", mp3_bytes: "" });
  }
}
fs.writeFileSync(path.join(out, "manifest.csv"), `﻿${COLS.join(",")}\n${manifest.join("\n")}\n`);
const dup = rows.filter((r) => Math.max(r.rows_for_question, r.rows_for_pathname) > 1).length;
console.log(`${rows.length - failed} downloaded, ${failed} failed${dup ? `, ${dup} with more than one feedback_audio row for the same question/file (duplicate_rows in the manifest)` : ""}\n${path.join(out, "manifest.csv")}`);
process.exit(failed ? 1 : 0);
