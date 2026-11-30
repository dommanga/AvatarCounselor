#!/usr/bin/env Rscript
# Rscript analysis/run.R --export <zip> --config analysis/config.yml [--review-exclusions] [--out analysis/output]
# -> analysis/output/<time>/ with report.html (or review_exclusions.html), tables/*.csv, figures/*.png, run_log.txt

args <- commandArgs(trailingOnly = TRUE)
opt <- function(name, default = NULL) { i <- match(paste0("--", name), args); if (is.na(i) || i == length(args)) default else args[i + 1] }
flag <- function(name) paste0("--", name) %in% args

script_dir <- normalizePath(dirname(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[1])))
local({ act <- file.path(script_dir, "renv", "activate.R"); if (file.exists(act)) { owd <- setwd(script_dir); on.exit(setwd(owd)); source("renv/activate.R") } })   # the pinned package versions

zip_path <- opt("export"); config_path <- opt("config", file.path(script_dir, "config.yml"))
if (is.null(zip_path) || !file.exists(zip_path)) stop("usage: Rscript analysis/run.R --export <export.zip> --config analysis/config.yml [--review-exclusions]")
review <- flag("review-exclusions")

suppressPackageStartupMessages({ library(dplyr); library(ggplot2) })
for (f in list.files(file.path(script_dir, "R"), pattern = "\\.R$", full.names = TRUE)) source(f)

options(study1.fonts = file.path(script_dir, "fonts"))
options(contrasts = c("contr.sum", "contr.poly"))   # sum-to-zero contrasts everywhere (Type III tests)
cfg <- read_config(config_path)
out <- make_out(opt("out", file.path(script_dir, "output")))
message("output: ", out$dir)

res <- if (review) run_review(zip_path, cfg, out) else run_pipeline(zip_path, cfg, out)

# run_log.txt: input manifest + hash, the whole config, R and package versions
manifest_txt <- jsonlite::toJSON(res$manifest, auto_unbox = TRUE, pretty = TRUE, null = "null")
log <- c(paste("run time:", format(Sys.time(), "%Y-%m-%d %H:%M:%S %Z")), paste("mode:", if (review) "review-exclusions" else "main analysis"),
         paste("export zip:", normalizePath(zip_path)), paste("export sha256:", sha256_file(zip_path)), "",
         "== manifest.json of the export ==", manifest_txt, "",
         if (review) c(paste0("== config (", config_path, "), without the `scales` and `roles` sections: the review looks at exclusion variables only =="), strsplit(yaml::as.yaml(cfg[setdiff(names(cfg), c("scales", "roles"))]), "\n")[[1]])
         else c(paste0("== config (", config_path, ") =="), readLines(config_path, warn = FALSE),
                if (length(attr(cfg, "local_keys"))) c("", paste0("== overridden by config.local.yml (values not logged): ", paste(attr(cfg, "local_keys"), collapse = ", "), " ==")), ""),
         "== sessionInfo() ==", capture.output(print(utils::sessionInfo())))
writeLines(log, file.path(out$dir, "run_log.txt"))

# the report: render a copy of the .qmd inside the output folder (single self-contained html)
qmd <- if (review) "review.qmd" else "report.qmd"
file.copy(file.path(script_dir, qmd), file.path(out$dir, qmd), overwrite = TRUE)
file.copy(file.path(script_dir, "R", "report_helpers.R"), file.path(out$dir, "report_helpers.R"), overwrite = TRUE)
quarto::quarto_render(file.path(out$dir, qmd), execute_params = list(results = file.path(out$dir, "results.rds")), quiet = TRUE)
unlink(file.path(out$dir, c("report_helpers.R")))
html <- sub("\\.qmd$", ".html", qmd)
if (review) file.rename(file.path(out$dir, "review.html"), file.path(out$dir, "review_exclusions.html"))
message("done: ", file.path(out$dir, if (review) "review_exclusions.html" else html))
