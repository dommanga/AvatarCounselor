#!/usr/bin/env Rscript
# Korean glyphs must come from the bundled font: two different Korean characters must render to different, non-empty pictures.
script_dir <- normalizePath(dirname(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[1])))
adir <- normalizePath(file.path(script_dir, ".."))
local({ if (file.exists(file.path(adir, "renv", "activate.R"))) { owd <- setwd(adir); on.exit(setwd(owd)); source("renv/activate.R") } })
for (f in list.files(file.path(adir, "R"), pattern = "^(util|labels)\\.R$", full.names = TRUE)) source(f)
options(study1.fonts = file.path(adir, "fonts"))
register_fonts()
render <- function(txt) {
  f <- tempfile(fileext = ".png")
  ragg::agg_png(f, width = 160, height = 160, res = 72)
  grid::grid.text(txt, gp = grid::gpar(fontfamily = FIG_FAMILY, fontsize = 90))
  grDevices::dev.off()
  readBin(f, "raw", 1e6)
}
a <- render("한"); b <- render("글"); l <- render("A"); blank <- render("")
path <- systemfonts::match_fonts(FIG_FAMILY)$path
ok <- !identical(a, b) && !identical(a, blank) && !identical(b, blank) && !identical(a, l) && grepl("NotoSansKR", path)
cat(if (ok) "FONT-OK" else "FONT-FAIL", path, "\n")
quit(status = if (ok) 0 else 1)
