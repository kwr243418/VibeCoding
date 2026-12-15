<!-- 작성: 2026-12-15 17:49 / 수정: 2026-12-15 18:50 (QA D-2: 7.1 어미 연쇄·존댓말 요 경계 규칙, 결정 기록 D12~D15 추가) / 수정: 2026-12-15 18:57 (QA 재확인 D-2 남은 부분: D13 구현 완료·요요 예외·그랑께요 오탐, 구현하며 정한 것 N-1~N-3 추가) / 수정: 2026-12-15 20:16 (QA F-5: 구현하며 정한 것에 D14 판별, 4-2 검색 범위, 4-3·4-4 화면 결정, F-3 포트 처리 추가) -->
# PRD 2단계: 기술 설계 확정본

> 목포 사투리 번역기 + 사투리 퀴즈 웹앱 — 문서 2개 중 2번째
> 1 제품 요구사항([PRD_step1.md](PRD_step1.md)) → 2 기술 설계(이 문서)
> 일정: [ROADMAP.md](ROADMAP.md) · 마감 2026-12-15 23:59 · 원칙 "작고 확실하게"

**이 문서가 3·4단계 구현의 최종 기준이다.** 세 설계안([backend.md](docs/design/backend.md), [ai.md](docs/design/ai.md), [frontend.md](docs/design/frontend.md))과 프롬프트([translate_v1.md](lib/ai/prompts/translate_v1.md))는 고치지 않고 상세 참고용으로 둔다. **설계안과 이 문서가 다르면 이 문서를 따른다.** 다른 점은 3장 "불일치 해결 표"에 모두 적었다.

사투리 예시는 이 문서에도 쓰지 않는다(자리표시자 `<사투리>`, `<표준어>`만 사용).

---

## 1. 목표

4단계 구현 에이전트(backend-developer, ai-engineer, frontend-developer)와 3단계 데이터 작성자가 이 문서만 보고 서로 맞는 코드를 만들 수 있게 한다. 구체적으로 폴더 구조, API 확정 표, 데이터 스키마, 치환 규칙, AI 흐름·함수 계약·오류 코드 매핑, 화면 상태·`localStorage` 키, 시험 방법을 확정한다.

## 2. 범위

**포함**: 위 설계 확정, 설계안끼리 다른 9곳 + 추가로 찾은 2곳(아래 3장 10·11번) 해결, 모델 시험 결과와 파인튜닝 결론 기록.

**제외**
- 코드·데이터 파일 작성 → 3단계(데이터), 4단계(코드)
- 사투리 정확성 평가 → 3-검증(사용자 직접)
- PRD_step1의 기능 범위 변경 없음(MoSCoW 그대로)

**사용자 확정 사항(이 문서의 전제)**: 제출 23:59, Node 내장 모듈만(npm 없음), 퀴즈는 브라우저 채점, `.env`에 `OPENROUTER_API_KEY` 있음.

---

## 3. 불일치 해결 표

| # | 주제 | 설계안끼리 다른 점 | 확정 | 바뀌는 쪽 |
|---|---|---|---|---|
| 1 | 사전 항목 필드 | ai는 PRD 5.1 초안(`id, dialect, standard, type, verified`)을 가정. backend는 `aliases, match, reversible`을 더한 스키마 | **backend 스키마(5장)로 통일.** ai 모듈은 `id, dialect, aliases, standard, type, reversible, verified`만 읽는다. 관련 항목 고르기는 d2s면 `dialect`+`aliases`, s2d면 `reversible !== false`인 항목의 `standard`가 입력에 있는지로 본다. 프롬프트 한 줄 형식은 그대로(`aliases`는 넣지 않음) | ai |
| 2 | AI 오류 코드 | backend 공개 코드 5개 vs ai 내부 코드 10개 | **두 층으로 둔다.** ai 모듈 안에서는 10개 코드로 재시도·대체를 판단하고, `translateWithAI` **밖으로 던질 때 ai 모듈이 공개 코드 5개로 바꾼다**(7.4 표). 서버는 받은 `code`가 5개 중 하나가 아니면 `AI_UNAVAILABLE`+기본 문구로 바꾸는 것만 한다 | ai(변환), backend(안전망) |
| 3 | `translateWithAI` 인자 | backend `{ text, direction, dictText, matchedIds, entries }, { apiKey, signal, chatImpl }` vs ai `{ text, direction, dictResult, entries }, { signal, chatImpl, apiKey }` | **`translateWithAI({ text, direction, dictResult, entries }, { apiKey, signal, chatImpl })`** (7.3). `dictResult`는 서버 치환 결과 객체 그대로(ai는 `dictResult.text`, `dictResult.changes[].entryId`를 씀). **`apiKey`는 필수 인자, 모듈은 `process.env`를 읽지 않는다.** 파일은 `lib/ai/translate.js`(`lib/ai/index.js`는 만들지 않음) | 둘 다 |
| 4 | 번역 호출 방식 | frontend 2번 호출(`useAI:false` → `useAI:true`) vs ai 기본안 1번 | **frontend 방식(2번 호출)을 기본.** 새 API 없이 `useAI` 플래그로 된다. AI 호출 낭비 없음 확인: `useAI:false`는 서버가 `translateWithAI`를 **부르지 않는다**(LLM 0회). 두 번째 요청에서만 LLM 최대 2회(기본+대체). 사전 치환은 두 번 하지만 메모리 연산이라 비용 없음. `health.ai === false`면 두 번째 요청 자체를 보내지 않는다 | ai(설계 문구만) |
| 5 | 시간 상한 | ai 20초(12+대체), backend signal 22초, frontend 25초 | **바깥으로 갈수록 2~3초 크게 겹겹이 둔다**(7.5 표). 정상 종료는 항상 ai 모듈의 20초 안. 22초·25초는 안전망 | 없음(값 확인만) |
| 6 | 결과 한마디 | backend는 퀴즈 응답에 `resultMessages` 포함, frontend는 `GET /api/quiz/result-message?score=&total=` 가정 | **backend안.** 별도 API 없음. 브라우저가 `score10 = Math.round(맞힌 수 × 10 ÷ 문제 수)`로 바꾼 뒤 `minScore ≤ score10 ≤ maxScore`인 문구를 고른다. 다시 풀기(문제 수 1~10)도 같은 규칙. 예: 3문제 중 2개 → 7점 구간 | frontend |
| 7 | 퀴즈 문제 id 필드 | backend `entryId` vs frontend `id` | **`entryId`로 통일**(번역 `changes`, `segments`, 퀴즈, 오답 노트 저장값 모두). `localStorage` 항목도 `entryId` | frontend |
| 8 | 하이라이트 위치 | backend `segments` 조각 배열 vs frontend `start/end` 요청 | **`segments`로 통일.** 화면은 `segments`를 순서대로 돌며 `changed:false`는 텍스트 노드, `changed:true`는 `<mark><button>…<sup>N</sup></button></mark>`로 만든다. N은 `changes`에서 같은 `entryId`의 순번(1부터) | frontend |
| 9 | 대체 모델 | ai 기본안 nemotron 1회 | **nemotron 1회 사용(기본안, 사용자 질문 4).** `reasoning: { enabled: false }` 필수(켜면 빈 응답). 시험 8의 "translation과 changes 모순"은 서버 출력 검증(7.6)의 "`to`가 translation에 없으면 버림" 규칙으로 걸러진다 | 없음 |
| 10 | (추가 발견) `.gitignore` | `.gitignore`의 `data/` 줄이 **`lib/data/dialect.json`까지 무시**함(2026-12-15 17:48 `git check-ignore`로 확인) | 3단계 시작 때 backend-developer가 `.gitignore`의 `data/`를 **`/data/`**(폴더 바로 아래 `data`만)로 바꾼다. 데이터 경로는 `lib/data/dialect.json` 유지 | backend |
| 11 | (추가 발견) AI 결과 모양 | backend `ai = { text, model, changes }`, ai `{ text, changes, model, usedFallback, label, promptVersion }`, `changes[].id` | **ai 쪽 모양을 그대로 응답에 싣되 `changes[].id`는 ai 모듈이 `entryId`로 이름을 바꿔 낸다.** 화면은 `label` 값과 상관없이 고정 문구 "AI 생성, 정확하지 않을 수 있음"을 보인다 | ai, frontend |

