// Issues participant links (the same code as /admin: lib/issue.js). Prints CSV (participant_id,link) to stdout —
// the only place the tokens ever appear (the DB keeps their sha256), so save the output.
// The batch decides what is allowed (lib/batches.js): --batch names an existing batch, or with --kind creates it first.
//   npm run issue-tokens -- --n 5 --batch W1 [--kind main] [--expires 2026-12-06T23:59:59+09:00] [--base-url https://…]
//       main batch: real participants (S1-xxx, slots), full mode, no preset condition, no share link
//   npm run issue-tokens -- --n 1 --batch TEST --kind test --stance direct --modality voice [--mode short] [--share]
//       test batch: T1-xxx, no slot; condition and mode chosen here; the share link is optional
//   npm run issue-tokens -- --n 5 --batch PILOT --kind pilot --stance direct --modality text [--mode short]
//       pilot batch: like test, but always through the Vercel shareable link (lib/issue.js shareLink; PILOT_SHARE_PARAM from .env.local)
// Default expiry: the batch's default, else Sunday 23:59:59 KST of the current week. Base URL: --base-url, else STUDY1_BASE_URL.

import { parseArgs } from "node:util";
import { issueTokens, shareLink, shareValue } from "../lib/issue.js";
import { ensureBatch } from "../lib/batches.js";
import { dbEndpoint, fail } from "./cli.js";

const { values: v } = parseArgs({
  options: {
    n: { type: "string" }, batch: { type: "string" }, expires: { type: "string" }, "base-url": { type: "string" },
    kind: { type: "string" }, test: { type: "boolean", default: false }, stance: { type: "string" }, modality: { type: "string" }, mode: { type: "string", default: "full" }, share: { type: "boolean", default: false },
  },
});
const base = (v["base-url"] || process.env.STUDY1_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
if (v.test) fail("--test is gone: the batch kind decides (main | pilot | test). Use --batch <id> --kind test (or pilot).");
if (v.share && v["base-url"]) fail("--share sets the address itself (the coaching-agent branch); leave out --base-url");

let result;
try {
  await ensureBatch(v.batch, v.kind ?? null, { actor: "script" }); // an existing batch (kind must match when given) or a new one when --kind is given
  result = await issueTokens({ n: v.n, batch: v.batch, expires: v.expires ?? null, stance: v.stance ?? null, modality: v.modality ?? null, mode: v.mode, share: v.share, actor: "script" });
} catch (e) { fail(e.message); }
if (result.share && v["base-url"]) console.error("note: share links carry their own address; --base-url was not used");
const linkOf = (token) => (result.share ? shareLink(token) : `${base}/s/${token}`);

console.log("participant_id,link");
for (const r of result.rows) console.log(`${r.participant_id},${linkOf(r.token)}`);
const kst = new Date(result.expires_at.getTime() + 9 * 3600_000).toISOString().replace("T", " ").slice(0, 16);
console.error(`issued ${result.rows.length} ${result.kind} ${result.mode === "short" ? "short-mode " : ""}link(s)${result.share ? " (Vercel share link)" : ""}, batch ${v.batch}, expires ${kst} KST, db ${dbEndpoint()}`);
