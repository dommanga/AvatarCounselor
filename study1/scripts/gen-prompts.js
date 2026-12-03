// Builds the prompts module from the markdown sources (experiment/prompts/*.md) -- the file prompts.js says it is generated from.
//   node scripts/gen-prompts.js [--src <dir>] [--out <file>]     defaults: ../experiment/prompts -> prompts.js
//   node scripts/gen-prompts.js --check                          exits 1 if prompts.js differs from what its sources generate
// The version name is the source folder's path under experiment/prompts ("v1" = the folder itself); prompts.js exports it as
// PROMPT_VERSION (recorded in each session's settings snapshot), and --check without --src rebuilds from that folder.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { values: a } = parseArgs({ options: { src: { type: "string" }, out: { type: "string" }, check: { type: "boolean" } } });
const ROOT = path.resolve(HERE, "../../experiment/prompts");
const OUT = path.resolve(a.out || path.join(HERE, "../prompts.js"));
const current = () => { try { return fs.readFileSync(OUT, "utf8").match(/^export const PROMPT_VERSION = "(.*)";$/m)?.[1] ?? "v1"; } catch { return "v1"; } };
const SRC = path.resolve(a.src || (a.check ? path.join(ROOT, current() === "v1" ? "" : current()) : ROOT));
const VERSION = path.relative(ROOT, SRC) || "v1";
if (VERSION.startsWith("..")) { console.error(`--src must be a folder of ${ROOT}`); process.exit(1); }
const rd = (f) => JSON.stringify(fs.readFileSync(path.join(SRC, f), "utf8").trimEnd());
const STANCES = ["direct", "minimizing", "reversing"];

export const build = () => `// AUTO-GENERATED from experiment/prompts/*.md — do not hand-edit.
// Regenerate if the source prompts change.

export const PROMPT_VERSION = ${JSON.stringify(VERSION)};

export const STAGE1 = ${rd("stage1.md")};

export const STAGE2 = {
${STANCES.map((s) => `  ${s}: ${rd(`stage2_${s}.md`)},`).join("\n")}
};
`;

const text = build();
if (a.check) { const same = fs.readFileSync(OUT, "utf8") === text; console.log(same ? "prompts.js matches its sources" : "prompts.js DIFFERS from its sources"); process.exit(same ? 0 : 1); }
fs.writeFileSync(OUT, text); console.log(`wrote ${OUT}`);