---

## 4. 폴더 구조와 실행

```
최종프로젝트/
├── server.js              # 시작(설정·.env·데이터 읽기), 공통 검사, 라우팅, 정적 파일. 기능 로직 없음 [backend]
├── lib/
│   ├── config.js          # 상수: PORT 3000, HOST 127.0.0.1, 입력 200자, 검색 30자, 본문 4KB, AI 서버 상한 22초, 퀴즈 10문제 [backend]
│   ├── http.js            # ApiError, sendJson, sendError, readJsonBody, checkApiRequest, serveStatic [backend]
│   ├── dictionary.js      # loadDictionary(파일) / searchEntries(data, q) [backend]
│   ├── translate.js       # buildMatchers, dictTranslate, runTranslate(body, deps) [backend]
│   ├── quiz.js            # makeQuiz(data, { ids, random }) [backend]
│   ├── data/dialect.json  # 사투리 항목 약 40개 + resultMessages (3단계) [ai-engineer 초안, backend 형식 검사]
│   └── ai/
│       ├── translate.js   # translateWithAI — 서버가 부르는 유일한 함수 [ai]
│       ├── openrouter.js  # chat(): fetch로 OpenRouter 호출, 내부 오류 코드 분류 [ai]
│       ├── models.js      # 기본·대체 모델 이름과 파라미터 상수(모델 바꿀 곳은 여기 한 곳) [ai]
│       └── prompts/translate_v1.md   # 이미 있음. translate.js가 시작 때 ```system·```user 블록을 읽음 [ai]
├── public/ (index.html, style.css, app.js)   # [frontend]
├── docs/ (design/, 검증목록.md(3단계), AI_협업기록.md, QA_보고서.md, screenshots/)
├── .env / .env.example / .gitignore
└── PRD_step1.md, PRD_step2.md, ROADMAP.md, README.md(6단계)
```

- 실행: `node server.js` → `http://localhost:3000`. 키가 없어도 시작한다(콘솔 "AI 번역 꺼짐: OPENROUTER_API_KEY 없음", 키 값은 출력하지 않음).
- 환경 변수: `PORT`(3000, 시험 3100), `DATA_DIR`(`lib/data`), `ENV_FILE`(`./.env`, 시험 때 빈 파일로 "키 없음" 재현), `OPENROUTER_API_KEY`. `.env`는 `process.loadEnvFile(ENV_FILE)`로 읽고 파일이 없으면 넘어간다(backend.md 1장). `OPENROUTER_MODEL` 같은 모델 바꾸기 변수는 두지 않는다(결정 D7).
- 서버는 데이터 파일을 쓰지 않는다(읽기 전용). 데이터는 시작 때 한 번 읽는다 → `verified`를 바꾸면 **서버 재시작**(사용자 질문 1).

## 5. 데이터 스키마 (`lib/data/dialect.json`, 3단계 산출물)

전체 모양·필드 제한·시작 검사는 **[backend.md 3장](docs/design/backend.md) 그대로** 확정. 요약:

