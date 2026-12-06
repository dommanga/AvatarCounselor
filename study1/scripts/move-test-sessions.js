// Phase 9 follow-up migration: being a test is a property of the session (is_test), not of a batch. The sessions of the TEST and SHARECHK
// batches move to W1, keeping is_test = true, and the two batch rows are deleted. The sessions are moved, never deleted.
//   npm run move-test-sessions                    # = --plan: lists what would move and which batch rows would go (read-only)
//   npm run move-test-sessions -- --dry-run       # same, explicitly
//   npm run move-test-sessions -- --execute --host <endpoint of the branch>      (run by the researcher)
// Run `npm run db:init` first (it creates the batches table and drops the old 'test' kind). W1 is created as a main batch if it does not exist.
// Each moved session gets an audit_log entry ('batch_moved': from, to). A session that is not a test session is only reported, not moved.

import { parseArgs } from "node:util";
import { db } from "../lib/db.js";
import { createBatch, getBatch } from "../lib/batches.js";
import { dbEndpoint, dbRole, fail, guardDestructive } from "./cli.js";

const { values: v } = parseArgs({ options: { plan: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, execute: { type: "boolean", default: false }, host: { type: "string" }, prod: { type: "boolean", default: false } } });
if ([v.plan, v["dry-run"], v.execute].filter(Boolean).length > 1) fail("choose one of --plan, --dry-run, --execute");
const FROM = ["TEST", "SHARECHK"], TARGET = "W1";

const sql = db();
const [{ has }] = await sql`SELECT to_regclass('public.batches') IS NOT NULL AS has`;
const sessions = await sql`SELECT id, participant_id, batch_id, is_test, status, mode, stance, modality FROM sessions WHERE batch_id = ANY(${FROM}::text[]) ORDER BY batch_id, participant_id`;
const rows = has ? await sql`SELECT batch_id, kind FROM batches WHERE batch_id = ANY(${FROM}::text[])` : [];
const target = has ? await getBatch(TARGET) : null;
const targetN = (await sql`SELECT count(*)::int AS n FROM sessions WHERE batch_id = ${TARGET}`)[0].n;
const move = sessions.filter((s) => s.is_test), keep = sessions.filter((s) => !s.is_test);

console.log(`db: ${dbEndpoint()} (${dbRole()})  batches table: ${has ? "yes" : "no (run npm run db:init first)"}`);
console.log(`from: ${FROM.map((b) => `${b} ${sessions.filter((s) => s.batch_id === b).length}`).join(" | ")}   to: ${TARGET} (${target ? `${target.kind} batch` : "no batch row yet: would be created as main"}, ${targetN} session(s) now)`);
if (!move.length) console.log(`nothing to move: no session in ${FROM.join(" / ")}`);
for (const s of move) console.log(`  ${s.participant_id}  ${s.batch_id} -> ${TARGET}  ${s.status}${s.mode === "short" ? " short" : ""}  ${s.stance ?? "-"}/${s.modality ?? "-"}  (stays a test session)`);
for (const s of keep) console.log(`  WARNING ${s.participant_id} in ${s.batch_id} is a real session: not moved, so that batch row stays`);
const dropRows = rows.filter((r) => !keep.some((s) => s.batch_id === r.batch_id)).map((r) => r.batch_id);
console.log(`batch rows that would be deleted: ${dropRows.join(", ") || "none"}${rows.length ? ` (found: ${rows.map((r) => `${r.batch_id} ${r.kind}`).join(", ")})` : ""}`);
if (target && target.kind !== "main") console.log(`WARNING ${TARGET} is a ${target.kind} batch: the move would be refused`);

if (!v.execute) {
  console.log(`${move.length} session(s) would move to ${TARGET}. This was a ${v["dry-run"] ? "dry run" : "plan"}: nothing changed. To do it: --execute --host ${dbEndpoint()} (run by the researcher)`);
  process.exit(0);
}
if (!has) fail("refusing: the batches table does not exist yet. Run npm run db:init first.");
if (target && target.kind !== "main") fail(`refusing: batch ${TARGET} exists but is not a main batch`);
if (!move.length && !dropRows.length) process.exit(0);
await guardDestructive({ host: v.host, prod: v.prod, what: `test session(s) moved to ${TARGET} (and ${dropRows.length} batch row(s) deleted)`, count: move.length });
if (!target) await createBatch({ batch_id: TARGET, kind: "main", memo: "main batch of the study (test sessions of the rehearsals moved here, Phase 9)", actor: "script" });
let moved = 0;
for (const s of move) {
  const r = await sql`UPDATE sessions SET batch_id = ${TARGET} WHERE id = ${s.id} AND is_test AND batch_id = ${s.batch_id} RETURNING id`;
  if (!r.length) { console.log(`skipped ${s.participant_id}: changed since the plan`); continue; }
  await sql`INSERT INTO audit_log (actor, action, session_id, detail) VALUES ('script', 'batch_moved', ${s.id}, ${JSON.stringify({ from: s.batch_id, to: TARGET })}::jsonb)`;
  moved++;
}
for (const b of dropRows) {
  const left = (await sql`SELECT count(*)::int AS n FROM sessions WHERE batch_id = ${b}`)[0].n;
  if (left) { console.log(`kept batch row ${b}: ${left} session(s) still in it`); continue; }
  await sql`DELETE FROM batches WHERE batch_id = ${b}`;
  await sql`INSERT INTO audit_log (actor, action, detail) VALUES ('script', 'batch_deleted', ${JSON.stringify({ batch_id: b })}::jsonb)`;
  console.log(`deleted batch row ${b}`);
}
console.log(`moved ${moved} of ${move.length} test session(s) to ${TARGET}`);
