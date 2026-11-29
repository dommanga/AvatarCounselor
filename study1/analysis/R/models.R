# Main models (sum-to-zero contrasts, Type III), post hoc comparisons, detectable effect sizes, diagnostics, sensitivity analyses.

model_formula <- function(y, covariate = NULL, slope = FALSE) {
  rhs <- c("stance * modality", covariate, if (slope && !is.null(covariate)) paste0(covariate, ":stance"))
  stats::as.formula(paste(y, "~", paste(rhs, collapse = " + ")))
}

fit_lm <- function(d, y, covariate = NULL, slope = FALSE) {
  vars <- c(y, covariate, "stance", "modality")
  dd <- d[stats::complete.cases(d[, vars]), ]
  if (!is.null(covariate)) dd[[covariate]] <- dd[[covariate]] - mean(dd[[covariate]])   # mean-centred, so Type III tests are meaningful
  m <- stats::lm(model_formula(y, covariate, slope), data = dd, contrasts = list(stance = stats::contr.sum, modality = stats::contr.sum))
  m$call$formula <- model_formula(y, covariate, slope); m$call$data <- quote(dd)
  m$.data <- dd
  m
}

# Type III table with partial eta^2 (CI) and the smallest effect detectable with power `power` for each term
type3_table <- function(m, cfg, outcome) {
  a <- car::Anova(m, type = 3)
  tab <- as.data.frame(a); tab$term <- rownames(tab)
  res_df <- tab$Df[tab$term == "Residuals"]; res_ss <- tab$`Sum Sq`[tab$term == "Residuals"]
  tab <- tab[!(tab$term %in% c("(Intercept)", "Residuals")), ]
  ep <- as.data.frame(effectsize::eta_squared(a, partial = TRUE, ci = cfg$models$ci_level, alternative = "two.sided"))
  ep <- ep[match(tab$term, ep$Parameter), ]
  det <- lapply(tab$Df, function(u) {
    f2 <- pwr::pwr.f2.test(u = u, v = res_df, sig.level = cfg$models$alpha, power = cfg$models$power)$f2
    c(f = sqrt(f2), eta2p = f2 / (1 + f2))
  })
  data.frame(outcome = outcome, term = tab$term, df = tab$Df, df_resid = res_df, F = tab$`F value`, p = tab$`Pr(>F)`,
             eta2p = ep$Eta2_partial, eta2p_lo = ep$CI_low, eta2p_hi = ep$CI_high,
             min_detectable_f = vapply(det, `[`, 0, "f"), min_detectable_eta2p = vapply(det, `[`, 0, "eta2p"), n = nrow(m$.data), row.names = NULL)
}

hc3_table <- function(m, outcome) {
  a <- tryCatch(car::Anova(m, type = 3, white.adjust = "hc3"), error = function(e) NULL)
  if (is.null(a)) return(NULL)
  tab <- as.data.frame(a); tab$term <- rownames(tab)
  tab <- tab[!(tab$term %in% c("(Intercept)", "Residuals")), ]
  data.frame(outcome = outcome, term = tab$term, F_hc3 = tab$F, p_hc3 = tab$`Pr(>F)`, row.names = NULL)
}

posthoc_table <- function(m, outcome) {
  one <- function(em, by) {
    s <- as.data.frame(summary(graphics::pairs(em, adjust = "holm"), infer = c(TRUE, TRUE)))
    s$scope <- if (is.null(by)) "전체 (modality 평균)" else paste("modality =", s[[by]])
    data.frame(outcome = outcome, scope = s$scope, contrast = as.character(s$contrast), estimate = s$estimate, se = s$SE, df = s$df,
               ci_lo = s$lower.CL, ci_hi = s$upper.CL, t = s$t.ratio, p_holm = s$p.value)
  }
  rbind(one(emmeans::emmeans(m, ~ stance), NULL), one(emmeans::emmeans(m, ~ stance | modality), "modality"))
}

levene_row <- function(d, y, outcome) {
  dd <- d[!is.na(d[[y]]), ]
  lv <- car::leveneTest(dd[[y]], dd$cell)
  data.frame(outcome = outcome, F = lv$`F value`[1], df1 = lv$Df[1], df2 = lv$Df[2], p = lv$`Pr(>F)`[1])
}

art_table <- function(d, y, outcome) {
  dd <- d[!is.na(d[[y]]), ]
  m <- ARTool::art(stats::as.formula(paste(y, "~ stance * modality")), data = dd)
  a <- as.data.frame(stats::anova(m))
  data.frame(outcome = outcome, term = a$Term, df = a$Df, df_resid = a$Df.res, F_art = a$`F value`, p_art = a$`Pr(>F)`, row.names = NULL)
}

