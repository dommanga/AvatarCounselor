"""Acoustic measures of the coach's spoken feedback (voice condition), per session and by stance.

Input : manifest.csv written by `npm run export-coach-audio` (the mp3 and .tts.txt files sit next to it).
Output: analysis/output/voice_acoustics_sessions.csv   one row per session
        analysis/output/voice_acoustics_summary.csv    M / SD / min / max overall and by stance (all sessions, and without
                                                       sessions whose TTS text has digits or Latin letters)
        analysis/output/voice_acoustics_params.json    the measurement parameters (also hashed into both CSVs: params_hash)

    python analysis/voice/acoustics.py --manifest analysis/data/coach_audio/manifest.csv [--out analysis/output]

Read-only on the audio. Measured on the mp3 the participant actually heard (nothing is re-synthesised).
"""

import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
import parselmouth
from parselmouth.praat import call

# ---------- measurement parameters (written to voice_acoustics_params.json) ----------
PITCH_TIME_STEP_S = 0.01
PITCH_FLOOR_HZ = 75
PITCH_CEILING_HZ = 300
SEMITONE_REF_HZ = 100
SILENCE_THRESHOLD_DB = -25        # relative to the maximum intensity of the file (Praat: "silence threshold")
MIN_SILENT_S = 0.25               # a silent interval shorter than this is not a pause
MIN_SOUNDING_S = 0.10             # a sounding interval shorter than this is not speech
INTENSITY_MIN_PITCH_HZ = 100      # Praat's "minimum pitch" for the intensity smoothing of the silence detection
HANGUL = (0xAC00, 0xD7A3)         # syllable blocks; the syllable count is taken from the text sent to the TTS

PARAMS = {
    "pitch": {"method": "autocorrelation (Sound: To Pitch (ac))", "time_step_s": PITCH_TIME_STEP_S, "floor_hz": PITCH_FLOOR_HZ,
              "ceiling_hz": PITCH_CEILING_HZ, "statistics": "unweighted over voiced frames, SD with n-1", "semitone_ref_hz": SEMITONE_REF_HZ},
    "silence": {"method": "Sound: To TextGrid (silences)", "threshold_db_below_max": SILENCE_THRESHOLD_DB, "min_silent_s": MIN_SILENT_S,
                "min_sounding_s": MIN_SOUNDING_S, "intensity_min_pitch_hz": INTENSITY_MIN_PITCH_HZ},
    "syllables": "Hangul syllable blocks U+AC00-U+D7A3 of the TTS input text; has_non_hangul = digits or Latin letters in it",
    "duration_trimmed": "first sounding start to last sounding end (leading and trailing silence removed)",
    "pauses": "silent intervals of at least min_silent_s between the first and the last sounding interval",
    "speech_rate": "syllables / trimmed duration", "articulation_rate": "syllables / (trimmed duration - total pause time)",
}
PARAMS_HASH = hashlib.sha256(json.dumps(PARAMS, sort_keys=True).encode()).hexdigest()[:12]

VARIABLES = ["duration_s_raw", "duration_s_trimmed", "f0_mean_hz", "f0_sd_hz", "f0_median_hz", "f0_p05_hz", "f0_p95_hz", "f0_mean_st",
             "n_pauses", "pause_total_s", "pause_ratio", "n_syllables", "speech_rate", "articulation_rate"]


def pitch_measures(sound):
    pitch = sound.to_pitch_ac(time_step=PITCH_TIME_STEP_S, pitch_floor=PITCH_FLOOR_HZ, pitch_ceiling=PITCH_CEILING_HZ)
    f0 = pitch.selected_array["frequency"]
    f0 = f0[f0 > 0]
    if f0.size < 2:
        return {k: math.nan for k in ["f0_mean_hz", "f0_sd_hz", "f0_median_hz", "f0_p05_hz", "f0_p95_hz", "f0_mean_st"]} | {"n_voiced_frames": int(f0.size)}
    mean = float(f0.mean())
    return {"f0_mean_hz": mean, "f0_sd_hz": float(f0.std(ddof=1)), "f0_median_hz": float(np.median(f0)),
            "f0_p05_hz": float(np.percentile(f0, 5)), "f0_p95_hz": float(np.percentile(f0, 95)),
            "f0_mean_st": 12 * math.log2(mean / SEMITONE_REF_HZ), "n_voiced_frames": int(f0.size)}


