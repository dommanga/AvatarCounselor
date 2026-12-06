// Issues participant link tokens. Shared by scripts/issue-tokens.js and /admin (one implementation).
// The token itself is returned once and never stored (only its sha256); participant ids are numbered under a
// lock, so two issuances at the same time cannot hand out the same number.

import crypto from "crypto";
import { withTransaction } from "./db.js";
import { newParticipantToken } from "./auth.js";
import { weekEndKST } from "./lifecycle.js";
import { MODALITIES, SESSION_MODES } from "./config.js";
import { getBatch, BATCH_RULES, KIND_LABEL } from "./batches.js";

const pickOf = (list) => list[crypto.randomInt(list.length)];
import { CONDITIONS } from "../src/questions.js";

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// Pilot links go through the Vercel shareable link of the coaching-agent branch, so people without a Vercel login can open
// the protected Preview. The share parameter must come after the path (/s/<token>?_vercel_share=…); the other order does not
// pass the protection. Its value is read from PILOT_SHARE_PARAM (study1/.env.local; on Vercel a Preview environment variable)
// and never stored or logged: it appears only in the returned links.
export const PILOT_SHARE_BASE = "https://study1-git-coaching-agent-leejm21-postechacks-projects.vercel.app";
// PILOT_SHARE_PARAM may hold the bare value or the whole share link Vercel shows (https://…?_vercel_share=<value>).
export function shareValue() {
  const raw = (process.env.PILOT_SHARE_PARAM || "").trim();
  if (!raw) throw bad("PILOT_SHARE_PARAM이 설정되어 있지 않습니다 (로컬: study1/.env.local, Vercel: Preview 환경 변수).");
  let v = raw;
  if (/^https?:\/\//.test(raw)) { try { v = new URL(raw).searchParams.get("_vercel_share") || ""; } catch { v = ""; } }
  if (!/^[A-Za-z0-9_-]{8,}$/.test(v)) throw bad("PILOT_SHARE_PARAM에서 공유 값을 읽지 못했습니다 (값 또는 _vercel_share가 들어 있는 공유 링크 전체).");
  return v;
}
export function shareLink(token) {
  return `${PILOT_SHARE_BASE}/s/${token}?_vercel_share=${shareValue()}`;
}

// n: how many; batch: an existing batch (lib/batches.js); expires: Date | ISO string | null (default: the batch's default expiry, else Sunday
// 23:59:59 KST of this week); actor: 'script' | 'admin' | 'api'
// test: a test session (the 테스트 box): T1- numbers, never in a slot, kept out of the study's data. A pilot batch makes every session a test session.
// stance + modality: the condition of a test session. Main batch: both or neither (neither = chosen at random here, no slot involved); pilot batch:
//   both required. A real session takes none (its slot assigns it at consent).
// mode: 'full' | 'short'. Short mode (question guide -> question -> self-rating -> feedback -> end) is for pilot batches; main batches are full only.
// share: a Vercel share link per participant: pilot batches always, main-batch test sessions when asked, real sessions never
// onlyKinds / realOnly: the caller accepts these batch kinds only / real sessions only (the external API: ['main'], real only)
// -> { rows: [{ participant_id, token }], expires_at: Date, test, mode, share, batch, kind, random_condition }
export async function issueTokens({ n, batch, expires = null, test = false, stance = null, modality = null, mode = "full", share = false, onlyKinds = null, realOnly = false, actor = "script" }) {
  const count = Number(n);
  if (!Number.isInteger(count) || count < 1 || count > 200) throw bad("개수는 1–200 사이의 정수입니다.");
  const b = await getBatch(batch);
  if (!b) throw bad(`없는 batch입니다: ${batch}. 먼저 배치를 만들어 주세요.`);
  if (onlyKinds && !onlyKinds.includes(b.kind)) throw bad(`이 경로로는 ${onlyKinds.join(" | ")} 배치에만 발급할 수 있습니다 (${batch}: ${b.kind}).`, 403);
  const rule = BATCH_RULES[b.kind], label = `${KIND_LABEL[b.kind]} 배치(${b.kind})`;
  const isTest = !!rule.alwaysTest || !!test; // a pilot session is a test session whatever was ticked
  if (realOnly && isTest) throw bad("이 경로로는 실제 세션만 발급할 수 있습니다.", 403);
  const expiresAt = expires ? new Date(expires) : b.default_expires_at ? new Date(b.default_expires_at) : weekEndKST();
  if (Number.isNaN(expiresAt.getTime())) throw bad("만료일 형식이 올바르지 않습니다.");
  if (expiresAt <= new Date()) throw bad("만료일이 이미 지났습니다.");

  let cond = { stance: null, modality: null }, randomCondition = false;
  if (!isTest) {
    if (stance || modality) throw bad(`${label}의 실제 세션에서는 stance·modality를 지정할 수 없습니다 (동의 시 슬롯으로 배정됩니다).`);
  } else if (rule.presetCondition) {
    if (!CONDITIONS.includes(stance) || !MODALITIES.includes(modality)) throw bad(`${label}는 stance(${CONDITIONS.join("|")})와 modality(${MODALITIES.join("|")})를 직접 지정해야 합니다.`);
    cond = { stance, modality };
  } else if (stance || modality) {
    if (!CONDITIONS.includes(stance) || !MODALITIES.includes(modality)) throw bad(`테스트 세션은 stance와 modality를 둘 다 지정하거나 둘 다 비워 두어야 합니다 (비우면 무작위 배정, 슬롯은 쓰지 않습니다).`);
    cond = { stance, modality };
  } else randomCondition = true; // chosen per session below: no slot is involved
  if (!SESSION_MODES.includes(mode)) throw bad(`mode는 ${SESSION_MODES.join("|")} 중 하나입니다.`);
  if (!rule.modes.includes(mode)) throw bad(`${label}에서는 ${rule.modes.join("|")} 모드만 쓸 수 있습니다 (요청: ${mode}).`);
  if (!isTest && share) throw bad("공유 링크는 테스트 세션과 파일럿 배치에서만 쓸 수 있습니다.");
  const useShare = rule.share === "always" || (isTest && !!share);
  if (useShare) shareValue(); // PILOT_SHARE_PARAM missing or unreadable: refuse before anything is issued
  const prefix = isTest ? "T1" : "S1";

  const rows = await withTransaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('study1_issue'))");
    const { rows: [{ max }] } = await c.query(
      "SELECT coalesce(max(substring(participant_id from '\\d+$')::int), 0) AS max FROM sessions WHERE participant_id LIKE $1", [`${prefix}-%`]);
    const out = [];
    for (let i = 1; i <= count; i++) {
      const pid = `${prefix}-${String(max + i).padStart(3, "0")}`;
      const id = crypto.randomUUID();
      const { token, hash } = newParticipantToken();
      const st = randomCondition ? pickOf(CONDITIONS) : cond.stance, mo = randomCondition ? pickOf(MODALITIES) : cond.modality;
      await c.query(
        `INSERT INTO sessions (id, participant_id, batch_id, is_test, token_hash, expires_at, stance, modality, mode)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, pid, batch, isTest, hash, expiresAt.toISOString(), st, mo, mode]);
      await c.query("INSERT INTO audit_log (actor, action, session_id, detail) VALUES ($1, 'issued', $2, $3)",
        [actor, id, JSON.stringify({ batch, kind: b.kind, expires_at: expiresAt.toISOString(), is_test: isTest, mode, share: useShare, ...(randomCondition && { random_condition: true }) })]);
      out.push({ participant_id: pid, token });
    }
    return out;
  });
  return { rows, expires_at: expiresAt, test: isTest, mode, share: useShare, batch, kind: b.kind, random_condition: randomCondition };
}
