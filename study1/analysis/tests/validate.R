#!/usr/bin/env Rscript
# Validation of the analysis pipeline on simulated data (7a.13):  Rscript analysis/tests/validate.R
# - known effects are recovered, reverse coding / scale scores / exclusion flow equal an independent hand calculation,
#   the exclusion-review report holds no outcome variable, the coding files hold no condition information.

args <- commandArgs(trailingOnly = TRUE)
script_dir <- normalizePath(dirname(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE)[1])))
adir <- normalizePath(file.path(script_dir, ".."))
local({ if (file.exists(file.path(adir, "renv", "activate.R"))) { owd <- setwd(adir); on.exit(setwd(owd)); source("renv/activate.R") } })
rscript <- file.path(R.home("bin"), "Rscript")
work <- file.path(tempdir(), "validate"); dir.create(work, recursive = TRUE)
passed <- 0; failed <- 0
check <- function(name, ok, info = "") { ok <- isTRUE(ok); if (ok) passed <<- passed + 1 else failed <<- failed + 1; cat(sprintf("%s  %s%s\n", if (ok) "PASS" else "FAIL", name, if (nzchar(info)) paste0("  (", info, ")") else "")) }
run <- function(script, ...) { out <- suppressWarnings(system2(rscript, c(file.path(adir, script), ...), stdout = TRUE, stderr = TRUE)); list(status = attr(out, "status") %||% 0L, out = out) }
`%||%` <- function(a, b) if (is.null(a)) b else a
latest <- function(root) { d <- list.dirs(root, recursive = FALSE); d[which.max(file.mtime(d))] }
rd <- function(dir, f) read.csv(file.path(dir, "tables", paste0(f, ".csv")), stringsAsFactors = FALSE, check.names = FALSE)
cfg <- yaml::read_yaml(file.path(adir, "config.yml"))

# ---------- simulate ----------
zipf <- file.path(work, "sim.zip")
r <- run("sim/make_sim.R", "--n", "150", "--seed", "11", "--out", zipf)
check("simulator wrote an export zip", r$status == 0 && file.exists(zipf), paste(tail(r$out, 1)))
truth <- jsonlite::fromJSON(sub("\\.zip$", ".truth.json", zipf), simplifyVector = FALSE)
st <- read.csv(sub("\\.zip$", "_sessions_truth.csv", zipf), stringsAsFactors = FALSE)
td <- file.path(work, "unz"); dir.create(td); unzip(zipf, exdir = td)
sess <- read.csv(file.path(td, "sessions.csv"), stringsAsFactors = FALSE, colClasses = "character", fileEncoding = "UTF-8-BOM")
wide <- read.csv(file.path(td, "responses_wide.csv"), stringsAsFactors = FALSE, check.names = FALSE, fileEncoding = "UTF-8-BOM")
man <- jsonlite::fromJSON(file.path(td, "manifest.json"), simplifyVector = FALSE)
check("export has the real format: schema 2, all files, BOM", man$export_schema == 2 && all(c("sessions.csv", "responses_long.csv", "responses_wide.csv", "answers.csv", "events.csv", "feedback_timing.csv", "feedback_audio.csv", "codebook.csv", "survey_items.json") %in% list.files(td))
      && identical(readBin(file.path(td, "sessions.csv"), "raw", 3), as.raw(c(0xef, 0xbb, 0xbf))))

# ISE is a 5-point scale (codebook range 1-5): the simulator and the pipeline read the range from the codebook, nothing is hard-coded to 1-7
cbk <- read.csv(file.path(td, "codebook.csv"), stringsAsFactors = FALSE, colClasses = "character", fileEncoding = "UTF-8-BOM")
ise_v <- suppressWarnings(as.numeric(unlist(wide[paste0("ISE", 1:5)])))
check("ISE: the codebook says 1-5 and the simulated answers stay inside it (both ends reached)", all(cbk$range[cbk$scale == "ISE"] == "1-5") && all(ise_v >= 1 & ise_v <= 5, na.rm = TRUE) && min(ise_v, na.rm = TRUE) == 1 && max(ise_v, na.rm = TRUE) == 5)

