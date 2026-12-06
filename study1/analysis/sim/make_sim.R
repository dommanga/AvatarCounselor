#!/usr/bin/env Rscript
# Rscript analysis/sim/make_sim.R [--config analysis/sim/sim_config.yml] [--out analysis/sim/out/sim.zip] [--n 30] [--seed 1]
# Writes an export zip in the real format (EXPORT_SCHEMA 2) plus <out>.truth.json and <out>_sessions_truth.csv (what was simulated).

args <- commandArgs(trailingOnly = TRUE)
opt <- function(name, default = NULL) { i <- match(paste0("--", name), args); if (is.na(i) || i == length(args)) default else args[i + 1] }
script_dir <- normalizePath(dirname(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[1])))
repo <- normalizePath(file.path(script_dir, "..", ".."))
local({ adir <- file.path(script_dir, ".."); if (file.exists(file.path(adir, "renv", "activate.R"))) { owd <- setwd(adir); on.exit(setwd(owd)); source("renv/activate.R") } })   # the pinned package versions
cfg <- yaml::read_yaml(opt("config", file.path(script_dir, "sim_config.yml")))
if (!is.null(opt("n"))) cfg$n_per_cell <- as.integer(opt("n"))
if (!is.null(opt("seed"))) cfg$seed <- as.integer(opt("seed"))
out_arg <- opt("out", file.path(script_dir, "out", "sim.zip"))
dir.create(dirname(out_arg), recursive = TRUE, showWarnings = FALSE)
out_zip <- file.path(normalizePath(dirname(out_arg)), basename(out_arg))
set.seed(cfg$seed)

schema <- jsonlite::fromJSON(file.path(script_dir, "export_schema_2_columns.json"), simplifyVector = TRUE)
codebook <- readr::read_csv(file.path(repo, "codebook.csv"), col_types = readr::cols(.default = readr::col_character()), na = character())
survey <- jsonlite::fromJSON(file.path(repo, "survey_items.json"), simplifyVector = FALSE)
version <- survey$version

STANCES <- c("direct", "minimizing", "reversing"); MODALITIES <- c("text", "voice")
iso <- function(ms) format(as.POSIXct(ms / 1000, origin = "1970-01-01", tz = "UTC"), "%Y-%m-%dT%H:%M:%OS3Z")
tf <- function(x) ifelse(x, "true", "false")
clip <- function(x, lo, hi) pmin(hi, pmax(lo, x))

# ---------- who ----------
cells <- expand.grid(stance = STANCES, modality = MODALITIES, stringsAsFactors = FALSE)
core <- cells[rep(seq_len(nrow(cells)), each = cfg$n_per_cell), ]
core$kind <- "included"
mk_extra <- function(n, kind) if (n > 0) { x <- cells[sample(nrow(cells), n, replace = TRUE), ]; x$kind <- kind; x } else NULL
sess <- rbind(core, mk_extra(cfg$extra$incomplete, "incomplete"), mk_extra(cfg$extra$invalid, "invalid"), mk_extra(cfg$extra$test, "test"))
sess <- sess[sample(nrow(sess)), ]; rownames(sess) <- NULL
n <- nrow(sess)
sess$is_test <- sess$kind == "test"
real <- !sess$is_test
sess$participant_id <- ifelse(sess$is_test, sprintf("T1-%03d", cumsum(sess$is_test)), sprintf("S1-%03d", cumsum(real)))
sess$batch_id <- ifelse(sess$is_test, "TEST", sample(unlist(cfg$batches), n, replace = TRUE))
sess$status <- ifelse(sess$kind == "incomplete", sample(c("in_progress", "abandoned", "locked"), n, replace = TRUE), "completed")
sess$valid <- sess$status == "completed" & sess$kind != "invalid"
done <- sess$status == "completed"
voice <- sess$modality == "voice"

# flags (only meaningful for completed sessions)
sess$stt_quality <- ifelse(voice & done, sample(c("none", "minor", "severe"), n, replace = TRUE,
                                                prob = c(1 - cfg$rates$stt_severe_given_voice - cfg$rates$stt_minor_given_voice, cfg$rates$stt_minor_given_voice, cfg$rates$stt_severe_given_voice)), "")
