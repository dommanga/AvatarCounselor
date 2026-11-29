# Reliability of the multi-item scales (on reverse-coded items, analysed sample). 3+ items: alpha and omega (total) with CIs and
# corrected item-total correlations. Two-item scales: inter-item r, Spearman-Brown and alpha.

alpha_ci <- function(m, level) {
  a <- suppressWarnings(psych::alpha(m, check.keys = FALSE, warnings = FALSE))
  n <- nrow(m); k <- ncol(m); al <- a$total$raw_alpha
  # Feldt's F interval
  lo <- 1 - (1 - al) * stats::qf(1 - (1 - level) / 2, n - 1, (n - 1) * (k - 1))
  hi <- 1 - (1 - al) * stats::qf((1 - level) / 2, n - 1, (n - 1) * (k - 1))
  list(alpha = al, lo = lo, hi = hi, r_drop = a$item.stats$r.drop)
}

# omega total from a one-factor model; CI by bootstrap (percentile)
omega_total <- function(m) {
  f <- suppressWarnings(psych::fa(m, nfactors = 1, fm = "ml", warnings = FALSE))
  l <- as.numeric(f$loadings); u <- 1 - l^2
  sum(l)^2 / (sum(l)^2 + sum(u))
}
omega_ci <- function(m, level, B = 500, seed = 1) {
  set.seed(seed)
  est <- tryCatch(omega_total(m), error = function(e) NA_real_)
  bs <- replicate(B, tryCatch(omega_total(m[sample.int(nrow(m), replace = TRUE), , drop = FALSE]), error = function(e) NA_real_))
  q <- stats::quantile(bs, c((1 - level) / 2, 1 - (1 - level) / 2), na.rm = TRUE)
  list(omega = est, lo = unname(q[1]), hi = unname(q[2]))
}

reliability_tables <- function(items, rev_wide, cfg, B = cfg$reliability$omega_bootstrap %||% 500) {
  level <- cfg$models$ci_level
  multi <- list(); itemtot <- list(); pairs <- list()
  for (nm in names(items)) {
    cols <- items[[nm]]
    if (length(cols) < 2) next
    m <- as.matrix(rev_wide[, cols, drop = FALSE]); m <- m[stats::complete.cases(m), , drop = FALSE]
    lab <- cfg$scales[[nm]]$label
    if (length(cols) >= cfg$reliability$min_items_for_omega) {
      a <- alpha_ci(m, level); o <- omega_ci(m, level, B)
      multi[[nm]] <- data.frame(scale = nm, label = lab, k = length(cols), n = nrow(m), alpha = a$alpha, alpha_lo = a$lo, alpha_hi = a$hi,
                                omega = o$omega, omega_lo = o$lo, omega_hi = o$hi)
      itemtot[[nm]] <- data.frame(scale = nm, item = cols, item_total_r = a$r_drop)
    } else {
      r <- stats::cor(m[, 1], m[, 2])
      pairs[[nm]] <- data.frame(scale = nm, label = lab, items = paste(cols, collapse = ", "), n = nrow(m), r = r, spearman_brown = 2 * r / (1 + r),
                                alpha = psych::alpha(m, check.keys = FALSE, warnings = FALSE)$total$raw_alpha)
    }
  }
  list(multi = do.call(rbind, multi), item_total = do.call(rbind, itemtot), pairs = do.call(rbind, pairs))
}
