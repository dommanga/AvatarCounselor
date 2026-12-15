// Safety rails of destructive operations. Part A runs anywhere (child processes with made-up database URLs; nothing connects):
// the test scripts refuse on the dev / main branch, db:reset / gen-slots / purge need --prod on main and a typed count, and
// purging works only from a plan. Part B (test branch only) checks that execute handles exactly the sessions of the plan.
//   npm run test:safety

import crypto from "crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import roles from "./db-roles.json" with { type: "json" };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0, failed = 0, skipped = 0;
const check = (name, ok, info = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? `  (${info})` : ""}`); };
const url = (ep) => `postgres://u:p@${ep}.eu-central-1.aws.neon.tech/db`;
const run = (script, args, env) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", script), ...args], {
    cwd: ROOT, env: { PATH: process.env.PATH, ...env }, input: "", encoding: "utf8", timeout: 60_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const refused = (r, re = /refusing/) => r.code === 1 && re.test(r.out);

// ---------- A1. tests refuse on dev and main ----------
const TESTS = ["test-flow.js", "test-ui.js", "test-assign.js", "test-survey.js", "test-admin.js", "test-assign-http.js"];
for (const [role, ep] of [["dev", roles.dev], ["main", "ep-main-fake-000001"]]) {
  for (const t of TESTS) {
    const r = run(t, t === "test-assign-http.js" ? ["--url", "https://x.example"] : [], { DATABASE_URL: url(ep), BLOB_PREFIX: "test" });
    check(`${t} refuses on the ${role} branch`, refused(r), r.out.split("\n")[0].slice(0, 110));
  }
}
if (roles.test) {
  const r = run("test-survey.js", [], { DATABASE_URL: url(roles.test), BLOB_PREFIX: "local" });
  check("tests refuse on the test branch when BLOB_PREFIX is not test/", refused(r, /BLOB_PREFIX/));
  const d = run("test-survey.js", [], { DATABASE_URL: url(roles.dev), BLOB_PREFIX: "test" });
  check("the refusal on dev names the test branch", refused(d, /Neon test branch/));
  const prodBlob = run("test-survey.js", [], { DATABASE_URL: url(roles.test), BLOB_PREFIX: "test", BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_bEtyR784h4I72esp_fakefake" });
  check("tests refuse a Blob token of another store (the production store)", refused(prodBlob, /not the test store/));
  const okBlob = run("test-survey.js", [], { DATABASE_URL: url(roles.test), BLOB_PREFIX: "test", BLOB_READ_WRITE_TOKEN: `vercel_blob_rw_${(roles.test_blob_store || "").replace("store_", "")}_fakefake` });
  check("a token of the test store passes the guard (it fails later, on the unreachable database)", !/refusing/.test(okBlob.out));
} else {
  console.log("SKIP  BLOB_PREFIX and message checks (no test branch registered in scripts/db-roles.json)");
  skipped++;
}

// ---------- A2. db:reset / gen-slots on main ----------
const MAIN = { DATABASE_URL: url("ep-main-fake-000001") };
check("db:reset on main without --prod refuses", refused(run("db-reset.js", ["--host", "ep-main-fake-000001"], MAIN), /--prod/));
check("db:reset on main with --prod but no person at the terminal refuses", refused(run("db-reset.js", ["--prod"], MAIN), /person at the terminal/));
check("gen-slots on main without --prod refuses", refused(run("gen-slots.js", [], MAIN), /--prod/));
check("gen-slots on main with --prod but no terminal refuses", refused(run("gen-slots.js", ["--prod"], MAIN), /person at the terminal/));
check("--prod is refused on the dev branch", refused(run("db-reset.js", ["--prod"], { DATABASE_URL: url(roles.dev) }), /only for the main branch/));
check("db:reset on dev without --host refuses", refused(run("db-reset.js", [], { DATABASE_URL: url(roles.dev) })));
check("gen-slots on dev with a wrong --host refuses", refused(run("gen-slots.js", ["--host", "ep-other"], { DATABASE_URL: url(roles.dev) })));

// ---------- A2b. export-coach-audio (read-only) reads a prefix only together with its own database ----------
{
  const MAINDB = { DATABASE_URL: url("ep-main-fake-000001") }, DEVDB = { DATABASE_URL: url(roles.dev) };
  check("export-coach-audio: an unknown --prefix is refused", refused(run("export-coach-audio.js", ["--prefix", "local"], DEVDB), /--prefix must be/));
  check("export-coach-audio: --prefix production without --prod is refused", refused(run("export-coach-audio.js", ["--prefix", "production"], MAINDB), /needs --prod/));
  check("export-coach-audio: --prod with another prefix is refused", refused(run("export-coach-audio.js", ["--prefix", "preview", "--prod"], DEVDB), /--prod goes with/));
  check("export-coach-audio: --prefix preview on the main database is refused", refused(run("export-coach-audio.js", ["--prefix", "preview"], MAINDB), /belongs to the dev database/));
  check("export-coach-audio: --prefix production --prod on the dev database is refused", refused(run("export-coach-audio.js", ["--prefix", "production", "--prod"], DEVDB), /belongs to the main database/));
}

// ---------- A3. purge needs a plan ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "study1-plan-"));
const planFile = (over) => { const f = path.join(tmp, `${crypto.randomUUID()}.json`); fs.writeFileSync(f, JSON.stringify({ kind: "withdrawn", db_endpoint: roles.dev, created_at: new Date().toISOString(), sessions: [], ...over })); return f; };
const DEV = { DATABASE_URL: url(roles.dev) };
for (const s of ["purge-withdrawn.js", "purge-audio.js"]) {
  check(`${s} without --plan / --dry-run / --execute does nothing`, refused(run(s, [], DEV), /no way to purge without a plan/));
  check(`${s} refuses --plan together with --execute`, refused(run(s, ["--plan", "--execute", planFile()], DEV), /exactly one/));
}
check("execute refuses a plan made for another database", refused(run("purge-withdrawn.js", ["--execute", planFile({ db_endpoint: "ep-other" }), "--host", roles.dev], DEV), /plan was made for ep-other/));
check("execute refuses a plan of the other kind", refused(run("purge-audio.js", ["--execute", planFile(), "--host", roles.dev], DEV), /withdrawn plan/));
check("execute refuses a file that is not a plan", refused(run("purge-withdrawn.js", ["--execute", planFile({ kind: "everything" }), "--host", roles.dev], DEV), /not a purge plan/));
check("execute on dev without --host refuses", refused(run("purge-withdrawn.js", ["--execute", planFile()], DEV), /--host/));
check("execute on main needs --prod, then a person at the terminal", refused(run("purge-withdrawn.js", ["--execute", planFile({ db_endpoint: "ep-main-fake-000001" })], MAIN), /--prod/)
  && refused(run("purge-withdrawn.js", ["--execute", planFile({ db_endpoint: "ep-main-fake-000001" }), "--prod"], MAIN), /person at the terminal/));
const api = await import("../lib/purge.js");
check("lib/purge.js offers no purge-everything function (plan + execute-plan only)",
  JSON.stringify(Object.keys(api).sort()) === JSON.stringify(["PLAN_TTL_MS", "checkPlan", "executePlan", "planAudio", "planWithdrawn"]));
fs.rmSync(tmp, { recursive: true, force: true });

// ---------- B. execute handles exactly the plan (test branch only) ----------
let onTest = false;
try { const { dbRole } = await import("./cli.js"); onTest = dbRole() === "test"; } catch { /* no DATABASE_URL */ }
if (!onTest) {
  console.log("SKIP  part B: execute touches only the sessions of the plan (needs DATABASE_URL on the test branch)");
  skipped++;
} else {
  const { requireTestDb } = await import("./cli.js");
  requireTestDb();
  const { createHarness } = await import("./test-lib.js");
  const H = createHarness();
  const { sql } = H;
  try {
    const mk = async (pid) => {
      const s = await H.issue(pid);
      await sql`UPDATE sessions SET status = 'abandoned', destroy_pending = true WHERE id = ${s.id}`;
      for (let i = 0; i < 3; i++) await sql`INSERT INTO events (id, session_id, type) VALUES (${crypto.randomUUID()}, ${s.id}, 'tab_hidden')`;
      return s;
    };
    const A = await mk("TSAFE-A"), B = await mk("TSAFE-B"), C = await mk("TSAFE-C");
    const plan = await api.planWithdrawn({ only: [A.id, C.id] });
    check("plan lists exactly the requested sessions, with row counts", plan.sessions.map((s) => s.participant_id).join() === "TSAFE-A,TSAFE-C" && plan.sessions.every((s) => s.deleted.events === 3 && s.id && s.issued_at));
    check("an unscoped plan would list B too (it qualifies), but it is not in this plan", (await api.planWithdrawn({ only: [B.id] })).sessions.length === 1 && !plan.sessions.some((s) => s.id === B.id));
    await sql`INSERT INTO events (id, session_id, type) VALUES (${crypto.randomUUID()}, ${C.id}, 'tab_visible')`; // C changes after the plan
    const r = await api.executePlan(plan);
    const left = async (id) => (await sql`SELECT (SELECT count(*)::int FROM events WHERE session_id = ${id}) AS ev, data_purged_at FROM sessions WHERE id = ${id}`)[0];
    const [a, b, c] = [await left(A.id), await left(B.id), await left(C.id)];
    check("A (in the plan, unchanged) is purged", r.done.map((d) => d.participant_id).join() === "TSAFE-A" && a.ev === 0 && a.data_purged_at);
    check("B (qualifies but is not in the plan) is untouched", b.ev === 3 && b.data_purged_at === null);
    check("C (in the plan, changed since) is skipped and reported", c.ev === 4 && c.data_purged_at === null && r.skipped.length === 1 && r.skipped[0].participant_id === "TSAFE-C" && /changed/.test(r.skipped[0].reason));
    const again = await api.executePlan(plan);
    check("running the same plan again purges nothing more", again.done.length === 0 && again.skipped.length === 2);
    check("a plan made for another database is refused by the library", await api.executePlan({ ...plan, db_endpoint: "ep-other" }).then(() => false, (e) => /plan was made for/.test(e.message)));

    // the coach's spoken feedback is research data: an audio plan counts it as kept and never lists its file (nothing is executed here)
    const V = await H.issue("TSAFE-V", { test: true, modality: "voice" });
    const [ans] = await sql`INSERT INTO answers (session_id, question_id, attempt, transcript, status, stance, feedback)
                            VALUES (${V.id}, 'q2', 1, 'x', 'done', 'direct', 'feedback text') RETURNING id`;
    const coachPath = `test/${V.id}/q2/feedback.mp3`;
    await sql`INSERT INTO feedback_audio (answer_id, session_id, question_id, text_original, text_tts, rules, pathname, chars, audio_seconds, tts_latency_ms, tts_total_ms, attempts, model_id, voice_id, voice_settings, output_format)
              VALUES (${ans.id}, ${V.id}, 'q2', 'feedback text', 'feedback text', '{}'::jsonb, ${coachPath}, 13, 1.5, 1, 1, 1, 'm', 'v', '{}'::jsonb, 'mp3_44100_128')`;
    await sql`INSERT INTO audio_chunks (session_id, question_id, attempt, seq, pathname, bytes, mime) VALUES (${V.id}, 'q2', 1, 0, ${`test/${V.id}/q2/a1/0.webm`}, 100, 'audio/webm')`;
    const ap = await api.planAudio({ only: [V.id] });
    check("audio plan: lists the answer audio only, counts the coach audio as kept", ap.sessions.length === 1 && ap.sessions[0].chunks === 1 && ap.sessions[0].coach_audio === 1 && ap.coach_audio_kept === 1);
    check("audio plan: the coach mp3 file is nowhere in the plan", !JSON.stringify(ap).includes("feedback.mp3") && !JSON.stringify(ap).includes(coachPath));
    const cli = run("purge-audio.js", ["--dry-run", "--include-test", "--batch", "TEST"], { DATABASE_URL: process.env.DATABASE_URL });
    check("purge-audio --dry-run prints the coach audio line", cli.code === 0 && /코치 음성 보관: \d+개 \(파기 대상 아님\)/.test(cli.out) && !/feedback\.mp3/.test(cli.out), cli.out.split("\n").find((l) => l.startsWith("코치")) ?? cli.out.slice(0, 100));
    // a Blob file no row records (a function died between put and insert) is listed in the withdrawn plan; recorded files are not (test store only)
    if (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID) {
      const { put, del } = await import("@vercel/blob");
      // export-coach-audio reads both path formats (…/q2/feedback.mp3 of V above, …/q2/{answer_id}/feedback.mp3 of V2) and writes nothing but its folder
      {
        const V2 = await H.issue("TSAFE-V2", { test: true, modality: "voice" });
        const [a2] = await sql`INSERT INTO answers (session_id, question_id, attempt, transcript, status, stance, feedback) VALUES (${V2.id}, 'q2', 1, 'x', 'done', 'direct', 'f2') RETURNING id`;
        const newPath = `test/${V2.id}/q2/${a2.id}/feedback.mp3`;
        await sql`INSERT INTO feedback_audio (answer_id, session_id, question_id, text_original, text_tts, rules, pathname, chars, audio_seconds, tts_latency_ms, tts_total_ms, attempts, model_id, voice_id, voice_settings, output_format)
                  VALUES (${a2.id}, ${V2.id}, 'q2', 'f2', '가나다 2', '{}'::jsonb, ${newPath}, 5, 1.5, 1, 1, 1, 'm', 'v', '{}'::jsonb, 'mp3_44100_128')`;
        for (const f of [coachPath, newPath]) await put(f, Buffer.from("fake mp3 bytes"), { access: "private", contentType: "audio/mpeg", allowOverwrite: true });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study1-coach-"));
        const ex = run("export-coach-audio.js", ["--prefix", "test", "--batch", "TEST", "--include-test", "--out", dir], { DATABASE_URL: process.env.DATABASE_URL });
        const rows = fs.existsSync(path.join(dir, "manifest.csv")) ? fs.readFileSync(path.join(dir, "manifest.csv"), "utf8").split("\n").filter(Boolean) : [];
        check("export-coach-audio: downloads rows with the old and the new path format, with the TTS text and a manifest", ex.code === 0 && rows.length === 3
          && fs.existsSync(path.join(dir, "TSAFE-V__q2.mp3")) && fs.readFileSync(path.join(dir, "TSAFE-V2__q2.tts.txt"), "utf8") === "가나다 2"
          && !/token|vercel_blob/i.test(ex.out), ex.out.split("\n").slice(-3, -1).join(" | "));
        fs.rmSync(dir, { recursive: true, force: true });
      }
      const W = await H.issue("TSAFE-W");
      await sql`UPDATE sessions SET status = 'abandoned', destroy_pending = true WHERE id = ${W.id}`;
      const [wa] = await sql`INSERT INTO answers (session_id, question_id, attempt, transcript, status, stance) VALUES (${W.id}, 'q2', 1, 'x', 'done', 'direct') RETURNING id`;
      const recorded = `test/${W.id}/q2/${wa.id}/feedback.mp3`, stray = `test/${W.id}/q2/${wa.id + 1000}/feedback.mp3`;
      await sql`INSERT INTO feedback_audio (answer_id, session_id, question_id, text_original, text_tts, rules, pathname, chars, audio_seconds, tts_latency_ms, tts_total_ms, attempts, model_id, voice_id, voice_settings, output_format)
                VALUES (${wa.id}, ${W.id}, 'q2', 't', 't', '{}'::jsonb, ${recorded}, 1, 1, 1, 1, 1, 'm', 'v', '{}'::jsonb, 'mp3_44100_128')`;
      try {
        for (const f of [recorded, stray]) await put(f, Buffer.from("not really audio"), { access: "private", contentType: "audio/mpeg", allowOverwrite: true });
        const wp2 = await api.planWithdrawn({ only: [W.id] });
        check("withdrawn plan: lists the Blob file no row records, not the recorded one", wp2.unrecorded_checked === true && wp2.sessions.length === 1
          && wp2.sessions[0].unrecorded_files.length === 1 && wp2.sessions[0].unrecorded_files[0].pathname === stray && wp2.sessions[0].unrecorded_files[0].bytes === 16);
        check("withdrawn plan: without Blob access it says the files were not checked", await (async () => {
          const keep = [process.env.BLOB_READ_WRITE_TOKEN, process.env.BLOB_STORE_ID];
          delete process.env.BLOB_READ_WRITE_TOKEN; delete process.env.BLOB_STORE_ID;
          try { const p = await api.planWithdrawn({ only: [W.id] }); return p.unrecorded_checked === false && p.sessions[0].unrecorded_files === undefined; }
          finally { [process.env.BLOB_READ_WRITE_TOKEN, process.env.BLOB_STORE_ID] = keep; if (keep[0] === undefined) delete process.env.BLOB_READ_WRITE_TOKEN; if (keep[1] === undefined) delete process.env.BLOB_STORE_ID; }
        })());
        check("the audio plan does not look at Blob files at all (nothing about unrecorded files)", !("unrecorded_checked" in await api.planAudio({ only: [W.id] })));
      } finally { await del([stray]).catch(() => {}); }
    } else { console.log("SKIP  unrecorded Blob files in the withdrawn plan (needs the test Blob store credentials)"); skipped++; }
    const wp = await api.planWithdrawn({ only: [V.id] });
    check("a withdrawn plan lists only destroy_pending sessions (this voice session is not one)", wp.sessions.length === 0);
  } finally {
    await H.cleanup();
  }
}

console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ""}`);
process.exit(failed ? 1 : 0);
