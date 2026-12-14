<!-- 작성: 2026-12-15 03:15 / 수정: 2026-12-15 03:17 (product-manager 서브에이전트 추가), 2026-12-15 03:19 (backend-developer 서브에이전트 추가), 2026-12-15 03:20 (frontend-developer 서브에이전트 추가), 2026-12-15 03:21 (qa-engineer 서브에이전트 추가), 2026-12-15 03:24 (ai-engineer 서브에이전트 추가), 2026-12-15 04:11 (AI 공감 다이어리 구현 반영), 2026-12-15 04:30 (위기 판정 두 단계 반영), 2026-12-15 06:00 (PDF 문서 요약 앱 추가) -->
# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 개요

`VibeCoding` 저장소(git 루트는 상위 폴더)의 다섯 번째 연습 프로젝트로, 서버 하나(`server.js`)를 함께 쓰는 앱 두 개가 있다.

- **AI 공감 다이어리** (`index.html`, 요구사항 `PRD_step1.md`): 한 줄 일기 → 감정 분석·공감 메시지.
- **PDF 문서 요약** (`index_pdf.html`, 요구사항 `PRD_pdf.md`): PDF 업로드 → 텍스트 추출 → 한국어 요약.

AI는 둘 다 OpenRouter `meta/muse-ember-1.1:free`다. 진행 상태와 결정 기록은 `ROADMAP.md`에 있다.

저장소의 각 `Study-NN` 폴더는 서로 독립적으로 실행된다. 다른 Study 폴더의 파일을 import하거나 참조하지 않으며, 의존성·`.gitignore`도 이 폴더 안에 둔다(루트 `.gitignore`에는 `.DS_Store`만, 루트 `.gitattributes`에는 `*.bat`을 CRLF로 받는 규칙만 있다). 구성별 참고 사례:

- 순수 웹(HTML/CSS/JS, 빌드 도구·npm 없음, `index.html`을 바로 엶): `../Study-02/`, `../Study-03/`
- Node 서버 + 외부 AI API(OpenRouter, `.env` 키, `npm install` 없는 Node 18+): `../Study-04/`
- Python(데스크톱·웹 버전): `../Study-01/`

서브에이전트(`.claude/agents/`): `product-manager`는 아이디어를 받아 단계별 `PRD_stepN.md`와 개발 일정 `ROADMAP.md`를 쓰고 갱신한다(앱 코드는 쓰지 않음). `backend-developer`는 PRD를 기준으로 서버·API·데이터 저장·외부 서비스 연동을 구현하고, 시험용 서버(`PORT=3100`, 임시 `DATA_DIR`)로 직접 시험한 뒤 보고한다(PRD는 고치지 않음). `frontend-developer`는 PRD와 서버 API에 맞춰 화면(순수 HTML·CSS·JS)을 만들고 반응형·접근성을 갖춘 뒤 헤드리스 Chrome 스크린샷으로 확인해 보고한다(서버 코드는 고치지 않음). `qa-engineer`는 PRD 완료 기준을 기준으로 기능 테스트·오류 처리 검증·성능 측정·코드 리뷰·사용성 점검을 하고 결함을 재현 절차와 담당 에이전트까지 적어 보고한다(코드·문서는 고치지 않음). `ai-engineer`는 OpenRouter의 `meta/muse-ember-1.1:free`로 텍스트 생성·요약을 `lib/ai/` 모듈(프롬프트·호출·출력 검증)로 구현하고, backend-developer의 라우트가 그 함수를 부른다(하루 무료 한도 50회라 실제 호출은 아껴 씀). 기획이나 기능 변경은 `product-manager`로 문서부터 만든 뒤 구현하고, 단계를 마치기 전에 `qa-engineer`로 점검한다.

지금까지의 프로젝트에는 테스트·린트 설정이 없었다. 문법 확인은 `node --check <파일>`, 로직은 Node 스크립트(가짜 응답·DOM 흉내 주입), 화면은 헤드리스 Chrome으로 점검했다.

## 실행·시험