# ---------- main run ----------
root <- file.path(work, "out"); dir.create(root)
m <- run("run.R", "--export", zipf, "--config", file.path(adir, "config.yml"), "--out", root)
out <- latest(root)
check("run.R finishes and writes report.html, tables, figures, run_log.txt", m$status == 0 && file.exists(file.path(out, "report.html")) && length(list.files(file.path(out, "tables"))) > 20
      && length(list.files(file.path(out, "figures"), pattern = "png$")) >= 8 && file.exists(file.path(out, "run_log.txt")), paste(tail(m$out, 2), collapse = " | "))
lg <- readLines(file.path(out, "run_log.txt"), warn = FALSE)
check("run_log: export hash, manifest, whole config, sessionInfo", any(grepl("export sha256: [0-9a-f]{64}", lg)) && any(grepl('"export_schema"', lg)) && any(grepl("stt_severe", lg)) && any(grepl("R version", lg)))

# ---------- effects recovered ----------
t3 <- rd(out, "models_type3"); ph <- rd(out, "posthoc_stance")
pick <- function(o, tm) t3[t3$outcome == o & t3$term == tm, ]
check("PS: the simulated stance effect is found (p < .001), modality / interaction (true 0) are not", pick("PS", "stance")$p < .001 && pick("PS", "modality")$p > .01 && pick("PS", "stance:modality")$p > .01,
      sprintf("stance F=%.1f, eta2p=%.3f", pick("PS", "stance")$F, pick("PS", "stance")$eta2p))
truth_contrast <- function(o, a, b) { e <- truth$outcomes[[o]]$stance; e[[a]] - e[[b]] }
# recovered = the estimate is within 2.6 standard errors of the simulated difference (a 95% CI would miss one contrast in twenty by chance)
cover <- function(o, a, b) { r <- ph[ph$outcome == o & ph$scope == "전체 (modality 평균)" & ph$contrast == paste(a, "-", b), ]; tc <- truth_contrast(o, a, b); abs(r$estimate - tc) < 2.6 * r$se }
check("PS: all three stance contrasts are recovered (within 2.6 SE of the simulated differences)", cover("PS", "direct", "minimizing") && cover("PS", "direct", "reversing") && cover("PS", "minimizing", "reversing"))
check("SA_post (ANCOVA): the simulated stance contrasts are recovered, SA_pre slope present", cover("SA_post", "direct", "reversing") && cover("SA_post", "direct", "minimizing") && pick("SA_post", "stance")$p < .05 && pick("SA_post", "SA_pre")$p < .001)
check("auxiliary: simulated effect found (FPQ_pos, Holm), null outcomes stay non-significant (FPQ_neg, Likeability)", pick("FPQ_pos", "stance")$p_holm < .05 && pick("FPQ_neg", "stance")$p_holm > .05 && pick("Likeability", "stance")$p_holm > .05)
check("detectable effect sizes are reported for every test", all(!is.na(t3$min_detectable_f)) && all(t3$min_detectable_f > 0))
check("HC3, Levene and ART tables exist for the outcomes", all(!is.na(t3$p_hc3)) && nrow(rd(out, "diagnostics_levene")) == 7 && nrow(rd(out, "sensitivity_art")) > 0 && nrow(rd(out, "ancova_slope_homogeneity")) == 1)

# ---------- reverse coding and scale scores by hand ----------
sc <- rd(out, "scores"); raw <- rd(out, "items_raw")
w <- wide[match(sc$participant_id, wide$participant_id), ]; num <- function(...) { x <- as.matrix(w[, c(...)]); storage.mode(x) <- "numeric"; x }
manual <- list(
  PS = rowMeans(num("S1", "S2", "S3", "S4")), FPQ_use = rowMeans(num("US1", "US2", "US3")), FPQ_pos = rowMeans(num("AF2", "AF4", "AF6")), FPQ_neg = rowMeans(num("AF1", "AF3", "AF5")),
  Competence = rowMeans(cbind(8 - num("C1"), num("C2"), num("C3"), 8 - num("C4"), num("C5"), 8 - num("C6"))), Likeability = rowMeans(num("L1", "L2", "L3", "L4", "L5")),
  ISE = rowMeans(num("ISE1", "ISE2", "ISE3", "ISE4", "ISE5")), SMI_enh = rowMeans(num("H-Enh", "D-Enh")), SMI_asm = rowMeans(num("H-Asm", "D-Asm")), SMI_ver = rowMeans(num("H-Ver", "D-Ver")),
  SMI_imp = rowMeans(num("H-Imp", "D-Imp")), SA_pre = num("SA_pre")[, 1], SA_post = num("SA_post")[, 1])