```json
{ "version": 1,
  "entries": [ { "id": "d001", "dialect": "<사투리>", "aliases": [], "standard": "<표준어>",
                 "type": "word", "match": "start", "reversible": true,
                 "explanation": "<쉬운 설명>", "examples": [{ "dialect": "<사투리 예문>", "standard": "<표준어 예문>" }],
                 "verified": false, "note": "<확신이 낮은 이유·참고한 곳, 없으면 빈 문자열>" } ],
  "resultMessages": [ { "id": "r01", "minScore": 0, "maxScore": 3, "text": "<사투리 한마디>", "standard": "<표준어 뜻>", "verified": false, "note": "" } ] }
```

| 필드 | 필수 | 규칙 |
|---|---|---|
| `id` | 예 | `d001` 형식, 유일 |
| `dialect` / `standard` | 예 | 1~20자. **치환에 그대로 쓰는 글자**(설명·`~`·괄호 금지). 어미는 `-` 없이 |
| `aliases` | 아니오 | 다른 표기·띄어쓰기. d2s 매칭·검색에만 |
| `type` | 예 | `word` / `ending` / `interjection` |
| `match` | 아니오 | `start`/`end`/`whole`/`any`. 생략 시 word→start, ending→end, interjection→whole |
| `reversible` | 아니오 | 기본 true. false면 s2d 치환·AI 관련 항목에서 뺌 |
| `explanation` | 예 | 1~200자 |
| `examples` | 예 | 1~3개 `{ dialect, standard }` |
| `verified` | 예 | **처음엔 모두 false. true는 사용자만** |
| `note` | 예 | 0~300자 문자열(빈 문자열 허용, 필드 생략 불가) |

- `resultMessages`: 4개 이상, `minScore`~`maxScore`가 0~10을 빈틈·겹침 없이 덮어야 한다(권장 구간 0–3, 4–6, 7–9, 10).
- 시작 검사 실패(파일 없음, JSON 깨짐, 필드 위반, id 중복, 구간 빈틈)는 "어느 항목 어느 필드" 한국어 오류 + 종료 코드 1.
- 3단계 산출물 두 가지: `lib/data/dialect.json`(약 40개, 단어·어미·감탄사 섞기) + 사용자 검증 목록 `docs/검증목록.md`(번호, id, 사투리, 표준어, 예문, note, 확인 칸). 3단계 데이터 작성 규칙: 짧은 1~2음절 단어는 오탐이 많으므로 `match: whole` 또는 `note`에 위험 표시, 흔한 표준어로 바뀌는 항목은 `reversible: false`(backend.md 4.5).

## 6. API 확정 표

