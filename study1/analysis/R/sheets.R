# Coding / rating spreadsheets: an xlsx file is always written; with --google the same tables are also created in the researcher's
# Google Drive (googlesheets4 / googledrive, using the cached sign-in of config.yml google_email; nothing is asked in the terminal).

# sheets: named list of data frames (one tab each). dropdown: list(sheet, cols, values) = a 1-5 style selection list on a column range.
write_xlsx_book <- function(sheets, path, widths = list(), dropdown = NULL) {
  wb <- openxlsx::createWorkbook()
  for (nm in names(sheets)) {
    df <- sheets[[nm]]
    openxlsx::addWorksheet(wb, nm)
    openxlsx::writeData(wb, nm, df)
    openxlsx::addStyle(wb, nm, openxlsx::createStyle(textDecoration = "bold"), rows = 1, cols = seq_len(ncol(df)))
    openxlsx::addStyle(wb, nm, openxlsx::createStyle(wrapText = TRUE, valign = "top"), rows = seq_len(max(nrow(df), 1)) + 1, cols = seq_len(ncol(df)), gridExpand = TRUE)
    openxlsx::setColWidths(wb, nm, cols = seq_len(ncol(df)), widths = widths[[nm]] %||% rep(20, ncol(df)))
    openxlsx::freezePane(wb, nm, firstRow = TRUE)
  }
  if (!is.null(dropdown)) {
    n <- nrow(sheets[[dropdown$sheet]])
    openxlsx::dataValidation(wb, dropdown$sheet, cols = dropdown$cols, rows = seq_len(n) + 1, type = "list", value = paste0('"', paste(dropdown$values, collapse = ","), '"'))
  }
  openxlsx::saveWorkbook(wb, path, overwrite = TRUE)
  path
}

# ---------- Google ----------
google_help <- function(email, drive = FALSE) {
  paste0("Google 인증 토큰이 없거나 만료되었습니다. 이 컴퓨터에서 한 번만 다음을 해 주세요:\n",
         "  1) 터미널에서 analysis 폴더로 가서 R을 실행한다:  cd analysis  →  R\n",
         "  2) R 안에서 실행:  googlesheets4::gs4_auth(email = \"", email, "\")\n",
         "     (브라우저가 열리면 Google Sheets 권한 체크박스를 체크하고 계속한다)\n",
         if (drive) paste0("  3) R 안에서 실행:  googledrive::drive_auth(email = \"", email, "\")\n     (Drive 권한 체크박스도 체크한다)\n") else "",
         "  마지막으로 R을 종료(q())하고 같은 명령을 다시 실행한다. 지금은 xlsx 파일만 만들었다.")
}

# -> list(ok, msg). Uses only the cached token of google_email; never opens a browser (the run is not interactive).
google_login <- function(cfg, drive = FALSE) {
  email <- cfg$google_email %||% ""
  if (!nzchar(email)) return(list(ok = FALSE, msg = "config.yml의 google_email이 비어 있습니다. 최초 인증에 쓴 구글 계정의 이메일을 적어 주세요 (README 참고). 지금은 xlsx 파일만 만들었다."))
  if (!requireNamespace("googlesheets4", quietly = TRUE)) return(list(ok = FALSE, msg = "googlesheets4 패키지가 설치되어 있지 않습니다. renv::restore()를 먼저 실행해 주세요. 지금은 xlsx 파일만 만들었다."))
  options(gargle_oauth_email = email)
  err <- tryCatch({
    rlang::with_interactive(googlesheets4::gs4_auth(email = email), value = FALSE)
    if (drive) rlang::with_interactive(googledrive::drive_auth(email = email), value = FALSE)
    NULL
  }, error = function(e) conditionMessage(e))
  if (is.null(err)) list(ok = TRUE, msg = "") else list(ok = FALSE, msg = google_help(email, drive), detail = err)
}

