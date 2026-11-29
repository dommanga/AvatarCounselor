# 7a.11 Qualitative coding files. A response can get several codes. The sheet holds only a random coding id, the item and the response text:
# no participant id, no condition, no feedback text. The key (coding id -> participant, condition) stays in analysis/private/ (gitignored).
#   tab "coding":   coding_id | item | response | codes (comma-separated codes of the codebook) | memo
#   tab "codebook": code | description          (the researcher fills it before coding starts)

CODE_SPLIT <- "[,，;、]"
split_codes <- function(x) {
  x <- ifelse(is.na(x), "", as.character(x))
  lapply(strsplit(x, CODE_SPLIT), function(v) { v <- trimws(v); unique(v[nzchar(v)]) })
}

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
  start <- unlist(cfg$qualitative$codebook) %||% character(0)
  codebook <- data.frame(code = c(start, rep("", max(0, 12 - length(start)))), description = "", stringsAsFactors = FALSE)
  made <- list()
  for (k in seq_len(cfg$qualitative$raters %||% 1)) {
    set.seed(cfg$qualitative$seed + k)
    df <- r[sample(nrow(r)), ]
    sheet <- data.frame(coding_id = df$coding_id, item = df$item_id, response = df$value, codes = "", memo = "", stringsAsFactors = FALSE)
    book <- list(coding = sheet, codebook = codebook)
    f <- write_xlsx_book(book, file.path(dir, sprintf("coding_rater%d.xlsx", k)), widths = list(coding = c(12, 8, 80, 28, 40), codebook = c(24, 60)))
    g <- if (google) write_google_sheet(book, sprintf("Study1 coding rater%d %s", k, stamp), cfg) else list(url = NA_character_, moved = NA)
    made[[k]] <- data.frame(rater = k, xlsx = f, google_url = g$url, in_folder = g$moved)
  }
  m <- do.call(rbind, made); utils::write.csv(m, file.path(dir, "files.csv"), row.names = FALSE)
  list(dir = dir, key = file.path(dir, "coding_key.csv"), files = m, n = nrow(r))
}

kappa_binary <- function(a, b) {
  n <- length(a); po <- mean(a == b)
  pe <- mean(a == 1) * mean(b == 1) + mean(a == 0) * mean(b == 0)
  if (n == 0 || pe >= 1) return(NA_real_)
  (po - pe) / (1 - pe)
}

# per-code agreement of two raters on inclusion (0/1) over the same responses, and a summary over codes
agreement_by_code <- function(inc1, inc2) {
  codes <- intersect(colnames(inc1), colnames(inc2))
  by <- do.call(rbind, lapply(codes, function(cd) data.frame(code = cd, n_responses = nrow(inc1), pct_agreement = 100 * mean(inc1[, cd] == inc2[, cd]),
                                                           n_rater1 = sum(inc1[, cd]), n_rater2 = sum(inc2[, cd]), cohens_kappa = kappa_binary(inc1[, cd], inc2[, cd]))))
  k <- by$cohens_kappa[!is.na(by$cohens_kappa)]
  pooled <- kappa_binary(as.vector(inc1[, codes, drop = FALSE]), as.vector(inc2[, codes, drop = FALSE]))
  list(by_code = by, summary = data.frame(n_responses = nrow(inc1), n_codes = length(codes), n_codes_with_kappa = length(k), mean_kappa = mean(k), median_kappa = stats::median(k), min_kappa = min(k), max_kappa = max(k),
                                          pooled_kappa_all_cells = pooled, pooled_pct_agreement = 100 * mean(as.vector(inc1[, codes, drop = FALSE]) == as.vector(inc2[, codes, drop = FALSE]))))
}

