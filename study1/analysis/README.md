# Study 1 분석 파이프라인 (R)

export zip 하나를 넣고 명령 한 번으로 제외 기준 적용, 점수 계산, 신뢰도, 기술통계, 주요 모형, 민감도 분석까지
HTML 보고서 하나로 만든다. 실제 데이터가 없어도 가짜 데이터(`sim/`)로 끝까지 돌려 볼 수 있다.

```
analysis/
  run.R            실행 진입점 (보고서)
  coding.R         정성 코딩 파일, STAR 평정 파일 만들기 / 읽기
  config.yml       제외 기준과 척도 정의 (여기만 고치면 됨)
  config.local.yml 이 컴퓨터 전용 설정 (Google 이메일·폴더). config.yml을 덮어쓰고 git에 올라가지 않는다
  report.qmd       보고서 틀 (Quarto)      review.qmd  제외 기준 검토 보고서 틀
  R/               계산 코드
  sim/             가짜 데이터 생성기
  tests/validate.R 검증 (가짜 데이터에 넣은 효과를 되찾는지 등)
  renv.lock        패키지 버전 고정
  output/<실행시각>/   결과 (git에 올라가지 않음)
  private/         정성 코딩·STAR 키 파일 (git에 올라가지 않음)
```

## 1. 설치 (처음 한 번)

### macOS (Homebrew)
```bash
brew install r cmake            # cmake: 일부 패키지(nloptr)를 컴파일할 때 필요하다
brew install harfbuzz freetype fribidi libpng libtiff webp jpeg-turbo   # 그림(ragg)용 시스템 라이브러리. 패키지 설치 중 'configuration failed'가 나올 때만 필요
brew install --cask quarto      # 설치 중 맥 비밀번호를 물을 수 있다 (터미널에서 직접 입력)
```
`brew install --cask quarto`가 비밀번호를 받지 못하면 https://quarto.org/docs/get-started/ 에서 설치 파일(.pkg)을 받아 실행해도 된다.
(`quarto`가 PATH에 없는 곳에 설치했다면 `export QUARTO_PATH=/설치/경로/bin/quarto`를 먼저 실행한다.)

### Windows
1. R: https://cran.r-project.org 에서 "Download R for Windows" → base → 설치 파일 실행 (기본값으로 설치)
2. Rtools (패키지를 컴파일해야 할 때만): https://cran.r-project.org/bin/windows/Rtools/
3. Quarto: https://quarto.org/docs/get-started/ 에서 설치 파일 실행
4. 이후 명령은 "명령 프롬프트"나 PowerShell에서 실행한다 (`Rscript`가 안 잡히면 R 설치 폴더의 `bin`을 PATH에 추가)

### 확인
```bash
Rscript --version      # Rscript (R) version 4.x
quarto --version
```

### 패키지 설치 (renv가 `renv.lock`에 고정된 버전으로 설치한다)
**`analysis/` 폴더 안에서** 실행한다 (그래야 이 프로젝트의 패키지 폴더에 설치된다):
```bash
cd analysis
Rscript -e 'install.packages("renv", repos = "https://cloud.r-project.org"); renv::restore(prompt = FALSE)'
cd ..
```
몇 분 걸린다. 한 번만 하면 된다. 이후 `Rscript analysis/run.R ...`은 어느 폴더에서 실행해도 고정된 패키지 버전을 쓴다.
(R 버전이 `renv.lock`과 다르면 경고가 나오지만 대부분 그대로 동작한다.)

## 2. 가짜 데이터로 연습

```bash
Rscript analysis/sim/make_sim.R --out analysis/sim/out/sim.zip        # 셀당 30명 (config: analysis/sim/sim_config.yml)
Rscript analysis/run.R --export analysis/sim/out/sim.zip --config analysis/config.yml
```
결과는 `analysis/output/<실행시각>/` 에 만들어진다. `report.html`을 브라우저로 열면 된다.
가짜 데이터의 효과 크기, 제외 플래그 발생률, 셀당 N은 `analysis/sim/sim_config.yml`에서 바꾼다 (`--n 100 --seed 7`로도 가능).

## 3. 실제 데이터로 실행

1. /admin → 내보내기에서 zip을 받는다 (또는 `npm run export`). 기본은 테스트를 뺀 완료 세션이다.
2. 제외 기준을 정한다: **먼저 결과를 보지 않고** 검토 보고서를 만든다.
   ```bash
   Rscript analysis/run.R --export <zip> --config analysis/config.yml --review-exclusions
   ```
   `review_exclusions.html`에는 제외 기준 변수(탭 이탈 시간, 재접속·끊김·짧은 답변 빈도, STT 판정)와 셀별 인원만 있고
   설문 점수는 들어 있지 않다. 이것을 보고 `analysis/config.yml`의 `exclusions`(켬/끔, 임계값)를 정한다.
3. 보고서를 만든다.
   ```bash
   Rscript analysis/run.R --export <zip> --config analysis/config.yml
   ```

`output/<실행시각>/`: `report.html`, `tables/*.csv`, `figures/*.png`, `run_log.txt` (입력 zip의 manifest와 해시, config 전문,
R과 패키지 버전). 논문의 숫자는 `tables/`의 csv에서 가져오고, 어떤 실행에서 나왔는지는 `run_log.txt`로 추적한다.