공통: JSON만, 오류는 `{ "error": { "code", "message" } }`(`message`는 화면에 그대로 보이는 한국어). 모든 `/api` 공통 오류 403 `FORBIDDEN_HOST`·`FORBIDDEN_ORIGIN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 500 `INTERNAL`. PRD_step1 7.3의 5개에서 **4개로 줄임**(결과 한마디 API 삭제).

| 메서드·경로 | 입력 | 성공 응답 | 오류 |
|---|---|---|---|
| `GET /api/health` | — | `{ ok: true, ai: bool, total, verifiedCount }` — `ai`는 키 존재 여부만 | — |
| `GET /api/dictionary?q=` | `q` 0~30자(공백 제거·NFC). 없으면 전체, **데이터 순서** | `{ items: [항목 전체 필드], count, total }`. 0개도 200 | 400 `QUERY_TOO_LONG` |
| `POST /api/translate` | `{ text, direction: "d2s"\|"s2d", useAI?: bool(기본 true) }` | `{ direction, dictResult, ai, aiError }` — **입력이 맞으면 AI가 실패해도 200** | 400 `BAD_JSON`·`BAD_REQUEST`·`EMPTY_TEXT`·`TEXT_TOO_LONG`, 413 `TOO_LARGE`, 415 `UNSUPPORTED_TYPE` |
| `GET /api/quiz?ids=` | `ids` 선택(다시 풀기), 쉼표 구분 최대 10개 | `{ questions, includesUnverified, resultMessages }` | 400 `BAD_IDS`, 404 `QUIZ_ITEMS_NOT_FOUND`, 422 `NOT_ENOUGH_DATA` |

**`dictResult`** = `{ text, found, segments: [{ text, changed, from?, entryId? }], changes: [{ entryId, from, to, type, explanation, verified, note, count }] }`. `segments`를 이어 붙이면 `text`와 같다. `found:false`면 `segments`는 원문 한 조각, `changes: []`.

**`ai`** (성공 시) = `{ text, changes: [{ from, to, source: "dictionary"|"ai", entryId: string|null, verified }], model, usedFallback, label, promptVersion }`. `ai`와 `aiError`는 둘 중 하나만 값이 있거나(`useAI:true`) 둘 다 `null`(`useAI:false`).

**`questions[]`** = `{ entryId, kind: "d2m", question: "이 사투리의 뜻은?", prompt, choices[4], answerIndex, explanation, verified }`. 질문 문장은 서버가 준 `question`을 그대로 쓴다.

**퀴즈 출제 규칙**: 새 판은 `verified:true`가 10개 이상이면 그것만, 아니면 전체 + `includesUnverified: true`(사용자 질문 2). 문제 수 `min(10, 대상 수)`, 한 판에 같은 `entryId` 한 번. 보기 4개 서로 다름(공백 뺀 비교)·정답 포함·`crypto.randomInt` Fisher–Yates로 섞음. 보기에 뜻이 거의 같은 쌍을 같이 넣지 않음(D14), verified 모드에서도 오답 보기는 전체 사전에서 뽑음(D15). 다시 풀기(`ids`)는 verified 필터 없음, 준 개수만큼(채우지 않음), 없는 id는 건너뜀, 보기 오답은 전체 사전에서 뽑음. 상세 backend.md 2.5.

## 7. 처리 규칙과 AI 흐름

### 7.1 사전 치환 (`lib/translate.js`) — backend.md 4장 그대로 확정
- 방향별 키: d2s = `dialect`+`aliases` → `standard`(전체), s2d = `standard` → `dialect`(`reversible !== false`만, `aliases` 안 씀).
- 왼쪽에서 오른쪽으로 한 번 훑기, 같은 위치에서 **긴 키 우선**, 바꾼 결과는 다시 훑지 않음(연쇄 치환 없음), NFC 문자열 그대로 비교(자모 분해 없음).
- 경계 규칙: `start` = 앞이 어절 경계, `end` = 앞에 한글 1자 이상·뒤가 어절 경계, `whole` = 앞뒤 모두 경계, `any` = 제한 없음. 어절 경계 = 문자열 처음·끝, 공백, 한글·영문·숫자가 아닌 글자.
- **어미 연쇄 허용(D12)**: `end` 어미 뒤에 다른 `end` 어미가 이어져도 경계로 인정한다. 이어지는 어미는 최대 3개(`lib/translate.js` `MAX_CHAIN = 3`)이고 마지막 어미 뒤가 어절 경계여야 한다. 조건을 만족하면 이어진 어미를 모두 치환한다(예: d2s `갔는디라우` → `갔는데요`). 4개 이상 이어지면 일부만 바뀐다(알려진 한계, README에 적음).
- **존댓말 `요` 경계(D13)**: `end` 어미 바로 뒤에 `요` + 어절 경계가 오면 경계로 인정한다. 어미만 바꾸고 `요`는 그대로 둔다(예: s2d `먹었는데요` → `먹었는디요`). s2d 키에 `요`가 없어(d026 `reversible:false`) 해요체 어미가 안 바뀌던 문제(QA D-1) 대응. 예외: 바뀐 말이 이미 `요`로 끝나면 경계로 인정하지 않는다(`좋은디라우요` 불변, `요요` 방지).
- s2d 겹침: 같은 `standard`에 여러 항목이면 `verified:true` 우선, 같으면 id 앞선 것.
- 알려진 한계(조사 받침, 어미 활용, 띄어쓰기, 오탐)는 고치지 않고 README에 적는다(backend.md 4.5). 확인된 오탐: d2s `그랑께요`→`그라니까요`(어미 `랑께`가 걸림).

### 7.2 번역 요청 흐름 (화면 ↔ 서버 ↔ AI)

1. 화면: 입력 검사(빈칸, 201자↑) → 통과하면 `POST /api/translate { useAI:false }` → `dictResult`로 사전 결과를 그린다(1초 안). 이 요청은 LLM을 부르지 않는다.
2. 화면: `health.ai !== false`이면 이어서 `POST /api/translate { useAI:true }`(브라우저 25초 제한) → 응답의 `ai`/`aiError`만 AI 칸에 그린다(`dictResult`는 무시).
3. 서버 `runTranslate`: 입력 검사 → 사전 치환 → `useAI`가 참이고 키가 있으면 `translateWithAI` 호출(키 없으면 호출 없이 `AI_NO_KEY`). 요청 연결이 끊기면(`req.on("close")`) `AbortController`로 중단, 응답하지 않는다.
4. ai 모듈: 관련 사전 항목 최대 15개 고르기 → 프롬프트 v1 채우기 → 기본 모델(12초) → 검증 실패·오류면 대체 모델 1회(남은 시간 6초 이상일 때만) → 검증 → 반환 또는 공개 코드로 던지기.
5. 화면: 번역을 다시 누르면 `requestId`를 올려 늦게 온 응답을 버리고, 진행 중인 AI 요청은 `AbortController.abort()`로 끊는다(→ 서버도 LLM 호출 중단, 한도 절약).
- **번역 버튼 한 번에 LLM 호출 최대 2회**, `useAI:false`·키 없음·`health.ai:false`는 0회. 서버 결과 캐시는 두지 않는다(결정 D9).

### 7.3 함수 계약 (확정)

```js
// lib/ai/translate.js
async function translateWithAI({ text, direction, dictResult, entries }, { apiKey, signal, chatImpl })
```
| 인자 | 설명 |
|---|---|
| `text` | 서버가 검사·정리한 원문(1~200자) |
| `direction` | `"d2s"` \| `"s2d"` |
| `dictResult` | 6장 `dictResult` 그대로. ai는 `text`와 `changes[].entryId`를 씀 |
| `entries` | 얼려 둔 전체 사전 항목(5장 스키마). 함수가 관련 항목 15개 이하를 고름 |
| `apiKey` | **필수.** 서버가 시작 때 읽은 키를 넘김. 비어 있으면 `AI_NO_KEY`로 던짐. 모듈은 `process.env`를 읽지 않음 |
| `signal` | 서버가 `AbortSignal.any([연결끊김, AbortSignal.timeout(22000)])`로 넘김 |
| `chatImpl` | 시험용 가짜 호출. 기본은 `lib/ai/openrouter.js`의 `chat` |

- 성공 반환: 6장 `ai` 모양. 실패: `Error`에 `code`(7.4의 공개 코드), `message`(화면용 한국어), `detail`(내부 코드, 서버 로그용)을 붙여 던진다. 중단(ABORTED)은 `code: "AI_ABORTED"`로 던지고 서버는 응답하지 않는다.
- 로그: ai 모듈은 모델·내부 코드·`finish_reason`·출력 토큰 수만. 입력 원문·키는 어디에도 남기지 않는다.

### 7.4 오류 코드 매핑 (ai 모듈이 던지기 전에 변환)

| ai 내부 코드 | 조건 | 재시도·대체 | 공개 `aiError.code` | `aiError.message` |
|---|---|---|---|---|
| `NO_API_KEY` | 키 없음(서버가 먼저 판단, 모듈도 방어) | 호출 안 함 | `AI_NO_KEY` | AI 번역을 지금 쓸 수 없어요(API 키 미설정). 사전 기반 결과를 확인해 주세요. |
| `DAILY_LIMIT` | 429 + `free-models-per-day` | 즉시 실패, 대체 안 함 | `AI_RATE_LIMITED` | 오늘 쓸 수 있는 무료 AI 요청을 모두 썼어요. 매일 오전 9시에 다시 쓸 수 있어요. 사전 기반 결과는 그대로 볼 수 있어요. |
| `RATE_LIMITED` | 그 밖의 429 | 대체 1회 | `AI_RATE_LIMITED` | 무료 AI 사용량이 몰려 있어요. 잠시 뒤 다시 시도해 주세요. |
| `TIMEOUT` | 12초 초과 / 전체 20초 | 시간 남으면 대체 1회 | `AI_TIMEOUT` | AI 응답이 너무 오래 걸려요. 사전 기반 결과를 확인해 주세요. |
| `NETWORK` | fetch 실패 | 대체 1회 | `AI_UNAVAILABLE` | AI 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요. |
| `UPSTREAM` | 그 밖의 HTTP 오류(404 포함) | 대체 1회 | `AI_UNAVAILABLE` | AI 서버에서 오류가 났어요. 다시 시도해 주세요. |
| `AUTH` | 401·403 | 즉시 실패 | `AI_UNAVAILABLE` | AI 키 설정에 문제가 있어요. 사전 기반 결과를 확인해 주세요. |
| `EMPTY_OUTPUT` | 빈 응답 | 대체 1회 | `AI_BAD_OUTPUT` | AI가 답을 만들지 못했어요. 다시 시도해 주세요. |
| `BAD_OUTPUT` | JSON·필드 검사 실패 | 대체 1회 | `AI_BAD_OUTPUT` | AI 답 형식이 올바르지 않아요. 다시 시도해 주세요. |
| `ABORTED` | 브라우저 연결 끊김 | 중단 | (`AI_ABORTED`, 응답 없음) | — |

- 대체까지 실패하면 **마지막 오류**를 변환해 던진다. 서버 안전망: 코드가 위 5개·`AI_ABORTED`가 아닌 예외(버그 포함)는 `AI_UNAVAILABLE` + "AI 번역을 지금 쓸 수 없어요. 사전 기반 결과를 확인해 주세요."로 바꾸고, 원문 오류는 서버 콘솔에만.
- 화면은 `aiError.message`를 그대로 보여 주고 `code`로 분기하지 않는다(`message`가 없을 때만 기본 문구).

### 7.5 시간 상한 (일관성 표)

| 층 | 상한 | 넘으면 | 비고 |
|---|---|---|---|
| 기본 모델 1회 | 12초 | 내부 `TIMEOUT` → 대체 시도 | ai 모듈 |
| 대체 모델 1회 | 남은 시간(시작 시점 남은 시간 6초 이상일 때만) | `TIMEOUT` | 전체 20초 안 |
| ai 모듈 전체 | **20초** | `AI_TIMEOUT` | PRD 9장 "최대 20초" 기준 |
| 서버 signal | 22초 | 중단 → `AI_TIMEOUT` | 안전망(ai 모듈 버그 대비) |
| 브라우저 AbortController | 25초 | 화면 문구 "AI 번역이 너무 오래 걸려요. 사전 기반 결과를 확인해 주세요." | 서버 응답 + 네트워크 여유 |

로딩 문구: "AI 번역 중… 최대 20초 걸릴 수 있어요".

### 7.6 모델, 프롬프트, 출력 검증

| 역할 | 모델 | 파라미터 |
|---|---|---|
| 기본 | `meta/muse-ember-1.1:free` | `temperature 0.2`, `max_tokens 3000`, `reasoning { effort: "low" }` |
| 대체(1회) | `nvidia/nemotron-3.5-lightning:free` | `temperature 0.2`, `max_tokens 800`, `reasoning { enabled: false }` (**필수**) |

- 엔드포인트 `POST https://openrouter.ai/api/v1/chat/completions`, `Authorization: Bearer <키>`. Node 내장 `fetch`만. `openrouter/free` 자동 라우터는 쓰지 않는다.
- 프롬프트: [translate_v1.md](lib/ai/prompts/translate_v1.md) 그대로(few-shot 없음, `<text>` 구분자, 출력 JSON `{ translation, changes }`). 입력 안의 `<text>`·`</text>` 문자열은 미리 지운다.
- 출력 검증(ai.md 4장 그대로): 빈 내용 → `EMPTY_OUTPUT` / 첫 `{`~마지막 `}` 파싱 실패 → `BAD_OUTPUT` / `translation` 1~400자 아니면 `BAD_OUTPUT` / `changes` 최대 20개, **`from`이 원문에·`to`가 translation에 없으면 버림** / `dictionary`인데 id·표현이 이번 관련 항목과 안 맞으면 `ai`로 낮춤 / `verified`는 서버가 사전에서 붙임(`ai` 항목은 false, `entryId` null).

