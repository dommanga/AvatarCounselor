# Study 1 — AI interview coach (online experiment)

Static frontend + Vercel serverless functions + Neon Postgres. No personal data in the database:
participants are a participant_id (`S1-001`) and a link token; the mapping to people lives only in the
researcher's spreadsheet.

## Pages
- `/s/{token}` — participant flow:
  browser check → consent → device test (speaker chime that loops until [정지], microphone) → pre-survey → notice →
  scenario → answer instructions → Q2 (40 s thinking time from the moment the question appears, answer) →
  self-rating → loading → feedback → post-survey → debriefing → completion (payment form link).
  Leaving the question screen resumes at the answer instructions; the countdown starts over.
  The browser check (desktop Chrome with speech recognition + recording) runs before any API call, so an
  unsupported browser leaves the link untouched. Expired / locked links and a second window get notice screens.
- `/` without a token asks for the participant link.

## Endpoints
- `GET /api/session/state`, `POST /api/session/{claim,heartbeat,release,consent,event,survey,answer,segment,audio,debrief}`,
  `GET /api/session/feedback` — link token as bearer + `X-Client-Key` (one active tab per session);
  see the header of `api/session/[action].js`
- `POST /api/researcher/{login,logout}` — researcher cookie
- `POST /api/assess`, `POST /api/feedback` — dev "API 테스트" view only; researcher login required

`prompts.js` is auto-generated from `experiment/prompts/*.md`. Regenerate if prompts change.

## Wording and timing
- All participant-facing text is in `src/copy.js` (static page text is bound with `data-copy`, lists with `data-copy-list`). `**bold**` in a wording is rendered bold; buttons are named in bold, never in square brackets. The answer instructions take the thinking time and the answer limit from the config (`THINK_TIME_MS`, `ANSWER_MAX_MS`).
  The question text the LLM receives is `QUESTIONS` (src/questions.js); the hint shown under it (`COPY.questionHints`)
  is screen-only and test-flow checks that it never reaches an LLM request. Survey items:
  `survey_items.json`. Consent text: `src/consent.js` (approval no. is a dummy until issued); each participant gets their own copy (`GET /api/session/consent_pdf`, choices + consent time) when they agree and from the [동의서] button; a blank `consent.pdf` for the IRB file is built with `node scripts/build-consent-pdf.js`.
- Timing values are in `lib/config.js` (`THINK_TIME_MS`, `ANSWER_MAX_MS`, `FEEDBACK_MIN_WAIT_MS`, `LOADING_TIMEOUT_MS`,
  `AUDIO_CHUNK_MS`) and are copied into each session's `config` snapshot.
- The feedback is revealed at `max(ready, answer submitted + FEEDBACK_MIN_WAIT_MS)` (the answer counts from the server's
  confirmation; 0 = as soon as it is ready). `feedback_timing` records per question: submitted / ready / revealed times,
  the time from submit to reveal, how long the page held the loading screen, and the min wait it was told.
  A loading screen longer than `LOADING_TIMEOUT_MS` shows the "ask the researcher" message and logs `client_timeout`.
- Survey items: `survey_items.json` (version in `sessions.survey_version`). Blocks run in a fixed order; items inside a
  block are shown in a per-session random order drawn at consent (`sessions.survey_order`) — only within their
  `group` (SMI: like-to-hear / want-to-discover; FPQ: usefulness / affect), `"fixed": true` items (AT1, AT2) keep their
  position, and `"shuffle": false` blocks (pre_background, post_oe) keep the config order. Every response stores
  `display_order`, `scale_id` and `block_id`. Scores are stored raw; `"reverse": true` items are recoded at analysis.
- Text in the config supports `**bold**`. OE1's wording depends on SA_pre / SA_post (`conditional`); the wording shown is
  stored in `responses.shown_text`. Open-ended answers need `OE_MIN_CHARS` (lib/config.js) characters.
- `npm run codebook` writes `codebook.csv` (one row per item: scale, subscale, group, range, anchors, reverse, check,
  fixed, ...) from `survey_items.json`; `npm run codebook -- --check` fails if the committed file is stale.

