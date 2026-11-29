# Display helpers of the Quarto reports (also copied next to the .qmd when rendering).

tab <- function(df, digits = 2, caption = NULL, ...) {
  if (is.null(df) || !nrow(df)) return(knitr::asis_output("_(없음)_"))
  num <- vapply(df, is.numeric, TRUE)
  df[num] <- lapply(df[num], function(x) ifelse(is.na(x), "", formatC(x, digits = digits, format = "f")))
  knitr::kable(df, caption = caption, row.names = FALSE, ...)
}
pfmt <- function(p) ifelse(is.na(p), "", ifelse(p < .001, "<.001", sub("^0", "", sprintf("%.3f", p))))