### 입력 검증
manifest의 `export_schema`와 설문 `survey_version`을 확인하고 모르는 버전이면 중단한다. 문항의 척도, 하위척도, 역코딩, 범위는
zip 안의 `codebook.csv`에서 읽는다 (코드에 문항 번호가 들어 있지 않다). 새 설문 버전을 쓰려면 `config.yml`의
`input.survey_versions_supported`에 추가한다.

### 제외 기준 (`config.yml`)
기본 포함 조건은 완료, valid(주의 점검 통과), 테스트 아님이다. 그 위에 기준마다 켜고 끈다.

| 기준 | 기본 | 의미 |
|---|---|---|
| stt_severe | 켬 | 음성 확인에서 오인식 "심각" |
| answer_short | 켬 | 짧은 답변 |
| answer_truncated | 끔 | 중단 후 제출된 답변 |
| resumed | 끔 | 재접속 |
| tab_hidden_feedback | 끔 | 피드백 화면에서 탭이 가려진 누적 시간 ≥ 임계값(기본 60초) |

보고서에 기준별 순차 제외 수와 중복 수, 기준을 켰을 때/껐을 때 주요 효과 비교표가 들어간다.

## 4. 정성 코딩 파일 (OE1–OE4)

```bash
Rscript analysis/coding.R make --export <zip>             # xlsx 파일 (analysis/private/coding-<시각>/)
Rscript analysis/coding.R make --export <zip> --google    # Google 스프레드시트도 함께 만든다
```
- 파일 하나에 탭이 둘이다. **coding** 탭: 무작위 코딩 ID, 문항, 응답 텍스트, `codes`(빈 칸), 메모(빈 칸). **codebook** 탭: `code`, `description`.
  participant_id, 조건, 피드백 텍스트는 어디에도 없다. 행 순서는 무작위이다. 평정자가 2명이면 (`config.yml`의 `qualitative.raters: 2`) 평정자별 파일이
  따로 만들어진다 (코딩 ID는 같고 행 순서만 다르다).
