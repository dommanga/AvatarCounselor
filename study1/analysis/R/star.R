# 7a.12 STAR agreement. A simple random sample of answers is rated by humans (S, TA, R on 1-5); the LLM scores come from the export.
# The rating sheet has no LLM score. Key (rating id -> participant) stays in analysis/private/.

make_star_files <- function(zip_path, cfg, private_dir, google = FALSE, stamp = format(Sys.time(), "%Y%m%d-%H%M%S")) {
  ids <- analysis_ids(zip_path, cfg)
  a <- read_export(zip_path, "answers.csv")$answers
  a <- a[a$question_id == "q2" & a$status == "done" & a$participant_id %in% ids$participant_id & nzchar(trimws(a$transcript)), ]
  n <- min(cfg$star$n_answers, nrow(a))
  set.seed(cfg$star$seed)
  pick <- a[sample(nrow(a), n), ]                                   # simple random sample, fixed seed
  rid <- random_ids(n, "R", cfg$star$seed)
  key <- data.frame(rating_id = rid, participant_id = pick$participant_id, stringsAsFactors = FALSE)
  dir <- file.path(private_dir, paste0("star-", stamp)); dir.create(dir, recursive = TRUE, showWarnings = FALSE)
  utils::write.csv(key, file.path(dir, "star_key.csv"), row.names = FALSE, fileEncoding = "UTF-8")
  made <- list()
  for (k in seq_len(cfg$star$raters %||% 1)) {
    set.seed(cfg$star$seed + k)
    o <- sample(n)
    sheet <- data.frame(rating_id = rid[o], transcript = pick$transcript[o], S = NA_integer_, TA = NA_integer_, R = NA_integer_, memo = "", stringsAsFactors = FALSE)
    f <- write_xlsx_book(list(rating = sheet), file.path(dir, sprintf("star_rater%d.xlsx", k)), widths = list(rating = c(12, 90, 6, 6, 6, 40)), dropdown = list(sheet = "rating", cols = 3:5, values = 1:5))
    g <- if (google) write_google_sheet(list(rating = transform(sheet, S = "", TA = "", R = "")), sprintf("Study1 STAR rater%d %s", k, stamp), cfg, dropdown = list(sheet = "rating", cols = 3:5, values = as.character(1:5))) else list(url = NA_character_, moved = NA)
    made[[k]] <- data.frame(rater = k, xlsx = f, google_url = g$url, in_folder = g$moved)
  }
  m <- do.call(rbind, made); utils::write.csv(m, file.path(dir, "files.csv"), row.names = FALSE)
  list(dir = dir, key = file.path(dir, "star_key.csv"), files = m, n = n)
}

llm_star_scores <- function(answers) {
  parse <- function(s) { x <- tryCatch(jsonlite::fromJSON(s), error = function(e) NULL); c(S = x$situation$rating %||% NA, TA = x$task_and_action$rating %||% NA, R = x$result$rating %||% NA) }
  m <- t(vapply(answers$scores, parse, c(S = 0, TA = 0, R = 0)))
  data.frame(participant_id = answers$participant_id, m, row.names = NULL)
}

agree_row <- function(x, y, label, element) {
  ok <- stats::complete.cases(x, y); x <- x[ok]; y <- y[ok]
  m <- cbind(x, y)
  data.frame(comparison = label, element = element, n = length(x),
             weighted_kappa_quadratic = if (length(x) > 1) irr::kappa2(m, weight = "squared")$value else NA_real_,
             icc_agreement_single = if (length(x) > 2) irr::icc(m, model = "twoway", type = "agreement", unit = "single")$value else NA_real_,
             pearson_r = if (length(x) > 2) stats::cor(x, y) else NA_real_)
}