sess$answer_short <- done & runif(n) < cfg$rates$answer_short
sess$answer_truncated <- done & runif(n) < cfg$rates$answer_truncated
sess$resumed <- done & runif(n) < cfg$rates$resumed
sess$hidden_ms <- ifelse(runif(n) < cfg$rates$tab_hidden_over_60s, round(runif(n, 61000, 180000)), round(rexp(n, 1 / 3000)))
sess$hidden_ms[sess$hidden_ms >= 60000 & !(done & sess$hidden_ms > 61000)] <- 1500

# ---------- outcomes ----------
eff <- function(o, st, mo, cellmean_int = 0) cfg$outcomes[[o]]$stance[[st]] + cfg$outcomes[[o]]$modality[[mo]]
latent <- list()
sess$SA_pre_val <- round(clip(rnorm(n, 5.5, 1.8), 0, 10))
for (o in names(cfg$outcomes)) {
  def <- cfg$outcomes[[o]]
  e <- mapply(function(st, mo) def$stance[[st]] + def$modality[[mo]], sess$stance, sess$modality)
  # interaction pattern: +i for (reversing, voice) and (direct, text), -i for the other two corners, 0 for minimizing
  inter <- (def$interaction %||% 0) * ifelse(sess$stance == "minimizing", 0, ifelse((sess$stance == "reversing") == (sess$modality == "voice"), 1, -1))
  mu <- if (!is.null(def$slope_pre)) def$intercept + def$slope_pre * sess$SA_pre_val else def$base
  latent[[o]] <- mu + e + inter + rnorm(n, 0, def$sd)
}
`%||%` <- function(a, b) if (is.null(a)) b else a

# ---------- items ----------
cb <- codebook
rng <- strsplit(cb$range, "-", fixed = TRUE)
cb$lo <- suppressWarnings(as.numeric(vapply(rng, function(x) x[1] %||% NA_character_, "")))
cb$hi <- suppressWarnings(as.numeric(vapply(rng, function(x) x[2] %||% NA_character_, "")))
a <- grepl("^[0-9]+=", cb$anchors)
an <- strsplit(cb$anchors, ";", fixed = TRUE)
cb$lo[is.na(cb$lo) & a] <- vapply(an[is.na(cb$lo) & a], function(x) as.numeric(sub("=.*", "", x[1])), 0)
cb$hi[is.na(cb$hi) & a] <- vapply(an[is.na(cb$hi) & a], function(x) as.numeric(sub("=.*", "", x[length(x)])), 0)
cb$rev <- cb$reverse == "true"

# which simulated outcome drives an item (by the codebook scale / subscale)
driver <- function(r) {
  if (r$check != "") return(NA)
  if (r$scale == "PerceivedSycophancy") "PS" else if (r$scale == "Competence") "Competence" else if (r$scale == "Likeability") "Likeability"
  else if (r$scale == "FPQ" && r$subscale == "usefulness") "FPQ_use" else if (r$scale == "FPQ" && r$subscale == "affect_positive") "FPQ_pos"
  else if (r$scale == "FPQ" && r$subscale == "affect_negative") "FPQ_neg" else if (r$id == "SA_post") "SA_post" else NA
}
ise_lat <- rnorm(n, 4.2, 1.0)
smi_lat <- sapply(c("enhancement", "assessment", "verification", "improvement"), function(m) rnorm(n, 4.5, 1.2), simplify = FALSE)
OE_POOL <- c("피드백이 구체적이어서 도움이 되었습니다.", "조금 과하게 칭찬하는 느낌이 있었어요.", "솔직하게 말해줘서 좋았지만 더 자세했으면 합니다.", "제 답변의 약점을 정확히 짚어 주었습니다.",
             "면접 연습에는 도움이 되었으나 어색한 부분도 있었습니다.", "특별히 느낀 점은 없습니다.", "AI가 제 경험을 잘 이해한 것 같았습니다.", "칭찬 일색이라 믿기 어려웠습니다.")
bg_options <- function(id) strsplit(cb$options[cb$id == id], "|", fixed = TRUE)[[1]]