## Answering and feedback
- While answering, STT final results are saved as segments and audio is uploaded in 5 s chunks; nothing is
  shown to the participant but a volume meter. The server confirms the answer from the saved segments and starts
  generating the feedback at once (it keeps running after the response); the page polls `GET feedback`.
  Feedback is generated once per question and never regenerated for display.
- **Voice condition** (ElevenLabs, `lib/tts.js`, settings in `TTS` in `lib/config.js`): once Stage 2 has produced the
  text the server normalizes it (minimal rules, `tts-text-v1`), synthesizes it (2 retries), stores
  `{env}/{session}/q2/{answer_id}/feedback.mp3` in the private Blob store (one file per answer row; rows made before
  Dec 2026 have `{env}/{session}/q2/feedback.mp3`, and every reader takes the pathname from the row) and writes a `feedback_audio` row (text before / after,
  rules, chars, audio seconds, latencies, attempts, model, voice, settings). The answer row stays `pending` until the audio
  exists. If the TTS still fails the session is locked (`tts_error`) and the slot returned unexposed — the text is never
  offered instead. The page gets the audio through `GET feedback_audio` (claim key required) and never any text;
  exposure = `audio_started`. A reload before `audio_ended` plays the stored file again from the start.
- **The TTS model is provisional** (`TTS.modelId`, `modelConfirmed: false`, recorded in each voice session's snapshot).
  `npm run voice-eval` measures the time to feedback (text vs voice) and writes the listening samples
  (`~/dev/study1-voice-samples/<time>/index.html`); set the chosen model in `lib/config.js` and `modelConfirmed: true`.
- Local env for the voice parts: `ELEVENLABS_API_KEY` in `.env.local` (`vercel env pull`), plus Blob credentials.

## Session lifecycle
`issued → opened → consented → in_progress → completed | expired | abandoned | locked`
- Condition (stance × modality) is assigned at consent from a seeded 6-cell block sequence (`slots`);
  slots of abandoned / locked / invalid (failed attention check) sessions are returned and refilled first.
- One resume after consent; the second locks the session. One re-answer chance per session.
- Every issue / assignment / return / lock is in `audit_log`. Settings live in `lib/config.js`.

## /admin (operations screen)
`/admin`, password `RESEARCHER_PASSWORD` (5 wrong tries per IP in 10 minutes lock the login). No personal data: participant ids,
token states, conditions, progress. Four views: participants (filters, detail panel with the timeline, expiry extension, resume,
condition change, payment-form link), issue (same code as `issue-tokens`: `lib/issue.js`; pick a batch or make a new one; result table + CSV), cells (valid
completions / target, in progress, returned slots before/after exposure, refill queue; emergency slot adjustments; refreshes by itself every 30 s and shows the last refresh time), audit log.
- Resume works for locked / abandoned sessions that have **not** met the feedback: a new slot is assigned the normal way, the
  pre-survey answers stay, re-answer chance and resume count start over. Locked after the feedback: no resume.
- Condition change: only active sessions with no answer on file and no exposure. Slot delete: only never-assigned slots.
- Every change needs a reason and is written to `audit_log` (actor `admin`). Test sessions (T1-) are hidden by default.
- The API-test dev view uses the same login cookie.
- **음성 확인**: sessions with audio on file and no verdict. Play the joined chunks (served only to a logged-in admin), see the final
  transcript, the confirmed segments with times and the `stt_restart` count; save 없음 / 경미 / 심각 + note (`sessions.stt_quality`).
  The verdict is not linked to purging.
- **파기**: audio, or data of 'destroy'-choice sessions that ended early. The researcher picks the scope (all / one batch / chosen
  sessions), [대상 미리보기] stores a plan (valid 30 minutes), the number of its sessions is typed in, and only that plan's sessions are
  processed (`lib/purge.js`: plan / checkPlan / executePlan). Plan and result go to `audit_log`. Claude Code never calls these routes.
- **내보내기**: choose one or more batches (`테스트 세션 포함` is off at first and concerns the test sessions of main batches only; the sessions of a pilot batch are always listed and exported), the sessions are listed (participant_id, status, mode, condition, completed time, valid, flags) with a status and a mode filter and select all / none; all are selected at first, and a session whose box is unchecked stays out of the zip (a reason is asked for and written to `audit_log` with the participant ids left out). One zip from `lib/export.js`, shared with `npm run export -- --batch W1 [--batch W2] [--include-test] [--only S1-001,S1-004 --reason "…"] [--out file]`:
  sessions.csv, responses_long.csv, responses_wide.csv (raw scores, no reverse coding), answers.csv, events.csv, feedback_timing.csv,
  feedback_audio.csv (metadata only), codebook.csv, survey_items.json, manifest.json (`export_schema`, the chosen `batches`, the exported `participant_ids`, survey versions, commit
  SHAs, rows per file). Every real session of the chosen batches, whatever its status, and every session of a pilot batch (test sessions of main batches with `--include-test`). CSVs are UTF-8 with BOM. Column names are pinned: change one and raise
  `EXPORT_SCHEMA` (`npm run test:unit` fails otherwise). Transcripts may contain proper nouns the participant said.
- **External API** (for a later Apps Script): `POST /api/external/issue {n, batch_id, expires_at?}` and `POST /api/external/status
  {participant_ids}`; header `X-Admin-Secret` = `ADMIN_API_SECRET` (separate from the login password; unset = API off). Requests with
  personal-looking fields (phone, name, email, ...) are refused; 30 calls/min, 5 wrong secrets per IP per 10 min; audit actor `api`.
  No purge, resume or condition routes exist there.

## Analysis (R)
`analysis/` holds the R pipeline (export zip -> cleaning, scores, reliability, models, sensitivity, HTML report), a fake-data generator,
the qualitative-coding and STAR-agreement spreadsheet tools and their validation. Start with [analysis/README.md](analysis/README.md).

## Scripts (read `DATABASE_URL` from `.env`)
    npm run db:init                                   # apply lib/schema.sql (idempotent)
    npm run db:reset -- --host <neon endpoint id>     # DROP everything + re-apply (archive first!); main branch: --prod + typed count
    npm run gen-slots -- --host <endpoint> [--seed <hex>]   # once per database; prints + stores the seed; main: --prod + typed count
    npm run issue-tokens -- --n 5 --batch W1 [--kind main]   # CSV participant_id,link to stdout (only copy of the tokens); a new batch needs --kind
    npm run issue-tokens -- --n 1 --batch W1 --test [--stance direct --modality text] [--share]   # a test session in a main batch (random condition when none given)
    npm run issue-tokens -- --n 5 --batch PILOT --kind pilot --stance direct --modality text [--mode short]   # share link always (below)
    npm run move-test-sessions                        # lists the test sessions of the TEST / SHARECHK batches (--plan); the researcher moves them to W1 with --execute --host <endpoint>
    npm run sweep                                     # expire / abandon now (also done lazily)
    npm run test:assign   # concurrent assignment + return + claim test
    npm run test:flow     # end-to-end participant API test (several LLM calls)
    npm run test:admin    # /admin API: login limit, issue + CSV, cell numbers, resume, condition, slots
    npm run test:survey   # survey definition, ordering, validation, OE1, valid judgement (no LLM)
    npm run test:ui [-- --full] [--audio] [--admin-only] [--shots <dir>]   # headless Chrome: flow + every survey block + voice playback + /admin; --shots saves a screenshot of every participant screen at 1440 and 1280 px (scenario and instructions also 1024)
    npm run voice-eval [-- --models a,b] [--main <model>]            # 4.5 timing + 4.6 listening samples (calls the real TTS)
    npm run test:assign-http -- --url https://<preview> [--audio] [--voice]
    npm run test:unit                                 # offline: zip, export column pinning, personal-field check, external API gate
    npm run test:data                                 # voice check, purge, export, external API (test branch)
    npm run export -- --batch W1 [--batch …] [--include-test] [--only <participant ids> --reason "…"]   # zip of the data (read-only)
    npm run export-coach-audio -- [--prefix test|preview|production] [--prod] [--batch W1 …] [--include-test] [--out analysis/data/coach_audio]   # the coach's mp3 + TTS text + manifest.csv (read-only; see below)
    npm run test:safety                               # guards: tests refuse off the test branch, purge only from a plan
    npm run purge-audio -- --plan                     # list the sessions whose audio would go ([--batch W1] [--include-test]; writes purge-plans/)
    npm run purge-withdrawn -- --plan                 # list the 'destroy'-choice sessions that ended early whose data would go
    npm run purge-… -- --execute <plan file> --host <endpoint>   # the researcher only; processes exactly that plan
### Coach audio (acoustic analysis)
The coach's spoken feedback (`feedback_audio`, voice condition) is research data: it is kept, `purge-audio` does not touch it
(its plan prints `코치 음성 보관: N개 (파기 대상 아님)`), and only `purge-withdrawn` destroys it, for a session whose participant chose
"destroy" at consent and then did not finish. Its plan also lists, per session, the Blob files under
`{prefix}/{session}/` that no `feedback_audio` / `audio_chunks` row records ("DB미기록파일"; a function that stored a file and died before writing
the row leaves one) and destroys them with the session (`--prefix <env>` adds the prefix of the environment the sessions ran in; needs Blob access). The Production, Preview and Development environments share one Blob store; the first path
segment (`production/`, `preview/`, `test/`) is the only separation, and the tests use a separate store.
- `npm run export-coach-audio` downloads the mp3 of voice sessions whose feedback is done (not purged, no test sessions unless
  `--include-test`, every main batch unless `--batch`) to `analysis/data/coach_audio/` (git-ignored): `<participant>__<question>.mp3` (both path formats are read), the exact
  text sent to the TTS (`.tts.txt`) and `manifest.csv` (participant, session, stance, batch, a hash of the TTS settings recorded with the file,
  model / voice / format, sha256, `duplicate_rows` when more than one feedback_audio row points at the same question or file). Read-only (DB select, Blob get).
  `--prefix test` (default) uses `.env.test`; `--prefix preview` needs the shared store's credentials
  (`vercel env pull .env.blob --environment=preview`, git-ignored) and the dev branch; `--prefix production` needs `--prod` and the main branch.
- `python analysis/voice/acoustics.py --manifest analysis/data/coach_audio/manifest.csv` (`pip install -r analysis/voice/requirements.txt`) measures
  duration (raw / trimmed), F0 (Praat autocorrelation, 0.01 s, 75-300 Hz: mean, SD, median, 5th / 95th percentile, mean in semitones re 100 Hz),
  pauses (-25 dB, 0.25 s / 0.10 s), Hangul syllables of the TTS text, speech and articulation rate, and writes `analysis/output/voice_acoustics_sessions.csv`,
  `voice_acoustics_summary.csv` (by stance, also without sessions whose text has digits or Latin letters) and `voice_acoustics_params.json`.
  The parameters are constants at the top of the script.

Destructive scripts refuse to run unless `--host` names the endpoint `DATABASE_URL` points at. On the main (production)
branch (any endpoint not listed in `scripts/db-roles.json`) they need `--prod` and the count typed in at a terminal.
Purging has no "everything that qualifies" mode: `--plan` writes the list (session id, participant_id, rows to delete),
`--execute <file>` handles only those sessions and skips (and reports) any whose data changed since.

### Neon branches
- `main`: production. `dev`: the researcher's rehearsals only. `test`: automated tests only.
- Tests (`npm run test:*`) load `.env.test` last (`DATABASE_URL` of the `test` branch, `BLOB_PREFIX=test`) and refuse any other
  database. Register the test branch's endpoint id in `scripts/db-roles.json` (`test`), then once:
  `node --env-file=.env.test scripts/db-init.js` and `node --env-file=.env.test scripts/gen-slots.js --host <test endpoint>`.
- Voice and audio tests (`test:flow`, `test:ui --audio`, `test:data`) need, in `.env.test` (values by the researcher):
  `ELEVENLABS_API_KEY=…`, `AUDIO_UPLOAD_ENABLED=true`, `BLOB_PREFIX=test` (kept; the guard refuses anything else), and Blob access:
  `BLOB_READ_WRITE_TOKEN=…` of a **separate private Blob store for tests** (`vercel blob create-store study1-test --access private`).
  The prefix does not limit what a token can reach, so do not reuse the production store's token. (`BLOB_STORE_ID` plus a
  `VERCEL_OIDC_TOKEN` from `vercel env pull` also works but the token expires after about 12 hours.)
