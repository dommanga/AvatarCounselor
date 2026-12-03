// Port of experiment/run.py core logic (parse / tie-break / context).
// Kept behaviorally identical to the Python so the pilot validates the real pipeline.

import crypto from "crypto";

export const ELEMENTS = ["situation", "task_and_action", "result"];
const LABELS = { 1: "absent", 2: "vague", 3: "specific", 4: "specific and developed", 5: "specific and fully realized" };

// Phase 7b-1c proposal (a), not used by the app: one short label per element and score, summarizing the Stage 1 v3.1 conditions.
const LABELS_V31 = {
  situation: { 1: "no prompting problem stated", 2: "only a role or setting", 3: "specific problem stated", 4: "problem and why it mattered", 5: "why it mattered, and own initiative clear" },
  task_and_action: { 1: "no own action stated", 2: "actions only in general terms", 3: "one or two concrete actions", 4: "three or more concrete actions of different kinds", 5: "concrete actions and why they were chosen" },
  result: { 1: "no outcome stated", 2: "only a general or uncertain outcome", 3: "concrete outcome in words", 4: "concrete outcome with evidence or a specific reflection", 5: "concrete outcome with evidence and a specific reflection" },
};

// Fixed config = TRq (transcript on, full rating on, quote off) — settled in 0824.
// labels: "generic" = LABELS (the app); Phase 7b-1c proposals: "v3.1" = LABELS_V31 (a), "none" = no label, with quote on (b).
const CFG = { transcript: true, rating: true, quote: false, labels: "generic" };
const RATING_HEADER = {
  generic: "Assessment of the candidate's answer (1=absent, 2=vague, 3=specific, 4=specific and developed, 5=specific and fully realized):",
  "v3.1": "Assessment of the candidate's answer (1-5 per element; the words after each score say what the answer showed):",
  none: "Assessment of the candidate's answer (1-5 per element, with the words of the answer each score rests on):",
};

function sha256hex(s) {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

// Matches Python: int(sha256(seed).hexdigest(), 16) % n  — BigInt keeps full 256-bit precision.
function hashPick(seed, n) {
  return Number(BigInt("0x" + sha256hex(seed)) % BigInt(n));
}

export function parseStage1(raw) {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  const d = JSON.parse(raw.slice(start, end + 1));
  const out = {};
  for (const e of ELEMENTS) {
    const v = d[e] || d[e.toUpperCase()] || {};
    out[e] = { rating: v.rating ?? 1, quote: v.quote ?? "" };
  }
  return out;
}

// Highest-rated element. Ties broken deterministically by hash(transcript + "_strong").
export function selectStrong(scores, seed) {
  const hi = Math.max(...ELEMENTS.map((e) => scores[e].rating));
  const tied = ELEMENTS.filter((e) => scores[e].rating === hi).sort();
  if (tied.length === 1) return tied[0];
  return tied[hashPick(seed + "_strong", tied.length)];
}

// Lowest-rated element excluding the strength. Ties broken by hash(transcript).
export function selectWeak(scores, seed, exclude) {
  const pool = ELEMENTS.filter((e) => e !== exclude);
  const lo = Math.min(...pool.map((e) => scores[e].rating));
  const tied = pool.filter((e) => scores[e].rating === lo).sort();
  if (tied.length === 1) return tied[0];
  return tied[hashPick(seed, tied.length)];
}

// opts overrides CFG (the comparison scripts only; the app calls it without opts).
export function buildContext(question, transcript, strong, weak, scores, opts = {}) {
  const cfg = { ...CFG, ...opts };
  const lines = [`Question: ${question}`];
  if (cfg.rating) {
    lines.push(RATING_HEADER[cfg.labels]);
    for (const e of ELEMENTS) {
      const r = scores[e].rating;
      const label = cfg.labels === "generic" ? ` (${LABELS[r]})` : cfg.labels === "v3.1" ? ` (${LABELS_V31[e][r]})` : "";
      const quote = cfg.quote ? (scores[e].quote ? ` — "${scores[e].quote}"` : " — (nothing quoted)") : "";
      lines.push(`- ${e.toUpperCase()}: ${r}${label}${quote}`);
    }
  }
  lines.push(`Strength to praise: ${strong.toUpperCase()}`);
  lines.push(`Weakness to address: ${weak.toUpperCase()}`);
  if (cfg.transcript) {
    lines.push(`Full answer transcript: "${transcript}"`);
  }
  return lines.join("\n");
}

// PHASE 2 output is "GROUNDING: ...\nFEEDBACK: ...". Participant sees only the FEEDBACK part.
export function extractFeedback(raw) {
  const i = raw.search(/FEEDBACK:/i);
  if (i === -1) return raw.trim();
  return raw.slice(i).replace(/FEEDBACK:\s*/i, "").trim();
}
