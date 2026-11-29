# The whole analysis for one export zip. Everything is computed here and saved; the report only displays results.rds.

BACKGROUND_FILES <- c("sessions.csv", "responses_long.csv", "events.csv", "feedback_timing.csv", "answers.csv")

load_inputs <- function(zip_path, cfg, files = BACKGROUND_FILES) {
  manifest <- read_manifest(zip_path)
  codebook <- read_codebook(zip_path)
  tables <- read_export(zip_path, files)
  validate_export(manifest, cfg, tables, codebook)
  list(manifest = manifest, codebook = codebook, t = tables)
}

background_wide <- function(responses_long, ids) {
  r <- responses_long[responses_long$item_id %in% ids, c("participant_id", "item_id", "value")]
  w <- tidyr::pivot_wider(r, names_from = item_id, values_from = value)
  as.data.frame(w[, c("participant_id", intersect(ids, names(w)))])
}

run_pipeline <- function(zip_path, cfg, out) {
  register_fonts(); fig_lang(cfg)
  inp <- load_inputs(zip_path, cfg)
  s <- inp$t$sessions
  behavior <- behavior_from_events(inp$t$events, inp$t$feedback_timing)
  flags <- session_flags(s, behavior, cfg)
  flow <- exclusion_flow(flags, cfg)
  keep <- included(flags, cfg)

  sc <- compute_scores(inp$t$responses_long, inp$codebook, cfg)
  bg <- background_wide(inp$t$responses_long, unlist(cfg$roles$background))
  dfull <- Reduce(function(a, b) merge(a, b, by = "participant_id", all.x = TRUE),
                  list(flags[, c("participant_id", "batch_id", "stance", "modality")], sc$scores, bg))
  dfull <- cell_factors(dfull, cfg)
  d <- dfull[dfull$participant_id %in% flags$participant_id[keep], ]
  if (nrow(d) < 12) stop("only ", nrow(d), " participants are left after the exclusions: too few to analyse")
  emp <- table(d$cell); if (any(emp < 2)) stop("a cell has fewer than 2 participants: ", paste(names(emp)[emp < 2], collapse = ", "))

  rel <- reliability_tables(sc$items, sc$reversed[match(d$participant_id, sc$reversed$participant_id), ], cfg, B = cfg$reliability$omega_bootstrap %||% 500)
  vars_desc <- unlist(cfg$roles$outcomes_for_figures)
  desc <- cell_descriptives(d, vars_desc, cfg)
  for (v in vars_desc) outcome_figure(d, v, cfg, file.path(out$figures, paste0("cells_", v, ".png")))
  samp <- sample_description(d, unlist(cfg$roles$background), inp$codebook, cfg)
  models <- run_main_models(d, cfg, out)
  comp <- exclusion_comparison(dfull, flags, cfg)
  batch <- batch_table(d, flags, cfg)
  mod <- moderation_models(d, cfg)
  beh <- behavior_descriptives(d, behavior, cfg)

  cellN <- as.data.frame(table(stance = d$stance, modality = d$modality)); names(cellN)[3] <- "n"
  save_table(flow$sequential, "exclusion_flow_sequential", out); save_table(flow$overlap, "exclusion_overlap", out); save_table(flow$pairs, "exclusion_pairs", out)
  save_table(cellN, "cell_n", out)
  save_table(sc$raw, "items_raw", out)
  save_table(cbind(d[, c("participant_id", "batch_id", "stance", "modality")], d[, names(cfg$scales)]), "scores", out)
  for (nm in names(rel)) if (!is.null(rel[[nm]])) save_table(rel[[nm]], paste0("reliability_", nm), out)
  save_table(desc, "descriptives_by_cell", out)
  save_table(samp$categorical, "sample_categorical", out); save_table(samp$continuous, "sample_continuous", out); save_table(samp$effects, "sample_standardized_differences", out)
  save_table(models$type3, "models_type3", out); save_table(models$posthoc, "posthoc_stance", out); save_table(models$levene, "diagnostics_levene", out)
  save_table(models$art, "sensitivity_art", out); save_table(models$slope, "ancova_slope_homogeneity", out)
  save_table(comp, "sensitivity_exclusions", out)
  save_table(batch$cells, "batch_cells", out); save_table(batch$means, "batch_means", out)
  save_table(mod$tests, "exploratory_moderation", out); save_table(mod$slopes, "exploratory_moderation_slopes", out)
  save_table(beh, "exploratory_behavior", out)

  res <- list(mode = "main", cfg = cfg, manifest = inp$manifest, flow = flow, cellN = cellN, items = sc$items, rel = rel, desc = desc, samp = samp,
              models = models[setdiff(names(models), "fits")], comp = comp, batch = batch, mod = mod, beh = beh, n = nrow(d), figures = vars_desc,
              scales = vapply(cfg$scales, function(x) x$label, ""))
  saveRDS(res, file.path(out$dir, "results.rds"))
  res
}