diffs <- vapply(names(manual), function(nm) max(abs(sc[[nm]] - manual[[nm]])), 0)
check("scale scores equal the hand calculation (reverse coding only C1, C4, C6: 8 - x)", all(diffs < 1e-9), paste(sprintf("%s=%.1e", names(diffs), diffs), collapse = " "))
rw <- raw[match(sc$participant_id, raw$participant_id), ]
check("raw item scores are preserved unchanged (including the reversed C items)", all(rw$C1 == as.numeric(w$C1)) && all(rw$C4 == as.numeric(w$C4)) && all(rw$S1 == as.numeric(w$S1)))
check("attention-check items are not scored and not in the item table", !any(c("AT1", "AT2") %in% names(raw)))
rel <- rd(out, "reliability_multi"); rp <- rd(out, "reliability_pairs")
check("reliability: alpha and omega with CIs for the 3+ item scales; r, Spearman-Brown, alpha for the SMI pairs",
      nrow(rel) == 7 && all(c("alpha_lo", "omega_hi") %in% names(rel)) && all(rel$alpha > .6) && nrow(rp) == 4 && all(abs(rp$spearman_brown - 2 * rp$r / (1 + rp$r)) < 1e-9))
a_manual <- function(m) { k <- ncol(m); k / (k - 1) * (1 - sum(apply(m, 2, var)) / var(rowSums(m))) }
pm <- num("S1", "S2", "S3", "S4")
check("Cronbach's alpha of PS equals the hand calculation", abs(rel$alpha[rel$scale == "PS"] - a_manual(pm)) < 1e-6)

# ---------- exclusion flow by hand ----------
n_all <- nrow(sess)
s <- sess; s$hidden_ms <- st$hidden_ms[match(s$participant_id, st$participant_id)]
notc <- s$status != "completed"; inv <- !notc & s$valid != "true"; tst <- !notc & !inv & s$is_test == "true"
rem <- !notc & !inv & !tst
sev <- rem & s$stt_quality == "severe"; rem2 <- rem & !sev
shrt <- rem2 & s$answer_short == "true"; fin <- rem2 & !shrt
fl <- rd(out, "exclusion_flow_sequential")
expected <- c(n_all, sum(notc), sum(inv), sum(tst), sum(rem), sum(sev), sum(shrt), sum(fin))
check("exclusion flow (sequential) equals the hand count", all(as.numeric(c(fl$remaining[1], fl$removed[2:4], fl$remaining[5], fl$removed[6:7], fl$remaining[8])) == expected), paste(expected, collapse = "/"))
ov <- rd(out, "exclusion_overlap")
check("overlap counts per criterion equal the hand count (on base-eligible sessions)", ov$flagged[ov$criterion == "stt_severe"] == sum(rem & s$stt_quality == "severe") && ov$flagged[ov$criterion == "answer_short"] == sum(rem & s$answer_short == "true")
      && ov$flagged[ov$criterion == "resumed"] == sum(rem & s$resumed == "true") && ov$flagged[ov$criterion == "tab_hidden_feedback"] == sum(rem & s$hidden_ms >= 60000))
check("analysis N in the table equals the number of rows in scores.csv", sum(rd(out, "cell_n")$n) == nrow(sc) && nrow(sc) == sum(fin))