- Claude Code may only make plans and dry-runs; `.claude/settings.json` denies the destructive commands and `CLAUDE.md` says why.
The purge scripts never run automatically. Blob access from a local machine needs the store's
connection to include the Development environment (OIDC), or a `BLOB_READ_WRITE_TOKEN`.

### Batches (Phase 9)
Every link belongs to a batch (`batches`: id, kind `main` | `pilot`, default expiry, memo; `lib/batches.js`). Being a test is a property of the
session (`sessions.is_test`, the 테스트 box at issue), not of a batch. The server enforces the rules for /admin, the CLI and the external API alike
(`lib/issue.js`):

| batch | session | condition | mode | share link |
|---|---|---|---|---|
| `main` | real (S1-), slots assign the condition | not settable | full only | never |
| `main` | test (T1-, the 테스트 box) | given, or both left empty = random at issue; **never a slot** | full only | optional |
| `pilot` | always a test session (T1-), whatever was ticked | stance + modality required | full or short, per issue | always |

Test sessions never use a slot or the refill queue (`test:flow` checks consent, lock and abandon of main-batch test sessions leave
`slot_assignments` untouched) and stay out of the study's data (cells, analysis). The external API accepts real sessions in `main` batches only.
Existing batches are created from their sessions by `npm run db:init` (P* or short sessions -> pilot, anything else -> main).
`npm run move-test-sessions` lists the sessions of the old TEST and SHARECHK batches (plan, read-only); the researcher moves them to W1 with
`--execute --host <endpoint>` (they stay test sessions; the two batch rows go).

