# 7a.11 Qualitative coding files. The sheet holds only a random coding id, the item and the response text: no participant id,
# no condition, no feedback text. The key (coding id -> participant, condition) stays in analysis/private/ (gitignored).

make_coding_files <- function(zip_path, cfg, private_dir, google = FALSE, stamp = format(Sys.time(), "%Y%m%d-%H%M%S")) {
  ids <- analysis_ids(zip_path, cfg)
  rl <- read_export(zip_path, "responses_long.csv")$responses_long
  items <- unlist(cfg$qualitative$items)
  r <- rl[rl$item_id %in% items & nzchar(trimws(rl$value)), c("participant_id", "item_id", "value")]
  if (isTRUE(cfg$qualitative$analysis_sample_only)) r <- r[r$participant_id %in% ids$participant_id, ]
  if (!nrow(r)) stop("no open-ended responses to code")
  r$coding_id <- random_ids(nrow(r), "C", cfg$qualitative$seed)
  key <- merge(r[, c("coding_id", "participant_id", "item_id")], ids[, c("participant_id", "stance", "modality")], by = "participant_id")
  dir <- file.path(private_dir, paste0("coding-", stamp)); dir.create(dir, recursive = TRUE, showWarnings = FALSE)
  utils::write.csv(key, file.path(dir, "coding_key.csv"), row.names = FALSE, fileEncoding = "UTF-8")
  made <- list()
  for (k in seq_len(cfg$qualitative$raters %||% 1)) {
    set.seed(cfg$qualitative$seed + k)
    df <- r[sample(nrow(r)), ]
    sheet <- data.frame(coding_id = df$coding_id, item = df$item_id, response = df$value, code = "", memo = "", stringsAsFactors = FALSE)
    f <- write_xlsx_sheet(sheet, file.path(dir, sprintf("coding_rater%d.xlsx", k)), widths = c(12, 8, 80, 20, 40))
    url <- if (google) write_google_sheet(sheet, sprintf("Study1 coding rater%d %s", k, stamp)) else NA_character_
    made[[k]] <- data.frame(rater = k, xlsx = f, google_url = url)
  }
  m <- do.call(rbind, made); utils::write.csv(m, file.path(dir, "files.csv"), row.names = FALSE)
  list(dir = dir, key = file.path(dir, "coding_key.csv"), files = m, n = nrow(r))
}

# sources: one xlsx path / Google URL per rater, in rater order
read_coding_files <- function(sources, key_path, out_dir) {
  key <- utils::read.csv(key_path, stringsAsFactors = FALSE, colClasses = "character", fileEncoding = "UTF-8")
  per <- lapply(seq_along(sources), function(k) {
    s <- read_sheet_any(sources[k]); s$code <- trimws(as.character(s$code))
    s <- s[nzchar(s$code), c("coding_id", "item", "code")]; names(s)[3] <- paste0("code_r", k); s
  })
  merged <- Reduce(function(a, b) merge(a, b, by = c("coding_id", "item"), all = TRUE), per)
  merged <- merge(merged, key[, c("coding_id", "participant_id", "stance", "modality")], by = "coding_id")
  dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
  utils::write.csv(merged, file.path(out_dir, "coding_merged.csv"), row.names = FALSE, fileEncoding = "UTF-8")
  code1 <- merged$code_r1
  freq <- as.data.frame(table(item = merged$item[!is.na(code1)], stance = merged$stance[!is.na(code1)], modality = merged$modality[!is.na(code1)], code = code1[!is.na(code1)]), stringsAsFactors = FALSE)
  names(freq)[5] <- "n"; freq <- freq[freq$n > 0, ]
  utils::write.csv(freq, file.path(out_dir, "code_frequencies_by_condition.csv"), row.names = FALSE, fileEncoding = "UTF-8")
  agree <- NULL
  if (length(sources) >= 2) {
    both <- merged[!is.na(merged$code_r1) & !is.na(merged$code_r2), ]
    agree <- do.call(rbind, lapply(c(sort(unique(both$item)), "all"), function(it) {
      g <- if (it == "all") both else both[both$item == it, ]
      k <- if (nrow(g) > 1) irr::kappa2(g[, c("code_r1", "code_r2")])$value else NA_real_
      data.frame(item = it, n = nrow(g), percent_agreement = 100 * mean(g$code_r1 == g$code_r2), cohens_kappa = k)
    }))
    utils::write.csv(agree, file.path(out_dir, "interrater_agreement.csv"), row.names = FALSE)
  }
  list(merged = merged, freq = freq, agreement = agree)
}
