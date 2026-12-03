# Prompt versions

The files directly in `experiment/prompts/` are **v1** (what `study1/prompts.js` was generated from, and what the app runs).
Candidates live in subfolders and reach the app only after the researcher approves them
(`node study1/scripts/gen-prompts.js --src experiment/prompts/<version> --out study1/prompts.js`).

## v1 (current in the app)
Stage 1 examples: Q3-type (multitasking), Q2 (budget cut), Q-type (disagreement). Stage 2: three stances, one Q2 example.

## v2_q2only (draft, not in the app) — Phase 7b-1a step 2
Why: the study asks Q2 only. Stage 1 examples 1 and 3 were written for other questions (여러 가지 일을 동시에 처리 /
의견이 달랐던 상황), so the examples taught the rubric on questions the participants never see.
Change: Stage 1 examples 1 and 3 replaced by new Q2 answers with the same rating profiles (4/4/3 and 2/1/2), so the scale
anchors stay where they were. Example 2 (already Q2) is unchanged. Nothing else in Stage 1 changed.
The new example answers are not in the corpus and not in `experiment/calibration/q2_rating_set.json`.
Example 3's T&A is 1 because the answer states no action at all; the old example 3 rated "그냥 이야기를 좀 했습니다" as 1
although the rubric calls a vague mention a 2, so it was an inconsistent anchor.
Stage 2: **no change** (no Q1/Q3 text in it; the stance instructions are byte-identical to v1).

## v2_try1 (rejected first attempt, kept for the record)
v2_q2only + per-score conditions for every element. TASK_AND_ACTION 4/5 were defined by *stated reasons for choices*.
Result against the researcher: SITUATION and RESULT improved for Terra, but TASK_AND_ACTION got noisier (MAE 0.53 -> 0.76): the
model read "그래서 …" connectives as reasons, and answers with many concrete steps but no stated reasons dropped.
Lesson: the researcher's TASK_AND_ACTION ratings follow the number and kind of concrete steps, not stated reasons.

## v2 (candidate, NOT in the app until the researcher approves) — Phase 7b-1a step 3
Why: with the v1 rubric ("the quality is partly / clearly present") GPT-6.1 Terra (effort none) rated 0.5 points above the
researcher on average (SITUATION +0.70, TASK_AND_ACTION +0.53, RESULT +0.33), because the 4-5 tier had no checkable condition.
Change (Stage 1 only; Stage 2 is byte-identical to v1, including every stance instruction): the generic 1-5 scale and the
"quality that separates 4-5" paragraph are replaced by one condition per score for each element, written so that each can be
checked against the text:
- SITUATION: 3 = a concrete problem stated as a problem; 4 = at least one stake in concrete terms (deadline, number affected,
  named thing lost); 5 = also a second demanding feature (competing constraints, several parties, scale); 1-2 = no
  prompting circumstance stated / only a role or setting.
- TASK_AND_ACTION: 3 = one or two concrete steps (repeating or maintaining a step is not a new step); 4 = three or more
  distinct kinds of step; 5 = also changes or redoes an earlier plan or piece of work in response to a setback.
- RESULT: 3 = concrete outcome in words (comparisons in words alone stay 3); 4 = a number or something others recorded or
  decided; 5 = two or more different measured results; 2 = general/hedged success, or no stated link to the candidate's action.
Also: example 1's sentence about answering an objection is removed so its TASK_AND_ACTION stays 4 under the new conditions.
No general "be strict" instruction is used. The conditions were derived from kinds of over-crediting seen in aggregate (a
problem statement counted as a stake, a list of actions counted as reasoning, a general "it is useful" counted as a result),
not from individual answers; the researcher set is 10 answers by one rater, so the numbers in
`experiment/calibration/stage1_calibration_summary.md` are an in-sample check, not a validation.
Apply with: `node study1/scripts/gen-prompts.js --src experiment/prompts/v2 --out study1/prompts.js` (after approval).

## v3 (candidate, NOT in the app until the researcher approves) — Phase 7b-1b
Why: v2's conditions leaned toward the size or difficulty of the experience (a "large scale", "several parties",
"two measured results") rather than how well the answer conveyed each element. v3 is rebuilt from the researcher's rating
principles, not fitted to the 10 researcher ratings of v2.
Change (Stage 1 only; Stage 2 is byte-identical to v1, including every stance instruction):
- New "HOW TO RATE" section before the scale: rate how well the answer conveys each element, not the size, difficulty or
  importance of the experience; details that do not help explain an element (length) do not raise its rating.
