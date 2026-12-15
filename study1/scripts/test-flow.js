// End-to-end participant API test: calls api/session/[action].js the way the browser does, against a
// scratch database branch. Makes several real LLM calls (Stage 1 + Stage 2 each). Deletes what it created.
//   npm run test:flow        (Neon test branch only: .env.test)
// The audio upload / purge part runs only with Blob credentials (BLOB_STORE_ID + VERCEL_OIDC_TOKEN, e.g.
// `vercel env pull .env.blob --environment=development` then add `--env-file=.env.blob`) and AUDIO_UPLOAD_ENABLED=true.

import crypto from "crypto";
import { SURVEY, orderBlock } from "../lib/survey.js";
import { sweep } from "../lib/lifecycle.js";
import { planWithdrawn, planAudio, executePlan } from "../lib/purge.js";
import { AUDIO_UPLOAD_ENABLED, TTS, THINK_TIME_MS, ANSWER_MAX_MS } from "../lib/config.js";
import { MODEL, REASONING_EFFORT } from "../lib/llm.js";
import { issueTokens } from "../lib/issue.js";
import { buildExport } from "../lib/export.js";
import { CONSENT } from "../src/consent.js";
import { configSnapshot } from "../lib/snapshot.js";
import { normalizeForTts, mp3DurationSeconds } from "../lib/tts.js";
import { QUESTIONS } from "../src/questions.js";
import { COPY } from "../src/copy.js";
import { requireTestDb } from "./cli.js";
import { sameContent } from "../lib/same.js";
import { createHarness, fill, sleep } from "./test-lib.js";

requireTestDb();

// Everything the OpenAI client sends (it is created on the first LLM call, so it picks up this wrapper), and every
// ElevenLabs request. TTS requests can be made to fail: ttsFail = how many of the next ones, ttsFailAll = all.
const sentToLLM = [], sentToTTS = [];
let ttsFail = 0, ttsFailAll = false, ttsStatus = 500, ttsRetryAfter = null; // status of the simulated failures (500 outage / 429 rate limit)
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes("api.openai.com")) sentToLLM.push(typeof init?.body === "string" ? init.body : "");
  if (u.includes("api.elevenlabs.io")) {
    sentToTTS.push(typeof init?.body === "string" ? init.body : "");
    if (ttsFailAll || ttsFail > 0) { if (ttsFail > 0) ttsFail--; return new Response("simulated outage", { status: ttsStatus, headers: ttsRetryAfter ? { "retry-after": ttsRetryAfter } : {} }); }
  }
  return realFetch(url, init);
};

// jsonb stores object keys in its own order: compare objects by content
const sameObject = sameContent;

// A poll that is in flight while the session gets locked may still read the failed row first: it then answers {state: "error"} (the page
// asks for the answer again and meets the locked screen). Both are the same outcome; the locked state itself is checked next to it.
const lockedOrRetryable = (f) => (f.code === 410 && f.screen === "locked_error") || (f.code === 200 && f.state === "error");
const H = createHarness();
const { sql, check, issue, tab, started } = H;

const GOOD_ANSWER = "작년 학과 학생회에서 신입생 멘토링 프로그램을 제가 처음 기획했습니다. 지원자가 적어서 직접 공지를 돌리고 "
  + "선배 열두 명을 모아 일정을 짰고, 한 학기 동안 운영해서 신입생 만족도 조사에서 평균 4.5점을 받았습니다.";

