// Builds the prompts module from the markdown sources (experiment/prompts/*.md) -- the file prompts.js says it is generated from.
//   node scripts/gen-prompts.js [--src <dir>] [--out <file>]     defaults: ../experiment/prompts -> prompts.js
//   node scripts/gen-prompts.js --check                          exits 1 if prompts.js differs from what the sources generate
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { values: a } = parseArgs({ options: { src: { type: "string" }, out: { type: "string" }, check: { type: "boolean" } } });
const SRC = path.resolve(a.src || path.join(HERE, "../../experiment/prompts"));
const OUT = path.resolve(a.out || path.join(HERE, "../prompts.js"));
const rd = (f) => JSON.stringify(fs.readFileSync(path.join(SRC, f), "utf8").trimEnd());
const STANCES = ["direct", "minimizing", "reversing"];

export const build = () => `// AUTO-GENERATED from experiment/prompts/*.md — do not hand-edit.
// Regenerate if the source prompts change.

export const STAGE1 = ${rd("stage1.md")};

export const STAGE2 = {
${STANCES.map((s) => `  ${s}: ${rd(`stage2_${s}.md`)},`).join("\n")}
};
`;

const text = build();
if (a.check) { const same = fs.readFileSync(OUT, "utf8") === text; console.log(same ? "prompts.js matches its sources" : "prompts.js DIFFERS from its sources"); process.exit(same ? 0 : 1); }
fs.writeFileSync(OUT, text); console.log(`wrote ${OUT}`);