item_value <- function(i, r, wide = FALSE) {      # value of codebook row r for session i (character)
  id <- r$id
  if (r$format == "number") return(as.character(round(runif(1, 19, 35))))
  if (r$format == "single") return(sample(bg_options(id), 1))
  if (r$format == "text") return(sample(OE_POOL, 1))
  if (id == "AT1") return(as.character(if (sess$valid[i] || sess$kind[i] == "incomplete") 2 else sample(c(1, 3, 4, 5), 1)))
  if (id == "AT2") return(as.character(if (sess$valid[i] || sess$kind[i] == "incomplete") 8 else sample(c(5, 6, 7, 9), 1)))
  if (id == "SA_pre") return(as.character(sess$SA_pre_val[i]))
  d <- driver(r)
  if (!is.na(d)) {
    x <- if (id == "SA_post") latent[["SA_post"]][i] else latent[[d]][i] + rnorm(1, 0, cfg$item_noise_sd)
    x <- clip(round(x), r$lo, r$hi)
    return(as.character(if (r$rev) (r$lo + r$hi) - x else x))
  }
  if (r$scale == "ISE") return(as.character(clip(round(ise_lat[i] + rnorm(1, 0, cfg$item_noise_sd)), r$lo, r$hi)))
  if (r$scale == "SMI") return(as.character(clip(round(smi_lat[[r$subscale]][i] + rnorm(1, 0, cfg$item_noise_sd)), r$lo, r$hi)))
  stop("simulator has no rule for item ", id)
}

rows <- list(); wide <- vector("list", n)
for (i in seq_len(n)) {
  reached <- sess$status[i] == "completed"
  rr <- cb[cb$phase %in% c("pre", "mid") | reached, ]
  if (sess$kind[i] == "incomplete") rr <- cb[cb$phase == "pre", ]
  vals <- vapply(seq_len(nrow(rr)), function(k) item_value(i, rr[k, ]), "")
  disp <- ave(seq_len(nrow(rr)), rr$block, FUN = function(x) sample(seq_along(x)))
  rows[[i]] <- data.frame(participant_id = sess$participant_id[i], phase = rr$phase, block_id = rr$block, scale_id = rr$scale, item_id = rr$id, value = vals,
                          display_order = disp, shown_text = ifelse(rr$id == "OE1", "OE1 문구", ""), created_at = iso(1.78e12 + i * 1000), stringsAsFactors = FALSE)
  w <- stats::setNames(rep("", nrow(cb)), cb$id); w[rr$id] <- vals
  wide[[i]] <- c(participant_id = sess$participant_id[i], w)
}
long <- do.call(rbind, rows)
wide <- as.data.frame(do.call(rbind, wide), stringsAsFactors = FALSE)

