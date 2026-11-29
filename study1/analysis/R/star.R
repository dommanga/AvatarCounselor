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
