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

## v2 (planned) — Phase 7b-1a step 3
Rubric calibration against the researcher's ratings; filled in after the ratings exist.
