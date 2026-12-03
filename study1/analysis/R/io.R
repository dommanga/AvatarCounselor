# Reading and checking the export zip (EXPORT_SCHEMA 1 and 2; 2 adds sessions.csv mode and llm_reasoning_effort). Item metadata comes from codebook.csv, never from this code.

read_manifest <- function(zip_path) {
  td <- tempfile("manifest"); on.exit(unlink(td, recursive = TRUE))
  utils::unzip(zip_path, files = "manifest.json", exdir = td)
  jsonlite::fromJSON(file.path(td, "manifest.json"), simplifyVector = FALSE)
}

# Reads the named files of the zip as all-character tables (BOM is handled). `files = NULL` reads every csv.
read_export <- function(zip_path, files = NULL) {
  td <- tempfile("export"); dir.create(td); on.exit(unlink(td, recursive = TRUE))
  utils::unzip(zip_path, exdir = td)
  have <- list.files(td)
  want <- files %||% have[grepl("\\.csv$", have)]
  missing <- setdiff(want, have)
  if (length(missing)) stop("the export zip lacks: ", paste(missing, collapse = ", "))
  out <- lapply(want, function(f) readr::read_csv(file.path(td, f), col_types = readr::cols(.default = readr::col_character()), na = character(), progress = FALSE))
  names(out) <- sub("\\.csv$", "", want)
  out
}

# Stops on an unknown export schema / survey version, a missing column, or items the codebook does not know.
validate_export <- function(manifest, cfg, tables, codebook) {
  sch <- manifest$export_schema
  if (is.null(sch) || !(sch %in% unlist(cfg$input$export_schema_supported))) {
    stop("unknown export_schema ", sch %||% "(missing)", "; this pipeline reads ", paste(unlist(cfg$input$export_schema_supported), collapse = ", "))
  }
  versions <- c(unlist(manifest$survey_versions), manifest$codebook_survey_version, unique(codebook$survey_version))
  bad <- setdiff(unique(versions[!is.na(versions)]), unlist(cfg$input$survey_versions_supported))
  if (length(bad)) stop("unknown survey_version: ", paste(bad, collapse = ", "), "; supported: ", paste(unlist(cfg$input$survey_versions_supported), collapse = ", "))
  for (f in names(manifest$files)) {
    cols <- unlist(manifest$files[[f]]$columns)
    nm <- sub("\\.csv$", "", f)
    if (length(cols) && nm %in% names(tables) && !all(cols %in% names(tables[[nm]]))) {
      stop(f, " lacks columns listed in the manifest: ", paste(setdiff(cols, names(tables[[nm]])), collapse = ", "))
    }
  }
  if ("responses_long" %in% names(tables)) {
    unknown <- setdiff(unique(tables$responses_long$item_id), codebook$id)
    if (length(unknown)) stop("items not in codebook.csv: ", paste(unknown, collapse = ", "))
  }
  invisible(TRUE)
}

read_codebook <- function(zip_path) {
  cb <- read_export(zip_path, "codebook.csv")$codebook
  cb$reverse <- as_flag(cb$reverse)
  cb$fixed <- as_flag(cb$fixed)
  r <- strsplit(cb$range, "-", fixed = TRUE)
  cb$range_min <- suppressWarnings(as.numeric(vapply(r, function(x) x[1] %||% NA_character_, "")))
  cb$range_max <- suppressWarnings(as.numeric(vapply(r, function(x) x[2] %||% NA_character_, "")))
  # likert items without a `range` have it in the anchors ("1=...;7=...")
  need <- is.na(cb$range_min) & grepl("^[0-9]+=", cb$anchors)
  a <- strsplit(cb$anchors[need], ";", fixed = TRUE)
  cb$range_min[need] <- vapply(a, function(x) as.numeric(sub("=.*", "", x[1])), 0)
  cb$range_max[need] <- vapply(a, function(x) as.numeric(sub("=.*", "", x[length(x)])), 0)
  cb
}