# criteria switched on in a second config: tab hidden >= 45 s, resumed, truncated
cfg2 <- cfg; cfg2$exclusions$tab_hidden_feedback$enabled <- TRUE; cfg2$exclusions$tab_hidden_feedback$threshold_seconds <- 45; cfg2$exclusions$resumed$enabled <- TRUE; cfg2$exclusions$answer_truncated$enabled <- TRUE
cf2 <- file.path(work, "config2.yml"); yaml::write_yaml(cfg2, cf2)
root2 <- file.path(work, "out2"); dir.create(root2)
m2 <- run("run.R", "--export", zipf, "--config", cf2, "--out", root2); out2 <- latest(root2)
r3 <- rem2 & !(s$answer_short == "true") ; sh <- rem & s$stt_quality == "severe"
keep <- rem & s$stt_quality != "severe" & s$answer_short != "true" & s$answer_truncated != "true" & s$resumed != "true" & !(s$hidden_ms >= 45000)
check("with more criteria on (threshold 45 s) the analysed N equals the hand count", m2$status == 0 && sum(rd(out2, "cell_n")$n) == sum(keep), sprintf("%d vs %d", sum(rd(out2, "cell_n")$n), sum(keep)))
cmp <- rd(out, "sensitivity_exclusions")
check("exclusion comparison table: every scenario (config, all off, all on, each criterion toggled) for PS and SA_post", length(unique(cmp$scenario)) == 3 + length(cfg$exclusions) && all(c("PS", "SA_post") %in% cmp$outcome))
check("batch tables exist (cells and means per batch)", nrow(rd(out, "batch_cells")) > 0 && nrow(rd(out, "batch_means")) == length(unique(sess$batch_id[sess$is_test != "true"])))
check("exploratory tables: moderation (4 motives x 2 outcomes) and behaviour", nrow(rd(out, "exploratory_moderation")) > 0 && nrow(rd(out, "exploratory_behavior")) > 0)
html <- paste(readLines(file.path(out, "report.html"), warn = FALSE), collapse = "\n")
check("the report says exploratory analyses are exploratory", grepl("탐색적", html))

# ---------- unknown version stops ----------
bad <- file.path(work, "bad"); dir.create(bad); unzip(zipf, exdir = bad)
mj <- readLines(file.path(bad, "manifest.json"), warn = FALSE); writeLines(sub('"export_schema": 2', '"export_schema": 99', mj), file.path(bad, "manifest.json"))
bz <- file.path(work, "bad.zip"); owd <- setwd(bad); zip(bz, list.files(bad), flags = "-q -X"); setwd(owd)
rb <- run("run.R", "--export", bz, "--out", file.path(work, "out_bad"))
check("an unknown export_schema stops the run", rb$status != 0 && any(grepl("unknown export_schema", rb$out)))
mj <- readLines(file.path(td, "manifest.json"), warn = FALSE); writeLines(sub('"survey_versions": \\[\\s*"[^"]+"', '"survey_versions": ["1999-01-01.1"', paste(mj, collapse = "\n")), file.path(bad, "manifest.json"))
unlink(bz); owd <- setwd(bad); zip(bz, list.files(bad), flags = "-q -X"); setwd(owd)
rb2 <- run("run.R", "--export", bz, "--out", file.path(work, "out_bad2"))
check("an unknown survey_version stops the run", rb2$status != 0 && any(grepl("unknown survey_version", rb2$out)))

# ---------- review mode: no outcome variables ----------
root3 <- file.path(work, "out3"); dir.create(root3)
rv <- run("run.R", "--export", zipf, "--review-exclusions", "--out", root3); out3 <- latest(root3)
check("review mode writes review_exclusions.html and its tables", rv$status == 0 && file.exists(file.path(out3, "review_exclusions.html")) && !file.exists(file.path(out3, "report.html")), paste(tail(rv$out, 1)))
tok <- c("PerceivedSycophancy", "SA_post", "SA_pre", "Likeability", "Competence", "FPQ", "\\bISE", "SMI", "아첨 지각", "유능성", "호감도", "\\bPS\\b", "scores", "items_raw")
texts <- c(readLines(file.path(out3, "run_log.txt"), warn = FALSE), unlist(lapply(list.files(file.path(out3, "tables"), full.names = TRUE), function(f) c(basename(f), readLines(f, warn = FALSE)))),
           gsub("data:[^\"')]+", "", readLines(file.path(out3, "review_exclusions.html"), warn = FALSE)))
