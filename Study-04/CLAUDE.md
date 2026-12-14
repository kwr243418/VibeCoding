<!-- 작성: 2026-12-14 18:22 / 수정: 2026-12-14 18:24 (.env 보호 상태 반영), 2026-12-14 18:27 (사용 모델·엔드포인트 추가), 2026-12-14 18:36 (텍스트 모델을 liquid/lfm-3-1.7b:free로 교체), 2026-12-14 18:44 (PRD 3단계 반영), 2026-12-14 19:26 (1단계 구현 반영), 2026-12-15 01:16 (대체 이미지 모델 반영), 2026-12-15 01:36 (2단계 구현 반영), 2026-12-15 01:44 (모델 교체 반영), 2026-12-15 01:56 (3단계 구현 반영), 2026-12-15 02:24 (코드 리뷰 반영), 2026-12-15 03:07 (서브에이전트 검토·최적화·UX 반영) -->
# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 개요

`VibeCoding` 저장소(git 루트는 상위 폴더)의 네 번째 연습 프로젝트로, 냉장고 사진에서 재료를 인식해 레시피를 추천하는 웹 앱이다. 요구사항은 `PRD_step1.md`(재료 인식)·`PRD_step2.md`(레시피 생성)·`PRD_step3.md`(프로필·레시피 저장)에 있고 단계 순서대로 구현한다. 2026-12-15 현재 3단계까지 모두 구현됐다.

저장소의 각 `Study-NN` 폴더는 서로 독립적으로 실행된다. 다른 Study 폴더의 파일을 import하거나 참조하지 않으며, 의존성·`.gitignore`도 이 폴더 안에 둔다(루트 `.gitignore`에는 `.DS_Store`만 있다). 순수 웹(HTML/CSS/JS, 빌드 도구 없음) 구성의 참고 사례는 `../Study-02/`·`../Study-03/`, Python 구성은 `../Study-01/`이다.

## 실행

- `node server.js` → `http://localhost:3000` (Node 18+, `npm install` 없음, 포트는 `PORT`, 데이터 폴더는 `DATA_DIR` 환경 변수. 시험할 때는 `PORT=3100 DATA_DIR=<임시 폴더>`로 따로 띄워 실제 `data/`를 건드리지 않는다). 서버는 `127.0.0.1`에만 바인딩한다(로그인이 없어서 의도적으로 다른 기기 접속을 막음).
- 테스트·린트 설정은 없다. 문법 확인은 `node --check <파일>`. `lib/`의 함수는 `fetchImpl`·`chatImpl`·`delays`·`timeoutMs`를 인자로 받으므로, 가짜 응답을 주입해 Node 스크립트로 점검한다(429 재시도·깨진 JSON 등). 화면은 헤드리스 Chrome(CDP)으로 점검했다.
- 429는 두 종류다. 제공자 공용 풀(`upstream rate-limited`, 시간이 지나면 풀림)과 **계정의 하루 무료 한도**(`free-models-per-day`, 크레딧이 없으면 모든 무료 모델 합쳐 하루 50회, UTC 자정 = 한국 시간 오전 9시에 초기화)다. 실제 API 테스트는 하루 한도를 금방 쓰므로, 화면·로직 점검은 가짜 응답으로 하고 실제 호출은 꼭 필요한 만큼만 한다.

## 구조

