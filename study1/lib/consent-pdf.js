// The consent form as a PDF: the text of src/consent.js with the participant's choices and consent time filled in.
// Without `choices` (scripts/build-consent-pdf.js) it is the blank copy served at /consent.pdf.
// Font: NanumGothic (SIL OFL, lib/fonts/OFL.txt), embedded by pdfkit; the default font is replaced because
// pdfkit's built-in Helvetica has no Hangul and its AFM files are not reliably bundled in serverless.

import fs from "node:fs";
import PDFDocument from "pdfkit";
import { CONSENT, consentVersionLabel } from "../src/consent.js";

const FONT = fs.readFileSync(new URL("./fonts/NanumGothic-Regular.ttf", import.meta.url));
const BOLD = fs.readFileSync(new URL("./fonts/NanumGothic-Bold.ttf", import.meta.url));

const kst = (d) => new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
}).format(new Date(d));

// choices: { participantId, consentedAt, version, withdraw_data: use|destroy|null, notify: yes|no|null } | undefined
export function buildConsentPdf(choices) {
  return new Promise((resolve, reject) => {
    const c = CONSENT, r = c.researcher;
    const doc = new PDFDocument({ size: "A4", margins: { top: 56, bottom: 56, left: 52, right: 52 }, bufferPages: true, font: FONT, info: { Title: c.title } });
    const chunks = [];
    doc.on("data", (b) => chunks.push(b));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont("body", FONT).registerFont("bold", BOLD);

    const W = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const X = doc.page.margins.left;
    const body = (text, opts = {}) => doc.font("body").fontSize(10).fillColor("#111").text(text, X, undefined, { width: W, lineGap: 3, ...opts });
    const gap = (n = 6) => { doc.y += n; };
    const room = (h) => { if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage(); };

    doc.font("bold").fontSize(19).text(c.title, X, undefined, { width: W, align: "center" });
    gap(14);

    // basic information table
    const rows = [
      ["승인번호", c.approvalNo],
      ["연구과제명", c.project],
      ["연구책임자", `${r.name} (${r.dept} ${r.rank}, ${r.field})\n전화번호: ${r.tel} · 이메일: ${r.email}\n실무자 ${r.staff}: ${r.staffTel} · ${r.staffEmail}`],
    ];
    if (choices) rows.push(["참가자 번호", choices.participantId]);
    const LW = 78, PAD = 6;
    for (const [k, v] of rows) {
      doc.font("body").fontSize(9.5);
      const h = Math.max(doc.heightOfString(v, { width: W - LW - PAD * 2, lineGap: 2 }), doc.heightOfString(k, { width: LW - PAD * 2 })) + PAD * 2;
      room(h);
      const y = doc.y;
      doc.rect(X, y, LW, h).fillAndStroke("#f0f0f0", "#888");
      doc.rect(X + LW, y, W - LW, h).stroke("#888");
      doc.fillColor("#111").font("bold").text(k, X + PAD, y + PAD, { width: LW - PAD * 2 });
      doc.font("body").text(v, X + LW + PAD, y + PAD, { width: W - LW - PAD * 2, lineGap: 2 });
      doc.y = y + h;
    }
    gap(12);

    for (const p of c.intro) { body(p); gap(); }

    const picked = { withdrawData: choices?.withdraw_data, notify: choices?.notify };
    for (const s of c.sections) {
      room(60);
      gap(8);
      doc.font("bold").fontSize(10.5).fillColor("#111").text(`${s.no}. ${s.title}`, X, undefined, { width: W, lineGap: 2 });
      gap(4);
      for (const b of s.blocks) {
        if (typeof b === "string") { body(b); gap(); continue; }
        for (const [v, t] of b.options) {
          room(34);
          const on = picked[b.choice] === v;
          doc.font(on ? "bold" : "body").fontSize(10).fillColor("#111").text(`${on ? "●" : "○"}  ${t}`, X + 8, undefined, { width: W - 8, lineGap: 3 });
          gap(3);
        }
        gap();
      }
    }

    room(120);
    gap(10);
    doc.font("bold").fontSize(10.5).text(c.confirmTitle, X, undefined, { width: W });
    gap(4);
    c.confirmations.forEach((t, i) => { body(`${i + 1}. ${t}`); gap(3); });
    gap(8);

    // agreement box
    const agree = `${choices ? "■" : "□"} ${c.agreeText}`;
    const note = choices ? `동의 일시: ${kst(choices.consentedAt)} (한국 표준시) · 참가자 번호: ${choices.participantId}` : ""; // the blank copy has no record line
    doc.font("bold").fontSize(10);
    const bh = doc.heightOfString(agree, { width: W - 20 }) + (note ? doc.heightOfString(note, { width: W - 20 }) + 6 : 0) + 18;
    room(bh);
    const y0 = doc.y;
    doc.rect(X, y0, W, bh).stroke("#444");
    doc.fillColor("#111").font("bold").fontSize(10).text(agree, X + 10, y0 + 9, { width: W - 20 });
    if (note) doc.font("body").fontSize(9.5).text(note, X + 10, doc.y + 4, { width: W - 20 });

    // page header on every page: "동의서 v1.0" (the version this participant agreed to), small and grey, top left
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.font("body").fontSize(8).fillColor("#888").text(consentVersionLabel(choices?.version ?? c.version), X, 28, { lineBreak: false });
    }
    doc.end();
  });
}
