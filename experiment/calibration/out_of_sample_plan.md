# Out-of-sample check of the Stage 1 rubric (v3.2)

The 10-answer rating set (`q2_rating_set.json`) was seen while the rubric was written, so agreement on it is an in-sample check.
The decision to keep v3.2 is made on answers that were not used to write it: the pilot's Q2 answers.

## Order (the researcher rates before seeing any model rating)
1. Pilot export (from /admin) → rating sheet with the v3.2 rubric as its first tab, no model scores:
   `Rscript analysis/coding.R calib-pilot --export <pilot export zip> [--batch <pilot batch id>] --rubric v3.2 --google`
   (run in `study1/`; the answer set and the key are written to `analysis/private/`, since they are participant data)
2. The researcher rates S / TA / R on the sheet, without opening the model's ratings (the export's `scores` column, /admin).
3. Read the sheet: `Rscript analysis/coding.R calib-read --sheet <url> --key analysis/private/calib-pilot-<time>/calib_key.csv --out analysis/private/calib-pilot-<time>/pilot_ratings.csv`
4. Terra (gpt-6.1-terra, effort none), v3.2, 3 runs per answer:
   `npm run stage1-calibrate -- --prompts v3.2 --models gpt-6.1-terra@none --set study1/analysis/private/pilotset-<time>/pilot_rating_set.json --ratings study1/analysis/private/calib-pilot-<time>/pilot_ratings.csv`

## Decision rule (fixed before the pilot is rated)
Over all elements together (S, TA, R pooled, every run):
- exact agreement ≥ 65 % **and** mean difference (model − researcher) within ±0.4 → keep v3.2;
- otherwise → review the rubric (no fitting to the pilot answers; changes go back to the principles, then a new out-of-sample set).
Per-element numbers are reported alongside, but the rule above decides.
No rubric change is made between the pilot rating and this comparison.

## Also checked on the pilot answers (reported separately, not part of the decision rule)
- SITUATION skipping: answers the model rates SITUATION 5 although the answer states no reason why the problem mattered
  (own initiative stated, the 4 condition not met). The v3.2 example check showed this with example 1 under Terra.
  Listed answer by answer with the model's quote. If it appears, the next step to consider is a Stage 1 output that states
  first, for each condition of an element, whether it is met, and then the rating.