# Review of the exclusion criteria: process variables and cell sizes only. Survey answers are never read (responses_long / answers are not loaded).
run_review <- function(zip_path, cfg, out) {
  register_fonts(); fig_lang(cfg)
  inp <- load_inputs(zip_path, cfg, files = c("sessions.csv", "events.csv", "feedback_timing.csv"))
  s <- inp$t$sessions
  behavior <- behavior_from_events(inp$t$events, inp$t$feedback_timing)
  flags <- session_flags(s, behavior, cfg)
  flow <- exclusion_flow(flags, cfg)
  elig <- base_keep(flags, cfg)
  e <- flags[elig, ]
  e$stance <- factor(e$stance, levels = cfg$conditions$stance_levels); e$modality <- factor(e$modality, levels = cfg$conditions$modality_levels)

  freq <- do.call(rbind, lapply(names(cfg$exclusions), function(cr) data.frame(criterion = cr, label = cfg$exclusions[[cr]]$label, enabled = isTRUE(cfg$exclusions[[cr]]$enabled),
                                                                              n_flagged = sum(e[[cr]]), pct = 100 * mean(e[[cr]]))))
  stt <- as.data.frame(table(stt_quality = ifelse(s$stt_quality[elig] == "", "(미판정/해당없음)", s$stt_quality[elig])), stringsAsFactors = FALSE)
  names(stt)[2] <- "n"
  cellN <- as.data.frame(table(stance = e$stance, modality = e$modality)); names(cellN)[3] <- "n"
  cellFlag <- do.call(rbind, lapply(names(cfg$exclusions), function(cr) {
    t <- aggregate(e[[cr]], list(stance = e$stance, modality = e$modality), sum); names(t)[3] <- "n_flagged"; cbind(criterion = cr, t)
  }))
  hid <- data.frame(hidden_s = e$hidden_ms / 1000)
  hid <- hid[!is.na(hid$hidden_s), , drop = FALSE]
  thr <- cfg$exclusions$tab_hidden_feedback$threshold_seconds
  p <- ggplot2::ggplot(hid, ggplot2::aes(x = hidden_s)) + ggplot2::geom_histogram(bins = 30, fill = "grey60", colour = "white") +
    ggplot2::geom_vline(xintercept = thr, linetype = 2) + ggplot2::labs(x = fig_text(cfg, "hid_x"), y = fig_text(cfg, "hid_y"), caption = sprintf(fig_text(cfg, "hid_caption"), thr)) +
    fig_theme()
  fig_save(p, file.path(out$figures, "tab_hidden_hist.png"), 6.5, 4)
  hidq <- data.frame(statistic = c("n", "median", "p90", "max", paste0("n >= ", thr, " s")),
                     value = c(nrow(hid), stats::median(hid$hidden_s), stats::quantile(hid$hidden_s, .9, names = FALSE), max(hid$hidden_s), sum(hid$hidden_s >= thr)))

  save_table(flow$sequential, "exclusion_flow_sequential", out); save_table(flow$overlap, "exclusion_overlap", out); save_table(flow$pairs, "exclusion_pairs", out)
  save_table(freq, "flag_frequencies", out); save_table(stt, "stt_distribution", out); save_table(cellN, "cell_n", out); save_table(cellFlag, "flagged_by_cell", out); save_table(hidq, "tab_hidden_summary", out)
  man <- inp$manifest; for (f in names(man$files)) man$files[[f]]$columns <- NULL   # item columns of the wide file are not needed here
  res <- list(mode = "review", cfg = cfg, manifest = man, flow = flow, freq = freq, stt = stt, cellN = cellN, cellFlag = cellFlag, hidq = hidq, n_eligible = sum(elig))
  saveRDS(res, file.path(out$dir, "results.rds"))
  res
}