read_star_files <- function(sources, key_path, zip_path, out_dir, cfg = NULL) {
  key <- utils::read.csv(key_path, stringsAsFactors = FALSE, colClasses = "character", fileEncoding = "UTF-8")
  a <- read_export(zip_path, "answers.csv")$answers
  llm <- llm_star_scores(a[a$question_id == "q2" & a$status == "done", ])
  hum <- lapply(seq_along(sources), function(k) {
    s <- read_sheet_any(sources[k], "rating", cfg); s <- s[, c("rating_id", "S", "TA", "R")]
    for (e in c("S", "TA", "R")) s[[e]] <- suppressWarnings(as.numeric(s[[e]]))
    merge(s, key, by = "rating_id")
  })
  rows <- list()
  for (e in c("S", "TA", "R")) {
    for (k in seq_along(hum)) {
      m <- merge(hum[[k]][, c("participant_id", e)], llm[, c("participant_id", e)], by = "participant_id", suffixes = c("_h", "_l"))
      rows[[length(rows) + 1]] <- agree_row(m[[paste0(e, "_h")]], m[[paste0(e, "_l")]], sprintf("rater%d vs LLM", k), e)
    }
    if (length(hum) >= 2) {
      m <- merge(hum[[1]][, c("participant_id", e)], hum[[2]][, c("participant_id", e)], by = "participant_id", suffixes = c("_1", "_2"))
      rows[[length(rows) + 1]] <- agree_row(m[[paste0(e, "_1")]], m[[paste0(e, "_2")]], "rater1 vs rater2", e)
    }
  }
  out <- do.call(rbind, rows)
  dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
  utils::write.csv(out, file.path(out_dir, "star_agreement.csv"), row.names = FALSE)
  out
}

# ---- Prompt calibration (Phase 7b-1): the researcher rates a fixed set of Q2 answers in the same sheet format as the STAR sheet.
# The sheet carries no model score and no hint about where an answer came from. The key (rating id -> answer id) stays in private/.
# rubric: optional csv (element, score, prompt_en, summary_ko) shown as the first tab; with `prompt` (a stage1.md) every prompt_en
# row must appear in that prompt, so the tab cannot drift from the text the model gets.
make_calibration_files <- function(set_path, cfg, private_dir, google = FALSE, seed = 7101, stamp = format(Sys.time(), "%Y%m%d-%H%M%S"),
                                   rubric = NULL, prompt = NULL, label = "Q2 calibration", prefix = "calib") {
  set <- jsonlite::fromJSON(set_path, simplifyDataFrame = TRUE)$answers
  n <- nrow(set)
  rid <- random_ids(n, "R", seed)
  key <- data.frame(rating_id = rid, answer_id = set$id, stringsAsFactors = FALSE)
  dir <- file.path(private_dir, paste0(prefix, "-", stamp)); dir.create(dir, recursive = TRUE, showWarnings = FALSE)
  utils::write.csv(key, file.path(dir, "calib_key.csv"), row.names = FALSE, fileEncoding = "UTF-8")
  set.seed(seed + 1); o <- sample(n)                                  # sheet order differs from the set's order (corpus first, new last)
  sheet <- data.frame(rating_id = rid[o], transcript = set$transcript[o], S = NA_integer_, TA = NA_integer_, R = NA_integer_, memo = "", stringsAsFactors = FALSE)
  book <- list(rating = sheet); widths <- list(rating = c(12, 90, 6, 6, 6, 40))
  if (!is.null(rubric)) {
    rb <- utils::read.csv(rubric, stringsAsFactors = FALSE, colClasses = "character", fileEncoding = "UTF-8")
    if (!is.null(prompt)) {
      norm <- function(x) gsub("\\s+", " ", trimws(x))
      p <- norm(paste(readLines(prompt, encoding = "UTF-8", warn = FALSE), collapse = " "))
      miss <- rb$prompt_en[!vapply(norm(rb$prompt_en), function(x) grepl(x, p, fixed = TRUE), TRUE)]
      if (length(miss)) stop("루브릭 표의 영어 문장 ", length(miss), "개가 프롬프트(", prompt, ")에 없습니다: ", substr(miss[1], 1, 60), " ...")
    }
    rb <- data.frame(`요소` = rb$element, `점수` = rb$score, `한국어 요약` = rb$summary_ko, `프롬프트 원문 (영어)` = rb$prompt_en, check.names = FALSE, stringsAsFactors = FALSE)
    book <- c(list(rubric = rb), book); widths$rubric <- c(16, 6, 60, 70)
  }
  f <- write_xlsx_book(book, file.path(dir, "calib_rater1.xlsx"), widths = widths, dropdown = list(sheet = "rating", cols = 3:5, values = 1:5))
  gbook <- book; gbook$rating <- transform(sheet, S = "", TA = "", R = "")
  g <- if (google) write_google_sheet(gbook, sprintf("Study1 %s rater1 %s", label, stamp), cfg, dropdown = list(sheet = "rating", cols = 3:5, values = as.character(1:5))) else list(url = NA_character_, moved = NA)
  files <- data.frame(xlsx = f, google_url = g$url, in_folder = g$moved)
  utils::write.csv(files, file.path(dir, "files.csv"), row.names = FALSE)
  list(dir = dir, key = file.path(dir, "calib_key.csv"), files = files, n = n)
}