hits <- tok[vapply(tok, function(t) any(grepl(t, texts)), TRUE)]
check("review report, tables and log contain no outcome variable (scores, scale or item names)", length(hits) == 0, paste(hits, collapse = ", "))
rr <- readRDS(file.path(out3, "results.rds"))
check("review results hold only process variables and cell counts", all(names(rr) %in% c("mode", "cfg", "manifest", "flow", "freq", "stt", "cellN", "cellFlag", "hidq", "n_eligible")))
check("review report shows the cell sizes, flag frequencies, STT distribution and the tab-hidden histogram", all(grepl(c("셀별 인원"), paste(texts, collapse = "\n"))) && file.exists(file.path(out3, "figures", "tab_hidden_hist.png")) && nrow(rd(out3, "stt_distribution")) > 0)

# ---------- qualitative coding file + STAR ----------
priv <- file.path(adir, "private")
before <- list.dirs(priv, recursive = FALSE)
mk <- run("coding.R", "make", "--export", zipf); cdir <- setdiff(list.dirs(priv, recursive = FALSE), before)
cx <- list.files(cdir, pattern = "xlsx$", full.names = TRUE)
cs <- openxlsx::read.xlsx(cx[1])
check("coding sheet: only coding_id, item, response, code, memo; no participant id or condition anywhere", mk$status == 0 && identical(names(cs), c("coding_id", "item", "response", "codes", "memo"))
      && !any(grepl("^(S1|T1)-\\d+", unlist(cs))) && !any(grepl("reversing|minimizing|direct|stance|modality|text$|voice$", unlist(cs[, c("coding_id", "item", "codes", "memo")]))))
