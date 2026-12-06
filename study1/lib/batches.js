// Batches: the unit of issuing and exporting. The kind of a batch decides what can be issued into it; the server
// enforces it (issueTokens), so /admin, the CLI and the external API all follow the same rules.
//   main  : real participants. is_test = false, slots assign the condition, full mode only, no share link
//   pilot : outside testers. is_test = true, stance + modality chosen at issue, mode (full | short) chosen at issue, share link always
//   test  : the researcher's tests. is_test = true, stance + modality chosen at issue, mode chosen at issue, share link optional

import { db } from "./db.js";

export const BATCH_KINDS = ["main", "pilot", "test"];
export const KIND_LABEL = { main: "본 실험", pilot: "파일럿", test: "테스트" };
export const BATCH_RULES = {
  main: { isTest: false, presetCondition: false, modes: ["full"], share: "never" },
  pilot: { isTest: true, presetCondition: true, modes: ["full", "short"], share: "always" },
  test: { isTest: true, presetCondition: true, modes: ["full", "short"], share: "optional" },
};
export const BATCH_ID_RE = /^[A-Za-z0-9_-]{1,16}$/;

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
// a database that has not been through `npm run db:init` since Phase 9 has no batches table: say so instead of a bare SQL error
const needsInit = async (fn) => {
  try { return await fn(); } catch (e) {
    if (e?.code === "42P01" && /batches/.test(e.message)) throw bad("batches 테이블이 없습니다. 이 데이터베이스에서 npm run db:init을 먼저 실행해 주세요.", 503);
    throw e;
  }
};

// The rule schema.sql uses to create batches from existing sessions (also used to plan moving misplaced test sessions).
export function inferKind({ batchId, hasReal, hasShort }) {
  if (batchId === "TEST") return "test";
  if (hasReal || /^W[0-9]+$/.test(batchId)) return "main";
  if (hasShort || /^P/i.test(batchId)) return "pilot";
  return "test";
}

export async function getBatch(batchId) {
  const [b] = await needsInit(() => db()`SELECT batch_id, kind, default_expires_at, memo, created_at FROM batches WHERE batch_id = ${batchId}`);
  return b ?? null;
}

// -> [{ batch_id, kind, default_expires_at, memo, created_at, sessions, completed }]
export async function listBatches() {
  return needsInit(() => db()`
    SELECT b.batch_id, b.kind, b.default_expires_at, b.memo, b.created_at,
           count(s.id)::int AS sessions, count(s.id) FILTER (WHERE s.status = 'completed')::int AS completed
    FROM batches b LEFT JOIN sessions s ON s.batch_id = b.batch_id
    GROUP BY b.batch_id ORDER BY b.created_at DESC, b.batch_id`);
}

export async function createBatch({ batch_id, kind, default_expires_at = null, memo = null, actor = "admin" }) {
  if (!BATCH_ID_RE.test(batch_id || "")) throw bad("batch id는 영문·숫자·-·_ 1–16자입니다 (예: W1, PILOT, TEST).");
  if (!BATCH_KINDS.includes(kind)) throw bad(`종류는 ${BATCH_KINDS.join(" | ")} 중 하나입니다.`);
  let exp = null;
  if (default_expires_at) {
    exp = new Date(default_expires_at);
    if (Number.isNaN(exp.getTime())) throw bad("기본 만료일 형식이 올바르지 않습니다.");
    if (exp <= new Date()) throw bad("기본 만료일이 이미 지났습니다.");
  }
  const note = memo == null || String(memo).trim() === "" ? null : String(memo).trim();
  if (note && note.length > 200) throw bad("메모는 200자까지입니다.");
  const sql = db();
  const rows = await needsInit(() => sql`
    INSERT INTO batches (batch_id, kind, default_expires_at, memo) VALUES (${batch_id}, ${kind}, ${exp ? exp.toISOString() : null}, ${note})
    ON CONFLICT (batch_id) DO NOTHING RETURNING batch_id, kind, default_expires_at, memo, created_at`);
  if (!rows.length) throw bad(`이미 있는 batch입니다: ${batch_id}`, 409);
  await sql`INSERT INTO audit_log (actor, action, detail) VALUES (${actor}, 'batch_created', ${JSON.stringify({ batch_id, kind, default_expires_at: exp ? exp.toISOString() : null })}::jsonb)`;
  return rows[0];
}

// An existing batch of exactly this kind, or a created one when `create` says so (CLI: --kind). -> the batch row
export async function ensureBatch(batch_id, kind, opts = {}) {
  const b = await getBatch(batch_id);
  if (b) {
    if (kind && b.kind !== kind) throw bad(`batch ${batch_id}는 ${KIND_LABEL[b.kind]}(${b.kind}) 배치입니다 (요청: ${kind}).`);
    return b;
  }
  if (!kind) throw bad(`없는 batch입니다: ${batch_id}. 새 배치는 종류와 함께 만들어 주세요.`);
  return createBatch({ batch_id, kind, ...opts });
}