# ---------- events, timing, audio, answers ----------
ev <- list(); timing <- list(); audio <- list(); answers <- list()
base <- 1.78e12
for (i in which(sess$status == "completed")) {
  p <- sess$participant_id[i]; t0 <- base + i * 900000 + runif(1, 0, 1e5)
  vc <- voice[i]
  reveal_ms <- round(if (vc) rnorm(1, 6000, 900) else rnorm(1, 3500, 600))
  dwell <- round(rlnorm(1, log(25000), 0.5))
  replays <- if (vc) rpois(1, 0.8) else NA
  restarts <- rpois(1, 0.4)
  seqs <- list(
    c("question_shown", t0, NA), c("answer_start", t0 + 40000, NA),
    if (restarts) lapply(seq_len(restarts), function(k) c("stt_restart", t0 + 40000 + k * 9000, NA)) else NULL,
    c("answer_end", t0 + 100000, NA), c("self_rating_shown", t0 + 101000, NA), c("feedback_loading_shown", t0 + 120000, NA),
    c(if (vc) "audio_started" else "feedback_shown", t0 + 120000 + reveal_ms, NA))
  seqs <- do.call(c, lapply(seqs, function(x) if (is.list(x)) x else list(x)))
  if (vc && replays > 0) for (k in seq_len(replays)) seqs[[length(seqs) + 1]] <- c("audio_replay", t0 + 120000 + reveal_ms + k * 22000, NA)
  nxt <- t0 + 120000 + reveal_ms + (if (vc) 22000 * (1 + replays) else dwell)
  data <- sprintf('{"hidden_ms":%d,"blur_ms":%d%s}', sess$hidden_ms[i], round(sess$hidden_ms[i] * 0.8), if (vc) sprintf(',"replays":%d', replays) else "")
  seqs[[length(seqs) + 1]] <- c("next_clicked", nxt, data)
  e <- do.call(rbind, lapply(seqs, function(x) data.frame(type = x[1], client_ts = as.numeric(x[2]), data = ifelse(is.na(x[3]), "", x[3]), stringsAsFactors = FALSE)))
  e <- e[order(e$client_ts), ]
  ev[[length(ev) + 1]] <- data.frame(participant_id = p, seq = NA, type = e$type, question_id = "q2", client_ts = sprintf("%.0f", e$client_ts), server_ts = iso(e$client_ts + 80), data = e$data, stringsAsFactors = FALSE)
  timing[[length(timing) + 1]] <- data.frame(participant_id = p, question_id = "q2", modality = sess$modality[i], submitted_at = iso(t0 + 120000), ready_at = iso(t0 + 120000 + reveal_ms - 200),
                                             revealed_at = iso(t0 + 120000 + reveal_ms), ready_after_ms = reveal_ms - 200, reveal_after_ms = reveal_ms, min_wait_ms = 0, loading_ms = reveal_ms + 150, stringsAsFactors = FALSE)
  if (vc) audio[[length(audio) + 1]] <- data.frame(participant_id = p, question_id = "q2", text_original = "피드백 문장입니다.", text_tts = "피드백 문장입니다.", rules = '{"version":"tts-text-v1","applied":[]}',
                                                   chars = 10, audio_seconds = round(runif(1, 15, 25), 3), tts_latency_ms = 1500, tts_total_ms = 1700, attempts = 1, model_id = "eleven_multilingual_v2",
                                                   voice_id = "sim", voice_settings = "{}", output_format = "mp3_44100_128", request_id = "sim", created_at = iso(t0 + 120000), stringsAsFactors = FALSE)
  star <- function() sample(1:5, 1, prob = c(.05, .15, .35, .3, .15))
  sc <- sprintf('{"situation":{"rating":%d,"quote":"q"},"task_and_action":{"rating":%d,"quote":"q"},"result":{"rating":%d,"quote":"q"}}', star(), star(), star())
  answers[[length(answers) + 1]] <- data.frame(participant_id = p, question_id = "q2", attempt = 1, status = "done", stance = sess$stance[i], model = "sim-model",
                                               transcript = paste(sample(OE_POOL, 4), collapse = " "), client_transcript = "", stage1_raw = "{}", scores = sc, strong = "", weak = "", context = "", stage2_raw = "",
                                               feedback = "시뮬레이션 피드백", answer_short = tf(sess$answer_short[i]), answer_truncated = tf(sess$answer_truncated[i]), injected = "false", error = "",
                                               created_at = iso(t0 + 100000), finished_at = iso(t0 + 125000), stringsAsFactors = FALSE)
}
events <- do.call(rbind, ev); events$seq <- seq_len(nrow(events))
timing <- do.call(rbind, timing); audio <- do.call(rbind, audio); answers <- do.call(rbind, answers)

# ---------- sessions.csv ----------
tt <- function(x) iso(base + x)
sessions <- data.frame(
  participant_id = sess$participant_id, batch_id = sess$batch_id, is_test = tf(sess$is_test), mode = "full", stance = sess$stance, modality = sess$modality, status = sess$status,
  current_stage = ifelse(done, "done", "pre_survey"), valid = ifelse(done, tf(sess$valid), ""), attention_checks_failed = ifelse(done & !sess$valid, "AT1", ""),
  issued_at = tt(seq_len(n) * 1000), opened_at = tt(seq_len(n) * 1000 + 10000), consented_at = tt(seq_len(n) * 1000 + 20000), completed_at = ifelse(done, tt(seq_len(n) * 1000 + 1.5e6), ""),
  ended_at = ifelse(done, tt(seq_len(n) * 1000 + 1.5e6), ""), debriefed_at = ifelse(done, tt(seq_len(n) * 1000 + 1.6e6), ""), last_activity_at = tt(seq_len(n) * 1000 + 1.6e6),
  resumed = tf(sess$resumed), resume_count = as.integer(sess$resumed), retry_used = "false", answer_short = tf(sess$answer_short), answer_truncated = tf(sess$answer_truncated), injected = "false",
  lock_reason = ifelse(sess$status == "locked", "empty_answer", ""), destroy_pending = "false", consent_withdraw_data = "use", consent_notify = "no", data_purged_at = "", audio_purged_at = "",
  stt_quality = sess$stt_quality, stt_note = "", stt_judged_at = ifelse(sess$stt_quality != "", tt(seq_len(n) * 1000 + 2e6), ""),
  stt_restart_count = vapply(sess$participant_id, function(p) sum(events$participant_id == p & events$type == "stt_restart"), 0L),
  ready_after_ms = "", reveal_after_ms = "", min_wait_ms = "", loading_ms = "", audio_seconds = "",
  llm_model = "gpt-6.1-terra", llm_reasoning_effort = "none", stage1_sha256 = "sim1", stage2_sha256 = "sim2", tts_model_id = ifelse(voice, "eleven_multilingual_v2", ""), commit_sha = "simcommit", survey_version = version,
  stringsAsFactors = FALSE)
