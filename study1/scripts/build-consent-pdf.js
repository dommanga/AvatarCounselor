// Builds consent.pdf, a blank copy of the consent form (no choices, no participant), from the text in src/consent.js.
// The consent screen no longer links to it (participants get their own copy); kept for the IRB file. Re-run after changing the text:
//   node scripts/build-consent-pdf.js
// After consent, participants download their own copy (choices + consent time) from /api/session/consent_pdf.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildConsentPdf } from "../lib/consent-pdf.js";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "consent.pdf");
fs.writeFileSync(OUT, await buildConsentPdf());
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${fs.statSync(OUT).size} bytes)`);