### 7.7 모델 시험 사실 (2026-12-15 17:44~17:46, ai-engineer, 실제 호출 8회)

| 모델 | 호출 | 결과 |
|---|---|---|
| `meta/muse-ember-1.1:free` | 2회(시험 5·6) | **2회 모두 기대대로**(사전 근거 사용, 인젝션 무시, 순수 JSON, 2.6~3.1초). 기본 모델로 선정한 근거는 이 2회뿐이다 |
| `nvidia/nemotron-3.5-lightning:free` | 3회 | reasoning 켜면 **빈 응답**(1500토큰을 생각에 다 씀, 시험 3). 끄면 0.8초로 응답하나 시험 8에서 `translation`과 `changes`가 **모순** |
| `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free`, `z-ai/glm-5.3:free` | 각 1회 | 17:45 무렵 공용 풀 **HTTP 429**로 **품질 비교 못 함** |

- 시험 문장은 표준어 문장 + 가짜 사전 항목이었다. **사투리로서 정확한지는 평가하지 않았다**(3단계 데이터를 사용자가 검증한 뒤 4-1에서 1~2회만 실제 확인).
- 상세 표: ai.md 1장. 시험 스크립트는 세션 scratchpad에만 있고 프로젝트에 남기지 않았다.

### 7.8 파인튜닝 — 하지 않는다

