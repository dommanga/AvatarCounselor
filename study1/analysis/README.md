# Study 1 분석 파이프라인 (R)

export zip 하나를 넣고 명령 한 번으로 제외 기준 적용, 점수 계산, 신뢰도, 기술통계, 주요 모형, 민감도 분석까지
HTML 보고서 하나로 만든다. 실제 데이터가 없어도 가짜 데이터(`sim/`)로 끝까지 돌려 볼 수 있다.

```
analysis/
  run.R            실행 진입점 (보고서)
  coding.R         정성 코딩 파일, STAR 평정 파일 만들기 / 읽기
  config.yml       제외 기준과 척도 정의 (여기만 고치면 됨)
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
- 코딩용 시트에는 무작위 코딩 ID, 문항, 응답 텍스트, 빈 코드 열, 빈 메모 열만 있다. participant_id, 조건, 피드백 텍스트는 없다.
  행 순서는 무작위이다. 평정자가 2명이면 (`config.yml`의 `qualitative.raters: 2`) 평정자별 파일이 따로 만들어진다 (코딩 ID는 같고 행 순서만 다르다).
- 키 파일(`coding_key.csv`: 코딩 ID ↔ participant_id, 조건)은 `analysis/private/`에만 저장된다 (git 제외). 스프레드시트로 올리지 않는다.
- 코딩이 끝나면:
  ```bash
  Rscript analysis/coding.R read --sheets rater1.xlsx,rater2.xlsx --key analysis/private/coding-<시각>/coding_key.csv
  ```
  (xlsx 대신 Google 스프레드시트 URL도 된다.) 조건별 코드 빈도표와 평정자 간 일치도(일치율, Cohen's kappa)가 `output/coding-<시각>/`에 저장된다.
  코드 열에는 응답당 코드 하나를 적는다.

### Google 스프레드시트 최초 인증 (연구자가 직접, 한 번)
1. `Rscript analysis/coding.R make --export <zip> --google`을 실행하면 브라우저가 열린다.
2. 연구용 Google 계정을 고르고 "Google Sheets와 Google Drive 파일" 권한을 허용한다.
3. 터미널로 돌아오면 스프레드시트가 만들어지고 URL이 출력된다. 평정자에게는 스프레드시트의 "공유"에서 직접 공유한다.
4. 인증 정보는 R의 캐시에 저장되어 다음부터는 묻지 않는다. 문제가 생기면 `--google` 없이 xlsx를 쓴다.

## 5. STAR 일치도

```bash
Rscript analysis/coding.R star-make --export <zip> [--google]
Rscript analysis/coding.R star-read --sheets rater1.xlsx[,rater2.xlsx] --key analysis/private/star-<시각>/star_key.csv --export <zip>
```
분석 대상 답변 36개를 seed 고정으로 단순 무작위 추출한다. 시트의 열은 평정 ID, transcript, S, TA, R(1–5 선택 목록), 메모이고 LLM 점수는 없다.
평정 ID ↔ participant_id 대응표는 `analysis/private/`에만 있다. 요소별(S, TA, R) 가중 kappa(quadratic)와 ICC로 사람–LLM 일치도를
계산하고, 평정자가 2명이면 사람–사람 일치도도 계산한다 (`output/star-<시각>/star_agreement.csv`).

## 6. 검증

```bash
Rscript analysis/tests/validate.R
```
가짜 데이터에 넣은 효과를 주요 모형이 되찾는지, 역코딩·척도 점수·제외 흐름도의 수가 손으로 계산한 값과 같은지,
제외 기준 검토 보고서에 결과 변수가 없는지, 정성 코딩 파일에 조건 정보가 없는지를 확인한다.
(가짜 데이터 생성기가 실제 export 형식을 따르는지는 `npm run test:unit`이 확인한다.)

## 7. 분석 내용 요약

- 점수: 문항 평균. 역코딩은 codebook의 reverse=true 문항만(`범위 최솟값 + 최댓값 − x`). 주의 점검(AT) 문항은 점수에서 제외.
- 모형: sum-to-zero 대비, Type III. partial η²와 95% 신뢰구간, 검정력 .80으로 탐지 가능한 최소 효과크기(f, partial η²).
  PS ~ stance × modality, SA_post ~ stance × modality + SA_pre (ANCOVA, 기울기 동질성 진단).
  보조 측정 5개는 한 묶음으로 Holm 보정 (효과 stance / modality / 상호작용마다 다섯 결과 변수에 걸쳐).
- 사후 비교: emmeans, stance 쌍별 (전체와 modality별), Holm 보정.
- 진단·민감도: QQ 그림, Levene, HC3 강건 검정, ART(PS와 보조 측정만), 제외 기준 비교표, 주차별 기술표.
- 탐색적: SMI 동기별 조절 효과, 행동 지표. 문항 단위 분석과 주차 공변량 모형은 하지 않는다.