explain_drive_error <- function(m) {
  if (grepl("404|not found|File not found", m, ignore.case = TRUE)) "폴더를 찾을 수 없습니다 (폴더 ID가 잘못되었거나 이 계정에 보이지 않는 폴더입니다)."
  else if (grepl("403|permission|insufficient|forbidden|denied", m, ignore.case = TRUE)) "이 계정에 그 폴더에 파일을 넣을 권한이 없습니다 (폴더 편집 권한, 또는 인증 때 Drive 권한 체크박스를 확인하세요)."
  else if (grepl("token|credential|auth|interactive", m, ignore.case = TRUE)) "Google Drive 인증 토큰이 없거나 만료되었습니다."
  else m
}

# -> list(url, moved, ok). The sheet is created in the account's My Drive; with google_folder_id it is then moved into that folder.
write_google_sheet <- function(sheets, name, cfg, dropdown = NULL) {
  folder <- cfg$google_folder_id %||% ""
  lg <- google_login(cfg)
  if (!lg$ok) { message(lg$msg); return(list(url = NA_character_, moved = NA, ok = FALSE)) }
  ss <- tryCatch(googlesheets4::gs4_create(name, sheets = sheets), error = function(e) { message("Google 스프레드시트를 만들지 못했습니다: ", conditionMessage(e), "\n지금은 xlsx 파일만 만들었다."); NULL })
  if (is.null(ss)) return(list(url = NA_character_, moved = NA, ok = FALSE))
  if (!is.null(dropdown)) tryCatch({
    rng <- paste0(LETTERS[min(dropdown$cols)], "2:", LETTERS[max(dropdown$cols)], nrow(sheets[[dropdown$sheet]]) + 1)
    googlesheets4::range_add_dropdown(ss, sheet = dropdown$sheet, range = rng, values = dropdown$values)
  }, error = function(e) message("선택 목록을 만들지 못했습니다 (", conditionMessage(e), "). 점수 칸에 1–5를 직접 입력하게 됩니다."))
  meta <- googlesheets4::gs4_get(ss)
  url <- meta$spreadsheet_url
  moved <- NA
  if (nzchar(folder)) {
    err <- tryCatch({
      dl <- google_login(cfg, drive = TRUE)
      if (!dl$ok) stop("Google Drive 인증 토큰이 없거나 만료되었습니다.")
      googledrive::drive_mv(googledrive::as_id(meta$spreadsheet_id), path = googledrive::as_id(folder))
      NULL
    }, error = function(e) conditionMessage(e))
    moved <- is.null(err)
    if (!moved) {
      message("스프레드시트는 만들었지만 지정한 폴더로 옮기지 못했습니다.\n  원인: ", explain_drive_error(err), "\n  확인: google_folder_id(", folder, ")와 계정(", cfg$google_email, ")의 폴더 접근 권한.",
              if (grepl("토큰", explain_drive_error(err))) paste0("\n", google_help(cfg$google_email, drive = TRUE)) else "",
              "\n  시트는 내 드라이브에 남아 있습니다: ", url)
    }
  }
  list(url = url, moved = moved, ok = TRUE)
}

read_sheet_any <- function(src, sheet = "coding", cfg = NULL, required = TRUE) {
  if (file.exists(src)) {
    sheets <- openxlsx::getSheetNames(src)                       # a rater may have renamed the tab: fall back to the first one
    if (!(sheet %in% sheets) && !required) return(NULL)
    return(as.data.frame(openxlsx::read.xlsx(src, sheet = if (sheet %in% sheets) sheet else sheets[1]), stringsAsFactors = FALSE))
  }
  lg <- google_login(cfg %||% list())
  if (!lg$ok) stop(lg$msg)
  tabs <- googlesheets4::sheet_names(src)
  if (!(sheet %in% tabs) && !required) return(NULL)
  as.data.frame(googlesheets4::read_sheet(src, sheet = if (sheet %in% tabs) sheet else tabs[1], col_types = "c"), stringsAsFactors = FALSE)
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