1. **데이터 부족**: 항목 약 40개, 그중 오늘 검증될 수 있는 수는 더 적다. 검증 안 된 AI 생성 데이터로 학습하면 환각을 굳히는 셈이라 "사투리를 지어내지 않는다" 규칙과 맞지 않는다.
2. **서비스**: OpenRouter 문서·검색(2026-12-15)에서 파인튜닝 API를 찾지 못했고(없다고 단정하지 않음, 확인 필요), 무료 모델에 학습 모델을 올릴 방법도 확인되지 않았다.
3. **마감**: 23:59 안에 데이터 준비·학습·전후 비교가 불가능하다.
- 대신: 사전 항목을 프롬프트 근거로 넣기 + 서버 출력 검증 + "AI 추정"/"AI 생성" 표시. 개선 방향은 "verified 항목 few-shot(프롬프트 v2)"(README에 기록).

## 8. 화면 (frontend.md 기준 확정, 바뀐 점만 적음)

- 파일 3개(`index.html`, `style.css`, `app.js` 한 파일), 라이브러리 없음, `innerHTML` 금지(`textContent`·`createElement`만). 탭 4개는 `<nav>` 안 일반 `<button>` + `aria-current="page"`, 패널은 `hidden` 속성 전환, 주소 `#translate` 등 `replaceState`(결정 D3).
- 레이아웃: 모바일 우선 한 열, 768px부터 여백·사전 카드 2열, 내용 최대 720px 가운데, 상단 sticky 탭 48px, 터치 대상 44px(퀴즈 보기 48px), 글자 16px 이상(frontend.md 3장).
- **번역 탭**: 상태 표는 frontend.md 1.1 그대로. 바뀐 점 — `state.translate.result`는 `dictResult` 그대로 저장(`segments`, `changes[].entryId`, `start/end` 없음). 하이라이트는 3장 8번 방식. 입력 `maxlength` 없음, 글자 수는 `[...text].length`(코드 포인트, 서버와 같음)(결정 D4). AI 칸: 성공이면 `ai.text` + 고정 배지 "AI 생성, 정확하지 않을 수 있음" + 작은 글씨 "모델: …" + `ai.changes` 목록(항목마다 `source`에 따라 "사전 근거" / "AI 추정" 배지, 0개면 "AI가 바꾼 표현이 없어요.", 문장 안 하이라이트는 없음). 실패면 `aiError.message`. `health.ai === false`면 처음부터 "서버에 AI 키가 없어 사전 기반 번역만 보여 드려요."
- **사전 탭**: frontend.md 1.2 그대로. 데이터 순서, `note`가 빈 문자열이면 "참고" 줄을 숨김. 분류 필터(F1-12, Could)는 받은 `items`를 브라우저에서 거름.
- **퀴즈 탭**: `start`/`loading`/`play`/`result`/`error` 단계(frontend.md 1.3). 바뀐 점 — 문제 id는 `entryId`, 질문 문장은 `question` 필드, 결과 한마디는 응답의 `resultMessages`에서 3장 6번 규칙으로 고름(맞는 구간이 없으면 "결과 한마디를 불러오지 못했어요."). `includesUnverified`면 상단 띠 "검증 전 데이터가 포함된 퀴즈입니다."
- **오답 노트 탭**: frontend.md 1.4 그대로. 다시 풀기 = 최신순 최대 10개의 `entryId`로 `GET /api/quiz?ids=`. 비우기는 `confirm()`.
- **보안 헤더**: 정적 응답에 `Content-Security-Policy: default-src 'self'`(결정 D5). 따라서 화면은 인라인 `<script>`, `style=""` 속성, `onclick=""` 속성을 쓰지 않는다(클래스로만 꾸밈).

**`localStorage`** (확정)

| 키 | 값 |
|---|---|
| `mokpo-dialect.wrongNotes.v1` | JSON 배열(최신이 앞), `entryId` 기준 한 번만: `{ entryId, prompt, question, myAnswer, answer, explanation, verified, wrongAt(ISO 문자열) }` |

- 틀리면: 같은 `entryId`를 지우고 맨 앞에 넣음. 맞히면: 같은 `entryId`를 뺌(일반 퀴즈·다시 풀기 모두, 사용자 질문 3). 답을 고를 때마다 바로 저장.
- 읽기 실패(JSON 깨짐·배열 아님)면 빈 목록, `entryId`·`prompt`·`answer`가 문자열인 항목만 남김. 저장 불가 감지는 시작 때 시험 키 쓰기/지우기.

## 9. 비기능 요구사항 (PRD_step1 9장에 더한 것)

- 서버는 `127.0.0.1`에만 바인딩, `/api`는 Host·Origin 허용 목록 검사, POST 본문 4KB·`application/json`만, 정적 파일은 `public/` 안 허용 확장자만(backend.md 5장).
- 요청 로그는 `메서드 경로 상태 소요ms`만. 입력 문장·키는 남기지 않는다.
- 사전 기반 번역·검색·퀴즈 출제는 로컬에서 1초 안. AI는 20초 안에 성공 또는 안내.

