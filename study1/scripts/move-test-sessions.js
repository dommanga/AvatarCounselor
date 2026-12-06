// Phase 9 migration: test sessions (is_test = true) that sit in a main batch (e.g. W1) move to the TEST batch, so that a main batch
// holds real sessions only. The sessions are moved, never deleted. Run `npm run db:init` first (it creates the batches table).
//   npm run move-test-sessions                    # = --plan: lists what would move (read-only)
//   npm run move-test-sessions -- --dry-run       # same, explicitly
//   npm run move-test-sessions -- --execute --host <endpoint of the branch>      (run by the researcher)
// A main batch is one with a real session, or an id like W1 (lib/batches.js inferKind; the batches table decides once it exists).
// Each moved session gets an audit_log entry ('batch_moved': from, to). The reverse case (a real session in a pilot/test batch) is only reported.

import { parseArgs } from "node:util";
import { db } from "../lib/db.js";
import { inferKind, createBatch, getBatch } from "../lib/batches.js";
import { dbEndpoint, dbRole, fail, guardDestructive } from "./cli.js";

const { values: v } = parseArgs({ options: { plan: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, execute: { type: "boolean", default: false }, host: { type: "string" }, prod: { type: "boolean", default: false } } });
if ([v.plan, v["dry-run"], v.execute].filter(Boolean).length > 1) fail("choose one of --plan, --dry-run, --execute");
const TARGET = "TEST";

const sql = db();
const [{ has }] = await sql`SELECT to_regclass('public.batches') IS NOT NULL AS has`;
const sessions = await sql`SELECT id, participant_id, batch_id, is_test, status, mode, stance, modality, issued_at FROM sessions ORDER BY batch_id, participant_id`;
const kindsInTable = has ? new Map((await sql`SELECT batch_id, kind FROM batches`).map((b) => [b.batch_id, b.kind])) : new Map();

const byBatch = new Map();
for (const s of sessions) (byBatch.get(s.batch_id) ?? byBatch.set(s.batch_id, []).get(s.batch_id)).push(s);
const kindOf = (batchId) => kindsInTable.get(batchId) ?? inferKind({ batchId, hasReal: byBatch.get(batchId).some((s) => !s.is_test), hasShort: byBatch.get(batchId).some((s) => s.mode === "short") });

const move = [], realInTestLike = [];
for (const [batchId, list] of byBatch) {
  const kind = kindOf(batchId);
  if (kind === "main") move.push(...list.filter((s) => s.is_test));
  else realInTestLike.push(...list.filter((s) => !s.is_test));
}

console.log(`db: ${dbEndpoint()} (${dbRole()})  batches table: ${has ? "yes" : "no (run npm run db:init first; kinds below are inferred)"}`);
console.log("batches (kind: sessions):", [...byBatch].map(([b, l]) => `${b} ${kindOf(b)}: ${l.length}${l.some((s) => s.is_test) && kindOf(b) === "main" ? ` (${l.filter((s) => s.is_test).length} test)` : ""}`).join(" | ") || "none");
if (!move.length) console.log("nothing to move: no test session sits in a main batch");
for (const s of move) console.log(`  ${s.participant_id}  ${s.batch_id} -> ${TARGET}  ${s.status}${s.mode === "short" ? " short" : ""}  ${s.stance ?? "-"}/${s.modality ?? "-"}`);
for (const s of realInTestLike) console.log(`  WARNING ${s.participant_id} is a real session in ${s.batch_id}, a ${kindOf(s.batch_id)} batch: not moved`);

if (!v.execute) {
  console.log(`${move.length} session(s) would move to ${TARGET}. This was a ${v["dry-run"] ? "dry run" : "plan"}: nothing changed. To move them: --execute --host ${dbEndpoint()} (run by the researcher)`);
  process.exit(0);
}
if (!has) fail("refusing: the batches table does not exist yet. Run npm run db:init first.");
if (!move.length) process.exit(0);
await guardDestructive({ host: v.host, prod: v.prod, what: "test session(s) moved to the TEST batch", count: move.length });
if (!(await getBatch(TARGET))) await createBatch({ batch_id: TARGET, kind: "test", memo: "test sessions moved here from main batches (Phase 9)", actor: "script" });
else if ((await getBatch(TARGET)).kind !== "test") fail(`refusing: batch ${TARGET} exists but is not a test batch`);
let moved = 0;
for (const s of move) {
  const r = await sql`UPDATE sessions SET batch_id = ${TARGET} WHERE id = ${s.id} AND is_test AND batch_id = ${s.batch_id} RETURNING id`;
  if (!r.length) { console.log(`skipped ${s.participant_id}: changed since the plan`); continue; }
  await sql`INSERT INTO audit_log (actor, action, session_id, detail) VALUES ('script', 'batch_moved', ${s.id}, ${JSON.stringify({ from: s.batch_id, to: TARGET })}::jsonb)`;
  moved++;
}
console.log(`moved ${moved} of ${move.length} test session(s) to ${TARGET}`);