# Residual QQ plot of the main models
qq_figure <- function(models, file) {
  df <- do.call(rbind, lapply(names(models), function(nm) data.frame(outcome = nm, z = as.numeric(stats::rstandard(models[[nm]])))))
  p <- ggplot2::ggplot(df, ggplot2::aes(sample = z)) + ggplot2::stat_qq(size = 0.8, alpha = 0.6) + ggplot2::stat_qq_line() +
    ggplot2::facet_wrap(~outcome) + ggplot2::labs(x = "이론 분위수", y = "표준화 잔차") + ggplot2::theme_minimal(base_size = 11)
  ggplot2::ggsave(file, p, width = 8, height = 6, dpi = 150)
}

# All main analyses on one analysed sample d (columns stance, modality, cell, scores). -> list of tables + the fitted models
run_main_models <- function(d, cfg, out = NULL) {
  primary <- cfg$roles$primary; anc <- cfg$roles$ancova; aux <- unlist(cfg$roles$auxiliary)
  fits <- list()
  fits[[primary]] <- fit_lm(d, primary)
  fits[[anc$outcome]] <- fit_lm(d, anc$outcome, anc$covariate)
  for (v in aux) fits[[v]] <- fit_lm(d, v)

  type3 <- do.call(rbind, lapply(names(fits), function(nm) type3_table(fits[[nm]], cfg, nm)))
  type3$family <- ifelse(type3$outcome %in% aux, "auxiliary", ifelse(type3$outcome == primary, "primary", "ancova"))
  # Holm across the five auxiliary outcomes, separately for each effect (stance, modality, stance:modality)
  type3$p_holm <- NA_real_
  for (tm in unique(type3$term[type3$family == "auxiliary"])) {
    i <- type3$family == "auxiliary" & type3$term == tm
    type3$p_holm[i] <- stats::p.adjust(type3$p[i], "holm")
  }
  hc3 <- do.call(rbind, lapply(names(fits), function(nm) hc3_table(fits[[nm]], nm)))
  type3 <- merge(type3, hc3, by = c("outcome", "term"), all.x = TRUE, sort = FALSE)
  type3 <- type3[order(match(type3$outcome, names(fits)), match(type3$term, unique(type3$term))), ]

  post <- do.call(rbind, lapply(names(fits), function(nm) posthoc_table(fits[[nm]], nm)))
  lev <- do.call(rbind, lapply(names(fits), function(nm) levene_row(fits[[nm]]$.data, nm, nm)))
  art_outcomes <- c(primary, aux)
  art <- do.call(rbind, lapply(art_outcomes, function(nm) art_table(d, nm, nm)))

  # slope homogeneity of the ANCOVA (SA_pre x stance)
  sl <- fit_lm(d, anc$outcome, anc$covariate, slope = TRUE)
  slope <- type3_table(sl, cfg, anc$outcome)
  slope <- slope[grepl(":", slope$term) & grepl(anc$covariate, slope$term), ]

  if (!is.null(out)) qq_figure(fits, file.path(out$figures, "qq_residuals.png"))
  list(fits = fits, type3 = type3, posthoc = post, levene = lev, art = art, slope = slope)
}

# ---- sensitivity: each exclusion criterion on / off ----
exclusion_scenarios <- function(cfg) {
  cr <- names(cfg$exclusions); on <- enabled_criteria(cfg)
  sc <- list("설정대로" = on, "모든 기준 끔" = character(0), "모든 기준 켬" = cr)
  for (c1 in cr) sc[[paste0(c1, if (c1 %in% on) " 끔" else " 켬")]] <- if (c1 %in% on) setdiff(on, c1) else union(on, c1)
  sc
}

exclusion_comparison <- function(dfull, flags, cfg) {
  rows <- list()
  for (nm in names(exclusion_scenarios(cfg))) {
    use <- exclusion_scenarios(cfg)[[nm]]
    keep <- included(flags, cfg, use)
    d <- dfull[dfull$participant_id %in% flags$participant_id[keep], ]
    for (y in c(cfg$roles$primary, cfg$roles$ancova$outcome)) {
      m <- fit_lm(d, y, if (y == cfg$roles$ancova$outcome) cfg$roles$ancova$covariate)
      t3 <- type3_table(m, cfg, y)
      t3 <- t3[t3$term %in% c("stance", "modality", "stance:modality"), c("outcome", "term", "n", "F", "p", "eta2p")]
      rows[[length(rows) + 1]] <- cbind(scenario = nm, applied = paste(use, collapse = ", "), t3)
    }
  }
  do.call(rbind, rows)
}

# per batch: cell counts and means of the main outcomes (not modelled, for spotting oddities)
batch_table <- function(d, flags, cfg) {
  d$batch_id <- flags$batch_id[match(d$participant_id, flags$participant_id)]
  vars <- c(cfg$roles$primary, cfg$roles$ancova$outcome, unlist(cfg$roles$auxiliary))
  n <- as.data.frame(table(batch = d$batch_id, cell = d$cell), stringsAsFactors = FALSE)
  names(n)[3] <- "n"
  means <- do.call(rbind, lapply(split(d, d$batch_id), function(g) cbind(batch = g$batch_id[1], n_total = nrow(g), as.data.frame(t(vapply(vars, function(v) mean(g[[v]], na.rm = TRUE), 0))))))
  list(cells = n, means = means)
}
