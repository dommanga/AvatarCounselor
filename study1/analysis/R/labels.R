# Figure text in two languages (config figure_language: en | ko) and the font. The report body is always Korean.

FIG_FAMILY <- "NotoSansKR"

FIG_TEXT <- list(
  en = list(stance = "stance", modality = "modality",
            caption_cells = "Black: cell mean and 95% CI; light points: individual scores",
            qq_x = "Theoretical quantiles", qq_y = "Standardized residuals",
            hid_x = "Cumulative time the tab was hidden on the feedback screen (s)", hid_y = "Participants", hid_caption = "Dashed line: current threshold (%s s)"),
  ko = list(stance = "stance", modality = "modality",
            caption_cells = "검은 점·선: 셀 평균과 95% 신뢰구간, 연한 점: 개별 점수",
            qq_x = "이론 분위수", qq_y = "표준화 잔차",
            hid_x = "피드백 화면에서 탭이 가려진 누적 시간 (초)", hid_y = "참가자 수", hid_caption = "점선: 현재 임계값 (%s초)")
)

fig_lang <- function(cfg) {
  l <- cfg$figure_language %||% "en"
  if (!l %in% names(FIG_TEXT)) stop("figure_language must be 'en' or 'ko', not '", l, "'")
  l
}
fig_text <- function(cfg, key) FIG_TEXT[[fig_lang(cfg)]][[key]]
# scale name in the figure language (label_en / label in config.yml)
scale_label <- function(cfg, v) {
  d <- cfg$scales[[v]]
  if (is.null(d)) return(v)
  if (fig_lang(cfg) == "en") d$label_en %||% d$label else d$label
}

# Register the bundled font (analysis/fonts/) once, so figures do not depend on the fonts of the computer.
register_fonts <- function(dir = getOption("study1.fonts", file.path("analysis", "fonts"))) {
  reg <- file.path(dir, "NotoSansKR-Regular.ttf"); bold <- file.path(dir, "NotoSansKR-Bold.ttf")
  if (!file.exists(reg) || !file.exists(bold)) stop("font files not found: ", reg, " / ", bold)
  systemfonts::register_font(name = FIG_FAMILY, plain = reg, bold = bold)
  invisible(reg)
}

fig_theme <- function(base_size = 12) ggplot2::theme_minimal(base_size = base_size, base_family = FIG_FAMILY)

# every figure is written with ragg (fonts through systemfonts), never with the system's default device
fig_save <- function(p, file, width, height, dpi = 150) {
  ggplot2::ggsave(file, p, width = width, height = height, dpi = dpi, device = ragg::agg_png, bg = "white")
  invisible(file)
}