try {
  // ---------- unit-ish: survey order ----------
  const blk = { items: [{ id: "a" }, { id: "b" }, { id: "FIX", fixed: true }, { id: "c" }, { id: "d" }, { id: "e" }] };
  let keepsFixed = true, distinct = new Set();
  for (let i = 0; i < 200; i++) {
    const o = orderBlock(blk);
    distinct.add(o.join());
    if (o[2] !== "FIX" || new Set(o).size !== 6) keepsFixed = false;
  }
  check("fixed item keeps its position, the rest are shuffled", keepsFixed && distinct.size > 20, `${distinct.size} orders`);
  check("shuffle:false keeps config order", orderBlock({ shuffle: false, items: [{ id: "x" }, { id: "y" }] }).join() === "x,y");

  // ---------- 1. expired link ----------
  const ex = await issue("TF-EXP", { expiresInMs: -60_000 });
  check("expired link -> expired screen", (await tab(ex).claim()).screen === "expired");

  // ---------- 2. main path ----------
  const s = await issue("TF-001");
  const A = tab(s), B = tab(s);
  const c1 = await A.claim();
  check("first open -> consent screen", c1.screen === "consent" && c1.claim === "first");
  check("second window -> other_window", (await B.claim()).screen === "other_window");
  check("second window can't act", (await B.consent()).code === 409);
  check("consent without the choices refused", (await A.consent({ withdraw_data: "use" })).code === 400);
  const c2 = await A.consent({ withdraw_data: "use", notify: "yes" });
  await sql`UPDATE sessions SET modality = 'text' WHERE id = ${s.id}`; // the main flow below is the text condition (voice: section 10c)
  check("consent -> device test first", c2.screen === "active" && c2.resume_to.to === "device_test" && !("stance" in c2));
  check("payload carries timing + survey order", c2.timing?.think_ms === THINK_TIME_MS && c2.timing?.answer_max_ms === ANSWER_MAX_MS && c2.survey_order?.pre?.pre_ise?.length === 5
    && c2.timing?.loading_timeout_ms === 90000 && c2.timing?.feedback_min_wait_ms === 0 && !("text_min_dwell_ms_per_char" in c2.timing));
  const [row] = await sql`SELECT * FROM sessions WHERE id = ${s.id}`;
  check("consented with a cell + snapshot", row.status === "consented" && row.stance && row.modality && row.config?.prompts?.stage1_sha256);
  check("snapshot records the model, its reasoning effort and the prompt version", row.config.llm.model === MODEL && MODEL === "gpt-6.1-terra"
    && row.config.llm.reasoning_effort === REASONING_EFFORT && REASONING_EFFORT === "none" && row.config.prompts.version === "v3.2" && row.config.prompts.context_labels === "v3.2");
  check("snapshot records temperatures + timing", row.config.llm.stage1_temperature === 0 && row.config.llm.stage2_temperature === 0.3
    && row.config.app.think_time_ms === THINK_TIME_MS && row.config.app.answer_max_ms === ANSWER_MAX_MS);
  check("consent choices stored", row.consent_withdraw_data === "use" && row.consent_notify === "yes");
  const [aud] = await sql`SELECT detail FROM audit_log WHERE session_id = ${s.id} AND action = 'consented'`;
  check("consent record: consent version, KST time and both choices stored; no name or other identifier", row.consent_version === CONSENT.version && row.consented_at
    && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(aud.detail.consented_at_kst) && aud.detail.consent_version === CONSENT.version
    && aud.detail.withdraw_data === "use" && aud.detail.notify === "yes");
  check("payload carries the participant id (for the consent file name)", c2.participant_id === "TF-001");
  const pdfRes = await A.consentPdf();
  check("consent_pdf: a PDF with the file name from COPY, nothing cached", pdfRes.code === 200 && Buffer.from(pdfRes.binary).subarray(0, 5).toString() === "%PDF-"
    && decodeURIComponent(pdfRes.headers["content-disposition"]).includes(COPY.consentFileName("TF-001")) && pdfRes.headers["cache-control"] === "no-store");
  check("consent_pdf: another window is refused", (await B.consentPdf()).code === 409);
  const pdfBefore = await tab(await issue("TF-PDF0")); // not consented yet: no form to give
  await pdfBefore.claim();
  check("consent_pdf: refused before consent", (await pdfBefore.consentPdf()).code === 404);
  check("survey order stored; background keeps config order", row.survey_order?.pre?.pre_background?.join() === "D1,D2,D3,E1,E2,AI1,AI2");

  // refusing consent: the session ends and what was collected before is deleted
  const dc = await issue("TF-DECL");
  const D = tab(dc);
  await D.claim();
  check("decline: the session ends (screen declined)", (await D.decline()).screen === "declined");
  const [drow] = await sql`SELECT status, consented_at, stance, modality, consent_version, consent_withdraw_data, active_client_key FROM sessions WHERE id = ${dc.id}`;
  check("decline: status declined, no consent record, no condition assigned", drow.status === "declined" && !drow.consented_at && !drow.stance && !drow.modality && !drow.consent_version && !drow.consent_withdraw_data);
  check("decline: tab claims and events deleted", (await sql`SELECT count(*)::int AS n FROM session_clients WHERE session_id = ${dc.id}`)[0].n === 0
    && (await sql`SELECT count(*)::int AS n FROM events WHERE session_id = ${dc.id}`)[0].n === 0);
  check("decline: no slot used", (await sql`SELECT count(*)::int AS n FROM slot_assignments WHERE session_id = ${dc.id}`)[0].n === 0);
  check("decline: reopening the link shows the declined screen and stores nothing", (await tab(dc).claim()).screen === "declined"
    && (await sql`SELECT count(*)::int AS n FROM session_clients WHERE session_id = ${dc.id}`)[0].n === 0);
  check("decline: consenting afterwards is not possible", (await tab(dc).consent()).screen !== "active" && (await sql`SELECT status FROM sessions WHERE id = ${dc.id}`)[0].status === "declined");
  check("decline after consent is refused (that is a withdrawal)", (await A.decline()).code === 400);

  // device test
  await A.event("speaker_tone_start", null, { count: 1 }); await A.event("speaker_tone_stop", null, { count: 1, duration_ms: 2300 });
  await A.event("speaker_tone_start", null, { count: 2 }); await A.event("speaker_tone_stop", null, { count: 2, duration_ms: 1500 });
  const tone = await sql`SELECT type, data FROM events WHERE session_id = ${s.id} AND type LIKE 'speaker_tone_%' ORDER BY seq`;
  check("speaker test: starts, stops and play durations are logged", tone.length === 4
    && tone.filter((e) => e.type === "speaker_tone_start").length === 2 && tone.filter((e) => e.type === "speaker_tone_stop").map((e) => e.data.duration_ms).join() === "2300,1500");
  await A.event("mic_test_attempt", null, { attempt: 1, text: "오늘은 하늘이 맑고" });
  const [mt] = await sql`SELECT data FROM events WHERE session_id = ${s.id} AND type = 'mic_test_attempt'`;
  check("mic test attempt stores its result text", mt.data.attempt === 1 && mt.data.text === "오늘은 하늘이 맑고");
  check("tab events accepted (no question id, stage in data)", (await A.event("tab_hidden", null, { stage: "device_test" })).code === 200);
  check("question id refused on a non-question event", (await A.event("tab_visible", "q2", { stage: "x" })).code === 400);
  check("oversized event data refused", (await A.event("tab_hidden", null, { stage: "x".repeat(3000) })).code === 400);
  check("in_progress after the first activity", (await sql`SELECT status FROM sessions WHERE id = ${s.id}`)[0].status === "in_progress");
  const stageNow = async () => (await sql`SELECT current_stage FROM sessions WHERE id = ${s.id}`)[0].current_stage;
  const early = await A.event("device_test_done"); // the only attempt so far recognized 8 characters
  check("device_test_done without a passing microphone attempt (8 characters, the minimum is 10) is refused and the stage stays", early.code === 400 && (await stageNow()) === "device_test");
  await A.event("mic_test_attempt", null, { attempt: 2, text: "          \n  " });
  check("... whitespace does not count", (await A.event("device_test_done")).code === 400);
  const rejectedSurvey = await A.survey("pre", SURVEY.pre[0].block, fill(SURVEY.pre[0]));
  check("a real session cannot submit the pre-survey before the microphone test is passed", rejectedSurvey.code === 400 && /마이크/.test(rejectedSurvey.error));
  await A.event("mic_test_attempt", null, { attempt: 3, text: "오늘은 하늘이 맑고 바람이 시원하게 붑니다" });
  await A.event("device_test_done");
  check("device_test_done -> pre_survey", (await sql`SELECT current_stage FROM sessions WHERE id = ${s.id}`)[0].current_stage === "pre_survey");

  // pre survey: responses carry the position they were shown at
  for (const b of SURVEY.pre) await A.survey("pre", b.block, fill(b));
  const mh = await sql`SELECT item_id, display_order FROM responses WHERE session_id = ${s.id} AND block_id = 'pre_ise'`;
  const order = row.survey_order.pre.pre_ise;
  check("display_order matches the stored order", mh.every((r) => order.indexOf(r.item_id) + 1 === r.display_order) && mh.length === 5);
  const reloaded = await A.claim();
  check("reload keeps the same survey order", JSON.stringify(reloaded.survey_order) === JSON.stringify(row.survey_order)
    && reloaded.resume_to.to === "pre_survey" && reloaded.surveys.pre.length === SURVEY.pre.length);
  await A.event("survey_pre_submitted");
  check("survey_pre_submitted -> notice; a reload shows the notice again", (await sql`SELECT current_stage FROM sessions WHERE id = ${s.id}`)[0].current_stage === "notice"
    && (await A.claim()).resume_to.to === "notice");
  await A.event("notice_confirmed");
  const [nc] = await sql`SELECT server_ts FROM events WHERE session_id = ${s.id} AND type = 'notice_confirmed'`;
  check("notice_confirmed -> scenario, confirmation time recorded", !!nc?.server_ts
    && (await sql`SELECT current_stage FROM sessions WHERE id = ${s.id}`)[0].current_stage === "scenario" && (await A.claim()).resume_to.to === "scenario");
  await A.event("scenario_shown");
  await A.event("question_guide_shown");
  const qg = await A.claim();
  check("reload on the answer instructions -> the instructions again", qg.resume_to.to === "question_guide" && qg.resume_to.question_id === "q2"
    && (await sql`SELECT current_stage FROM sessions WHERE id = ${s.id}`)[0].current_stage === "question_guide");

  // question: empty first answer -> the one retry
  await A.event("question_shown", "q2"); await A.event("answer_start", "q2", { auto_started: true });
  await A.segment("q2", 1, 0, "음");
  await A.event("answer_end", "q2", { auto_submitted: false });
  const r1 = await A.answer({ client_transcript: "음" });
  check("empty answer -> retry granted", r1.retry === true && r1.attempt === 2);
  check("segments of a stale attempt refused", (await A.segment("q2", 1, 1, "늦은 조각")).code === 400);
  await A.event("question_shown", "q2"); await A.event("answer_start", "q2", { auto_started: false });
  const parts = GOOD_ANSWER.split(/(?<=\.) /); // final STT results arrive phrase by phrase; the server joins them with a space
  for (const [i, text] of parts.entries()) await A.segment("q2", 2, i, text);
  await A.event("answer_end", "q2", { auto_submitted: true });
  const t0 = Date.now();
  const r2 = await A.answer({ client_transcript: GOOD_ANSWER });
  const ackMs = Date.now() - t0;
  check("answer is acknowledged at once, feedback keeps generating", r2.state === "pending" && !("feedback" in r2), `${ackMs} ms`);
  const [ans] = await sql`SELECT transcript, client_transcript, answer_truncated, attempt FROM answers WHERE session_id = ${s.id} AND question_id = 'q2' AND status IN ('pending','done')`;
  check("answer confirmed from the saved segments", ans.transcript === GOOD_ANSWER && ans.client_transcript === GOOD_ANSWER && ans.attempt === 2 && ans.answer_truncated === false);
  const [{ n: nAns }] = await sql`SELECT count(*)::int AS n FROM answers WHERE session_id = ${s.id}`;
  check("second submit does not generate again", (await A.answer({ client_transcript: GOOD_ANSWER })).state !== undefined
    && (await sql`SELECT count(*)::int AS n FROM answers WHERE session_id = ${s.id}`)[0].n === nAns);

  // reload while the self-rating is due
  await A.event("self_rating_shown", "q2");
  const rs = await A.claim();
  check("reload after the answer -> self-rating", rs.claim === "reload" && rs.resume_to.to === "self_rating" && !JSON.stringify(rs).includes("transcript"));
  check("self-rating needs a value 0-10", (await A.survey("mid", "mid_sa", { SA_pre: 11 })).code === 400);
  check("self-rating saved (phase mid, one item)", (await A.survey("mid", "mid_sa", { SA_pre: 7 })).code === 200
    && (await sql`SELECT value, display_order FROM responses WHERE session_id = ${s.id} AND phase = 'mid'`)[0].display_order === 1);
  await A.event("feedback_loading_shown", "q2");
  const rl = await A.claim();
  check("reload while loading -> feedback screen, not yet seen", rl.resume_to.to === "feedback" && rl.resume_to.seen === false);
  const fb = await A.waitFeedback();
  check("feedback arrives", fb.state === "done" && typeof fb.feedback === "string" && fb.feedback.length > 20 && !("stance" in fb),
    `generation ${fb.generation_ms} ms`);
  check("feedback is stable on re-read", (await A.feedback()).feedback === fb.feedback);
  check("the feedback answer tells how long ago the answer was confirmed (server clock)", Number.isInteger(fb.since_submit_ms) && fb.since_submit_ms >= fb.generation_ms);
  await A.event("feedback_shown", "q2", { loading_ms: 1234, min_wait_ms: 0 });
  await A.event("feedback_shown", "q2", { loading_ms: 9999, min_wait_ms: 0 }); // a second reveal (a reload) does not overwrite the first
  const [ft] = await sql`SELECT * FROM feedback_timing WHERE session_id = ${s.id}`;
  const [fans] = await sql`SELECT created_at, finished_at FROM answers WHERE session_id = ${s.id} AND status = 'done'`;
  check("text: the reveal is recorded — submitted / ready / revealed times, submit-to-reveal, loading time, min wait",
    ft?.modality === "text" && ft.loading_ms === 1234 && ft.min_wait_ms === 0 && new Date(ft.submitted_at).getTime() === new Date(fans.created_at).getTime()
    && new Date(ft.ready_at).getTime() === new Date(fans.finished_at).getTime() && ft.ready_after_ms > 0 && ft.reveal_after_ms >= ft.ready_after_ms,
    `ready after ${ft?.ready_after_ms} ms, revealed after ${ft?.reveal_after_ms} ms`);
  check("... one row per question: only the first reveal counts", (await sql`SELECT count(*)::int AS n FROM feedback_timing WHERE session_id = ${s.id}`)[0].n === 1);
  check("reload on the feedback -> same feedback, seen", (await A.claim()).resume_to.seen === true);
  await A.event("tab_hidden", null, { stage: "q2_feedback" }); await A.event("tab_visible", null, { stage: "q2_feedback" });
  await A.event("next_clicked", "q2", { hidden_ms: 1234, blur_ms: 2000 });
  check("next_clicked -> post_survey", (await sql`SELECT current_stage FROM sessions WHERE id = ${s.id}`)[0].current_stage === "post_survey");

  for (const b of SURVEY.post) await A.survey("post", b.block, fill(b));
  const done = await A.event("survey_post_submitted");
  const [fin] = await sql`SELECT status, valid, current_stage FROM sessions WHERE id = ${s.id}`;
  check("completed, AT1+AT2 correct -> valid, stage debrief", done.code === 200 && fin.status === "completed" && fin.valid === true && fin.current_stage === "debrief");
  check("valid completion keeps its slot", !(await sql`SELECT returned_at FROM slot_assignments WHERE session_id = ${s.id}`)[0].returned_at);
  check("writes after completion rejected", (await A.event("next_clicked", "q2")).code === 410);

  // a completed link still opens: debriefing, then the completion screen (new tab)
  const A2 = tab(s);
  const cd = await A2.claim();
  check("completed link -> debrief, with the participant id", cd.screen === "completed" && cd.resume_to.to === "debrief" && cd.participant_id === "TF-001");
  check("debrief shown is recorded", (await A2.debrief("shown")).code === 200);
  check("debrief confirm recorded", (await A2.debrief("confirmed")).code === 200
    && (await sql`SELECT debriefed_at, current_stage FROM sessions WHERE id = ${s.id}`)[0].debriefed_at !== null);
  const [{ n: deb }] = await sql`SELECT count(*)::int AS n FROM events WHERE session_id = ${s.id} AND type IN ('debrief_shown','debrief_confirmed')`;
  check("debrief events + audit", deb === 2 && (await sql`SELECT count(*)::int AS n FROM audit_log WHERE session_id = ${s.id} AND action = 'debriefed'`)[0].n === 1);
  check("after the debrief -> completion screen", (await tab(s).claim()).resume_to.to === "done");
  check("debrief refused before completion", (await (async () => { const x = await started("TF-NC"); return x.T.debrief("confirmed"); })()).code === 400);

  // ---------- 3. thinking-time exit: question again, the chance is untouched ----------
  const th = await started("TF-002");
  await th.T.event("question_shown", "q2");
  await th.T.release();
  const th2 = await tab(th.s).claim();
  check("exit from the question screen -> the instructions again, no chance spent", th2.claim === "resume" && th2.resume_to.to === "question_guide" && !th2.resume_to.reanswer
    && th2.attempt === 1 && (await sql`SELECT retry_used FROM sessions WHERE id = ${th.s.id}`)[0].retry_used === false);

  // ---------- 4. exit while answering, almost nothing saved -> re-answer ----------
  const r = await started("TF-003");
  await r.T.event("question_shown", "q2"); await r.T.event("answer_start", "q2");
  await r.T.segment("q2", 1, 0, "음 저는");
  await r.T.release();
  const R2 = tab(r.s);
  const rc = await R2.claim();
  check("resume after short partial -> re-answer", rc.claim === "resume" && rc.resume_to.to === "question_guide" && rc.resume_to.reanswer && rc.attempt === 2);
  await R2.event("question_shown", "q2"); await R2.event("answer_start", "q2");
  await R2.segment("q2", 2, 0, "제가 주도한 일은 학과 행사였습니다");
  await R2.release();
  check("second resume -> locked", (await tab(r.s).claim()).screen === "locked");

  // ---------- 5. exit while answering with enough saved -> confirm what was saved ----------
  const t = await started("TF-004");
  await t.T.event("question_shown", "q2"); await t.T.event("answer_start", "q2");
  await t.T.segment("q2", 1, 0, "작년에 학과 행사를 제가 처음부터");
  await t.T.segment("q2", 1, 1, "기획해서 끝까지 진행했습니다");
  await t.T.release();
  const T2 = tab(t.s);
  const tc = await T2.claim();
  check("resume with enough saved -> submit_saved", tc.claim === "resume" && tc.resume_to.to === "submit_saved");
  const tr = await T2.answer({ interrupted: true });
  const [ta] = await sql`SELECT transcript, answer_truncated FROM answers WHERE session_id = ${t.s.id} AND question_id = 'q2' AND status IN ('pending','done')`;
  check("saved segments joined in order, flagged truncated", tr.state === "pending" && ta.answer_truncated === true
    && ta.transcript === "작년에 학과 행사를 제가 처음부터 기획해서 끝까지 진행했습니다");
  check("that feedback is generated too", (await T2.waitFeedback()).state === "done");

  // ---------- 6. orphaned pending row (function died) and a failed generation ----------
  const o = await started("TF-005");
  await o.T.event("question_shown", "q2");
  await o.T.segment("q2", 1, 0, GOOD_ANSWER);
  await sql`INSERT INTO answers (session_id, question_id, attempt, transcript, status, stance, created_at)
            VALUES (${o.s.id}, 'q2', 1, ${GOOD_ANSWER}, 'pending', 'direct', now() - interval '10 minutes')`;
  const fo = await o.T.feedback();
  check("orphaned pending row -> restarted", fo.state === "pending"
    && (await sql`SELECT status FROM answers WHERE session_id = ${o.s.id} ORDER BY id`).map((x) => x.status).join() === "stale,pending");
  check("restarted generation finishes", (await o.T.waitFeedback()).state === "done");
  await sql`UPDATE answers SET status = 'error', error = 'simulated' WHERE session_id = ${o.s.id} AND status = 'done'`;
  check("failed generation reported as error (no details)", JSON.stringify(await o.T.feedback()) === JSON.stringify({ code: 200, state: "error" }));
  const rg = await o.T.answer({});
  check("retry after an error regenerates from the same answer", rg.state === "pending" && (await o.T.waitFeedback()).state === "done"
    && (await sql`SELECT count(*)::int AS n FROM answers WHERE session_id = ${o.s.id} AND transcript = ${GOOD_ANSWER}`)[0].n === 3);

  // ---------- 7. attention check failed -> valid=false, slot returned (not exposed) ----------
  const w = await started("TF-006");
  for (const b of SURVEY.pre) await w.T.survey("pre", b.block, fill(b, { failChecks: b.block === "pre_smi" }));
  await w.T.survey("mid", "mid_sa", { SA_pre: 3 });
  for (const b of SURVEY.post) await w.T.survey("post", b.block, fill(b));
  await w.T.event("survey_post_submitted");
  const [wv] = await sql`SELECT s.status, s.valid, a.return_reason, a.exposed FROM sessions s JOIN slot_assignments a ON a.session_id = s.id WHERE s.id = ${w.s.id}`;
  check("AT1 wrong -> completed, valid=false, slot returned (invalid)", wv.status === "completed" && wv.valid === false && wv.return_reason === "invalid" && wv.exposed === false);
  const [audit] = await sql`SELECT detail FROM audit_log WHERE session_id = ${w.s.id} AND action = 'completed'`;
  check("audit records the failed check", JSON.stringify(audit.detail.failed) === JSON.stringify(["AT1"]));

  // ---------- 8. empty answer twice -> locked (technical failure), slot returned unexposed ----------
  const e = await started("TF-007");
  check("first empty answer -> retry", (await e.T.say(1, "")).retry === true);
  const e2 = await e.T.say(2, "");
  const [ev] = await sql`SELECT s.status, s.lock_reason, a.return_reason, a.exposed FROM sessions s JOIN slot_assignments a ON a.session_id = s.id WHERE s.id = ${e.s.id}`;
  check("second empty answer -> locked_error", e2.code === 410 && e2.screen === "locked_error" && ev.status === "locked" && ev.lock_reason === "empty_answer");
  check("slot returned, exposed=false", ev.return_reason === "locked" && ev.exposed === false);
  check("no feedback generated", (await sql`SELECT count(*)::int AS n FROM answers WHERE session_id = ${e.s.id}`)[0].n === 0);
  check("reopening shows locked_error", (await tab(e.s).claim()).screen === "locked_error");

  // ---------- 9. short (1-9 chars) after the retry -> feedback, answer_short ----------
  const sh = await started("TF-008");
  await sh.T.say(1, "음");
  const shr = await sh.T.say(2, "네 했어요");
  const shf = await sh.T.waitFeedback();
  const [sha] = await sql`SELECT answer_short, status FROM answers WHERE session_id = ${sh.s.id} AND question_id = 'q2' AND status = 'done'`;
  check("short answer after retry -> feedback, answer_short", shr.state === "pending" && shf.state === "done" && sha.answer_short === true);

  // ---------- 10. dev injection: test sessions only ----------
  const real = await started("TF-009");
  check("injection refused in a real session", (await real.T.answer({ injected: true, transcript: GOOD_ANSWER })).code === 403);
  const ts = await started("TF-TEST", { test: true });
  const inj = await ts.T.answer({ injected: true, transcript: GOOD_ANSWER });
  const injf = await ts.T.waitFeedback();
  check("test session: injected answer -> feedback with scores + stance", inj.state === "pending" && injf.state === "done" && injf.stance === "direct" && injf.scores?.situation);

  // ---------- 10b. the screen-only hint under the question never reaches the LLM ----------
  // screen-only wording: the hint under the question (if copy.js has one), the answer instructions, and the phrase they share
  const guideItems = COPY.qguideItems(THINK_TIME_MS, ANSWER_MAX_MS);
  const screenOnly = [COPY.questionHints?.q2, ...guideItems, ...guideItems.map((t) => t.replace(/\*\*/g, "")), "어떤 경험이든"].filter(Boolean);
  check("the question text itself carries none of the screen-only wording", screenOnly.every((t) => !QUESTIONS.q2.includes(t)));
  check("LLM requests were captured, and carry the question", sentToLLM.length >= 4 && sentToLLM.filter((b) => b.includes(QUESTIONS.q2)).length >= 2, `${sentToLLM.length} requests`);
  check("... none of them contains any of it", sentToLLM.every((b) => screenOnly.every((t) => !b.includes(t))));
  const ctx = await sql`SELECT context FROM answers WHERE context IS NOT NULL`;
  check("... nor does any stored Stage 2 input", ctx.length > 0 && ctx.every((r) => screenOnly.every((t) => !r.context.includes(t))), `${ctx.length} checked`);

  // ---------- 10c. voice condition (ElevenLabs): needs ELEVENLABS_API_KEY and Blob credentials ----------
  const snapV = configSnapshot("direct", "voice");
  check("snapshot of a voice session carries voice, model, its confirmed flag and every setting; text sessions none",
    snapV.tts.voice_id === TTS.voiceId && snapV.tts.model_id === TTS.modelId && snapV.tts.model_confirmed === TTS.modelConfirmed
    && sameContent(snapV.tts.voice_settings, TTS.voiceSettings) && snapV.tts.provider === "elevenlabs" && configSnapshot("direct", "text").tts === null);
  if (!process.env.ELEVENLABS_API_KEY || !(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN)) {
    console.log("SKIP  voice flow (needs ELEVENLABS_API_KEY and Blob credentials)");
  } else {
    // V1: a real session, the whole voice flow
    const v = await started("TF-V1", { modality: "voice" });
    const V = v.T;
    await V.event("question_shown", "q2"); await V.event("answer_start", "q2");
    check("voice: the answer is acknowledged at once", (await V.say(1, GOOD_ANSWER)).state === "pending");
    await V.survey("mid", "mid_sa", { SA_pre: 6 });
    await V.event("feedback_loading_shown", "q2");
    const vf = await V.waitFeedback();
    const [vans] = await sql`SELECT feedback FROM answers WHERE session_id = ${v.s.id} AND status = 'done'`;
    check("voice: ready only once the audio exists; the participant's payload has no text",
      vf.state === "done" && vf.modality === "voice" && !("feedback" in vf) && !("dev_text" in vf) && vf.audio_seconds > 3 && !JSON.stringify(vf).includes(vans.feedback.slice(0, 12)), `${vf.audio_seconds} s, generation ${vf.generation_ms} ms`);
    const [fa] = await sql`SELECT * FROM feedback_audio WHERE session_id = ${v.s.id}`;
    check("voice: the text before and after normalization is stored, with the rules and their version",
      fa.text_original === vans.feedback && fa.text_tts === normalizeForTts(vans.feedback).text && fa.rules.version === TTS.textRulesVersion
      && Array.isArray(fa.rules.applied) && fa.chars === [...fa.text_tts].length);
    check("voice: model, voice, settings, attempts and latencies are recorded",
      fa.model_id === TTS.modelId && fa.voice_id === TTS.voiceId && sameObject(fa.voice_settings, TTS.voiceSettings)
      && fa.output_format === TTS.outputFormat && fa.attempts === 1 && fa.tts_latency_ms > 0 && fa.tts_total_ms >= fa.tts_latency_ms,
      `${fa.chars} chars, ${fa.audio_seconds} s, TTS ${fa.tts_latency_ms} ms, with storing ${fa.tts_total_ms} ms`);
    check("voice: stored at {env}/{session}/q2/{answer_id}/feedback.mp3 in the private Blob store",
      fa.pathname.endsWith(`/${v.s.id}/q2/${fa.answer_id}/feedback.mp3`) && fa.pathname.split("/").length === 5
      && (await (await import("@vercel/blob")).get(fa.pathname, { access: "private", useCache: false }))?.statusCode === 200);
    const served = await V.feedbackAudio();
    const head = served.binary?.subarray(0, 3);
    check("voice: handed out by the function as audio/mpeg, not cacheable",
      served.code === 200 && served.headers["content-type"] === "audio/mpeg" && served.headers["cache-control"].includes("no-store")
      && (head.toString("latin1") === "ID3" || head[0] === 0xff) && served.binary.length > 5000);
    check("voice: the served mp3 is as long as the recorded audio_seconds", Math.abs(mp3DurationSeconds(served.binary) - Number(fa.audio_seconds)) < 0.01);
    {
      // a row made before the answer_id was in the path (…/q2/feedback.mp3) is played the same way: every reader takes the pathname from the row
      const { put, del } = await import("@vercel/blob");
      const legacy = fa.pathname.replace(/\/q2\/\d+\/feedback\.mp3$/, "/q2/feedback.mp3");
      await put(legacy, served.binary, { access: "private", contentType: "audio/mpeg", allowOverwrite: true });
      await sql`UPDATE feedback_audio SET pathname = ${legacy} WHERE answer_id = ${fa.answer_id}`;
      try {
        const old = await V.feedbackAudio();
        check("voice: a row with the old path (without answer_id) is played the same way", legacy !== fa.pathname && old.code === 200 && Buffer.compare(old.binary, served.binary) === 0);
      } finally {
        await sql`UPDATE feedback_audio SET pathname = ${fa.pathname} WHERE answer_id = ${fa.answer_id}`;
        await del([legacy]).catch(() => {});
      }
    }
    check("voice: another window of the session gets nothing (409), neither does a wrong token (401), nor a text session (404)",
      (await tab(v.s).feedbackAudio()).code === 409 && (await tab({ token: "x".repeat(43) }).feedbackAudio()).code === 401 && (await ts.T.feedbackAudio()).code === 404);

    await V.event("audio_started", "q2", { duration_s: Number(fa.audio_seconds), loading_ms: 800, min_wait_ms: 0 });
    const [vt] = await sql`SELECT * FROM feedback_timing WHERE session_id = ${v.s.id}`;
    check("voice: the reveal (audio_started) is recorded the same way, ready = audio stored", vt?.modality === "voice" && vt.loading_ms === 800
      && new Date(vt.ready_at).getTime() === new Date((await sql`SELECT finished_at FROM answers WHERE session_id = ${v.s.id} AND status = 'done'`)[0].finished_at).getTime() && vt.reveal_after_ms >= vt.ready_after_ms);
    check("voice: audio_started is the feedback stage", (await sql`SELECT current_stage FROM sessions WHERE id = ${v.s.id}`)[0].current_stage === "q2_feedback");
    await V.event("audio_progress", "q2", { position_s: 4.1, duration_s: Number(fa.audio_seconds), play: 0 });
    const ttsN = sentToTTS.length, llmN = sentToLLM.length;
    const nRows = async () => (await sql`SELECT count(*)::int AS n FROM answers WHERE session_id = ${v.s.id}`)[0].n + (await sql`SELECT count(*)::int AS n FROM feedback_audio WHERE session_id = ${v.s.id}`)[0].n;
    const rowsBefore = await nRows();
    const back = await V.claim();
    check("voice: left during the playback -> the stored audio from the start; nothing is generated again",
      back.resume_to.to === "feedback" && back.resume_to.replay_audio === true && sentToTTS.length === ttsN && sentToLLM.length === llmN
      && (await nRows()) === rowsBefore && (await V.feedbackAudio()).code === 200);
    await V.event("audio_ended", "q2", { duration_s: Number(fa.audio_seconds), position_s: Number(fa.audio_seconds), hidden_ms: 0, blur_ms: 0 });
    await V.event("audio_replay", "q2", { count: 1 });
    check("voice: after audio_ended a reload goes on to the post-survey", (await V.claim()).resume_to.to === "post_survey");
    await sql`UPDATE sessions SET last_activity_at = now() - interval '3 hours' WHERE id = ${v.s.id}`;
    await sweep(v.s.id);
    const [vsl] = await sql`SELECT return_reason, exposed FROM slot_assignments WHERE session_id = ${v.s.id}`;
    check("voice: exposure is judged by audio_started", vsl.return_reason === "abandoned" && vsl.exposed === true);

    // V2: a test session; TTS requests fail twice, the third works
    const v2 = await started("TF-V2", { test: true, modality: "voice" });
    const cfg = (await sql`SELECT config FROM sessions WHERE id = ${v2.s.id}`)[0].config;
    check("voice session: the TTS settings are in the config snapshot taken at consent", cfg.tts?.model_id === TTS.modelId && cfg.tts.voice_id === TTS.voiceId && cfg.tts.model_confirmed === TTS.modelConfirmed
      && sameContent(cfg.tts.voice_settings, TTS.voiceSettings) && sameContent(cfg.tts, configSnapshot("direct", "voice").tts));
    ttsFail = 2;
    const t2 = sentToTTS.length;
    await v2.T.answer({ injected: true, transcript: GOOD_ANSWER });
    const f2 = await v2.T.waitFeedback();
    const [fa2] = await sql`SELECT attempts FROM feedback_audio WHERE session_id = ${v2.s.id}`;
    check("voice: two failed TTS requests are retried, then it works (3 attempts)", f2.state === "done" && fa2?.attempts === 3 && sentToTTS.length - t2 === 3);
    check("voice: a test session gets the text only as dev_text", f2.dev_text?.length > 20 && !("feedback" in f2));

    // V3: TTS keeps failing: no text instead, the session is locked and the slot goes back unexposed
    const v3 = await started("TF-V3", { modality: "voice" });
    ttsFailAll = true;
    const t3 = sentToTTS.length;
    await v3.T.say(1, GOOD_ANSWER);
    const f3 = await v3.T.waitFeedback();
    ttsFailAll = false;
    const [s3] = await sql`SELECT s.status, s.lock_reason, a.return_reason, a.exposed FROM sessions s JOIN slot_assignments a ON a.session_id = s.id WHERE s.id = ${v3.s.id}`;
    const [a3] = await sql`SELECT status, error FROM answers WHERE session_id = ${v3.s.id}`;
    check("voice: TTS failing after the retries -> locked (tts_error), the text is not offered instead",
      lockedOrRetryable(f3) && !("feedback" in f3) && s3.status === "locked" && s3.lock_reason === "tts_error");
    check("... slot returned unexposed; 3 attempts; the failure is recorded; no audio row",
      s3.return_reason === "locked" && s3.exposed === false && sentToTTS.length - t3 === 3 && a3.status === "error" && a3.error.startsWith("tts:")
      && (await sql`SELECT count(*)::int AS n FROM feedback_audio WHERE session_id = ${v3.s.id}`)[0].n === 0);
    check("... and reopening the link shows the error screen", (await tab(v3.s).claim()).screen === "locked_error");

    // V3b: rate limit (429, with Retry-After) twice: waited for and retried; then 429 every time: the same tts_error rule
    ttsStatus = 429; ttsRetryAfter = "1";
    const v3b = await started("TF-V3B", { modality: "voice" });
    ttsFail = 2;
    const t3b = sentToTTS.length, w3b = Date.now();
    await v3b.T.say(1, GOOD_ANSWER);
    const f3b = await v3b.T.waitFeedback();
    const [fa3b] = await sql`SELECT attempts FROM feedback_audio WHERE session_id = ${v3b.s.id}`;
    check("voice: 429 twice (Retry-After 1 s) is waited for and retried, then it works",
      f3b.state === "done" && fa3b?.attempts === 3 && sentToTTS.length - t3b === 3 && Date.now() - w3b > 2000, `${Date.now() - w3b} ms`);
    const v3c = await started("TF-V3C", { modality: "voice" });
    ttsFailAll = true;
    const t3c = sentToTTS.length;
    await v3c.T.say(1, GOOD_ANSWER);
    const f3c = await v3c.T.waitFeedback();
    ttsFailAll = false; ttsStatus = 500; ttsRetryAfter = null;
    const [s3c] = await sql`SELECT status, lock_reason FROM sessions WHERE id = ${v3c.s.id}`;
    const [a3c] = await sql`SELECT status, error FROM answers WHERE session_id = ${v3c.s.id}`;
    check("voice: 429 on every attempt -> 3 attempts, then the usual rule: locked (tts_error), failure recorded",
      lockedOrRetryable(f3c) && !("feedback" in f3c) && s3c.status === "locked" && s3c.lock_reason === "tts_error" && sentToTTS.length - t3c === 3 && a3c.status === "error" && /429/.test(a3c.error),
      JSON.stringify({ code: f3c.code, screen: f3c.screen, status: s3c.status, lock: s3c.lock_reason, tts: sentToTTS.length - t3c, ans: a3c.status, err: String(a3c.error).slice(0, 80) }));

    // V4: the function died during the TTS: the text exists, only the audio is made again
    const v4 = await started("TF-V4", { modality: "voice" });
    await v4.T.segment("q2", 1, 0, GOOD_ANSWER);
    const text4 = "참가자 답변을 바탕으로 만든 테스트 피드백입니다. 주도적으로 이끈 점이 좋았어요.";
    await sql`INSERT INTO answers (session_id, question_id, attempt, transcript, status, stance, model, feedback, stage2_raw, created_at)
              VALUES (${v4.s.id}, 'q2', 1, ${GOOD_ANSWER}, 'pending', 'direct', 'gpt-4o', ${text4}, ${"FEEDBACK: " + text4}, now() - interval '10 minutes')`;
    const llm4 = sentToLLM.length, tts4 = sentToTTS.length;
    check("voice: a row orphaned during the TTS is restarted", (await v4.T.feedback()).state === "pending");
    const f4 = await v4.T.waitFeedback();
    const [fa4] = await sql`SELECT text_original FROM feedback_audio WHERE session_id = ${v4.s.id}`;
    check("... the finished text is reused (no new LLM call), only the audio is made again", f4.state === "done" && fa4?.text_original === text4 && sentToLLM.length === llm4 && sentToTTS.length - tts4 === 1);
  }

  // ---------- 11. withdrawal with 'destroy' -> destroy_pending on abandonment -> purge keeps the bookkeeping ----------
  const d = await started("TF-010", {});
  await tab(d.s).claim();
  await sql`UPDATE sessions SET consent_withdraw_data = 'destroy' WHERE id = ${d.s.id}`;
  for (const b of SURVEY.pre) await d.T.survey("pre", b.block, fill(b));
  await d.T.event("survey_pre_submitted");
  await d.T.segment("q2", 1, 0, "중간에 그만둔 답변");
  await sql`UPDATE sessions SET last_activity_at = now() - interval '3 hours' WHERE id = ${d.s.id}`;
  await sweep(d.s.id);
  const [dp] = await sql`SELECT status, destroy_pending FROM sessions WHERE id = ${d.s.id}`;
  check("destroy + abandoned -> destroy_pending", dp.status === "abandoned" && dp.destroy_pending === true);
  // a second abandoned session that chose 'use': it must stay. The purge is limited to the sessions this test created —
  // the plan is built only from them and execute handles nothing else.
  const u = await started("TF-010b", {});
  for (const b of SURVEY.pre) await u.T.survey("pre", b.block, fill(b));
  await sql`UPDATE sessions SET last_activity_at = now() - interval '3 hours' WHERE id = ${u.s.id}`;
  await sweep(u.s.id);
  check("an empty scope plans nothing", (await planWithdrawn({ only: [] })).sessions.length === 0);
  const plan = await planWithdrawn({ only: [d.s.id, u.s.id] });
  const purged = (await executePlan(plan)).done;
  const mine = purged.find((p) => p.participant_id === "TF-010");
  check("purge-withdrawn found it", !!mine && mine.deleted.responses > 0 && mine.deleted.events > 0);
  const left = {};
  for (const tb of ["responses", "answers", "answer_segments", "events", "session_clients", "audio_chunks"]) {
    left[tb] = (await sql.query(`SELECT count(*)::int AS n FROM ${tb} WHERE session_id = $1`, [d.s.id]))[0].n;
  }
  const [kept] = await sql`SELECT s.status, s.stance, s.modality, s.data_purged_at, a.slot_seq FROM sessions s JOIN slot_assignments a ON a.session_id = s.id WHERE s.id = ${d.s.id}`;
  check("participant data deleted", Object.values(left).every((n) => n === 0), JSON.stringify(left));
  check("status, condition, slot assignment kept", kept.status === "abandoned" && kept.stance && kept.modality && kept.slot_seq && kept.data_purged_at);
  const [ukept] = await sql`SELECT s.destroy_pending, s.data_purged_at, (SELECT count(*)::int FROM responses r WHERE r.session_id = s.id) AS responses FROM sessions s WHERE s.id = ${u.s.id}`;
  check("a session that chose 'use' is not purged, nor flagged", purged.map((p) => p.participant_id).join() === "TF-010" && ukept.destroy_pending === false && ukept.data_purged_at === null && ukept.responses > 0);

  // ---------- 11b. short mode (pilot): answering instructions -> question -> self-rating -> feedback -> end ----------
  { // own scope: the names below are used by earlier sections
    const sh = await issue("TF-SH1", { test: true, mode: "short", stance: "direct", modality: "text" });
    const SH = tab(sh);
    const sc = await SH.claim();
    check("short: first open says mode short (the page skips the consent screen)", sc.screen === "consent" && sc.mode === "short");
    check("short: the consent route is refused", (await SH.consent()).code === 400);
    const ss = await SH.start();
    check("short: start -> answering instructions first", ss.screen === "active" && ss.resume_to?.to === "question_guide" && ss.mode === "short");
    const [shRow] = await sql`SELECT * FROM sessions WHERE id = ${sh.id}`;
    check("short: started without a consent record, snapshot taken", shRow.status === "consented" && shRow.consent_version === null && shRow.consent_withdraw_data === null
      && shRow.consent_notify === null && shRow.config?.llm?.model === MODEL && shRow.config?.prompts?.version === "v3.2");
    check("short: audit says short_started, not consented", (await sql`SELECT action FROM audit_log WHERE session_id = ${sh.id} AND action IN ('short_started', 'consented')`).map((a) => a.action).join() === "short_started");
    check("short: no consent form", (await SH.consentPdf()).code === 404);
    check("short: starting again changes nothing", (await SH.start()).resume_to?.to === "question_guide"
      && (await sql`SELECT count(*)::int AS n FROM audit_log WHERE session_id = ${sh.id} AND action = 'short_started'`)[0].n === 1);
    check("short: pre-survey refused", (await SH.survey("pre", SURVEY.pre[0].block, fill(SURVEY.pre[0]))).code === 400);
    await SH.event("question_guide_shown"); await SH.event("question_shown", "q2"); await SH.event("answer_start", "q2");
    check("short: answer accepted", (await SH.say(1, GOOD_ANSWER)).state === "pending");
    check("short: self-rating accepted", (await SH.survey("mid", SURVEY.mid[0].block, fill(SURVEY.mid[0]))).code === 200);
    check("short: next before the feedback was shown is refused", (await SH.event("next_clicked", "q2")).code === 400);
    const shf = await SH.waitFeedback();
    check("short: feedback generated", shf.state === "done" && shf.feedback?.length > 0, shf.error);
    await SH.event("feedback_shown", "q2", { loading_ms: 1000, min_wait_ms: 0 });
    check("short: post-survey completion refused", (await SH.event("survey_post_submitted")).code === 400);
    const shDone = await SH.event("next_clicked", "q2", { hidden_ms: 0, blur_ms: 0 });
    const [shEnd] = await sql`SELECT status, valid, current_stage, completed_at FROM sessions WHERE id = ${sh.id}`;
    check("short: leaving the feedback completes the session (no attention checks, no debriefing)", shDone.code === 200 && shDone.stage === "done"
      && shEnd.status === "completed" && shEnd.valid === null && shEnd.current_stage === "done" && shEnd.completed_at);
    const shAgain = await tab(sh).claim();
    check("short: reopening shows the end screen, not the debriefing", shAgain.screen === "completed" && shAgain.resume_to?.to === "done");
    check("short: no debriefing route", (await tab(sh).debrief("shown")).code !== 200);
    // never on a real session
    const rs = await issue("TF-SH2");
    const RS = tab(rs); await RS.claim();
    check("short: a real session cannot start without consent", (await RS.start()).code === 403 && (await sql`SELECT status FROM sessions WHERE id = ${rs.id}`)[0].status === "opened");
    const ts = await issue("TF-SH3", { test: true });
    const TS = tab(ts); await TS.claim();
    check("short: a full-mode test session cannot either", (await TS.start()).code === 403);
    let issueErr = null;
    await H.batch("TFXM", "main");
    try { await issueTokens({ n: 1, batch: "TFXM", mode: "short" }); } catch (e) { issueErr = e; }
    check("short: issuing a short-mode link into a main batch is refused", issueErr?.status === 400 && (await sql`SELECT count(*)::int AS n FROM sessions WHERE batch_id = 'TFXM'`)[0].n === 0);
    let dbErr = null;
    try { await sql`UPDATE sessions SET mode = 'short' WHERE id = ${rs.id}`; } catch (e) { dbErr = e; }
    check("short: the database refuses short mode on a real session", dbErr !== null && (await sql`SELECT mode FROM sessions WHERE id = ${rs.id}`)[0].mode === "full");
    dbErr = null;
    try { await sql`UPDATE sessions SET is_test = false WHERE id = ${sh.id}`; } catch (e) { dbErr = e; }
    check("short: a short-mode session cannot be turned into a real one", dbErr !== null);
    // export: the chosen batch brings every session of it; `only` narrows it to the listed participants
    const pidsOf = (x) => x.files["sessions.csv"];
    const exAll = await buildExport({ batches: ["TEST"], includeTest: true });
    const exOnly = await buildExport({ batches: ["TEST"], includeTest: true, only: ["TF-SH1"] });
    const exReal = await buildExport({ batches: ["TEST"] });
    check("export: test sessions (every short-mode session is one) are left out unless includeTest is on", !exReal.files["sessions.csv"].includes("TF-SH1") && !exReal.files["sessions.csv"].includes("TF-SH3") && exReal.files["sessions.csv"].includes("TF-001"));
    check("short: the export of a batch holds its short-mode sessions (marked mode short, with their answer) next to the others", pidsOf(exAll).includes("TF-SH1,TEST,true,short,") && exAll.files["answers.csv"].includes("TF-SH1,q2,") && pidsOf(exAll).includes("TF-SH3"));
    check("export: `only` keeps the listed sessions; the manifest names the batches and the exported participant ids, nothing else",
      pidsOf(exOnly).includes("TF-SH1") && !pidsOf(exOnly).includes("TF-SH3") && exOnly.manifest.participant_ids.join() === "TF-SH1" && exOnly.manifest.batches.join() === "TEST" && !("filter" in exOnly.manifest));
  }

  // ---------- 11c. test sessions in a main batch never touch the study's slots or the refill queue ----------
  {
    await H.batch("TFXM", "main");
    const slotState = async () => JSON.stringify((await sql`SELECT (SELECT count(*)::int FROM slot_assignments) AS assignments, (SELECT coalesce(max(id), 0)::int FROM slot_assignments) AS max_id,
      (SELECT count(*)::int FROM slot_assignments WHERE returned_at IS NOT NULL AND dismissed_at IS NULL) AS queue, (SELECT count(*)::int FROM slots) AS slots,
      (SELECT count(*)::int FROM slots s WHERE NOT EXISTS (SELECT 1 FROM slot_assignments a WHERE a.slot_seq = s.seq)) AS free`)[0]);
    const before = await slotState();
    const iss = await issueTokens({ n: 3, batch: "TFXM", test: true }); // no stance / modality: random, chosen at issue
    const iss2 = await issueTokens({ n: 1, batch: "TFXM", test: true, stance: "direct", modality: "text" });
    const rows = await sql`SELECT id, participant_id, is_test, stance, modality FROM sessions WHERE participant_id = ANY(${[...iss.rows, ...iss2.rows].map((r) => r.participant_id)})`;
    for (const r of rows) H.created.push(r.id);
    check("main batch, test sessions: issued as tests with a condition each (random ones too), before any slot is touched", rows.length === 4 && rows.every((r) => r.is_test && r.stance && r.modality) && (await slotState()) === before);
    const tokenOf = new Map([...iss.rows, ...iss2.rows].map((r) => [r.participant_id, r.token]));
    const ids = rows.map((r) => r.id);
    // consent (it assigns a slot to a real session), progress, a lock and an expiry
    const tabs = rows.map((r) => ({ r, T: tab({ token: tokenOf.get(r.participant_id) }) }));
    for (const { T } of tabs) { await T.claim(); await T.consent(); await T.passMic(); await T.event("device_test_done"); }
    check("consent of main-batch test sessions: no slot assignment, the condition stays the one issued", (await slotState()) === before
      && (await sql`SELECT count(*)::int AS n FROM slot_assignments WHERE session_id = ANY(${ids}::uuid[])`)[0].n === 0
      && (await sql`SELECT id, stance, modality FROM sessions WHERE id = ANY(${ids}::uuid[])`).every((x) => { const r = rows.find((y) => y.id === x.id); return x.stance === r.stance && x.modality === r.modality; }));
    const { lockSession } = await import("../lib/lifecycle.js");
    await lockSession(rows[0].id, "admin");
    await sql`UPDATE sessions SET last_activity_at = now() - interval '5 hours' WHERE id = ${rows[1].id}`;
    await sweep(rows[1].id); // abandoned: a real session would hand its slot back to the refill queue
    const st = await sql`SELECT id, status FROM sessions WHERE id = ANY(${ids}::uuid[])`;
    check("a locked and an abandoned test session of a main batch: no slot to hand back, the refill queue and the free slots are as before",
      st.find((x) => x.id === rows[0].id).status === "locked" && st.find((x) => x.id === rows[1].id).status === "abandoned" && (await slotState()) === before);
    const cells = JSON.stringify((await sql`SELECT stance, modality, count(*)::int AS n FROM sessions WHERE NOT is_test AND stance IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2`));
    check("the study's cell counts only know real sessions (test sessions of a main batch are not in them)", !cells.includes(rows[2].id) && (await sql`SELECT count(*)::int AS n FROM sessions WHERE id = ANY(${ids}::uuid[]) AND NOT is_test`)[0].n === 0);
  }

  // ---------- 12. audio upload -> verified -> purge (needs Blob credentials) ----------
  if (!AUDIO_UPLOAD_ENABLED || !(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN)) {
    console.log("SKIP  audio upload / purge (no Blob credentials or AUDIO_UPLOAD_ENABLED is off)");
  } else {
    const v = await started("TF-011");
    const bytes = crypto.randomBytes(2048);
    const up = await v.T.audio("q2", 1, 0, bytes);
    const [chunk] = await sql`SELECT pathname, bytes FROM audio_chunks WHERE session_id = ${v.s.id}`;
    check("audio chunk uploaded (OIDC / token auth)", up.code === 200 && chunk?.bytes === 2048,
      chunk ? chunk.pathname.replace(v.s.id, "<session>") : up.error);
    if (chunk) {
      const { get } = await import("@vercel/blob");
      const before = await get(chunk.pathname, { access: "private", useCache: false });
      check("blob is private and readable server-side", before?.statusCode === 200);
      const pa = (await executePlan(await planAudio({ only: [v.s.id] }))).done;
      const after = await get(chunk.pathname, { access: "private", useCache: false });
      const [vs] = await sql`SELECT s.audio_purged_at, c.purged_at FROM sessions s JOIN audio_chunks c ON c.session_id = s.id WHERE s.id = ${v.s.id}`;
      check("purge-audio deletes the blob, keeps the metadata", pa.some((p) => p.participant_id === "TF-011") && after === null && vs.audio_purged_at && vs.purged_at);
    }
  }
} finally {
  await sleep(1500); // let background generations settle before their rows disappear
  await H.cleanup();
}
H.finish();
