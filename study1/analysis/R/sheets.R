# Coding / rating spreadsheets: an xlsx file is always written; with google = TRUE the same table is also created in the
# researcher's Google Drive (googlesheets4; the first sign-in is done by the researcher in the browser, see README).

write_xlsx_sheet <- function(df, path, sheet = "coding", widths = NULL, dropdown_cols = NULL, dropdown_values = NULL) {
  wb <- openxlsx::createWorkbook()
  openxlsx::addWorksheet(wb, sheet)
  openxlsx::writeData(wb, sheet, df)
  openxlsx::addStyle(wb, sheet, openxlsx::createStyle(textDecoration = "bold"), rows = 1, cols = seq_len(ncol(df)))
  openxlsx::addStyle(wb, sheet, openxlsx::createStyle(wrapText = TRUE, valign = "top"), rows = seq_len(nrow(df)) + 1, cols = seq_len(ncol(df)), gridExpand = TRUE)
  openxlsx::setColWidths(wb, sheet, cols = seq_len(ncol(df)), widths = widths %||% rep(20, ncol(df)))
  openxlsx::freezePane(wb, sheet, firstRow = TRUE)
  if (!is.null(dropdown_cols)) {
    openxlsx::dataValidation(wb, sheet, cols = dropdown_cols, rows = seq_len(nrow(df)) + 1, type = "list", value = paste0('"', paste(dropdown_values, collapse = ","), '"'))
  }
  openxlsx::saveWorkbook(wb, path, overwrite = TRUE)
  path
}

# -> URL of the new Google spreadsheet, or NA (with a message) when Google is not set up
write_google_sheet <- function(df, name, sheet = "coding", dropdown_cols = NULL, dropdown_values = NULL) {
  tryCatch({
    if (!requireNamespace("googlesheets4", quietly = TRUE)) stop("googlesheets4 is not installed")
    ss <- googlesheets4::gs4_create(name, sheets = stats::setNames(list(df), sheet))
    if (!is.null(dropdown_cols)) {
      rng <- paste0(LETTERS[min(dropdown_cols)], "2:", LETTERS[max(dropdown_cols)], nrow(df) + 1)
      googlesheets4::range_add_dropdown(ss, sheet = sheet, range = rng, values = dropdown_values)
    }
    googlesheets4::gs4_get(ss)$spreadsheet_url
  }, error = function(e) { message("Google Sheets was not created (", conditionMessage(e), "); use the xlsx file instead."); NA_character_ })
}

read_sheet_any <- function(src, sheet = "coding") {
  if (file.exists(src)) {
    sheets <- openxlsx::getSheetNames(src)                       # a rater may have renamed the tab: fall back to the first one
    return(as.data.frame(openxlsx::read.xlsx(src, sheet = if (sheet %in% sheets) sheet else sheets[1]), stringsAsFactors = FALSE))
  }
  as.data.frame(googlesheets4::read_sheet(src, sheet = sheet, col_types = "c"), stringsAsFactors = FALSE)
}

random_ids <- function(n, prefix, seed) {
  set.seed(seed)
  paste0(prefix, sprintf("%05d", sample(10000:99999, n)))
}

# ids of the analysed participants (same inclusion as the main analysis)
analysis_ids <- function(zip_path, cfg) {
  inp <- load_inputs(zip_path, cfg, files = c("sessions.csv", "events.csv", "feedback_timing.csv"))
  behavior <- behavior_from_events(inp$t$events, inp$t$feedback_timing)
  flags <- session_flags(inp$t$sessions, behavior, cfg)
  flags[included(flags, cfg), c("participant_id", "stance", "modality", "batch_id")]
}
