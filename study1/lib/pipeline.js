// Port of experiment/run.py core logic (parse / tie-break / context).
// Kept behaviorally identical to the Python so the pilot validates the real pipeline.

import crypto from "crypto";

export const ELEMENTS = ["situation", "task_and_action", "result"];
const LABELS = { 1: "absent", 2: "vague", 3: "specific", 4: "specific and developed", 5: "specific and fully realized" };

// Stage 2 score labels matching the Stage 1 rubric v3.2 (Phase 7b-1e): one short description per element and score.
const LABELS_V32 = {
  situation: { 1: "no circumstance stated", 2: "setting only, no problem", 3: "the problem stated", 4: "the problem and why it mattered", 5: "the problem, why it mattered, and own initiative" },
  task_and_action: { 1: "no own action stated", 2: "actions in general terms only", 3: "one or two concrete actions", 4: "three or more concrete actions of different kinds", 5: "several concrete actions with the basis for a choice" },
  result: { 1: "no outcome stated", 2: "general or unsure outcome", 3: "a concrete outcome in words", 4: "a concrete outcome with evidence or reflection", 5: "a concrete outcome with both evidence and reflection" },
};

// Fixed config = TRq (transcript on, full rating on, quote off) — settled in 0824.
// labels: "v3.2" = LABELS_V32, "<ELEMENT> <score>/5 (<description>)" (the app since Phase 7b-1e);
// "generic" = LABELS, the 1-5 words used with Stage 1 v1 (kept to reproduce earlier runs).
export const CFG = { transcript: true, rating: true, quote: false, labels: "v3.2" };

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
    if (cfg.labels === "generic") {
      lines.push("Assessment of the candidate's answer (1=absent, 2=vague, 3=specific, 4=specific and developed, 5=specific and fully realized):");
      for (const e of ELEMENTS) lines.push(`- ${e.toUpperCase()}: ${scores[e].rating} (${LABELS[scores[e].rating]})`);
    } else {
      lines.push("Assessment of the candidate's answer:");
      for (const e of ELEMENTS) lines.push(`- ${e.toUpperCase()} ${scores[e].rating}/5 (${LABELS_V32[e][scores[e].rating]})`);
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