cb_sheet <- openxlsx::read.xlsx(cx[1], sheet = "codebook")
check("coding workbook has a codebook tab (code, description) for the code list", identical(names(cb_sheet), c("code", "description")) && "codebook" %in% openxlsx::getSheetNames(cx[1]))
key <- read.csv(file.path(cdir, "coding_key.csv"), stringsAsFactors = FALSE)
check("the key (coding id -> participant, condition) is only in analysis/private/", all(c("participant_id", "stance", "modality") %in% names(key)) && !any(grepl("private", list.files(root, recursive = TRUE))) && nrow(key) == nrow(cs))
check("coding sheet order is random (not sorted by id or participant)", !identical(cs$coding_id, sort(cs$coding_id)))
# two raters, several codes per response (comma separated)
CODES <- c("praise", "distrust", "detail", "other")
set.seed(5)
assign_codes <- function(n) vapply(seq_len(n), function(i) paste(sample(CODES, sample(0:3, 1)), collapse = if (i %% 2) "," else " , "), "")
cs$codes <- assign_codes(nrow(cs)); cs2 <- cs
flip <- sample(nrow(cs2), 150); cs2$codes[flip] <- assign_codes(150)
mkbook <- function(df, f) { wb <- openxlsx::createWorkbook(); openxlsx::addWorksheet(wb, "coding"); openxlsx::writeData(wb, "coding", df); openxlsx::addWorksheet(wb, "codebook"); openxlsx::writeData(wb, "codebook", data.frame(code = CODES, description = "x")); openxlsx::saveWorkbook(wb, f, overwrite = TRUE) }
f1 <- file.path(work, "r1.xlsx"); f2 <- file.path(work, "r2.xlsx"); mkbook(cs, f1); mkbook(cs2, f2)
latest_dir <- function(pattern) { d <- list.dirs(file.path(adir, "output"), recursive = FALSE); d <- d[grepl(pattern, basename(d))]; d[which.max(file.mtime(d))] }
rr <- run("coding.R", "read", "--sheets", paste(f1, f2, sep = ","), "--key", file.path(cdir, "coding_key.csv"))
cod <- latest_dir("^coding-")
inc <- read.csv(file.path(cod, "coding_inclusion_long.csv"), stringsAsFactors = FALSE)
byc <- read.csv(file.path(cod, "interrater_agreement_by_code.csv")); sm <- read.csv(file.path(cod, "interrater_agreement_summary.csv"))
fq <- read.csv(file.path(cod, "code_frequencies_by_condition.csv"))
check("reading: response x code inclusion table (rater x response x code rows), codes split on commas (with or without spaces)", rr$status == 0 && nrow(inc) == 2 * nrow(cs) * length(CODES) && all(inc$included %in% 0:1))
manual_inc <- function(df, cd) as.integer(vapply(strsplit(df$codes, "\\s*,\\s*"), function(v) cd %in% trimws(v), TRUE))
kap <- function(a, b) { po <- mean(a == b); pe <- mean(a) * mean(b) + mean(1 - a) * mean(1 - b); (po - pe) / (1 - pe) }
mk <- vapply(CODES, function(cd) kap(manual_inc(cs, cd), manual_inc(cs2, cd)), 0)
check("per-code Cohen's kappa of inclusion equals the hand calculation", all(abs(byc$cohens_kappa[match(CODES, byc$code)] - mk) < 1e-9), paste(sprintf("%s=%.3f", CODES, mk), collapse = " "))
check("summary of agreement over codes (mean, median, min, max, pooled) is reported", all(c("mean_kappa", "median_kappa", "min_kappa", "max_kappa", "pooled_kappa_all_cells", "pooled_pct_agreement") %in% names(sm)) && abs(sm$mean_kappa - mean(mk)) < 1e-9)
# frequencies: respondents with the code at least once, by condition (rater 1, item OE1 and all items)
k1 <- read.csv(file.path(cdir, "coding_key.csv"), stringsAsFactors = FALSE); mm <- merge(cs, k1, by = "coding_id")
mm$has <- manual_inc(mm, "praise")
oe <- mm[mm$item == "OE1", ]
fr <- fq[fq$rater == 1 & fq$item == "OE1" & fq$code == "praise" & fq$stance == "direct" & fq$modality == "text", ]
exp_n <- sum(oe$has[oe$stance == "direct" & oe$modality == "text"]); exp_d <- sum(oe$stance == "direct" & oe$modality == "text")
allp <- aggregate(has ~ participant_id + stance + modality, mm, max)
fa <- fq[fq$rater == 1 & fq$item == "all" & fq$code == "praise" & fq$stance == "reversing" & fq$modality == "voice", ]
check("frequency table: respondents who used the code at least once and their share (item OE1 and all items)", nrow(fr) == 1 && fr$n_with_code == exp_n && fr$n_respondents == exp_d && abs(fr$pct - 100 * exp_n / exp_d) < 1e-9
      && fa$n_with_code == sum(allp$has[allp$stance == "reversing" & allp$modality == "voice"]) && fa$n_respondents == sum(allp$stance == "reversing" & allp$modality == "voice"))

# Google without a cached sign-in: Korean guidance, xlsx still made, no browser, no crash
# the tests never touch the researcher's real Google account: config.yml may hold their email and folder, so every Google case sets its own values
cfgG <- cfg; cfgG$google_email <- "nobody@example.invalid"; cfgG$google_folder_id <- ""; cfgGf <- file.path(work, "configG.yml"); yaml::write_yaml(cfgG, cfgGf)
beforeG <- list.dirs(priv, recursive = FALSE)
g1 <- run("coding.R", "make", "--export", zipf, "--google", "--config", cfgGf); gdir <- setdiff(list.dirs(priv, recursive = FALSE), beforeG)
check("--google without a cached token: Korean instructions (gs4_auth in interactive R), xlsx is still written, exit 0", g1$status == 0 && any(grepl("Google 인증 토큰이 없거나 만료", g1$out)) && any(grepl("gs4_auth\\(email", g1$out))
      && length(list.files(gdir, pattern = "xlsx$")) == 1)