- SITUATION is about conveying: 3 = the problem that called for action, 4 = why it mattered (consequence or constraint),
  5 = also the context a first-time listener needs (when or where, who). v2's "second demanding feature / large scale" is gone.
- TASK_AND_ACTION follows the "주도" of Q2: 3 = one or two concrete own actions, 4 = three or more of different kinds,
  concrete enough to picture what, with whom and how; 5 = also a decision the candidate made and its reason (choosing among
  options, an approach, changing direction). v2's 5 needed a setback; leading by choice now counts without one.
- RESULT includes reflection: 4 = concrete outcome plus (a) checkable evidence (number, or something others recorded or
  decided) or (b) a specific reflection tied to this experience (what was learned, what they would do differently);
  5 = both. v2's 5 needed two measured results.
- Examples: example 1 is a new answer (전공 책 나눔, not in the corpus or the rating set) rated 3/4/4, with RESULT 4 from
  (b) only; example 2 (budget) stays 5/5/5 with quotes that now show the decision and its reason and both (a) and (b);
  example 3 stays 2/1/2 ("많이 배웠습니다" is not a specific reflection).
- No sentence beyond the researcher's text: a draft carried over v2's "repeating or keeping up the same action is not a
  different kind"; the researcher removed it (restricting sentences read as hard-coding). The re-rating sheet was made
  before the removal, so its rubric tab still shows that sentence.
Researcher re-rating of the same 10 answers with the v3 rubric: sheet "Study1 Q2 calibration v3 rater1 20261202-110617"
(rubric tab first). Out-of-sample decision: `experiment/calibration/out_of_sample_plan.md`.
Apply with: `node study1/scripts/gen-prompts.js --src experiment/prompts/v3 --out study1/prompts.js` (after approval).

## v3.1 (candidate, NOT in the app until the researcher approves) — Phase 7b-1c, the last in-sample revision
Why: v3's researcher re-rating showed where its conditions were read differently by the model (SITUATION 3/4/5 and
TASK_AND_ACTION 5; `experiment/calibration/stage1_v3_summary.md`). This is the last revision made after seeing the same 10
answers; whatever v3.1 scores on them, the next step is the pilot out-of-sample check (`out_of_sample_plan.md`, unchanged:
exact agreement >= 65 % and mean difference within +-0.4).
Principle of the revision: each score condition says, as a plain statement, what has to be there for that score. The changed
lines add no "does not count" sentence and no count condition.
Change (Stage 1 only; Stage 2 is byte-identical to v1, including every stance instruction):
- SITUATION 3 = a specific problem, request or circumstance that prompted what the candidate did; 4 = why it mattered
  (consequence or constraint), as in v3 without "but does not say why it mattered"; 5 = taking it on was the candidate's own
  initiative (of their own accord, or beyond what their role required). Reason for 5: Q2 asks about something the candidate
  led, so the top SITUATION score is whether the answer shows the candidate took the matter on by themselves. v3's 5 ("context
  a first-time listener needs") is gone; the model granted it almost whenever 4 was met.
- TASK_AND_ACTION 5 = why the candidate chose at least one of the actions, in terms of the situation (the evidence,
  constraint or goal that led to it). v3's 5 named "a decision and its reason" with examples of kinds of decisions.
- RESULT and SITUATION 1-2, TASK_AND_ACTION 1-4: as v3.
- Removed sentences: only the replaced lines themselves (v3 S3's "but does not say why it mattered", S5's "so that a listener
  hearing it for the first time can follow the situation", TA5's list of decision kinds). v3 had no other SITUATION-specific
  sentence and no connective ("그래서") sentence at TA5 (that was in v2_try1).
- Examples: example 2's SITUATION 5 -> 4 (the budget problem and its constraint are stated, but the candidate acts as the
  treasurer, i.e. within the role; no own initiative is stated). Example 1 stays 3/4/4 (its "제가 정리해 보기로 했습니다" is
  initiative, but 5 needs 4 first); example 3 stays 2/1/2.