### Pilot short mode
A test or pilot session issued with mode short (the 모드 select on /admin's issue screen, `--mode short`) runs answering instructions → question →
self-rating → feedback → end: no consent screen, device test, pre-survey, notice, scenario, post-survey or debriefing.
`sessions.mode` is set at issuance only; the server refuses it outside pilot batches (lib/issue.js), the database refuses it
too (`mode = 'full' OR is_test`), and the short-mode routes check it again. Short-mode sessions are test sessions of a pilot batch: export their batch (listed whatever the 테스트 세션 포함 toggle says; the mode filter on the export screen narrows the list); `Rscript analysis/coding.R calib-pilot --export <zip>` reads
such a zip for the out-of-sample rubric check.

### Before the main study
- `npm run test:assign-http -- --url https://<preview>` against a Preview that uses the **test** branch database (skipped in
  Phase 7b-1f: the pilot Preview uses the dev branch, and the assignment code did not change).

## Setup
1. Vercel project → Storage → **Neon Postgres** (sets `DATABASE_URL`). Locally, `.env` points at the
   Neon `dev` branch; all development and rehearsals run there.
2. Env vars: `OPENAI_API_KEY`, `RESEARCHER_PASSWORD`, `ADMIN_API_SECRET` (external API; leave unset to keep it off), `STUDY1_BASE_URL` (link base for issue-tokens and the external API).
   Audio chunks (off by default): `AUDIO_UPLOAD_ENABLED=true`, a private Vercel Blob store
   (`BLOB_READ_WRITE_TOKEN`), optional `BLOB_PREFIX` to separate environments.
3. `npm i`, `npm run db:init`, `npm run gen-slots`.

## Local dev
    npx vercel dev        # serves static + /api on http://localhost:3000
