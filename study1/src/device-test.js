// Device test: speaker (a soft chime that repeats until stopped; a play / stop icon button and a level bar that follows
// the actual output; going on is possible after the first play, stopping is optional) then microphone (permission, then
// read a fixed sentence aloud and see what the recognizer heard; retry without limit; [다음] only after an attempt recognized at
// least minChars() non-whitespace characters, the server refuses to go on without such an attempt too). Logged: speaker starts and
// stops with how long the tone played, and for every mic attempt its number and the recognized text.
// Not tied to the answer re-answer chance.

import { COPY } from "./copy.js";
import { richText } from "./shared.js";
import { createVu } from "./vu.js";
import { SpeechRecognitionManager } from "./speech.js";

const STT_FLUSH_TIMEOUT_MS = 5000;
const CHIME_EVERY_MS = 2400;

// one soft two-note chime (long, quiet decay so repeats blend instead of clicking)
function chime(ctx, out) {
  const t0 = ctx.currentTime;
  for (const [freq, at] of [[659.25, 0], [880, 0.3]]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(0.16, t0 + at + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.6);
    osc.connect(gain).connect(out);
    osc.start(t0 + at);
    osc.stop(t0 + at + 1.7);
  }
}

export function createDeviceTest({ $, client, onDone, minChars }) {
  const show = (id, on) => $(id).classList.toggle("hidden", !on);
  let starts = 0, stops = 0, attempts = 0, lastText = "", listening = false, stt = null, flushTimer = null;
  let ctx = null, master = null, tone = null, toneStartedAt = 0; // tone: the repeat timer while the chime plays
  let analyser = null, levelFrame = 0, level = 0;
  const vu = createVu($("p-spkVu"));
  let micPassed = false; // an attempt with enough recognized text happened (stays true: the server has the record)
  const enough = (text) => [...text].filter((c) => !/\s/.test(c)).length >= minChars();

  const playing = () => tone !== null;

  function renderSpeaker() {
    const btn = $("p-spkPlay");
    btn.dataset.state = playing() ? "playing" : "stopped";
    btn.setAttribute("aria-label", playing() ? COPY.speakerStop : COPY.speakerPlay);
    btn.title = playing() ? COPY.speakerStop : COPY.speakerPlay;
    $("p-spkNext").disabled = starts === 0; // enabled once the tone has been played at least once
  }

  // level bar: the RMS of what the chime actually outputs (an AnalyserNode on the master gain)
  function drawLevel() {
    if (analyser) {
      const buf = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += x * x;
      const rms = Math.sqrt(sum / buf.length);
      level = Math.max(Math.min(1, rms * 9), level * 0.9); // quick rise, gentle fall
    } else level *= 0.8;
    vu.push(level);
    if (analyser || level > 0.01) levelFrame = requestAnimationFrame(drawLevel);
    else { levelFrame = 0; vu.reset(); }
  }

  function startTone() {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    master = ctx.createGain();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    master.connect(analyser);
    analyser.connect(ctx.destination);
    chime(ctx, master);
    tone = setInterval(() => chime(ctx, master), CHIME_EVERY_MS);
    toneStartedAt = performance.now();
    starts++;
    client.log("speaker_tone_start", null, { data: { count: starts } });
    if (!levelFrame) levelFrame = requestAnimationFrame(drawLevel);
  }

  // log = false when the screen is reset without the participant stopping the tone; via = "next" when [다음] stopped it
  function stopTone({ log = true, via = null } = {}) {
    if (!playing()) return;
    clearInterval(tone);
    tone = null;
    analyser = null; // the level bar falls back to zero
    const ms = Math.round(performance.now() - toneStartedAt);
    if (log) { stops++; client.log("speaker_tone_stop", null, { data: { count: stops, duration_ms: ms, ...(via && { via }) } }); }
    master.gain.setTargetAtTime(0, ctx.currentTime, 0.05); // fade out instead of cutting the chime off
    const closing = ctx;
    setTimeout(() => closing.close().catch(() => {}), 400);
    ctx = master = null;
  }

  function reset() {
    stopTone({ log: false });
    show("p-spkStep", true); show("p-micStep", false);
    renderSpeaker();
    show("p-micAsk", true); show("p-micTest", false);
    $("p-micAllow").textContent = COPY.micAllow;
    $("p-micErr").textContent = "";
  }

  $("p-spkPlay").addEventListener("click", () => {
    if (playing()) stopTone(); else startTone();
    renderSpeaker();
  });

  $("p-spkNext").addEventListener("click", () => {
    stopTone({ via: "next" }); // still playing: the tone ends here, with its length logged
    show("p-spkStep", false); show("p-micStep", true);
  });

  $("p-micAllow").addEventListener("click", async () => {
    $("p-micErr").textContent = "";
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop()); // only the permission is needed here
      show("p-micAsk", false); show("p-micTest", true);
      resetAttempt();
    } catch (e) {
      $("p-micErr").innerHTML = richText(e.name === "NotFoundError" || e.name === "OverconstrainedError" ? COPY.micUnavailable : COPY.micDenied);
      $("p-micAllow").textContent = COPY.micRetry;
    }
  });

  function resetAttempt() {
    listening = false;
    lastText = "";
    $("p-micResult").innerHTML = `<span class="placeholder">${COPY.micResult}</span>`;
    $("p-micStatus").textContent = "";
    $("p-micAction").textContent = attempts > 0 ? COPY.micRetry : COPY.micStart;
    $("p-micAction").classList.remove("live");
    $("p-micAction").disabled = false;
    $("p-micNext").disabled = !micPassed;
  }

  function finish() {
    if (!listening) return;
    clearTimeout(flushTimer);
    listening = false;
    attempts++;
    const text = lastText.trim();
    client.log("mic_test_attempt", null, { data: { attempt: attempts, text } });
    $("p-micResult").textContent = text || COPY.micEmpty;
    $("p-micStatus").textContent = text ? "" : COPY.micStuck;
    $("p-micAction").textContent = COPY.micRetry;
    $("p-micAction").classList.remove("live");
    $("p-micAction").disabled = false;
    if (enough(text)) micPassed = true;
    else if (text) $("p-micStatus").textContent = COPY.micTooShort;
    $("p-micNext").disabled = !micPassed;
  }

  $("p-micAction").addEventListener("click", () => {
    if (listening) {
      $("p-micAction").disabled = true;
      if (stt.isListening) { stt.stop(); flushTimer = setTimeout(finish, STT_FLUSH_TIMEOUT_MS); } else finish();
      return;
    }
    stt = new SpeechRecognitionManager();
    stt.onUpdate = (final, interim) => {
      lastText = [final, interim].filter(Boolean).join(" ");
      $("p-micResult").textContent = lastText || COPY.micResult;
    };
    stt.onError = (code) => { $("p-micStatus").textContent = COPY.micSttError(code); };
    stt.onStop = finish;
    lastText = "";
    $("p-micResult").innerHTML = `<span class="placeholder">${COPY.micResult}</span>`;
    if (!stt.start()) { $("p-micStatus").textContent = COPY.micSttError("start"); return; }
    listening = true;
    $("p-micAction").textContent = COPY.micStop;
    $("p-micAction").classList.add("live");
    $("p-micStatus").innerHTML = richText(COPY.micListening);
  });

  $("p-micNext").addEventListener("click", async () => {
    if (!micPassed) return; // never without a passed microphone test
    $("p-micNext").disabled = true;
    client.log("device_test_done");
    await client.drainEvents(5000); // the attempt and this event reach the server first: it checks the attempt before the pre-survey can be saved
    onDone();
  });

  return { reset };
}