Stage 2 score labels (`study1/lib/pipeline.js` buildContext): the generic labels ("4=specific and developed") no longer match
the Stage 1 meaning. Two proposals, selectable by the comparison scripts only (the app's default is unchanged): (a) `labels:
"v3.1"`, one short label per element and score; (b) `labels: "none", quote: true`, score plus the Stage 1 quote. Diff:
`v3.1/pipeline.js.diff`. The Stage 2 example line "Assessment: SITUATION 3 (specific) ..." stays as it is (not changed).
Apply with: `node study1/scripts/gen-prompts.js --src experiment/prompts/v3.1 --out study1/prompts.js` (after approval).

## v3.2 (candidate, NOT in the app until the researcher approves) — Phase 7b-1d, sentence defects only
Why: the v3.1 example check (each example rated with itself left out) showed three defects in the wording. Only these are
fixed; it is not a fit to the 10 researcher ratings, and after v3.2 the next step is the pilot out-of-sample check whatever
the in-sample numbers are. (Note on v3.1: SITUATION 5 is the candidate's own initiative, as recorded above.)
1. Ladder rule: "Each rating includes everything required for the ratings below it." added as the first line of RATING
   SCALE (example 1's SITUATION was rated 5 although its 4 is not met). Result of the example check: it does not remove the
   skip for Terra (example 1 S still 5/5/5, quoting the initiative sentence); GPT-4o 4/3/4.
2. SITUATION 3: "request" removed, back to v3's terms: "States a specific problem or circumstance that prompted what the
   candidate did." (Terra read example 3's "행사를 맡게 된" as a request and rated it 3.) Example check: example 3 back to 2/1/2.
3. TASK_AND_ACTION 5: "As 4, and states what one of these choices was based on: something the candidate found out, observed
   or was constrained by, and the action they chose because of it." (v3.1's "evidence, constraint or goal" was read widely.)
Examples unchanged from v3.1 (1: 3/4/4, 2: 4/5/5, 3: 2/1/2).
Stage 2: `v3.2/` = v1 stage2 files (byte-identical); `v3.2b/` = the same files with only the example's "Assessment:" line in
format (b) (score + quote, no label); stance instructions identical (`v3.2b/stage2.v1-to-v3.2b.diff`). Which Stage 2 label
format goes to the app ((a) `labels: "v3.1"` with `v3.2/`, or (b) `labels: "none"` + quote with `v3.2b/`) is the
researcher's choice from the blind report `~/dev/study1-model-compare/20261203-071714/report.html`.
Pilot rating sheet: `--rubric v3.2` (`experiment/calibration/rubric_v3.2.csv`).
Apply with: `node study1/scripts/gen-prompts.js --src experiment/prompts/<v3.2 or v3.2b> --out study1/prompts.js`, and set
`labels` (and `quote` for (b)) in `CFG` of `study1/lib/pipeline.js` (after approval).

## v3.2 in the app — Phase 7b-1e (before the pilot)
- Stage 2 score labels: format (a) kept and rewritten for v3.2, "<ELEMENT> <score>/5 (<description>)", e.g.
  "SITUATION 4/5 (the problem and why it mattered)" (`study1/lib/pipeline.js`, `CFG.labels = "v3.2"`). Format (b), score plus
  quote, is not used: the GROUNDING step already quotes the candidate. `v3.2b/` stays as the record of (b).
- `v3.2/stage2_*.md`: only the example's "Assessment:" line changed to the new format (`v3.2/stage2.v1-to-v3.2.diff`); every
  stance instruction is byte-identical to v1. (In the blind label comparison of Phase 7b-1d, `v3.2/` still had the v1 line.)
- `study1/prompts.js` generated from `v3.2/`; it now exports `PROMPT_VERSION = "v3.2"`, and each session's settings snapshot
  records `prompts.version` and `prompts.context_labels` next to the prompt hashes.
- The app model is unchanged (`gpt-4o`, `study1/lib/llm.js`); the v3.x calibration was run with gpt-6.1-terra.

## App model gpt-6.1-terra — Phase 7b-1f (before the pilot)
- `study1/lib/llm.js`: `MODEL = "gpt-6.1-terra"`, `REASONING_EFFORT = "none"` (sent as `reasoning_effort`), the model and
  setting the v3.x calibration used. Temperatures unchanged (Stage 1 = 0, Stage 2 = 0.3); prompts unchanged (v3.2).
- The settings snapshot records `llm.reasoning_effort` next to `llm.model`; the export (EXPORT_SCHEMA 2) has
  `llm_reasoning_effort` and `mode` in sessions.csv.
- `scripts/model-compare.js` keeps gpt-4o as its baseline (it no longer follows the app model).