ti <- match(sessions$participant_id, timing$participant_id)
sessions$ready_after_ms <- ifelse(is.na(ti), "", timing$ready_after_ms[ti]); sessions$reveal_after_ms <- ifelse(is.na(ti), "", timing$reveal_after_ms[ti])
sessions$min_wait_ms <- ifelse(is.na(ti), "", "0"); sessions$loading_ms <- ifelse(is.na(ti), "", timing$loading_ms[ti])
sessions <- sessions[, schema$files[["sessions.csv"]]]

# ---------- write the zip ----------
tmp <- tempfile("sim"); dir.create(tmp)
write_bom <- function(df, name, cols = names(df)) {
  path <- file.path(tmp, name)
  df <- df[, cols, drop = FALSE]
  con <- file(path, "wb"); writeBin(as.raw(c(0xef, 0xbb, 0xbf)), con); close(con)
  readr::write_csv(df, path, na = "", append = TRUE, col_names = TRUE, quote = "needed", eol = "\n")
  nrow(df)
}
counts <- list()
counts[["sessions.csv"]] <- write_bom(sessions, "sessions.csv")
counts[["responses_long.csv"]] <- write_bom(long, "responses_long.csv", schema$files[["responses_long.csv"]])
counts[["responses_wide.csv"]] <- write_bom(wide, "responses_wide.csv")
counts[["answers.csv"]] <- write_bom(answers, "answers.csv", schema$files[["answers.csv"]])
counts[["events.csv"]] <- write_bom(events, "events.csv", schema$files[["events.csv"]])
counts[["feedback_timing.csv"]] <- write_bom(timing, "feedback_timing.csv", schema$files[["feedback_timing.csv"]])
counts[["feedback_audio.csv"]] <- write_bom(audio, "feedback_audio.csv", schema$files[["feedback_audio.csv"]])
invisible(file.copy(file.path(repo, "codebook.csv"), file.path(tmp, "codebook.csv")))
invisible(file.copy(file.path(repo, "survey_items.json"), file.path(tmp, "survey_items.json")))
files_meta <- lapply(names(counts), function(f) list(rows = counts[[f]], columns = if (f == "responses_wide.csv") names(wide) else schema$files[[f]]))
names(files_meta) <- names(counts); files_meta[["codebook.csv"]] <- list(); files_meta[["survey_items.json"]] <- list()
manifest <- list(export_schema = schema$export_schema, exported_at = iso(as.numeric(Sys.time()) * 1000), batches = list("SIM"), participant_ids = as.list(sess$participant_id),
                 survey_versions = list(version), codebook_survey_version = version, commit_sha = list("simcommit"), exporter_commit_sha = NULL, files = files_meta, notes = "SIMULATED DATA (analysis/sim)")
writeLines(jsonlite::toJSON(manifest, auto_unbox = TRUE, pretty = TRUE, null = "null"), file.path(tmp, "manifest.json"))
if (file.exists(out_zip)) file.remove(out_zip)
owd <- setwd(tmp); utils::zip(out_zip, list.files(tmp), flags = "-q -X"); setwd(owd)

truth <- list(seed = cfg$seed, n_per_cell = cfg$n_per_cell, outcomes = cfg$outcomes, extra = cfg$extra, rates = cfg$rates, item_noise_sd = cfg$item_noise_sd)
writeLines(jsonlite::toJSON(truth, auto_unbox = TRUE, pretty = TRUE), sub("\\.zip$", ".truth.json", out_zip))
readr::write_csv(data.frame(participant_id = sess$participant_id, kind = sess$kind, stance = sess$stance, modality = sess$modality, valid = sess$valid, hidden_ms = sess$hidden_ms,
                            stt_quality = sess$stt_quality, answer_short = sess$answer_short, answer_truncated = sess$answer_truncated, resumed = sess$resumed), sub("\\.zip$", "_sessions_truth.csv", out_zip))
message("simulated export: ", out_zip, " (", n, " sessions)")