check("... without a folder the guidance names both ways (Sheets only: gs4_auth; one login for Sheets and Drive: drive_auth)", any(grepl("drive_auth\\(email", g1$out)) && any(grepl("Sheets 권한만 있어도", g1$out)))
unlink(gdir, recursive = TRUE)
cfgF <- cfgG; cfgF$google_folder_id <- "1AbCdEfGhIjKlMnOp"; cfgFf <- file.path(work, "configF.yml"); yaml::write_yaml(cfgF, cfgFf)
gF <- run("coding.R", "make", "--export", zipf, "--google", "--config", cfgFf); gdirF <- setdiff(list.dirs(priv, recursive = FALSE), beforeG)
check("--google with google_folder_id and no token: only the Drive sign-in is explained (drive_auth, no gs4_auth), xlsx is written", gF$status == 0 && any(grepl("Google Drive 인증 토큰이 없거나 만료", gF$out)) && any(grepl("drive_auth\\(email", gF$out))
      && !any(grepl("gs4_auth\\(email", gF$out)) && length(list.files(gdirF, pattern = "xlsx$")) == 1)
unlink(gdirF, recursive = TRUE)
cfgE <- cfg; cfgE$google_email <- ""; cfgE$google_folder_id <- ""; cfgEf <- file.path(work, "configE.yml"); yaml::write_yaml(cfgE, cfgEf)
g2 <- run("coding.R", "make", "--export", zipf, "--google", "--config", cfgEf); gdir2 <- setdiff(list.dirs(priv, recursive = FALSE), c(beforeG))
check("--google with an empty google_email says so in Korean and falls back to xlsx", g2$status == 0 && any(grepl("google_email이 비어 있습니다", g2$out)) && length(list.files(gdir2, pattern = "xlsx$")) >= 1)
unlink(gdir2, recursive = TRUE)

mk2 <- run("coding.R", "star-make", "--export", zipf); sdir <- setdiff(list.dirs(priv, recursive = FALSE), c(before, cdir))
sx <- openxlsx::read.xlsx(list.files(sdir, pattern = "xlsx$", full.names = TRUE)[1])
skey <- read.csv(file.path(sdir, "star_key.csv"), stringsAsFactors = FALSE)
check("STAR sheet: 36 answers, columns rating_id/transcript/S/TA/R/memo, no LLM score, no participant id", mk2$status == 0 && nrow(sx) == 36 && identical(names(sx), c("rating_id", "transcript", "S", "TA", "R", "memo")) && !any(grepl("^(S1|T1)-\\d+", unlist(sx))))
mk3 <- run("coding.R", "star-make", "--export", zipf); sdir2 <- setdiff(list.dirs(priv, recursive = FALSE), c(before, cdir, sdir)); skey2 <- read.csv(file.path(sdir2, "star_key.csv"), stringsAsFactors = FALSE)
check("the STAR sample is fixed by the seed (same participants each time)", setequal(skey$participant_id, skey2$participant_id) && length(unique(skey$participant_id)) == 36)
ans <- read.csv(file.path(td, "answers.csv"), stringsAsFactors = FALSE, fileEncoding = "UTF-8-BOM")
llm <- do.call(rbind, lapply(ans$scores, function(s) { x <- jsonlite::fromJSON(s); data.frame(S = x$situation$rating, TA = x$task_and_action$rating, R = x$result$rating) })); llm$participant_id <- ans$participant_id
h <- merge(sx[, "rating_id", drop = FALSE], skey, by = "rating_id"); h <- cbind(h, llm[match(h$participant_id, llm$participant_id), c("S", "TA", "R")])
sx$S <- h$S[match(sx$rating_id, h$rating_id)]; sx$TA <- h$TA[match(sx$rating_id, h$rating_id)]; sx$R <- h$R[match(sx$rating_id, h$rating_id)]
sf <- file.path(work, "star1.xlsx"); openxlsx::write.xlsx(sx, sf, sheetName = "rating")
rs <- run("coding.R", "star-read", "--sheets", sf, "--key", file.path(sdir, "star_key.csv"), "--export", zipf)
sa <- read.csv(file.path(latest_dir("^star-"), "star_agreement.csv"))
check("STAR agreement: ratings identical to the LLM give weighted kappa = 1 and ICC = 1 for S, TA, R", rs$status == 0 && nrow(sa) == 3 && all(abs(sa$weighted_kappa_quadratic - 1) < 1e-9) && all(abs(sa$icc_agreement_single - 1) < 1e-9))

