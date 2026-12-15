# Rules for Claude Code in this repository

## Destructive operations (study1)
- 데이터 파기, DB 리셋, 슬롯 생성은 연구자만 실행한다. Claude Code는 plan 생성(`--plan`)과 dry-run(`--dry-run`)까지만 한다.
  - 대상: `npm run purge-withdrawn`, `npm run purge-audio`, `npm run db:reset`, `npm run gen-slots`, 그리고 `--execute` 또는 `--prod`가 붙은 모든 명령.
  - `.claude/settings.json`의 `permissions.deny`가 이를 막는다. 우회하지 않는다 (`node -e`로 lib 함수를 직접 호출하는 것 포함).
- Claude Code는 /admin 파기 API(`/api/admin/purge_preview`, `/api/admin/purge_execute`)를 호출하지 않는다. 파기 plan 생성도 CLI의 `--plan`/`--dry-run`만 쓴다.
- Neon branch: `dev`는 연구자 리허설 전용이다. 자동 테스트(`npm run test:*`)는 `test` branch(`study1/.env.test`)에서만 돈다.
  테스트 스크립트는 그 외 DB에서 스스로 실행을 거부한다. 거부되면 `--host`나 환경변수로 돌파하지 말고 연구자에게 알린다.
- 테스트는 자기가 만든 세션만 건드린다. 공유 DB의 다른 세션을 지우거나 바꾸지 않는다.

## 데이터 보관 (study1)
- 코치 음성(`feedback_audio` mp3)은 연구 데이터로 보관하며 `purge-audio` 대상이 아니다 (음향 특성 분석에 쓴다).
  단, 파기를 선택한 참가자의 중단 세션(`destroy_pending`)은 `purge-withdrawn`이 코치 음성까지 파기한다.
- Blob 스토어는 Production/Preview/Development가 하나를 함께 쓰고, 경로의 첫 칸(접두사)으로만 구분한다:
  Production `production/`, Preview `preview/` (`VERCEL_ENV`), 자동 테스트 `test/` (`BLOB_PREFIX=test`, **별도의 test 스토어**).
  접두사는 접근 권한을 나누지 않는다. 같은 스토어의 토큰이면 어느 접두사든 읽고 지울 수 있다.
- 코치 음성 내려받기(`npm run export-coach-audio`)는 읽기 전용이다. `--prefix`로 접두사를 고르고(기본 `test`), `production`은 `--prod`가 함께 있어야 읽는다.
