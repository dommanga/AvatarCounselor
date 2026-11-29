# Analysis data frame, cell descriptives, figures, sample description / randomization check.

cell_factors <- function(d, cfg) {
  d$stance <- factor(d$stance, levels = cfg$conditions$stance_levels)
  d$modality <- factor(d$modality, levels = cfg$conditions$modality_levels)
  d$cell <- factor(paste(d$stance, d$modality, sep = "/"), levels = cell_levels(cfg))
  d
}

ci_mean <- function(x, level) {
  x <- x[!is.na(x)]; n <- length(x)
  if (n < 2) return(c(NA_real_, NA_real_))
  mean(x) + c(-1, 1) * stats::qt(1 - (1 - level) / 2, n - 1) * stats::sd(x) / sqrt(n)
}

cell_descriptives <- function(d, vars, cfg) {
  level <- cfg$models$ci_level
  rows <- lapply(vars, function(v) {
    do.call(rbind, lapply(split(d, d$cell, drop = FALSE), function(g) {
      x <- g[[v]]; ci <- ci_mean(x, level)
      data.frame(variable = v, label = cfg$scales[[v]]$label %||% v, stance = g$stance[1], modality = g$modality[1],
                 n = sum(!is.na(x)), mean = mean(x, na.rm = TRUE), sd = stats::sd(x, na.rm = TRUE), ci_lo = ci[1], ci_hi = ci[2])
    }))
  })
  out <- do.call(rbind, rows); rownames(out) <- NULL
  out
}

outcome_figure <- function(d, v, cfg, file) {
  lab <- cfg$scales[[v]]$label %||% v
  summ <- cell_descriptives(d, v, cfg)
  pd <- ggplot2::position_dodge(width = 0.6)
  p <- ggplot2::ggplot(d, ggplot2::aes(x = stance, y = .data[[v]], colour = modality)) +
    ggplot2::geom_point(position = ggplot2::position_jitterdodge(jitter.width = 0.12, dodge.width = 0.6, seed = 1), alpha = 0.35, size = 1.2) +
    ggplot2::geom_pointrange(data = summ, ggplot2::aes(y = mean, ymin = ci_lo, ymax = ci_hi, group = modality), position = pd, colour = "black", size = 0.5) +
    ggplot2::geom_point(data = summ, ggplot2::aes(y = mean), position = pd, size = 2.4) +
    ggplot2::labs(x = "stance", y = lab, colour = "modality", caption = "검은 선: 셀 평균과 95% 신뢰구간, 점: 개별 점수") +
    ggplot2::theme_minimal(base_size = 12)
  ggplot2::ggsave(file, p, width = 6.5, height = 4.2, dpi = 150)
  invisible(file)
}

cramers_v <- function(x, g) {
  t <- table(x, g); t <- t[rowSums(t) > 0, colSums(t) > 0, drop = FALSE]
  if (nrow(t) < 2 || ncol(t) < 2) return(NA_real_)
  chi <- suppressWarnings(stats::chisq.test(t, correct = FALSE)$statistic)
  unname(sqrt(chi / (sum(t) * (min(dim(t)) - 1))))
}
max_abs_d <- function(x, g) {
  lv <- levels(droplevels(g)); best <- 0
  if (length(lv) < 2) return(NA_real_)
  for (i in seq_len(length(lv) - 1)) for (j in (i + 1):length(lv)) {
    a <- x[g == lv[i]]; b <- x[g == lv[j]]
    sp <- sqrt(((sum(!is.na(a)) - 1) * stats::var(a, na.rm = TRUE) + (sum(!is.na(b)) - 1) * stats::var(b, na.rm = TRUE)) / (sum(!is.na(a)) + sum(!is.na(b)) - 2))
    best <- max(best, abs(mean(a, na.rm = TRUE) - mean(b, na.rm = TRUE)) / sp, na.rm = TRUE)
  }
  best
}

# Background variables by cell (frequencies, mean/SD) and standardized differences instead of p values
sample_description <- function(d, background, codebook, cfg) {
  cats <- list(); conts <- list(); eff <- list()
  for (v in background) {
    fmt <- if (v %in% codebook$id) codebook$format[codebook$id == v] else "number"
    x <- d[[v]]
    if (fmt %in% c("single", "text", "multi")) {
      tab <- as.data.frame(table(level = x, cell = d$cell), stringsAsFactors = FALSE)
      tot <- tapply(tab$Freq, tab$cell, sum)
      tab$pct <- 100 * tab$Freq / tot[tab$cell]
      cats[[v]] <- cbind(variable = v, tab)
      eff[[v]] <- data.frame(variable = v, type = "categorical", stance_effect = cramers_v(x, d$stance), modality_effect = cramers_v(x, d$modality),
                             measure = "Cramer's V")
    } else {
      x <- suppressWarnings(as.numeric(x))
      conts[[v]] <- do.call(rbind, lapply(split(data.frame(x = x, cell = d$cell), d$cell), function(g) data.frame(variable = v, cell = g$cell[1], n = sum(!is.na(g$x)), mean = mean(g$x, na.rm = TRUE), sd = stats::sd(g$x, na.rm = TRUE))))
      eff[[v]] <- data.frame(variable = v, type = "continuous", stance_effect = max_abs_d(x, d$stance), modality_effect = max_abs_d(x, d$modality), measure = "max |d|")
    }
  }
  for (v in cfg$roles$background_scores) {
    x <- d[[v]]
    conts[[v]] <- do.call(rbind, lapply(split(data.frame(x = x, cell = d$cell), d$cell), function(g) data.frame(variable = v, cell = g$cell[1], n = sum(!is.na(g$x)), mean = mean(g$x, na.rm = TRUE), sd = stats::sd(g$x, na.rm = TRUE))))
    eff[[v]] <- data.frame(variable = v, type = "continuous", stance_effect = max_abs_d(x, d$stance), modality_effect = max_abs_d(x, d$modality), measure = "max |d|")
  }
  list(categorical = do.call(rbind, cats), continuous = do.call(rbind, conts), effects = do.call(rbind, eff))
}
