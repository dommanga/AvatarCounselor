# Stage 1 v3 — researcher re-rating vs Terra (Phase 7b-1b steps 4-5)

Researcher: re-rated the 10 answers of `q2_rating_set.json` with the v3 rubric (`researcher_ratings_v3.csv`, sheet
"Study1 Q2 calibration v3 rater1 20261202-110617"; its rubric tab still had the TA-4 sentence "repeating or keeping up the
same action is not a different kind", removed from v3 afterwards). Model: gpt-6.1-terra, effort none, temperature 0,
the final v3 text (without that sentence), 3 runs per answer, no failed calls. In-sample: same 10 answers the rubric was
discussed on; the keep/review decision is the pilot check of `out_of_sample_plan.md`.
No rubric change was made after seeing these numbers.

## Step 4: agreement (diff = model - researcher, + = more lenient)
| element | n | exact | within 1 | mean diff | MAE |
|---|---|---|---|---|---|
| S  | 30 | 53% | 90%  | +0.57 | 0.57 |
| TA | 30 | 70% | 100% | +0.30 | 0.30 |
| R  | 30 | 80% | 100% | -0.20 | 0.20 |
| all | 90 | 68% | 97% | +0.22 | 0.36 |

Per answer (researcher S/TA/R -> Terra mean): p1_q2' 4/2/3 -> 4/2/3; p1_q2 4/4/3 -> 5/4/3; p2_q2 3/3/3 -> 3/3/2;
p3_q2' 1/4/4 -> 1.7/4/4; p3_q2 3/3/3 -> 5/4/3; p4_q2 3/1/3 -> 3/1/2; new_q2_1 5/4/4 -> 5/4.7/4; new_q2_2 2/2/2 -> 2/2/2;
new_q2_3 4/4/1 -> 5/5/1; new_q2_4 3/4/4 -> 4/4.3/4.
Raw runs: `~/dev/study1-model-compare/calibration-20261203-060932/results.json`.

## Step 5: strength / weakness after the app's tie-breaking (Terra, 10 answers x 3 runs)
The corpus has 6 Q2 answers and all 6 are in the rating set, so "corpus 6 + rating set 10" is 10 distinct answers.
| version | score distribution 1/2/3/4/5 (S; TA; R) | strong S / TA / R | weak S / TA / R |
|---|---|---|---|
| v1 | 0/0/15/9/6; 3/3/4/11/9; 6/3/9/3/9 | 43% / 37% / 20% | 20% / 40% / 40% |
| v2 | 3/3/13/5/6; 3/6/3/11/7; 3/9/9/3/6 | 40% / 47% / 13% | 27% / 33% / 40% |
| v3 | 2/4/6/6/12; 3/6/3/14/4; 3/9/9/9/0 | **60%** / 23% / 17% | 23% / 27% / 50% |
Flag (share >= 60% or <= 10%): v3 strong = SITUATION 60%. Reference, researcher's v3 ratings with the same tie-breaking:
strong S 3 / TA 5 / R 2, weak S 3 / TA 3 / R 4 (of 10). Terra v3 picks the researcher's strength in 6/10 answers, the
weakness in 8/10, both in 5/10.
Raw runs: `~/dev/study1-model-compare/selection-20261203-061132/results.json` (script `study1/scripts/stage1-selection-dist.js`).

## v3.1 reference re-run (Phase 7b-1c; not used to change the rubric)
Same 10 answers, same researcher ratings (made with the **v3** rubric, so SITUATION 5 and TASK_AND_ACTION 5 were rated under
the old definitions), Terra effort none, 3 runs; v3 re-run in the same batch (temperature 0 is not fully deterministic).
| version | S exact / diff | TA exact / diff | R exact / diff | all exact / within 1 / diff / MAE |
|---|---|---|---|---|
| v3   | 60% / +0.47 | 67% / +0.33 | 73% / -0.27 | 67% / 98% / +0.18 / 0.36 |
| v3.1 | 57% / +0.33 | 57% / +0.53 | 80% / -0.20 | 64% / 93% / +0.22 / 0.42 |
Strength / weakness (10 answers x 3): v3 strong S 57 / TA 27 / R 17 %, weak 23 / 27 / 50 %;
v3.1 strong S 40 / TA 50 / R 10 % (flag: R <= 10 %), weak 30 / 20 / 50 %. Score 5 on TA: v3 5/30, v3.1 15/30.
Raw runs: `~/dev/study1-model-compare/calibration-20261203-070036/`, `selection-20261203-070036/`.

## v3.2 reference re-run (Phase 7b-1d; not used to change the rubric)
Same 10 answers and researcher ratings (made with the v3 rubric), Terra effort none, 3 runs, v3 / v3.1 / v3.2 in one batch.
| version | S exact / diff | TA exact / diff | R exact / diff | all exact / within 1 / diff / MAE |
|---|---|---|---|---|
| v3   | 50% / +0.57 | 67% / +0.33 | 77% / -0.23 | 64% / 98% / +0.22 / 0.38 |
| v3.1 | 53% / +0.37 | 60% / +0.50 | 73% / -0.27 | 62% / 93% / +0.20 / 0.44 |
| v3.2 | 57% / +0.27 | 60% / +0.47 | 80% / -0.20 | 66% / 94% / +0.18 / 0.40 |
Strength / weakness (10 x 3): v3 strong S 53 / TA 30 / R 17 %, weak 23 / 27 / 50 %; v3.1 strong 43 / 47 / 10 %, weak
27 / 20 / 53 %; v3.2 strong 43 / 47 / 10 % (flag R <= 10 %), weak 30 / 20 / 50 %. TA score 5: v3 6, v3.1 13, v3.2 11 of 30.
Raw: `~/dev/study1-model-compare/calibration-20261203-071632/`, `selection-20261203-071632/`.