def silence_measures(sound):
    tg = call(sound, "To TextGrid (silences)", INTENSITY_MIN_PITCH_HZ, 0.0, SILENCE_THRESHOLD_DB, MIN_SILENT_S, MIN_SOUNDING_S, "silent", "sounding")
    n = call(tg, "Get number of intervals", 1)
    iv = [(call(tg, "Get label of interval", 1, i), call(tg, "Get start time of interval", 1, i), call(tg, "Get end time of interval", 1, i)) for i in range(1, n + 1)]
    sounding = [(a, b) for lab, a, b in iv if lab == "sounding"]
    if not sounding:
        return {"duration_s_trimmed": math.nan, "n_pauses": 0, "pause_total_s": 0.0, "pause_ratio": math.nan}
    start, end = sounding[0][0], sounding[-1][1]
    pauses = [b - a for lab, a, b in iv if lab == "silent" and a >= start - 1e-9 and b <= end + 1e-9]
    trimmed = end - start
    return {"duration_s_trimmed": trimmed, "n_pauses": len(pauses), "pause_total_s": float(sum(pauses)), "pause_ratio": float(sum(pauses)) / trimmed}


def syllables(text):
    return sum(HANGUL[0] <= ord(c) <= HANGUL[1] for c in text), any(c.isascii() and c.isalnum() for c in text)


def measure(row, folder):
    sound = parselmouth.Sound(str(folder / row["mp3_file"]))
    text = (folder / row["tts_text_file"]).read_text(encoding="utf-8")
    n_syl, non_hangul = syllables(text)
    out = {"participant_id": row["participant_id"], "session_id": row["session_id"], "question_id": row["question_id"], "stance": row["stance"],
           "batch": row["batch"], "is_test": row["is_test"], "tts_settings_hash": row["tts_settings_hash"], "duration_s_raw": sound.get_total_duration()}
    out |= silence_measures(sound) | pitch_measures(sound)
    out |= {"n_syllables": n_syl, "has_non_hangul": non_hangul}
    t, p = out["duration_s_trimmed"], out["pause_total_s"]
    out["speech_rate"] = n_syl / t if t and t > 0 else math.nan
    out["articulation_rate"] = n_syl / (t - p) if t and t - p > 0 else math.nan
    out["params_hash"] = PARAMS_HASH
    return out


def summarize(df):
    rows = []
    for subset, d in [("all_sessions", df), ("without_non_hangul", df[~df["has_non_hangul"]])]:
        for stance, g in [("all", d)] + [(s, x) for s, x in d.groupby("stance")]:
            for v in VARIABLES:
                x = g[v].dropna()
                rows.append({"subset": subset, "stance": stance, "variable": v, "n": int(x.size), "mean": x.mean() if x.size else math.nan,
                             "sd": x.std(ddof=1) if x.size > 1 else math.nan, "min": x.min() if x.size else math.nan, "max": x.max() if x.size else math.nan,
                             "params_hash": PARAMS_HASH})
    return pd.DataFrame(rows)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--manifest", required=True, help="manifest.csv of export-coach-audio (mp3 and tts.txt files in the same folder)")
    ap.add_argument("--out", default="analysis/output", help="output folder (default analysis/output)")
    a = ap.parse_args()
    manifest = Path(a.manifest)
    m = pd.read_csv(manifest, encoding="utf-8-sig", dtype=str, keep_default_na=False)
    m = m[m["mp3_file"] != ""]
    rows = [measure(r, manifest.parent) for r in m.to_dict("records")]
    df = pd.DataFrame(rows)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    df.to_csv(out / "voice_acoustics_sessions.csv", index=False, encoding="utf-8-sig", float_format="%.4f")
    summarize(df).to_csv(out / "voice_acoustics_summary.csv", index=False, encoding="utf-8-sig", float_format="%.4f")
    (out / "voice_acoustics_params.json").write_text(json.dumps({"params_hash": PARAMS_HASH, **PARAMS}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"{len(df)} session(s) -> {out}/voice_acoustics_*.csv (params {PARAMS_HASH})")
    print(df[["participant_id", "stance", "duration_s_raw", "duration_s_trimmed", "f0_mean_hz", "f0_sd_hz", "n_pauses", "pause_ratio", "n_syllables",
              "has_non_hangul", "speech_rate", "articulation_rate"]].round(2).to_string(index=False))


if __name__ == "__main__":
    main()
