# Small helpers shared by the pipeline.

`%||%` <- function(a, b) if (is.null(a) || length(a) == 0) b else a

as_flag <- function(x) tolower(trimws(as.character(x))) == "true"        # CSV booleans of the export: "true" / "false" / ""

cell_levels <- function(cfg) as.vector(outer(cfg$conditions$stance_levels, cfg$conditions$modality_levels, paste, sep = "/"))

# config.yml, with analysis/config.local.yml (next to it, git-ignored) laid over it: personal settings such as the Google account live there.
read_config <- function(path) {
  cfg <- yaml::read_yaml(path)
  local <- file.path(dirname(path), "config.local.yml")
  if (file.exists(local)) {
    over <- yaml::read_yaml(local) %||% list()
    cfg <- utils::modifyList(cfg, over)
    attr(cfg, "local_keys") <- names(over)
  }
  cfg
}

# Output folders of one run.
make_out <- function(root, stamp = format(Sys.time(), "%Y%m%d-%H%M%S")) {
  dir <- file.path(root, stamp)
  out <- list(dir = dir, tables = file.path(dir, "tables"), figures = file.path(dir, "figures"))
  for (d in out) dir.create(d, recursive = TRUE, showWarnings = FALSE)
  out
}

save_table <- function(df, name, out) {
  readr::write_csv(df, file.path(out$tables, paste0(name, ".csv")), na = "")
  invisible(df)
}

sha256_file <- function(path) digest::digest(file = path, algo = "sha256")

fmt_p <- function(p) ifelse(is.na(p), "", ifelse(p < .001, "<.001", sub("^0", "", sprintf("%.3f", p))))
fmt_num <- function(x, d = 2) ifelse(is.na(x), "", formatC(x, digits = d, format = "f"))
