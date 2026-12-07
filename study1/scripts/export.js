// Exports the data as one zip (the same code as the /admin export button: lib/export.js). Read-only.
//   npm run export -- --batch W1 [--batch W2 …] [--include-test] [--only S1-001,S1-004 …] [--reason "…"] [--out exports/file.zip]
// --batch (one or more) chooses the batches; every real session of them is exported, whatever its status, and every session of a pilot batch.
// --include-test adds the test sessions of main batches (the 테스트 box at issue).
// --only narrows that to the listed participant ids; the sessions left out are recorded in the audit log with --reason (required then).
// The zip holds CSVs (UTF-8 with BOM), codebook, survey_items.json and manifest.json (the batches and the exported participant ids).
// Answer transcripts may contain proper nouns the participant said; keep the file with the research data, not in the repo.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { exportZip } from "../lib/export.js";
import { dbEndpoint, fail } from "./cli.js";

const { values: v } = parseArgs({ options: { batch: { type: "string", multiple: true }, "include-test": { type: "boolean", default: false }, only: { type: "string", multiple: true }, reason: { type: "string" }, out: { type: "string" } } });
const batches = (v.batch ?? []).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
if (!batches.length) fail("--batch is required (one or more batches), e.g. --batch W1");
const only = v.only ? v.only.flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean) : null;
let result;
try { result = await exportZip({ batches, only, includeTest: v["include-test"], reason: v.reason ?? null, actor: "script" }); } catch (e) { fail(e.message); }
const { zip, manifest, name } = result;
const out = path.resolve(v.out || path.join("exports", name));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, zip);
console.log(`db: ${dbEndpoint()}  export_schema ${manifest.export_schema}  batches ${manifest.batches.join(",")}  ${manifest.participant_ids.length} session(s)`);
for (const [f, m] of Object.entries(manifest.files)) if (m.rows !== undefined) console.log(`  ${f}: ${m.rows} row(s)`);
console.log(`${out} (${zip.length} bytes)`);
