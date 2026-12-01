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
# One sign-in is enough: a Drive-scope token ("drive", the default of googledrive::drive_auth) is accepted by the Sheets API too, and
# googlesheets4 can use it as it is:  drive_auth(); gs4_auth(token = drive_token())
# (googlesheets4 article "Using googlesheets4 with googledrive": https://googlesheets4.tidyverse.org/articles/drive-and-sheets.html).
# The Sheets API alone cannot put a file into a folder, so the Drive scope is what a target folder needs.
google_help <- function(email, folder = FALSE, partial = FALSE) {
  drive_steps <- paste0("  1) 터미널에서 analysis 폴더로 가서 R을 실행한다:  cd analysis  →  R\n",
                        "  2) R 안에서 실행:  googledrive::drive_auth(email = \"", email, "\")\n",
                        "     (브라우저가 열리면 계정을 고르고 표시되는 권한 체크박스(Drive 파일 보기·편집·만들기)를 모두 체크한 뒤 계속한다)\n",
                        "  3) R을 종료(q())하고 같은 명령을 다시 실행한다.\n")
  if (folder) {
    paste0(if (partial) "Google Drive 인증 토큰이 없거나 만료되었습니다 (지정한 폴더로 옮기려면 Drive 권한이 필요합니다).\n" else "Google Drive 인증 토큰이 없거나 만료되었습니다 (google_folder_id를 쓰려면 Drive 인증이 필요합니다). 이 컴퓨터에서 한 번만 해 주세요:\n",
           drive_steps, "  이 인증 한 번으로 Google Sheets도 함께 쓸 수 있다 (별도의 gs4_auth는 필요 없다).",
           if (partial) "" else " 지금은 xlsx 파일만 만들었다.")
  } else {
    paste0("Google 인증 토큰이 없거나 만료되었습니다. 이 컴퓨터에서 한 번만 해 주세요 (Drive 폴더를 쓰지 않으므로 Sheets 권한만 있어도 된다):\n",
           "  1) 터미널에서 analysis 폴더로 가서 R을 실행한다:  cd analysis  →  R\n",
           "  2) R 안에서 실행:  googlesheets4::gs4_auth(email = \"", email, "\")\n",
           "     (브라우저가 열리면 표시되는 Google Sheets 권한 체크박스를 체크한 뒤 계속한다)\n",
           "  3) R을 종료(q())하고 같은 명령을 다시 실행한다.\n",
           "  나중에 google_folder_id로 폴더를 지정할 계획이라면 2) 대신 googledrive::drive_auth(email = \"", email, "\") 한 번이면 Sheets와 Drive를 모두 쓸 수 있다.",
           " 지금은 xlsx 파일만 만들었다.")
  }
}

# -> list(ok, drive_ok, msg). Uses only the cached token of google_email; never opens a browser (the run is not interactive).
google_login <- function(cfg) {
  email <- cfg$google_email %||% ""
  folder <- nzchar(cfg$google_folder_id %||% "")
  if (!nzchar(email)) return(list(ok = FALSE, drive_ok = FALSE, msg = "google_email이 비어 있습니다. analysis/config.local.yml에 최초 인증에 쓴 구글 계정의 이메일을 적어 주세요 (README 참고). 지금은 xlsx 파일만 만들었다."))
  if (!requireNamespace("googlesheets4", quietly = TRUE) || !requireNamespace("googledrive", quietly = TRUE)) {
    return(list(ok = FALSE, drive_ok = FALSE, msg = "googlesheets4 / googledrive 패키지가 설치되어 있지 않습니다. renv::restore()를 먼저 실행해 주세요. 지금은 xlsx 파일만 만들었다."))
  }
  options(gargle_oauth_email = email)
  # 1) the Drive token (serves Sheets as well)
  drive_err <- tryCatch({
    rlang::with_interactive(googledrive::drive_auth(email = email), value = FALSE)
    googlesheets4::gs4_auth(token = googledrive::drive_token())
    NULL
  }, error = function(e) conditionMessage(e))
  if (is.null(drive_err)) return(list(ok = TRUE, drive_ok = TRUE, msg = ""))
  # 2) without a target folder a Sheets-only token is enough
  sheets_err <- tryCatch({ rlang::with_interactive(googlesheets4::gs4_auth(email = email), value = FALSE); NULL }, error = function(e) conditionMessage(e))
  if (is.null(sheets_err)) return(list(ok = TRUE, drive_ok = FALSE, msg = ""))
  list(ok = FALSE, drive_ok = FALSE, msg = google_help(email, folder), detail = c(drive_err, sheets_err))
}

explain_drive_error <- function(m) {
  if (grepl("404|not found|File not found", m, ignore.case = TRUE)) "폴더를 찾을 수 없습니다 (폴더 ID가 잘못되었거나 이 계정에 보이지 않는 폴더입니다)."
  else if (grepl("403|permission|insufficient|forbidden|denied", m, ignore.case = TRUE)) "이 계정에 그 폴더에 파일을 넣을 권한이 없습니다 (폴더 편집 권한을 확인하세요; 인증 때 Drive 권한 체크박스를 체크했는지도 확인하세요)."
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
    meta0 <- googlesheets4::gs4_get(ss)
    tab <- meta0$sheets[meta0$sheets$name == dropdown$sheet, ]
    rule <- list(condition = list(type = "ONE_OF_LIST", values = lapply(dropdown$values, function(v) list(userEnteredValue = v))), showCustomUi = TRUE, strict = TRUE)
    rng <- list(sheetId = tab$id, startRowIndex = 1, endRowIndex = nrow(sheets[[dropdown$sheet]]) + 1, startColumnIndex = min(dropdown$cols) - 1, endColumnIndex = max(dropdown$cols))
    googlesheets4::request_make(googlesheets4::request_generate("sheets.spreadsheets.batchUpdate",
      params = list(spreadsheetId = as.character(meta0$spreadsheet_id), requests = list(list(setDataValidation = list(range = rng, rule = rule))))))
  }, error = function(e) message("선택 목록을 만들지 못했습니다 (", conditionMessage(e), "). 점수 칸에 1–5를 직접 입력하게 됩니다."))
  meta <- googlesheets4::gs4_get(ss)
  url <- meta$spreadsheet_url
  moved <- NA
  if (nzchar(folder)) {
    if (!lg$drive_ok) {                       # a Sheets-only token: the sheet exists, it just cannot be moved
      message("스프레드시트는 만들었지만 지정한 폴더로 옮기지 못했습니다.\n", google_help(cfg$google_email, folder = TRUE, partial = TRUE), "\n  시트는 내 드라이브에 남아 있습니다: ", url)
      return(list(url = url, moved = FALSE, ok = TRUE))
    }
    err <- tryCatch({ googledrive::drive_mv(googledrive::as_id(meta$spreadsheet_id), path = googledrive::as_id(folder)); NULL }, error = function(e) conditionMessage(e))
    moved <- is.null(err)
    if (!moved) message("스프레드시트는 만들었지만 지정한 폴더로 옮기지 못했습니다.\n  원인: ", explain_drive_error(err), "\n  확인: google_folder_id(", folder, ")와 계정(", cfg$google_email, ")의 폴더 접근 권한.",
                        "\n  시트는 내 드라이브에 남아 있습니다: ", url)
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