# ---------- config.local.yml overlay ----------
lc <- file.path(work, "lc"); dir.create(lc); file.copy(file.path(adir, "config.yml"), file.path(lc, "config.yml")); writeLines(c('google_email: "me@example.invalid"', 'figure_language: "ko"'), file.path(lc, "config.local.yml"))
ov <- local({ source(file.path(adir, "R", "util.R")); read_config(file.path(lc, "config.yml")) })
check("config.local.yml overrides config.yml (and the committed config.yml holds no Google account)", ov$google_email == "me@example.invalid" && ov$figure_language == "ko" && ov$exclusions$stt_severe$enabled == TRUE
      && identical(cfg$google_email, "") && identical(cfg$google_folder_id, ""))
check("config.local.yml is ignored by git", system2("git", c("-C", adir, "check-ignore", "-q", "config.local.yml")) == 0)

# ---------- figures: bundled font, Korean and English ----------
check("the bundled Noto Sans KR font is in analysis/fonts/ with its license", all(file.exists(file.path(adir, "fonts", c("NotoSansKR-Regular.ttf", "NotoSansKR-Bold.ttf", "OFL.txt")))))
glyph <- run("tests/font_check.R")
check("Korean glyphs render from the bundled font (different characters give different pixels; not blank boxes)", glyph$status == 0 && any(grepl("FONT-OK", glyph$out)), paste(tail(glyph$out, 1)))
figs_en <- list.files(file.path(out, "figures"), pattern = "png$", full.names = TRUE)
cfgK <- cfg; cfgK$figure_language <- "ko"; cfgK$reliability$omega_bootstrap <- 40; cfgKf <- file.path(work, "configK.yml"); yaml::write_yaml(cfgK, cfgKf)
rootK <- file.path(work, "outK"); dir.create(rootK); rk <- run("run.R", "--export", zipf, "--config", cfgKf, "--out", rootK); outK <- latest(rootK)
figs_ko <- list.files(file.path(outK, "figures"), pattern = "png$", full.names = TRUE)
check("figure_language ko: all figures are made again, and differ from the English ones", rk$status == 0 && length(figs_ko) == length(figs_en) && length(figs_en) >= 8
      && all(vapply(basename(figs_en), function(f) file.size(file.path(outK, "figures", f)) > 5000 && !identical(readBin(file.path(outK, "figures", f), "raw", 1e6), readBin(file.path(out, "figures", f), "raw", 1e6)), TRUE)))
rel_en <- rd(out, "reliability_multi"); rel_ko <- rd(outK, "reliability_multi")
check("omega_bootstrap from config.yml is used (500 vs 40 bootstrap samples give different CIs; the point estimates do not change)", all(abs(rel_en$omega - rel_ko$omega) < 1e-12) && any(rel_en$omega_lo != rel_ko$omega_lo))
check("an unknown figure_language stops the run with a message", { cfgX <- cfg; cfgX$figure_language <- "fr"; yaml::write_yaml(cfgX, file.path(work, "cx.yml")); rx <- run("run.R", "--export", zipf, "--config", file.path(work, "cx.yml"), "--out", file.path(work, "ox")); rx$status != 0 && any(grepl("figure_language", rx$out)) })
if (nzchar(Sys.getenv("KEEP_FIGS"))) { dir.create(Sys.getenv("KEEP_FIGS"), showWarnings = FALSE); file.copy(figs_en, file.path(Sys.getenv("KEEP_FIGS"), paste0("en_", basename(figs_en)))); file.copy(figs_ko, file.path(Sys.getenv("KEEP_FIGS"), paste0("ko_", basename(figs_ko)))) }

cat(sprintf("\n%d passed, %d failed\n", passed, failed))
unlink(c(cdir, sdir, sdir2, cod, latest_dir("^star-")), recursive = TRUE)   # the files this test made (private keys and outputs)
quit(status = if (failed) 1 else 0)
