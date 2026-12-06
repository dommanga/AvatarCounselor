#!/usr/bin/env Rscript
# Qualitative coding (7a.11) and STAR agreement (7a.12).
#   Rscript analysis/coding.R make --export <zip> [--google] [--config analysis/config.yml]
#   Rscript analysis/coding.R read --sheets <rater1.xlsx|url>[,<rater2>] --key analysis/private/coding-<time>/coding_key.csv
#   Rscript analysis/coding.R star-make --export <zip> [--google]
#   Rscript analysis/coding.R calib-make [--google] [--rubric v3] [--seed 7101]   prompt calibration sheet (Phase 7b-1): the 10 Q2 answers in experiment/calibration/q2_rating_set.json;
#                                                                 --rubric v3 adds experiment/calibration/rubric_v3.csv as the first tab (checked against experiment/prompts/v3/stage1.md)
#   Rscript analysis/coding.R calib-pilot --export <zip> [--batch <id>] [--google] [--rubric v3]   the same sheet for the pilot's Q2 answers (out-of-sample check, experiment/calibration/out_of_sample_plan.md)
#       (<zip>: npm run export -- --batch <the pilot batch>, which holds the pilot's short-mode sessions)
#   Rscript analysis/coding.R calib-read --sheet <xlsx|url> --key analysis/private/calib-<time>/calib_key.csv --out experiment/calibration/researcher_ratings.csv
#   Rscript analysis/coding.R star-read --sheets <rater1.xlsx|url>[,<rater2>] --key analysis/private/star-<time>/star_key.csv --export <zip>
args <- commandArgs(trailingOnly = TRUE)
cmd <- args[1]
opt <- function(name, default = NULL) { i <- match(paste0("--", name), args); if (is.na(i) || i == length(args)) default else args[i + 1] }
script_dir <- normalizePath(dirname(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[1])))
local({ act <- file.path(script_dir, "renv", "activate.R"); if (file.exists(act)) { owd <- setwd(script_dir); on.exit(setwd(owd)); source("renv/activate.R") } })   # the pinned package versions
suppressPackageStartupMessages(library(dplyr))
for (f in list.files(file.path(script_dir, "R"), pattern = "\\.R$", full.names = TRUE)) source(f)
cfg <- read_config(opt("config", file.path(script_dir, "config.yml")))
private <- file.path(script_dir, "private")
google <- "--google" %in% args
stamp <- format(Sys.time(), "%Y%m%d-%H%M%S")

if (cmd == "make") {
  r <- make_coding_files(opt("export"), cfg, private, google); cat("rows:", r$n, "\nfiles:\n"); print(r$files); cat("key (keep private):", r$key, "\n")
} else if (cmd == "star-make") {
  r <- make_star_files(opt("export"), cfg, private, google); cat("answers:", r$n, "\nfiles:\n"); print(r$files); cat("key (keep private):", r$key, "\n")
} else if (cmd %in% c("calib-make", "calib-pilot")) {
  exp_dir <- file.path(dirname(script_dir), "..", "experiment")
  rv <- opt("rubric")
  rub <- if (is.null(rv)) list() else list(rubric = file.path(exp_dir, "calibration", paste0("rubric_", rv, ".csv")), prompt = file.path(exp_dir, "prompts", rv, "stage1.md"))
  if (cmd == "calib-make") {
    set <- opt("set", file.path(exp_dir, "calibration", "q2_rating_set.json")); lab <- paste("Q2 calibration", rv %||% ""); pre <- "calib"
  } else {
    set <- pilot_rating_set(opt("export"), private, opt("batch"), stamp); lab <- paste("Q2 pilot", rv %||% ""); pre <- "calib-pilot"
  }
  r <- do.call(make_calibration_files, c(list(set, cfg, private, google, seed = as.integer(opt("seed", "7101")), stamp = stamp, label = trimws(lab), prefix = pre), rub))
  cat("answers:", r$n, "\nfiles:\n"); print(r$files); cat("key (keep private):", r$key, "\n")
} else if (cmd == "calib-read") {
  print(read_calibration_file(opt("sheet"), opt("key"), opt("out"), cfg))
} else if (cmd == "read") {
  r <- read_coding_files(strsplit(opt("sheets"), ",")[[1]], opt("key"), file.path(script_dir, "output", paste0("coding-", stamp)), cfg)
  print(r$summary); print(utils::head(r$freq, 20)); if (!is.null(r$agreement)) { print(r$agreement$summary); print(r$agreement$by_code) }
} else if (cmd == "star-read") {
  print(read_star_files(strsplit(opt("sheets"), ",")[[1]], opt("key"), opt("export"), file.path(script_dir, "output", paste0("star-", stamp)), cfg))
} else stop("usage: coding.R make | read | star-make | star-read | calib-make | calib-pilot | calib-read (see the header of this file)")
