# Exclusion variables, flags and the flow chart. Only session-level process variables are used here, never survey scores.

# Per participant: hidden-tab time on the feedback screen, replays, time on the feedback screen, submit -> reveal.
# events: export events.csv (all character), timing: feedback_timing.csv
behavior_from_events <- function(events, timing, question = "q2") {
  ev <- events[events$question_id == question & events$type %in% c("feedback_shown", "audio_started", "next_clicked"), ]
  ev$client_ts <- suppressWarnings(as.numeric(ev$client_ts))
  data_of <- function(s) tryCatch(jsonlite::fromJSON(s), error = function(e) list())
  ids <- unique(events$participant_id)
  rows <- lapply(ids, function(p) {
    e <- ev[ev$participant_id == p, ]
    shown <- e[e$type %in% c("feedback_shown", "audio_started"), ]
    nxt <- e[e$type == "next_clicked", ]
    if (!nrow(nxt)) return(data.frame(participant_id = p, hidden_ms = NA_real_, replays = NA_real_, dwell_ms = NA_real_))
    last <- nxt[nrow(nxt), ]
    d <- data_of(last$data)
    data.frame(participant_id = p, hidden_ms = as.numeric(d$hidden_ms %||% NA), replays = as.numeric(d$replays %||% NA),
               dwell_ms = if (nrow(shown)) last$client_ts - min(shown$client_ts) else NA_real_)
  })
  b <- do.call(rbind, rows)
  t <- timing[timing$question_id == question, c("participant_id", "reveal_after_ms", "ready_after_ms")]
  t$reveal_after_ms <- suppressWarnings(as.numeric(t$reveal_after_ms)); t$ready_after_ms <- suppressWarnings(as.numeric(t$ready_after_ms))
  merge(b, t, by = "participant_id", all.x = TRUE)
}

# -> one row per exported session with the base-inclusion flags and every exclusion flag (TRUE = would be excluded)
session_flags <- function(sessions, behavior, cfg) {
  s <- sessions
  d <- data.frame(participant_id = s$participant_id, batch_id = s$batch_id, stance = s$stance, modality = s$modality, stringsAsFactors = FALSE)
  d$not_completed <- s$status != "completed"
  d$invalid <- !as_flag(s$valid)
  d$is_test <- as_flag(s$is_test)
  d$stt_severe <- s$stt_quality == "severe"
  d$answer_short <- as_flag(s$answer_short)
  d$answer_truncated <- as_flag(s$answer_truncated)
  d$resumed <- as_flag(s$resumed)
  b <- behavior[match(s$participant_id, behavior$participant_id), ]
  thr <- (cfg$exclusions$tab_hidden_feedback$threshold_seconds %||% 60) * 1000
  d$hidden_ms <- b$hidden_ms
  d$tab_hidden_feedback <- !is.na(b$hidden_ms) & b$hidden_ms >= thr
  d
}

BASE_STEPS <- c(not_completed = "completed가 아님", invalid = "주의 점검 실패 (valid=false)", is_test = "테스트 세션")

base_keep <- function(flags, cfg) {
  keep <- rep(TRUE, nrow(flags))
  if (isTRUE(cfg$inclusion$require_completed)) keep <- keep & !flags$not_completed
  if (isTRUE(cfg$inclusion$require_valid)) keep <- keep & !flags$invalid
  if (isTRUE(cfg$inclusion$exclude_test)) keep <- keep & !flags$is_test
  keep
}

enabled_criteria <- function(cfg) names(Filter(function(x) isTRUE(x$enabled), cfg$exclusions))

# Who is analysed when exactly the criteria in `use` are applied (on top of the base inclusion)
included <- function(flags, cfg, use = enabled_criteria(cfg)) {
  keep <- base_keep(flags, cfg)
  for (cr in use) keep <- keep & !flags[[cr]]
  keep
}

# Sequential counts (order of config.yml) and overlap counts (each criterion on the base-eligible sessions)
exclusion_flow <- function(flags, cfg) {
  rows <- list(data.frame(step = "내보낸 세션", removed = NA_integer_, remaining = nrow(flags)))
  keep <- rep(TRUE, nrow(flags))
  base <- c(not_completed = isTRUE(cfg$inclusion$require_completed), invalid = isTRUE(cfg$inclusion$require_valid), is_test = isTRUE(cfg$inclusion$exclude_test))
  for (nm in names(base)[base]) {
    hit <- keep & flags[[nm]]
    keep <- keep & !flags[[nm]]
    rows[[length(rows) + 1]] <- data.frame(step = BASE_STEPS[[nm]], removed = sum(hit), remaining = sum(keep))
  }
  eligible <- keep
  rows[[length(rows) + 1]] <- data.frame(step = "기본 포함 조건 충족", removed = NA_integer_, remaining = sum(eligible))
  for (cr in enabled_criteria(cfg)) {
    hit <- keep & flags[[cr]]
    keep <- keep & !flags[[cr]]
    rows[[length(rows) + 1]] <- data.frame(step = cfg$exclusions[[cr]]$label, removed = sum(hit), remaining = sum(keep))
  }
  rows[[length(rows) + 1]] <- data.frame(step = "분석 대상", removed = NA_integer_, remaining = sum(keep))
  seq_tab <- do.call(rbind, rows)

  crit <- names(cfg$exclusions)
  ov <- data.frame(criterion = crit, label = vapply(cfg$exclusions, function(x) x$label, ""), enabled = vapply(cfg$exclusions, function(x) isTRUE(x$enabled), TRUE),
                   flagged = vapply(crit, function(cr) sum(eligible & flags[[cr]]), 0L),
                   flagged_only_this = vapply(crit, function(cr) sum(eligible & flags[[cr]] & rowSums(as.matrix(flags[, setdiff(crit, cr), drop = FALSE])) == 0), 0L),
                   row.names = NULL)
  pair <- outer(crit, crit, Vectorize(function(a, b) sum(eligible & flags[[a]] & flags[[b]])))
  dimnames(pair) <- list(crit, crit)
  multi <- sum(eligible & rowSums(as.matrix(flags[, crit, drop = FALSE])) >= 2)
  list(sequential = seq_tab, overlap = ov, pairs = cbind(criterion = rownames(pair), as.data.frame(pair, row.names = NULL)), multi = multi, eligible = sum(eligible))
}