## 10. 시험 방법 (4단계 각 기능 끝, 5단계 전체)

| 대상 | 방법 | 담당 |
|---|---|---|
| 문법 | `node --check server.js lib/*.js lib/ai/*.js` | 각 구현 담당 |
| 치환·퀴즈·데이터 검사 로직 | scratchpad의 Node 스크립트 + **뜻 없는 글자로 만든 가짜 데이터**(실제 사투리 안 씀). 항목은 backend.md 8.1(긴 키 우선, 경계 규칙, 연쇄 없음, segments 합 = text, s2d verified 우선, 퀴즈 200판 보기 4개·중복 없음·정답 포함, 데이터 오류 문구) | backend |
| AI 흐름 | `chatImpl` 가짜 응답으로: 성공 / 429(DAILY·일반) / 빈 응답 / 깨진 JSON / 시험 8 같은 모순 changes / 12초 지연 → 대체 / 둘 다 실패 → 7.4 공개 코드와 문구 확인. **실제 호출은 4-1에서 1~2회만** | ai |
| 서버 API | `PORT=3100 DATA_DIR=<가짜> ENV_FILE=<빈 파일> node server.js` 후 curl(backend.md 8.2 목록: 빈 입력, 201자, 잘못된 방향, 깨진 JSON, 413, 415, 403 Host·Origin, 405, 경로 탈출 404, 퀴즈 ids 오류). `useAI:false` 응답에 `ai`·`aiError`가 모두 null인지 확인 | backend → qa |
| 화면 | Playwright: frontend.md 5장 접근성 체크 항목 + PRD_step1 5장 완료 기준. 390×844·1280×800 스크린샷 `docs/screenshots/` | qa |
| 키 없음 | `ENV_FILE`을 빈 파일로 띄워 사전 번역·퀴즈·오답 노트 끝까지 동작, AI 칸에 안내 | qa |

## 11. 결정 기록 (작은 결정, PM이 기본안으로 정함)

- D1 — 이 문서가 설계안보다 우선. 설계안은 고치지 않는다.
- D2 — 3장 1~11번 해결안 전체.
- D3 — 탭은 WAI-ARIA `tablist` 대신 일반 버튼 + `aria-current`. PRD 9장 기준(Tab·Enter)을 만족하고 구현·시험이 작다.
- D4 — 번역 입력에 `maxlength`를 두지 않는다. 201자 입력 오류 문구(PRD 완료 기준)를 화면에서 확인할 수 있어야 하므로. 글자 수 표시·보내기 전 검사로 막는다. 사전 검색창은 `maxlength="30"`.
- D5 — CSP `default-src 'self'` 적용(frontend 설계가 이미 인라인 코드 없음).
- D6 — 프롬프트는 `translate_v1.md`에서 읽는다(원문 한 곳). 읽기 실패는 서버 시작 시 오류로 드러나게 한다.
- D7 — 모델 바꾸기 환경 변수(`OPENROUTER_MODEL`)는 두지 않는다. 모델은 `lib/ai/models.js` 상수 한 곳에서 바꾼다(PRD_step1 10장 리스크 대응 충족).
- D8 — `lib/ai/index.js`를 만들지 않고 서버가 `lib/ai/translate.js`를 직접 부른다(파일 하나 줄임).
- D9 — AI 결과 캐시 없음(시간 남으면 제안).
- D10 — 결과 한마디는 10점 환산 반올림 규칙 하나로(다시 풀기 포함).
- D11 — `.gitignore`의 `data/` → `/data/`(3단계 backend 작업).
- D12 — (2026-12-15 18:10, 사용자 승인 — 3단계 끝 질문 1 기본안) 어미 연쇄 허용. `end` 어미 뒤에 다른 `end` 어미가 최대 3개 이어지고 마지막이 어절 경계면 모두 치환(`lib/translate.js` `MAX_CHAIN=3`). 4개 이상은 일부만 바뀌는 한계. 3단계 기록의 "갔는디라우→갔는디요" 한계는 이 결정으로 해소됨(지금 결과 `갔는데요`). 7.1 반영.
- D13 — (2026-12-15 18:30, 사용자 결정 — QA D-1) `end` 어미 뒤에 존댓말 `요`+어절 경계가 오면 경계로 인정. 어미만 바꾸고 `요`는 유지(예: s2d `먹었는데요`→`먹었는디요`). 예외: 바뀐 말이 이미 `요`로 끝나면 인정하지 않음(`좋은디라우요` 불변, 요요 방지). 구현 완료(18:50), QA 재확인(18:56) 통과. 알려진 오탐 `그랑께요`→`그라니까요`. 7.1 반영.
- D14 — (2026-12-15 18:10, 사용자 기본안 승인 — 3단계) 퀴즈 한 문제의 보기에 뜻이 같거나 거의 같은 항목 쌍(예: 표준어 뜻 매우/굉장히, 다니까/라니까/으니까)을 같이 내지 않는다. 판별 방법은 4-3 구현 때 정하고 이 문서 끝 "구현하며 정한 것"에 적는다.
- D15 — (2026-12-15 18:10, 사용자 기본안 승인 — 3단계) verified 모드(검증 항목 10개 이상, 문제는 `verified:true`만)에서도 오답 보기는 전체 사전(검증 전 항목 포함)에서 뽑는다. 검증 항목만으로는 보기 3개를 채우기 어려워서. 정답은 항상 검증 항목.

## 12. 사용자 질문 (구현 전 답 필요, 답이 없으면 기본안으로 진행)

