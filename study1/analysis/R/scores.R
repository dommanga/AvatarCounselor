# Item -> scale scores. Raw answers stay as they are; reverse coding applies only to codebook items with reverse = true:
# reversed = (range_min + range_max) - raw.

scored_items <- function(codebook) codebook[!is.na(codebook$range_min) & codebook$check == "" & codebook$format %in% c("likert", "semantic", "number") &
                                              codebook$scale != "background", ]

# -> wide data frame: participant_id + one raw numeric column per scored item
items_raw_wide <- function(responses_long, codebook) {
  it <- scored_items(codebook)
  r <- responses_long[responses_long$item_id %in% it$id, c("participant_id", "item_id", "value")]
  r$value <- suppressWarnings(as.numeric(r$value))
  w <- tidyr::pivot_wider(r, names_from = item_id, values_from = value)
  w[, c("participant_id", intersect(it$id, names(w)))]
}

reverse_items <- function(raw, codebook) {
  rev <- codebook[codebook$reverse & codebook$id %in% names(raw), ]
  out <- raw
  for (i in seq_len(nrow(rev))) out[[rev$id[i]]] <- (rev$range_min[i] + rev$range_max[i]) - raw[[rev$id[i]]]
  out
}

# Item ids of a scale definition from config.yml
scale_items <- function(def, codebook) {
  if (!is.null(def$items)) return(unlist(def$items))
  it <- scored_items(codebook)
  it <- it[it$scale == def$scale & (is.null(def$subscale) | it$subscale == (def$subscale %||% "")), ]
  it$id
}

# -> list(items = scale -> item ids, scores = participant_id + one column per scale)
compute_scores <- function(responses_long, codebook, cfg) {
  raw <- items_raw_wide(responses_long, codebook)
  rev <- reverse_items(raw, codebook)
  items <- lapply(cfg$scales, scale_items, codebook = codebook)
  for (nm in names(items)) if (!length(items[[nm]])) stop("scale ", nm, " matches no codebook item")
  scores <- data.frame(participant_id = raw$participant_id, stringsAsFactors = FALSE)
  for (nm in names(items)) {
    m <- as.matrix(rev[, items[[nm]], drop = FALSE])
    scores[[nm]] <- ifelse(rowSums(is.na(m)) == 0, rowMeans(m), NA_real_)   # all items answered
  }
  list(items = items, scores = scores, raw = raw, reversed = rev)
}
