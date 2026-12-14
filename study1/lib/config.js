// Study 1 runtime settings (server only). Snapshotted into sessions.config at consent.

export const MODALITIES = ["text", "voice"];
// full: the whole study; short: pilot only (question guide -> question -> self-rating -> feedback -> end), test sessions only
export const SESSION_MODES = ["full", "short"];

export const SLOT_BLOCK_SIZE = 6;            // stance x modality cells per block
export const SLOT_BLOCKS = 30;               // 180 slots

export const ABANDON_AFTER_MS = 2 * 60 * 60 * 1000; // in-progress session with no activity for this long -> abandoned
export const EMPTY_ANSWER_MIN_CHARS = 10;    // non-whitespace chars; below this an answer counts as empty
export const MAX_RESUMES = 1;                // a second re-entry after consent locks the session
export const HEARTBEAT_MS = 20_000;          // participant tab -> /api/session/heartbeat
export const CLIENT_STALE_MS = 90_000;       // no heartbeat for this long = that tab is gone (background tabs throttle timers to ~1/min)
export const ANSWER_PENDING_STALE_MS = 120_000; // a 'pending' feedback row older than this was orphaned by a dead function

// Answer timing (sent to the page; snapshotted per session).
export const THINK_TIME_MS = 30_000;          // thinking time before recording starts automatically
export const ANSWER_MAX_MS = 90_000;         // the answer is submitted automatically at this length
// The feedback is revealed at max(ready, answer submitted + FEEDBACK_MIN_WAIT_MS): the wait counts from the moment
// the server confirmed the answer, not from the start of the loading screen. 0 = reveal as soon as it is ready.
// (How long it was actually held back, and the ready / reveal times, are recorded per session: feedback_timing.)
export const FEEDBACK_MIN_WAIT_MS = 0;
export const LOADING_TIMEOUT_MS = 90_000;     // loading screen longer than this: the page tells the participant to ask the researcher
export const AUDIO_CHUNK_MS = 5_000;          // MediaRecorder timeslice

export const MIC_TEST_MIN_CHARS = 10;       // device test: the recognized sentence needs this many non-whitespace characters before the participant can go on
export const OE_MIN_CHARS = 10;               // open-ended survey answers: minimum non-whitespace characters

// Voice feedback (ElevenLabs text-to-speech). Fixed here and snapshotted into each voice session's config.
// modelId is PROVISIONAL: the researcher picks it after listening to the samples (npm run voice-eval);
// modelConfirmed stays false until then (it is recorded in the snapshot).
export const TTS = {
  voiceId: "nbrxrAz3eYm9NgojrmFK",
  voiceName: "Min-joon",
  modelId: "eleven_v4_turbo", // the researcher picks this after listening to the samples (npm run voice-eval)
  modelConfirmed: true,
  outputFormat: "mp3_44100_128",
  languageCode: "ko", // sent only to the models that accept a language code (see LANGUAGE_CODE_MODELS in lib/tts.js)
  voiceSettings: { stability: 0.5, similarity_boost: 0.75, style: 0.5, use_speaker_boost: true, speed: 1.0, clone_strength: 0.5 },
  retries: 2,                  // after the first attempt; a TTS (or storage) failure after these locks the session
  retryDelaysMs: [500, 1500], // exponential: waits before retry 1 and 2 (a Retry-After header can lengthen them, up to retryAfterCapMs)
  retryAfterCapMs: 3000,
  requestTimeoutMs: 15_000,   // x 3 attempts + Stage 1/2 must fit the function's 60 s (vercel.json); a longer hang is picked up by the stale-row restart
  textRulesVersion: "tts-text-v1",
};

// OpenAI (Stage 1 / Stage 2). The SDK's own retries are off: lib/retry.js retries 429 / 5xx / timeouts with the same backoff as TTS.
export const LLM = { retries: 2, retryDelaysMs: [500, 1500], retryAfterCapMs: 3000, requestTimeoutMs: 20_000 };

// Tests may override a few timing values in the running process; the app itself never sets this.
export const TEST_OVERRIDES = {};
export const feedbackMinWaitMs = () => TEST_OVERRIDES.feedback_min_wait_ms ?? FEEDBACK_MIN_WAIT_MS;
export const loadingTimeoutMs = () => TEST_OVERRIDES.loading_timeout_ms ?? LOADING_TIMEOUT_MS;

// Blob stores aren't branched like the database: the first path segment separates environments.
export const blobPrefix = () => process.env.BLOB_PREFIX || process.env.VERCEL_ENV || "local";

export const AUDIO_UPLOAD_ENABLED = process.env.AUDIO_UPLOAD_ENABLED === "true"; // off until IRB/consent covers audio
export const AUDIO_MAX_BYTES = 4 * 1024 * 1024; // under Vercel's 4.5 MB request body limit