1. **`verified`를 바꾼 뒤 서버를 다시 켜야 반영되는 방식으로 괜찮은가?** 기본안: 예(재시작). 파일 자동 감시는 편집 중 깨진 JSON 처리 때문에 넣지 않는다.
2. **퀴즈를 "검증된 항목만"으로 바꾸는 기준을 검증 항목 10개로 둘까?** 기본안: 10개(한 판 10문제를 채울 수 있는 최소). 오늘 10개 미만이면 전체 + "검증 전 데이터" 띠로 시연한다.
3. **일반 퀴즈에서 맞힌 문제도 오답 노트에서 빼도 되는가?** (PRD는 "다시 풀기에서 맞히면 뺀다"만 적음) 기본안: 예, 둘 다 같은 규칙.
4. **AI 대체 모델(nemotron)을 1회 쓸까?** 빠르지만 시험 1회에서 모순 출력이 있었고 서버 검증으로 걸러진다. 대안은 대체 없이 바로 실패 안내(더 단순, 실패가 더 잦음). 기본안: 사용.
5. **표준어→사투리(s2d)에서 관련 사전 항목이 0개일 때도 AI를 부를까?** 부르면 모델이 사전 밖 사투리를 "AI 추정"으로 만들어 낼 수 있고 한도 1회를 쓴다. 건너뛰면 AI 칸에 "사전에 있는 표현이 없어 AI 번역을 건너뛰었어요."를 띄운다(공개 코드 `AI_SKIPPED` 하나 추가). 기본안: 부른다(설계 그대로, 단순). 사투리를 지어낼 위험을 더 줄이고 싶으면 "건너뛰기"를 골라 달라.

## 13. 완료 기준 (2단계)

- [ ] 3장 표의 11개 항목마다 확정안과 바뀌는 쪽이 적혀 있다.
- [ ] 3단계 담당이 `lib/data/dialect.json` 경로·필드·`resultMessages` 구간 규칙과 `docs/검증목록.md` 형식을 이 문서 5장만 보고 알 수 있다.
- [ ] 4단계 각 담당이 자기 파일 목록(4장), API 응답 모양(6장), 함수 계약(7.3), 오류 매핑(7.4), 시간 상한(7.5), `localStorage` 키(8장)를 이 문서에서 찾을 수 있다.
- [ ] 모델 시험 사실(8회, 성공 근거 2회, 429 3종, nemotron 빈 응답·모순)과 파인튜닝 미실시 이유 3개가 적혀 있다.
- [ ] 12장 질문 5개에 사용자가 답했거나 기본안 진행을 승인했다.
- [ ] `.gitignore` 수정(D11)이 3단계 첫 작업으로 ROADMAP "다음 할 일"에 있다.

## 구현하며 정한 것 (2026-12-15)

QA 재확인(18:56) 새 결함 N-1~N-3 수정 방향. 모두 낮음 등급, 4-1 안에서 고친다.
- N-1 (frontend) — 사전 번역 요청에 10초 시간 제한을 둔다. 사전 요청 중 다른 문장을 다시 제출하면 이전 요청을 중단하고 새 문장으로 보낸다.
- N-2 (backend·frontend) — 제로폭 문자 제거에서 ZWJ(U+200D)·ZWNJ(U+200C)는 지우지 않는다(이모지가 쪼개지지 않게).
- N-3 (ai) — 여러 사전 항목을 묶은 AI 변경은 쓰인 항목이 모두 `verified:true`일 때만 "검증됨"으로 표시한다.

4-2~5단계 구현·QA에서 정한 것 (QA F-5, 2026-12-15 20:16 기록).
- D14 판별 (backend, `lib/quiz.js` `CONFUSABLE_GROUPS`) — 헷갈리는 쌍은 entry id 6묶음 상수로 막는다(d003·d004 / d023·d024·d025 / d026·d027 / d029·d030 / d033·d034 / d035·d037). 이와 별도로 `standard`가 같은 항목(NFC 정규화 후 공백 모두 제거해 비교)은 자동으로 같은 문제 보기에 내지 않는다. 문제 종류(`kind`)는 `d2m`(사투리 → 뜻) 하나만 쓴다.
- 4-2 검색 범위 (backend) — `GET /api/dictionary?q=`는 `dialect`·`aliases`·`standard`에서 부분 일치(공백 무시)로 찾는다. `explanation`은 찾지 않는다(사용자가 기본안 유지 승인).
- 4-3 경고 띠 기준 (frontend) — 퀴즈 시작 화면의 "검증 전 데이터" 띠는 `GET /api/health`의 `verifiedCount`가 10 미만일 때 보인다.
- 4-3 데이터 부족 (frontend) — 퀴즈 422(`NOT_ENOUGH_DATA`)는 서버 문구만 보이고 "다시 시도" 버튼을 두지 않는다(다시 해도 결과가 같으므로).
- 4-4 다시 풀기 (frontend) — 오답 노트의 최신 10개 `entryId`로 `/api/quiz?ids=`를 불러 시작 화면 없이 바로 시작하고, 점수는 실제 문제 수로 센다.
- Q-1 (frontend) — 오답 피드백 조사는 정답 마지막 한글 음절에 받침이 있으면 "이에요", 없으면 "예요", 한글이 아니면 "(이)에요".
- Q-2 (frontend) — 다시 풀기 400·404 오류에는 "다시 시도" 대신 "새 퀴즈 시작"·"오답 노트 보기" 버튼을 둔다. 500·시간 초과는 "다시 시도" 유지.
- F-3 (backend) — `PORT`·`DATA_DIR`는 `.env`가 아니라 명령줄 환경 변수로 준다(예: `PORT=3100 node server.js`). `.env`는 `OPENROUTER_API_KEY`용이며 `.env.example`에서 `PORT` 줄을 뺀다.
