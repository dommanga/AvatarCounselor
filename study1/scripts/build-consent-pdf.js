// Builds consent.pdf, the blank copy of the consent form shown on the consent screen (before the participant has
// chosen anything), from the text in src/consent.js. Re-run after changing the consent text or the approval number:
//   node scripts/build-consent-pdf.js
// After consent, participants download their own copy (choices + consent time) from /api/session/consent_pdf.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildConsentPdf } from "../lib/consent-pdf.js";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "consent.pdf");
fs.writeFileSync(OUT, await buildConsentPdf());
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${fs.statSync(OUT).size} bytes)`);
