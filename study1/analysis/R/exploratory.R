# Exploratory analyses (labelled as such in the report): SMI motive moderation, behaviour descriptives.

moderation_models <- function(d, cfg) {
  motives <- unlist(cfg$roles$motives); primary <- cfg$roles$primary; anc <- cfg$roles$ancova
  rows <- list(); slopes <- list()
  for (mv in motives) {
    dd <- d; dd$motive_c <- dd[[mv]] - mean(dd[[mv]], na.rm = TRUE)
    for (y in c(primary, anc$outcome)) {
      cov <- if (y == anc$outcome) anc$covariate else NULL
      vars <- c(y, "motive_c", cov, "stance")
      x <- dd[stats::complete.cases(dd[, vars]), ]
      f <- stats::as.formula(paste(y, "~ stance * motive_c", if (!is.null(cov)) paste("+", cov)))
      m <- stats::lm(f, data = x, contrasts = list(stance = stats::contr.sum))
      a <- car::Anova(m, type = 3)
      tab <- as.data.frame(a); tab$term <- rownames(tab)
      ep <- as.data.frame(effectsize::eta_squared(a, partial = TRUE, ci = cfg$models$ci_level, alternative = "two.sided"))
      tab <- tab[!(tab$term %in% c("(Intercept)", "Residuals")), ]
      rows[[length(rows) + 1]] <- data.frame(motive = mv, outcome = y, term = tab$term, df = tab$Df, df_resid = a["Residuals", "Df"], F = tab$`F value`, p = tab$`Pr(>F)`,
                                             eta2p = ep$Eta2_partial[match(tab$term, ep$Parameter)], n = nrow(x))
      tr <- as.data.frame(emmeans::emtrends(m, ~ stance, var = "motive_c"))
      slopes[[length(slopes) + 1]] <- data.frame(motive = mv, outcome = y, stance = tr$stance, slope = tr$motive_c.trend, se = tr$SE, ci_lo = tr$lower.CL, ci_hi = tr$upper.CL)
    }
  }
  list(tests = do.call(rbind, rows), slopes = do.call(rbind, slopes))
}

behavior_descriptives <- function(d, behavior, cfg) {
  b <- behavior[match(d$participant_id, behavior$participant_id), ]
  d$dwell_s <- b$dwell_ms / 1000; d$replays <- b$replays; d$reveal_s <- b$reveal_after_ms / 1000; d$hidden_s <- b$hidden_ms / 1000
  summ <- function(x) data.frame(n = sum(!is.na(x)), mean = mean(x, na.rm = TRUE), sd = stats::sd(x, na.rm = TRUE), median = stats::median(x, na.rm = TRUE), min = suppressWarnings(min(x, na.rm = TRUE)), max = suppressWarnings(max(x, na.rm = TRUE)))
  rows <- list()
  for (cl in levels(d$cell)) {
    g <- d[d$cell == cl, ]
    mod <- as.character(g$modality[1])
    add <- function(label, x) rows[[length(rows) + 1]] <<- cbind(cell = cl, measure = label, summ(x))
    if (mod == "text") add("피드백 화면 체류시간 (초)", g$dwell_s)
    if (mod == "voice") add("다시 듣기 횟수", g$replays)
    add("답변 제출 ~ 피드백 공개 (초)", g$reveal_s)
    add("피드백 화면 탭 숨김 (초)", g$hidden_s)
  }
  out <- do.call(rbind, rows); rownames(out) <- NULL
  out
}