# sources: one xlsx path / Google URL per rater, in rater order. -> inclusion table (response x code), frequencies, agreement
read_coding_files <- function(sources, key_path, out_dir, cfg = NULL) {
  key <- utils::read.csv(key_path, stringsAsFactors = FALSE, colClasses = "character", fileEncoding = "UTF-8")
  sheets <- lapply(sources, read_sheet_any, sheet = "coding", cfg = cfg)
  books <- lapply(sources, read_sheet_any, sheet = "codebook", cfg = cfg, required = FALSE)
  book_codes <- unique(trimws(unlist(lapply(books, function(b) if (!is.null(b)) b$code))))
  book_codes <- book_codes[!is.na(book_codes) & nzchar(book_codes)]
  parsed <- lapply(sheets, function(s) { s$.codes <- split_codes(s$codes); s })
  used <- unique(unlist(lapply(parsed, function(s) unlist(s$.codes))))
  unknown <- setdiff(used, book_codes)
  if (length(book_codes) && length(unknown)) warning("codes that are not in the codebook sheet: ", paste(unknown, collapse = ", "), call. = FALSE)
  codes <- c(book_codes, setdiff(used, book_codes))
  if (!length(codes)) stop("no codes were entered")
  ids <- Reduce(intersect, lapply(parsed, function(s) s$coding_id))
  inc <- lapply(parsed, function(s) {                                  # response x code matrix of 0/1, same row order for all raters
    s <- s[match(ids, s$coding_id), ]
    m <- vapply(codes, function(cd) as.integer(vapply(s$.codes, function(v) cd %in% v, TRUE)), integer(nrow(s)))
    matrix(m, nrow = nrow(s), dimnames = list(ids, codes))
  })
  info <- merge(data.frame(coding_id = ids, stringsAsFactors = FALSE), key, by = "coding_id")
  names(info)[names(info) == "item_id"] <- "item"
  long <- do.call(rbind, lapply(seq_along(inc), function(k) {
    m <- inc[[k]][info$coding_id, , drop = FALSE]
    data.frame(rater = k, coding_id = rep(info$coding_id, ncol(m)), participant_id = rep(info$participant_id, ncol(m)), item = rep(info$item, ncol(m)), stance = rep(info$stance, ncol(m)),
               modality = rep(info$modality, ncol(m)), code = rep(colnames(m), each = nrow(m)), included = as.vector(m), stringsAsFactors = FALSE)
  }))
  dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
  utils::write.csv(long, file.path(out_dir, "coding_inclusion_long.csv"), row.names = FALSE, fileEncoding = "UTF-8")

  # per condition: respondents (participants) who used the code at least once, and their share of the respondents of that item / of all items
  freq_one <- function(g, label) {
    resp <- unique(g[, c("participant_id", "stance", "modality")])
    n_resp <- as.data.frame(table(stance = resp$stance, modality = resp$modality), stringsAsFactors = FALSE); names(n_resp)[3] <- "n_respondents"
    any_code <- aggregate(included ~ participant_id + stance + modality + code, g, max)
    n_code <- aggregate(included ~ stance + modality + code, any_code, sum); names(n_code)[4] <- "n_with_code"
    out <- merge(n_code, n_resp, by = c("stance", "modality")); out$pct <- 100 * out$n_with_code / out$n_respondents
    cbind(item = label, out)
  }
  freq <- do.call(rbind, lapply(seq_along(inc), function(k) {
    g <- long[long$rater == k, ]
    res <- c(lapply(sort(unique(g$item)), function(it) freq_one(g[g$item == it, ], it)), list(freq_one(g, "all")))
    cbind(rater = k, do.call(rbind, res))
  }))
  utils::write.csv(freq, file.path(out_dir, "code_frequencies_by_condition.csv"), row.names = FALSE, fileEncoding = "UTF-8")
  agree <- NULL
  if (length(sources) >= 2) {
    agree <- agreement_by_code(inc[[1]], inc[[2]])
    utils::write.csv(agree$by_code, file.path(out_dir, "interrater_agreement_by_code.csv"), row.names = FALSE)
    utils::write.csv(agree$summary, file.path(out_dir, "interrater_agreement_summary.csv"), row.names = FALSE)
  }
  list(long = long, freq = freq, agreement = agree, summary = data.frame(n_responses = length(ids), n_codes = length(codes), codes = paste(codes, collapse = ", ")))
}