- 코딩을 시작하기 전에 **codebook 탭에 코드 목록을 적는다** (미리 정해 두려면 `config.yml`의 `qualitative.codebook`에 목록을 적는다).
- 한 응답에 코드를 **여러 개** 붙일 수 있다. `codes` 칸에 쉼표로 구분해 적는다 (예: `praise, distrust`). 해당 코드가 없으면 비워 둔다.
- 키 파일(`coding_key.csv`: 코딩 ID ↔ participant_id, 조건)은 `analysis/private/`에만 저장된다 (git 제외). 스프레드시트로 올리지 않는다.
- 코딩이 끝나면:
  ```bash
  Rscript analysis/coding.R read --sheets rater1.xlsx,rater2.xlsx --key analysis/private/coding-<시각>/coding_key.csv
  ```
  (xlsx 대신 Google 스프레드시트 URL도 된다.) `output/coding-<시각>/`에 다음이 저장된다.
  - `coding_inclusion_long.csv`: 응답 × 코드의 포함 여부 (0/1), 평정자별
  - `code_frequencies_by_condition.csv`: 조건별(stance × modality) 코드 빈도. 그 코드가 **한 번 이상 나온 응답자 수와 비율** (문항별과 `all`=모든 문항)
  - 평정자가 2명이면 `interrater_agreement_by_code.csv`(코드별 포함 여부의 Cohen's kappa와 일치율)와 `interrater_agreement_summary.csv`(코드 평균·중앙값·최소·최대 kappa, 모든 칸을 합친 kappa)
  - 코드북에 없는 코드를 쓰면 경고가 나온다 (그 코드도 계산에는 포함된다).

### Google 스프레드시트 인증 (연구자가 직접, 한 번)
`--google`은 터미널에서 질문하지 않는다. 미리 대화형 R에서 로그인해 두면 저장된 토큰을 쓴다. **로그인은 한 번이면 된다**: Drive 권한(`drive`)을 받은 토큰은
Google Sheets API도 허용하고, googlesheets4가 그 토큰을 그대로 쓴다 (`drive_auth()` 후 `gs4_auth(token = drive_token())`, googlesheets4 문서 "Using googlesheets4 with googledrive").
Sheets API만으로는 파일을 폴더로 옮길 수 없으므로, 폴더를 지정하려면 이 Drive 권한이 필요하다.
1. **`analysis/config.local.yml`**(없으면 새로 만든다; git에 올라가지 않는다)에 쓸 구글 계정 이메일을 적는다:
   ```yaml
   google_email: "연구용계정@gmail.com"
   google_folder_id: ""     # 선택: 폴더 주소 .../folders/<여기> 의 ID
   ```
   `config.local.yml`의 값은 `config.yml`의 같은 항목을 덮어쓴다. 개인 값은 커밋되는 `config.yml`에 적지 않는다.
2. 터미널에서 analysis 폴더로 가서 R을 실행한다: `cd analysis` → `R`
3. R 안에서 실행한다. 브라우저가 열리면 계정을 고르고, **표시되는 권한 체크박스(Drive/Sheets 파일 보기·편집·만들기)를 모두 체크**한 뒤 계속한다:
   ```r
   googledrive::drive_auth(email = "연구용계정@gmail.com")
   ```
4. `q()`로 R을 끝낸다. 이제 아래를 실행해 확인한다.
   ```bash
   Rscript analysis/coding.R make --export analysis/sim/out/sim.zip --google
   ```
- 폴더를 쓰지 않고 Sheets만 쓸 거라면 `googlesheets4::gs4_auth(email = "...")`(Sheets 권한만)로도 된다. 나중에 폴더를 쓰게 되면 위 `drive_auth`를 한 번 하면 된다.
- `config.local.yml`의 `google_folder_id`(폴더 주소 `.../folders/<여기>`의 ID, 공유 드라이브 폴더도 가능)가 비어 있으면 인증한 계정의 "내 드라이브"에 만들고,
  값이 있으면 만든 뒤 그 폴더로 옮긴다. 폴더에 접근할 수 없거나 옮기지 못하면 원인을 한국어로 알려 주고 시트는 내 드라이브에 남긴다.
- 토큰이 없거나 만료되었으면 상황에 맞는 안내를 한국어로 출력하고 xlsx만 만든다 (프로그램은 멈추지 않는다). 폴더를 지정했는데 Drive 토큰만 없으면(Sheets 토큰은 있으면)
  시트는 만들고 Drive 인증 방법을 안내한다.
  평정자에게는 스프레드시트의 "공유"에서 직접 공유한다.

## 5. STAR 일치도

```bash
Rscript analysis/coding.R star-make --export <zip> [--google]
Rscript analysis/coding.R star-read --sheets rater1.xlsx[,rater2.xlsx] --key analysis/private/star-<시각>/star_key.csv --export <zip>
```
분석 대상 답변 36개를 seed 고정으로 단순 무작위 추출한다. 시트의 열은 평정 ID, transcript, S, TA, R(1–5 선택 목록), 메모이고 LLM 점수는 없다.
평정 ID ↔ participant_id 대응표는 `analysis/private/`에만 있다. 요소별(S, TA, R) 가중 kappa(quadratic)와 ICC로 사람–LLM 일치도를
계산하고, 평정자가 2명이면 사람–사람 일치도도 계산한다 (`output/star-<시각>/star_agreement.csv`).

## 6. 설정에서 자주 바꾸는 것

| 항목 | 위치 | 설명 |
|---|---|---|
| 제외 기준 | `exclusions` | 켬/끔, 탭 이탈 임계값 |
| 그림 언어 | `figure_language` | `en`(기본) / `ko` |
| ω 신뢰구간 bootstrap | `reliability.omega_bootstrap` | 기본 500, 최종 분석 시 2000 권장 (느려진다) |
| Google | `config.local.yml`의 `google_email`, `google_folder_id` | 위 인증 절차(`drive_auth` 한 번) 참고. 이 파일은 git 제외 |

## 7. 검증

```bash
Rscript analysis/tests/validate.R
```
가짜 데이터에 넣은 효과를 주요 모형이 되찾는지, 역코딩·척도 점수·제외 흐름도의 수가 손으로 계산한 값과 같은지,
제외 기준 검토 보고서에 결과 변수가 없는지, 정성 코딩 파일에 조건 정보가 없는지를 확인한다.
(가짜 데이터 생성기가 실제 export 형식을 따르는지는 `npm run test:unit`이 확인한다.)

## 8. 분석 내용 요약

- 점수: 문항 평균. 역코딩은 codebook의 reverse=true 문항만(`범위 최솟값 + 최댓값 − x`). 주의 점검(AT) 문항은 점수에서 제외.
- 모형: sum-to-zero 대비, Type III. partial η²와 95% 신뢰구간, 검정력 .80으로 탐지 가능한 최소 효과크기(f, partial η²).
  PS ~ stance × modality, SA_post ~ stance × modality + SA_pre (ANCOVA, 기울기 동질성 진단).
  보조 측정 5개는 한 묶음으로 Holm 보정 (효과 stance / modality / 상호작용마다 다섯 결과 변수에 걸쳐).
- 사후 비교: emmeans, stance 쌍별 (전체와 modality별), Holm 보정.
- 그림: 모든 그림은 `analysis/fonts/`의 Noto Sans KR(Regular·Bold, OFL 라이선스; Google Fonts의 변동 폭 글꼴에서 굵기 400/700을 뽑은 파일)로 그려서 컴퓨터의 시스템 글꼴과 무관하게 같은 결과가 나온다.
  `config.yml`의 `figure_language: en | ko`로 축 이름·범례·캡션·척도 이름의 언어를 고른다 (기본 en, 보고서 본문은 항상 한국어).
- 진단·민감도: QQ 그림, Levene, HC3 강건 검정, ART(PS와 보조 측정만), 제외 기준 비교표, 주차별 기술표.
- 탐색적: SMI 동기별 조절 효과, 행동 지표. 문항 단위 분석과 주차 공변량 모형은 하지 않는다.