# Pilot answers for the out-of-sample check: every finished Q2 answer of the export (optionally one batch), written as a rating set
# (answer id = participant_id) into private/, since it is participant data. -> path of the set json.
# The pilot runs in short mode; those sessions are in the export of their batch (npm run export -- --batch <pilot batch>).
pilot_rating_set <- function(zip_path, private_dir, batch = NULL, stamp = format(Sys.time(), "%Y%m%d-%H%M%S")) {
  t <- read_export(zip_path, c("answers.csv", "sessions.csv"))
  if (!"mode" %in% names(t$sessions) || !any(t$sessions$mode == "short")) message("이 export에는 짧은 모드 세션이 없습니다. 파일럿 답변은 파일럿 배치를 npm run export -- --batch <배치> 로 내보낸 zip에 들어 있습니다.")
  a <- t$answers[t$answers$question_id == "q2" & t$answers$status == "done" & nzchar(trimws(t$answers$transcript)), ]
  if (!is.null(batch)) a <- a[a$participant_id %in% t$sessions$participant_id[t$sessions$batch_id == batch], ]
  if (!nrow(a)) stop("export에 완료된 Q2 답변이 없습니다", if (!is.null(batch)) paste0(" (batch ", batch, ")"), ".")
  dir <- file.path(private_dir, paste0("pilotset-", stamp)); dir.create(dir, recursive = TRUE, showWarnings = FALSE)
  out <- file.path(dir, "pilot_rating_set.json")
  jsonlite::write_json(list(question = "q2", note = "Pilot Q2 answers for the out-of-sample rubric check (participant data, keep private).",
                            answers = data.frame(id = a$participant_id, source = "pilot", transcript = a$transcript)), out, auto_unbox = TRUE, pretty = TRUE)
  out
}

# -> data.frame(answer_id, S, TA, R) written to `out`; stops when a score is missing or not an integer 1-5.
read_calibration_file <- function(source, key_path, out, cfg = NULL) {
  key <- utils::read.csv(key_path, stringsAsFactors = FALSE, colClasses = "character", fileEncoding = "UTF-8")
  s <- read_sheet_any(source, "rating", cfg)[, c("rating_id", "S", "TA", "R")]
  for (e in c("S", "TA", "R")) s[[e]] <- suppressWarnings(as.numeric(s[[e]]))
  m <- merge(s, key, by = "rating_id")
  if (nrow(m) != nrow(key)) stop("평정 시트의 rating_id가 키 파일과 맞지 않습니다 (", nrow(m), "/", nrow(key), "행 일치).")
  bad <- m$answer_id[!stats::complete.cases(m[, c("S", "TA", "R")]) | !(m$S %in% 1:5 & m$TA %in% 1:5 & m$R %in% 1:5)]
  if (length(bad)) stop("점수가 비었거나 1–5 정수가 아닌 행이 있습니다 (", length(bad), "개). 시트에서 S, TA, R을 모두 채워 주세요.")
  res <- m[order(m$answer_id), c("answer_id", "S", "TA", "R")]
  dir.create(dirname(out), recursive = TRUE, showWarnings = FALSE)
  utils::write.csv(res, out, row.names = FALSE, fileEncoding = "UTF-8")
  res
}