- `node server.js` → `127.0.0.1:3000`(포트 `PORT`). 그다음 `index.html`·`index_pdf.html`을 더블클릭(`file://`)하거나 `http://localhost:3000/`·`/index_pdf.html`로 연다. `FAKE_AI=1`이면 PDF 요약만 0.5초 뒤 고정 JSON(`model: "fake"`)을 준다(다이어리는 실제 AI, 환경 변수로만 읽음). `npm install`·테스트·린트 설정은 없다. 문법 확인은 `node --check <파일>`(index.html은 스크립트를 뽑아서).
- `file://`로 연 화면은 API 주소가 `http://127.0.0.1:3000`으로 고정이므로, 다른 포트로 띄운 서버는 `http://localhost:<포트>/`로 열어야 한다. 시험 서버는 `PORT=3100`으로 따로 띄우고 3000번에서 도는 서버는 끄지 않는다. 시험 PDF는 헤드리스 Chrome `--print-to-pdf`(한글은 ToUnicode 있음)와 macOS Quartz(`cupsfilter`, ToUnicode 없음)로 만든다.
- 무료 모델은 계정당 하루 50회 한도라, 로직은 `analyzeDiary(text, { chatImpl })`·`chat({ fetchImpl, delays, timeoutMs })`에 가짜 응답을 주입해 시험하고 실제 호출은 꼭 필요한 만큼만 한다. 화면은 PRD 형식의 목 서버 + 헤드리스 Chrome(CDP `Fetch`로 `127.0.0.1:3000/api/*`를 목 서버로 돌림)으로 점검했다.

## 구조

- `server.js`: `.env`를 직접 파싱해 키를 읽고(없으면 종료), `GET /`·`/index.html`만 `index.html`로 내보내며 나머지 경로는 404(`.env`·소스 노출 방지). 화면은 `PAGES` 표(`/`, `/index.html`, `/index_pdf.html`), API는 `API_ROUTES` 표(`POST /api/diary/analyze`, `POST /api/pdf/extract`, `POST /api/pdf/summarize`)이고 경로별 본문 상한(16KB / 10MB PDF 바이너리 / 256KB)을 `readBody`로 지킨다. `/api/*`는 Host가 `localhost`/`127.0.0.1`:PORT가 아니거나 Origin이 그 둘·`null`(파일로 연 화면)·없음이 아니면 403. `null` 출처에는 CORS 헤더(오류 응답 포함, 403 제외)와 OPTIONS 204를 준다. CORS Allow-Headers는 `Content-Type, X-File-Name`. 오류 응답은 항상 `{ error: { code, message } }`(선택 `reason`, 현재 `NO_TEXT`+`"FONT"`만)이고 `message`는 화면에 그대로 보이는 한국어 문장이다.
- `lib/openrouter.js`: `chat()` — 공용 풀 429는 2·5초 간격 최대 2번 재시도, 하루 한도(`free-models-per-day`)는 즉시 `DAILY_LIMIT`, 호출당 타임아웃, `signal`로 중단, OpenRouter 원문 오류는 콘솔에만. `extractJson()`, `ApiError`.
- `lib/diary.js`: AI 기능 전부(이번엔 사용자 지시로 backend가 구현해 `lib/ai/`가 아니라 여기 있다). `validateText`(코드 포인트 1~200자) → `analyzeDiary`(전체 상한 150초, 형식 실패면 1번만 다시 요청) → `parseModelOutput`으로 정리: 감정은 고정 10개(`EMOTIONS`, 동의어 매핑, 이모지는 서버가 정함), 강도 1~5, 키워드 ≤3개, 메시지 ≤4문장·300자(제한 안이면 원문 보존). 위기 판정은 `detectCrisis`가 `{ strong, weak }`(강한 키워드 = 자기 자신에 대한 명시 표현, 예방·영화·뉴스 등 문맥이면 weak로 낮춤)를 주고 `decideCrisis`가 `strong OR 모델 OR (weak AND 모델)`로 정한다. 애매한 표현(약·수면제·사라지고 싶 등)은 단독으로 위기가 되지 않아 프롬프트의 "애매하면 crisis true" 지침에 기댄다. true면 `ensureCrisisSentence`가 "혼자가 아니에요" 문장을 보장한다. 사용자 글은 `<diary>` 태그로 감싸 인젝션을 막는다. 모델 설정 `MODEL`·`MAX_TOKENS`(8000, 추론 모델이라 작으면 빈 답)·`REASONING`은 이 파일 상수에만 있다.
- `lib/pdf.js`: npm 없이 내장 zlib만 쓰는 PDF 텍스트 추출 `extractPdfText(buffer, { maxChars, timeLimitMs })`. xref 테이블·스트림, 객체 스트림, 손상 복구, 필터 5종, Tj/TJ 배치로 줄·공백 추정, 글자 매핑은 ToUnicode → UCS2 → 내장 TrueType/CFF `cmap` → Adobe-Korea1(Quartz 한글) 순. 못 읽은 글리프가 50% 이상이면 `NO_TEXT`(`reason: "FONT"`), 미만이면 `unmappedRatio`. maxChars를 크게 넘으면 해석을 멈추고 `totalCharsIsEstimate`. 압축 해제·중첩·시간 한도 상수는 파일 맨 위.
- `lib/pdf_worker.js`: 추출을 워커 스레드에서 실행(`extractInWorker`). 워커 2개 재사용, 대기 4개, 넘치면 503 `BUSY`, 시간 상한+1초에 terminate. 추출이 메인 루프(다이어리 포함)를 막지 않게 하려는 것.
- `lib/ai/summarize.js`: `validateSummarizeInput` → `summarize(text, { length, apiKey, signal, chatImpl, totalMs })`. 20,000자 단위 조각(최대 3) 동시 요약 + 합치기 1회 = 문서당 최대 4회 호출(형식 재요청 포함), 합치기 실패 시 `merge: "local"`, 전체 상한 170초. 문서는 `<document>`로 감싸 인젝션을 막고, 출력 정리(`stripBullet`)는 번호·기호 뒤 공백이 있을 때만 지운다(숫자 보존). `planChunks(text).calls`가 extract 응답의 `estimatedCalls`다.
- `index.html`: CSS·JS를 모두 담은 한 파일(외부 폰트·CDN 없음). API 주소는 `location.protocol`이 `file:`이면 `http://127.0.0.1:3000`, 아니면 같은 출처. 상태는 `state` 하나에 모으고 `renderReply()`·`renderList()`·`renderInputState()`로 다시 그린다. 서버 통신은 `api()`(180초 제한, 서버 상한 150초보다 길게). 저장은 `localStorage`의 `empathyDiary.entries`(최신이 앞, 최대 500개, 깨진 값은 빈 목록으로 시작)와 `empathyDiary.latestId`(오늘의 마지막 답장, 새로고침 후 카드 복원). 글자 수는 서버와 같이 코드 포인트로 세고, 자를 때는 `truncateCodePoints`(`Intl.Segmenter` 글자 경계)로 이모지가 반쪽 나지 않게 하며, 한글 조합 중에는 자르지 않는다. 위기 안내 문구는 PRD F1-3 문구 그대로다. 삭제는 네이티브 `<dialog>`.
- `index_pdf.html`: PDF 요약 화면(CSS·JS 인라인 한 파일, API 주소 규칙은 다이어리와 같음). 상태는 `state` 하나, `.screen`을 `showScreen()`으로 바꾸고 `renderProgress()`·`renderResult()`·`renderRecent()`·`renderError()`로 그린다. `api()`는 추출 60초·요약 200초 제한, 취소는 AbortController. 오류 코드별 안내·버튼은 오류 분류 표에서 정한다. 저장은 `localStorage`의 `pdfSummary.recent`(최대 5개, 원문 없음, 저장 직전에 다시 읽고 `storage` 이벤트로 탭 간 동기화).