- `server.js`: `.env`에서 키를 읽고(없으면 종료), `public/`만 정적으로 내보내며(`..` 경로·`public` 밖 경로는 404), `/api/*`를 처리한다. 요청 본문은 8MB 제한. 오류 응답은 항상 `{ error: { code, message } }`이고 `message`는 사용자에게 그대로 보여 줄 한국어 문장이다. `/api/*`는 Host·Origin이 `localhost`/`127.0.0.1`:PORT가 아니면 403, 본문 있는 요청이 JSON이 아니면 415(다른 사이트의 요청·DNS 리바인딩 차단). 정적 파일은 ETag·304. 브라우저 연결이 끊기면 `AbortSignal`로 남은 AI 호출·재시도를 멈춘다(`ABORTED`, 응답 없음).
- `lib/openrouter.js`: `chat()`(429면 2·5·10초 간격 최대 3번 재시도, 단 하루 한도는 재시도 없이 `DAILY_LIMIT`, `reasoning` 옵션 전달, 빈 답이면 `finish_reason`을 로그에 남김, 호출당 60초 타임아웃, OpenRouter 원문 오류는 서버 콘솔에만 남기고 `ApiError`로 바꿈), `extractJson()`(모델 출력의 첫 `{`~마지막 `}`를 파싱). 2단계 이후 모델 호출도 이것을 재사용한다. `signal`을 받아 재시도 대기와 fetch를 끊는다.
- `lib/recognize.js`: 1단계 프롬프트, 모델 전환(`chatWithFallback`: 기본 모델을 `delays: []`로 한 번 → `RATE_LIMITED`·`UPSTREAM`·`TIMEOUT`이면 `FALLBACK_IMAGE_MODEL`을 기본 재시도로 호출, 응답에 쓴 `model` 포함), 결과 정리(`normalizeResult`: 빈 이름·중복 제거, `confidence` 보정), 파싱 실패 시 1번 재요청 후 `502 BAD_OUTPUT`.
- `lib/recipes.js`: 2단계 `POST /api/recipes`. `validateRequest` → `requestValidRecipe`(형식 실패면 최대 2번 더) → `normalizeRecipe`(재료 `status`는 모델이 아니라 서버가 `ingredientStatus`로 계산: 요청 재료면 `have`, `BASIC_SEASONINGS`면 `basic`, 아니면 `buy`. 이름 비교는 공백 제거 후 포함 검사이되 한 글자 이름은 완전 일치만). `fridgeOnly`인데 `buy`가 있으면 그 재료를 금지해 1번 다시 요청하고(`maxAttempts: 1`, 형식 실패·알레르기여도 더 요청하지 않음) 더 나은 쪽을 쓴다. 모델 설정은 `reasoning: {effort: "low"}`, `max_tokens` 8000(이유는 PRD_step2 주의 2).
- `lib/store.js`: `data/db.json`(커밋 안 함)을 메모리에 들고 `mutate(fn)`으로만 바꾼다. 쓰기는 큐로 순서대로, `db.json.tmp`에 쓴 뒤 `rename`. 시작할 때 JSON이 깨져 있으면 `db.json.broken-<시각>`으로 옮기고 빈 상태로 시작한다. 들여쓰기 없이 저장하고, 마지막으로 쓴 내용과 같으면 쓰지 않으며, 밀린 쓰기는 최신 상태 한 번으로 합친다. 쓰기에 실패하면 다음 쓰기가 반드시 다시 쓴다.
- 서브에이전트(`.claude/agents/`): `code-reviewer`(읽기만, 리뷰 보고), `performance-optimizer`(측정 후 수정), `ux-designer`(화면·문구·접근성 수정). 둘 다 같은 파일을 고치므로 수정 에이전트는 한 번에 하나만 돌린다.
- `lib/profiles.js`: 프로필 CRUD와 저장 레시피(검증·길이 제한, 같은 `recipe.id` 중복 저장 방지, 프로필 10개·레시피 200개 제한). `lib/allergens.js`: 알레르기 항목·관련 단어와 `sameIngredient`(레시피의 재료 구분도 이것을 쓴다). `POST /api/recipes`에 `profileId`가 오면 서버가 db에서 프로필을 읽어 `generateRecipe(body, { profile })`로 넘긴다. 브라우저가 보낸 알레르기 값은 믿지 않는다.
- `public/app.js`: 페이지 상태는 전역 `state` 하나이고, 3단계의 프로필 id만 `localStorage`(`fridgeChef.currentProfileId`)에 둔다. 1단계: 업로드 전 canvas로 긴 변 1280px JPEG(0.85)로 줄여 보내고, 재료 칩은 `renderChips()`가 `state.ingredients`에서 매번 다시 그린다. 2단계: `state.recipes`(최신이 앞, 최대 5개)와 `state.recipeKey`(그 레시피를 만든 재료+조건). 재료나 조건이 바뀌면 `clearRecipes()`로 비운다. `currentRecipeKey()`에는 프로필 id·알레르기·싫어하는 재료도 들어가므로, 요청 중에 프로필이나 설정이 바뀌면 도착한 응답을 버린다. 사진 인식 중(`state.busy`)에는 레시피 요청을 막는다. 레시피 요청 중에는 `updateRecipeButtons()`가 재료 편집·조건·인식을 잠근다. 3단계: 화면은 `.screen`(`mainScreen`·`profileScreen`·`settingsScreen`·`savedScreen`)에 `active`를 옮기는 `showScreen(id)`로 바꾼다. 시작은 `init()`이다. 프로필이 없으면 만들기 화면, `localStorage`의 프로필이 있으면 메인 화면, 아니면 선택 화면으로 간다. 레시피 요청 전에 `removeAllergenIngredients()`가 재료 칩에서 알레르기 재료를 뺀다. 저장 버튼은 `toggleSave()`/`paintSaveButton()`(`state.savedIds`)으로 그린다. 메모는 1초 디바운스로 자동 저장하고, 화면을 떠날 때 `flushMemo()`로 즉시 저장한다.

## API 키 주의

- `.env`는 이 폴더의 `.gitignore`로 커밋에서 빠지고(`git check-ignore -v .env`로 확인), 권한은 `600`이다. 커밋하는 것은 값 없는 `.env.example`뿐이며, 새 환경 변수를 추가하면 `.env.example`에도 이름을 적는다.
- 키는 코드·문서·로그에 직접 쓰지 않고 `.env`에서 읽는다. 브라우저에서 바로 여는 순수 웹 구성이라면 키가 클라이언트에 노출되므로, 키를 어디서 읽을지(작은 서버/프록시 등) 먼저 정한다.

## 사용 모델 (2026-12-15 교체, 실제 호출로 확인)

- 현재: 이미지 인식 `meta/muse-ember-1.1:free`(대체 `nvidia/nemotron-3.5-super-vl:free`), 레시피 생성 `meta/muse-ember-1.1:free`. 모델 이름은 `lib/recognize.js`의 `IMAGE_MODEL`·`FALLBACK_IMAGE_MODEL`, `lib/recipes.js`의 `TEXT_MODEL` 상수에만 있다. 계정 하루 무료 한도를 다 썼을 때도 muse-ember만 응답했다(이 예외가 계속된다는 보장은 없음). 아래는 이전 모델로 시험할 때 알게 된 내용이다.

- 이미지 인식: `google/gemma-4-31b-it:free`. 일반 `POST https://openrouter.ai/api/v1/chat/completions`에 `content` 배열로 `{"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}`를 넣는다. 무료 공용 한도라 자주 `429`(upstream rate-limited)가 나므로 재시도 로직을 둔다. (`google/gemma-3-27b-it:free`는 무료판이 종료돼 404가 나서 쓰지 않는다.) 2026-12-15에는 공용 풀이 20분 넘게 막혀 대체 모델 `meta/muse-ember-1.1:free`를 두었다. 같은 날 `nvidia/nemotron-3.5-super-vl:free`도 이미지 인식이 됐다(후보).
- 텍스트: `liquid/lfm-3-1.7b:free`. 이미지와 같은 `chat/completions` 엔드포인트에 `content`를 문자열로 보낸다. 추론(reasoning) 모델이라 `usage.completion_tokens`의 대부분이 `reasoning_tokens`이고 최종 답만 `message.content`에 온다. `max_tokens`를 작게 잡으면 추론에서 토큰이 다 쓰여 `content`가 빌 수 있다. (처음 고려한 `perplexity/pplx-decider-flash-v1.3:free`는 `/api/alpha/decisions` 전용 판단 모델이라 문장을 생성하지 않아 쓰지 않는다.)
- 인증은 `Authorization: Bearer $OPENROUTER_API_KEY`.

## 컨벤션 (Study-01~03에서 이어짐)

- 코드 주석, UI 문자열, 문서는 한국어로 작성한다. 각 블록 위에 짧은 한국어 설명 주석을 다는 스타일을 따른다.
- 새로 만드는 모든 파일의 맨 위에 생성 날짜와 시간을 해당 언어의 주석 문법으로 표시한다(예: JS `// 작성: 2026-12-14 18:22`, Python `# 작성: ...`, Markdown/HTML `<!-- 작성: ... -->`). 기존 파일을 수정하면 같은 줄에 `/ 수정: 날짜 시간 (변경 내용)`을 덧붙인다. 시간은 추측하지 말고 `date '+%Y-%m-%d %H:%M'`로 확인한다. JSON·`.env`처럼 주석을 쓸 수 없거나 쓰기 곤란한 형식은 예외로 한다.
- 프로젝트를 추가하면 폴더 README를 쓰고, 루트 `../README.md`의 프로젝트 표에 한 줄을 추가한다(맨 위 `수정:` 주석도 갱신).
- 커밋 메시지는 `Study-04: <내용>` 형식을 따른다.