## API 키

- `.env`는 이 폴더의 `.gitignore`에 넣어 커밋에서 빼고(`git check-ignore -v .env`로 확인), 값 없는 `.env.example`만 커밋한다. 새 환경 변수를 추가하면 `.env.example`에도 이름을 적는다.
- 브라우저에서 바로 여는 순수 웹 구성이라면 키가 클라이언트에 노출되므로, 키를 어디서 읽을지(작은 서버/프록시 등) 먼저 정한다. Study-04의 `server.js`·`lib/openrouter.js`가 그 사례다.

## 컨벤션 (Study-01~04에서 이어짐)

- 코드 주석, UI 문자열, 문서는 한국어로 작성한다. 각 블록 위에 짧은 한국어 설명 주석을 다는 스타일을 따른다. 사용자에게 보이는 문자열은 `textContent`로 넣는다.
- 새로 만드는 모든 파일의 맨 위에 생성 날짜와 시간을 해당 언어의 주석 문법으로 표시한다(예: JS `// 작성: 2026-12-15 03:15`, Python `# 작성: ...`, Markdown/HTML `<!-- 작성: ... -->`). 기존 파일을 수정하면 같은 줄에 `/ 수정: 날짜 시간 (변경 내용)`을 덧붙인다. 시간은 추측하지 말고 `date '+%Y-%m-%d %H:%M'`로 확인한다. JSON·`.env`처럼 주석을 쓸 수 없거나 쓰기 곤란한 형식은 예외로 한다.
- 프로젝트를 추가하면 폴더 README를 쓰고, 루트 `../README.md`의 프로젝트 표에 한 줄을 추가한다(맨 위 `수정:` 주석도 갱신).
- 커밋 메시지는 `Study-05: <내용>` 형식을 따른다.
