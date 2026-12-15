<!-- 작성: 2026-12-15 17:45 -->
# 2단계 기술 설계 — 백엔드 (backend-developer)

> 기준: [PRD_step1.md](../../PRD_step1.md) 5장·7장·9장, [CLAUDE.md](../../CLAUDE.md). 마감 2026-12-15 23:59, "작고 확실하게"가 최우선이다.
> 확정 사항: 외부 npm 패키지 없음(Node 내장 모듈만, Node v24.11.0), 퀴즈 정답은 브라우저 채점(학습용).
> 이 문서는 설계만 담는다. 코드와 데이터 파일은 3·4단계에서 만든다. **사투리 예시는 모두 자리표시자(`<사투리>`)로 적었다(지어낸 사투리 없음).**

---

## 0. 구성도

```
브라우저 (public/: index.html, style.css, app.js)
   │  fetch /api/...  (오답 노트는 localStorage, 서버 저장 없음)
   ▼
server.js  ── 127.0.0.1:PORT 에만 바인딩
   │  공통 검사: Host·Origin 허용 목록, JSON 본문만, 본문 4KB 제한
   ├── GET  정적 파일 (public/ 안만)
   ├── /api/health
   ├── /api/dictionary ── lib/dictionary.js (검색)
   ├── /api/translate  ── lib/translate.js (사전 치환) ──▶ lib/ai/ (AI 번역, ai-engineer 영역)
   └── /api/quiz       ── lib/quiz.js (출제)                   │ .env의 OPENROUTER_API_KEY
                                                              ▼
lib/data/dialect.json  (서버 시작 때 한 번 읽어 메모리에 둠)     OpenRouter
```

- 서버는 **읽기 전용**이다. 데이터 파일을 쓰지 않으므로 쓰기 큐·원자적 교체·마이그레이션이 필요 없다(오답 노트는 브라우저 `localStorage`).
- 데이터는 시작할 때 한 번 읽고 검사한다. 사용자가 `verified`를 바꾸면 **서버를 다시 켜야** 반영된다(정한 것, 6장 참고).

---

## 1. 폴더 구조

```
최종프로젝트/
├── server.js                 # 시작(설정·데이터·키 읽기), 공통 검사, 라우팅, 정적 파일. 기능 로직 없음
├── lib/
│   ├── config.js             # 상수 한 곳: PORT, HOST, 글자 수·본문 한도, AI 타임아웃, 퀴즈 문제 수 / .env 읽기
│   ├── http.js               # ApiError, sendJson, sendError, readJsonBody, checkApiRequest, serveStatic
│   ├── dictionary.js         # loadDictionary(파일) → 검사된 데이터 / searchEntries(data, q)
│   ├── translate.js          # buildMatchers(entries), dictTranslate(text, direction, matchers)
│   │                         # runTranslate(body, deps) — 입력 검사 + 사전 치환 + AI 호출 결과 합치기
│   ├── quiz.js               # makeQuiz(data, { ids, random }) — 문제·보기·결과 한마디 목록
│   ├── data/
│   │   └── dialect.json      # 사투리 항목 약 40개 + 결과 한마디 (3단계, 모두 verified:false로 시작)
│   └── ai/                   # ai-engineer 영역. 서버는 아래 "호출 경계" 함수 하나만 부른다
│       ├── index.js          # (ai-engineer) translateWithAI(...) 내보내기 — 이름은 7장에서 맞춤
│       └── prompts/translate_v1.md
├── public/                   # frontend-developer 영역 (index.html, style.css, app.js)
├── docs/ (design/, AI_협업기록.md, QA_보고서.md, screenshots/)
├── .env.example              # PORT=, OPENROUTER_API_KEY= (값 없이)
└── .gitignore                # .env, data/, .playwright-mcp/, node_modules/ (이미 있음)
```

- 모듈 6개(server + lib 5개)로 끝낸다. 저장소 계층(store)은 쓰기가 없어 만들지 않는다.
- **데이터 파일 하나**(`lib/data/dialect.json`)에 사투리 항목과 결과 한마디를 함께 둔다. 사용자가 검증할 때 파일 하나만 열면 된다.
- 환경 변수
  | 이름 | 기본 | 용도 |
  |---|---|---|
  | `PORT` | `3000` | 포트. 시험은 `3100` |
  | `DATA_DIR` | `lib/data` | `dialect.json`이 있는 폴더. 시험 때 scratchpad의 가짜 데이터로 바꿈 |
  | `ENV_FILE` | `./.env` | 읽을 .env 경로. 시험 때 빈 파일을 줘서 "키 없음" 상황을 만듦 |
  | `OPENROUTER_API_KEY` | (.env) | 키. 이미 환경 변수로 있으면 .env보다 우선 |
- `.env` 읽기는 Node 내장 `process.loadEnvFile(ENV_FILE)`을 쓴다(v24.11.0에서 함수 존재와 "이미 있는 환경 변수는 덮어쓰지 않음"을 2026-12-15 17:45 직접 실행해 확인). 파일이 없으면 예외를 잡고 넘어간다.
- **키가 없어도 서버는 시작한다**(Study-04와 다름). 콘솔에 "AI 번역 꺼짐: OPENROUTER_API_KEY 없음"만 출력하고, 키 값은 어디에도 출력하지 않는다.

---

## 2. API 명세

PRD 7.3 초안 5개 → **4개로 줄임**: `GET /api/quiz/result-message`를 없애고, 결과 한마디 목록을 `GET /api/quiz` 응답에 함께 넣는다. 채점이 브라우저에서 이뤄지므로 점수 구간 선택도 브라우저가 하면 왕복 1회가 줄고 실패 지점도 하나 줄어든다.

### 2.1 요약 표

| 메서드·경로 | 입력 | 성공 응답 | 오류 (상태 · code) |
|---|---|---|---|
| `GET /api/health` | 없음 | `200 { ok: true, ai: bool, total, verifiedCount }` | — |
| `GET /api/dictionary?q=` | `q` 0~30자(선택) | `200 { items: [항목], count, total }` | 400 `QUERY_TOO_LONG` |
| `POST /api/translate` | `{ text, direction, useAI? }` | `200 { direction, dictResult, ai, aiError }` (AI 실패도 200) | 400 `BAD_JSON`·`BAD_REQUEST`·`EMPTY_TEXT`·`TEXT_TOO_LONG`, 413 `TOO_LARGE`, 415 `UNSUPPORTED_TYPE` |
| `GET /api/quiz?ids=` | `ids` 쉼표 구분 최대 10개(선택, 다시 풀기용) | `200 { questions, includesUnverified, resultMessages }` | 400 `BAD_IDS`, 404 `QUIZ_ITEMS_NOT_FOUND`, 422 `NOT_ENOUGH_DATA` |

모든 `/api` 공통 오류: 403 `FORBIDDEN_HOST`·`FORBIDDEN_ORIGIN`, 404 `NOT_FOUND`(없는 경로), 405 `METHOD_NOT_ALLOWED`, 500 `INTERNAL`.
오류 본문은 항상 `{ "error": { "code": "...", "message": "화면에 그대로 보여 줄 한국어" } }`.

### 2.2 `GET /api/health`

```json
{ "ok": true, "ai": false, "total": 40, "verifiedCount": 0 }
```
- `ai`: 키가 있는지만(참/거짓). 키 값·일부·길이는 보내지 않는다. 호출 가능 여부(한도 남음)까지 보장하지 않는다.
- `total`·`verifiedCount`: 화면 상단 "검증 전 데이터" 안내에 쓸 수 있다(선택).

### 2.3 `GET /api/dictionary?q=`

- `q`: 앞뒤 공백 제거, NFC 정규화. 없거나 빈 문자열이면 전체(데이터 순서). 30자 초과 → 400 `QUERY_TOO_LONG` "검색어는 30자 이하로 입력해 주세요."
- 일치 규칙: `dialect`, `aliases`, `standard`에서 **부분 일치**. 비교할 때 양쪽 공백을 모두 빼고 비교한다(띄어쓰기 차이 흡수).
- 분류 필터(F1-12, Could)는 서버 파라미터를 만들지 않는다. 40개뿐이라 브라우저가 받은 `items`를 `type`으로 거른다.
- 결과 0개도 `200 { items: [], count: 0, total: 40 }`. "찾는 표현이 사전에 없어요." 문구는 화면이 넣는다.

```json
{
  "items": [
    {
      "id": "d001",
      "dialect": "<사투리>",
      "aliases": [],
      "standard": "<표준어>",
      "type": "word",
      "explanation": "<쉬운 설명>",
      "examples": [{ "dialect": "<사투리 예문>", "standard": "<표준어 예문>" }],
      "verified": false,
      "note": "<확신이 낮은 이유>"
    }
  ],
  "count": 1,
  "total": 40
}
```
(내부용 `match`·`reversible`도 그대로 내보내도 무방하나 화면은 쓰지 않는다.)

### 2.4 `POST /api/translate`

요청
```json
{ "text": "<입력 문장>", "direction": "d2s", "useAI": true }
```
| 필드 | 필수 | 규칙 | 오류 |
|---|---|---|---|
| `text` | 예 | 문자열. NFC 정규화, 제어 문자(줄바꿈·탭 제외) 제거, 앞뒤 공백 제거 후 1~200자. 글자 수는 **코드 포인트 기준**(`[...text].length`) | 없음/문자열 아님 → 400 `BAD_REQUEST`, 비었음 → 400 `EMPTY_TEXT` "문장을 입력해 주세요.", 200자 초과 → 400 `TEXT_TOO_LONG` "200자 이하로 입력해 주세요." |
| `direction` | 예 | `"d2s"`(사투리→표준어) 또는 `"s2d"`(표준어→사투리) | 그 밖 → 400 `BAD_REQUEST` "번역 방향을 다시 골라 주세요." |
| `useAI` | 아니오 | 불리언, 생략하면 `true` | 불리언 아님 → 400 `BAD_REQUEST` |

응답 — **입력이 올바르면 AI가 실패해도 항상 200**이고 `dictResult`는 반드시 들어 있다.

```json
{
  "direction": "d2s",
  "dictResult": {
    "text": "<바뀐 전체 문장>",
    "found": true,
    "segments": [
      { "text": "<바뀌지 않은 부분>", "changed": false },
      { "text": "<표준어>", "changed": true, "from": "<사투리>", "entryId": "d001" },
      { "text": "<바뀌지 않은 부분>", "changed": false }
    ],
    "changes": [
      {
        "entryId": "d001", "from": "<사투리>", "to": "<표준어>", "type": "word",
        "explanation": "<쉬운 설명>", "verified": false, "note": "<확신이 낮은 이유>", "count": 1
      }
    ]
  },
  "ai": null,
  "aiError": { "code": "AI_NO_KEY", "message": "AI 번역을 지금 쓸 수 없어요. 사전 기반 결과를 확인해 주세요." }
}
```

`ai`·`aiError` 조합 (둘 중 하나만 값이 있거나 둘 다 null):

| 상황 | `ai` | `aiError.code` |
|---|---|---|
| AI 성공 | `{ text, model, changes }` | — (`null`) |
| `useAI: false` | `null` | — (`null`) |
| 키 없음 (서버가 호출 전에 판단) | `null` | `AI_NO_KEY` |
| 429·한도 초과 | `null` | `AI_RATE_LIMITED` |
| 시간 초과(20초) | `null` | `AI_TIMEOUT` |
| 빈 응답·형식 깨짐(재요청 상한 후) | `null` | `AI_BAD_OUTPUT` |
| 네트워크·인증·그 밖의 모든 오류 | `null` | `AI_UNAVAILABLE` |

- `aiError.message`는 화면에 그대로 띄울 한국어. 기본 문구 "AI 번역을 지금 쓸 수 없어요. 사전 기반 결과를 확인해 주세요."(한도 초과면 "AI 번역 한도를 다 썼어요. 사전 기반 결과를 확인해 주세요." 등 코드별 문구는 ai-engineer와 맞춤).
- 외부 서비스 원문 오류·스택은 서버 콘솔에만 남기고 응답에 넣지 않는다. 모르는 예외도 `AI_UNAVAILABLE`로 바꿔 200 응답을 지킨다.
- `ai.changes`는 AI 모듈이 검증·정리한 `{ from, to, source: "dictionary"|"ai", id }` 배열(프롬프트 v1 출력 형식). 화면이 쓰지 않아도 된다.
- "AI 생성, 정확하지 않을 수 있음" 문구는 화면이 `ai`가 있을 때 고정 문자열로 붙인다(서버는 보내지 않음).
- `found: false`면 `segments`는 원문 한 조각, `changes`는 `[]`. "사전에 있는 표현을 찾지 못했어요." 문구는 화면이 넣는다. AI는 이때도 호출한다(사전 밖 표현은 원문 유지하라는 프롬프트).

### 2.5 `GET /api/quiz?ids=`

- `ids` 없음(새 판): 출제 대상 = `verified: true` 항목이 **10개 이상이면 그것만**, 아니면 전체(이때 `includesUnverified: true`). 문제 수 = `min(10, 대상 수)`.
- `ids` 있음(오답 다시 풀기): `d001,d005` 형식, 각 id는 `^[A-Za-z0-9_-]{1,32}$`, 최대 10개, 중복 제거. 형식 위반 → 400 `BAD_IDS` "다시 풀 문제 정보가 올바르지 않아요." 데이터에 없는 id는 건너뛰고, 남은 게 0개면 404 `QUIZ_ITEMS_NOT_FOUND` "오답 노트의 문제를 사전에서 찾지 못했어요. 오답 노트를 비우고 새로 풀어 주세요." 다시 풀기에는 verified 필터를 적용하지 않는다(이미 본 문제이므로).
- 서로 다른 `standard`(공백 뺀 비교)가 4개 미만이라 보기 4개를 만들 수 없으면 422 `NOT_ENOUGH_DATA` "퀴즈를 만들 데이터가 부족해요."

```json
{
  "questions": [
    {
      "entryId": "d001",
      "kind": "d2m",
      "question": "이 사투리의 뜻은?",
      "prompt": "<사투리>",
      "choices": ["<표준어 A>", "<표준어 B>", "<표준어 C>", "<표준어 D>"],
      "answerIndex": 2,
      "explanation": "<쉬운 설명>",
      "verified": false
    }
  ],
  "includesUnverified": true,
  "resultMessages": [
    { "id": "r01", "minScore": 0, "maxScore": 3, "text": "<사투리 한마디>", "standard": "<표준어 뜻>", "verified": false }
  ]
}
```
- 보기 규칙: 정답 1 + 오답 3, **4개 모두 서로 다름(공백 뺀 비교), 정답 반드시 포함**, 순서는 섞음. 오답은 같은 `type`의 다른 항목 뜻을 먼저, 모자라면 다른 type에서, 그래도 모자라면 전체 항목에서 고른다.
- 한 판 안에서 같은 `entryId`는 한 번만. 섞기는 `crypto.randomInt`로 Fisher–Yates(시험용으로 `random` 함수 주입 가능).
- `kind`: 기본 `d2m`(사투리 → 뜻). F1-13(Could)을 하면 `m2d`(뜻 → 사투리; `prompt`가 표준어, `choices`가 사투리)를 섞는다. 응답 모양은 같다.
- **채점·결과 한마디 선택은 브라우저**: `score10 = Math.round(맞힌 수 * 10 / 문제 수)`로 바꾼 뒤 `minScore <= score10 <= maxScore`인 문구를 고른다(다시 풀기처럼 10문제가 아닐 때도 같은 규칙).

---

## 3. 데이터 형식 (`lib/data/dialect.json`)

```json
{
  "version": 1,
  "entries": [
    {
      "id": "d001",
      "dialect": "<사투리>",
      "aliases": ["<사투리 다른 표기·띄어쓰기>"],
      "standard": "<표준어>",
      "type": "word",
      "match": "start",
      "reversible": true,
      "explanation": "<쉬운 표준어 설명 1~2문장>",
      "examples": [
        { "dialect": "<사투리 예문>", "standard": "<표준어 예문>" }
      ],
      "verified": false,
      "note": "<확신이 낮은 이유·참고한 곳. 없으면 빈 문자열>"
    }
  ],
  "resultMessages": [
    { "id": "r01", "minScore": 0,  "maxScore": 3,  "text": "<사투리 한마디>", "standard": "<표준어 뜻>", "verified": false, "note": "" },
    { "id": "r02", "minScore": 4,  "maxScore": 6,  "text": "<사투리 한마디>", "standard": "<표준어 뜻>", "verified": false, "note": "" },
    { "id": "r03", "minScore": 7,  "maxScore": 9,  "text": "<사투리 한마디>", "standard": "<표준어 뜻>", "verified": false, "note": "" },
    { "id": "r04", "minScore": 10, "maxScore": 10, "text": "<사투리 한마디>", "standard": "<표준어 뜻>", "verified": false, "note": "" }
  ]
}
```

### 3.1 사투리 항목 필드

| 필드 | 필수 | 형식·제한 | 설명 |
|---|---|---|---|
| `id` | 예 | `d` + 세 자리(`d001`), 파일 안에서 유일 | 오답 노트·퀴즈 다시 풀기의 기준 |
| `dialect` | 예 | 1~20자 | 사투리 표현. **치환에 그대로 쓰는 글자**. `~`, 괄호, 설명 넣지 않음. 어미는 `-` 없이 어미 부분만 |
| `aliases` | 아니오 | 문자열 배열, 각 1~20자, 기본 `[]` | 같은 사투리의 다른 표기·띄어쓰기. 사투리→표준어 매칭과 검색에만 씀 |
| `standard` | 예 | 1~20자 | 표준어. **치환에 그대로 쓰는 글자**(뜻풀이 문장 금지 — 풀이는 `explanation`에). 퀴즈 보기로도 쓰임 |
| `type` | 예 | `word` / `ending` / `interjection` | 단어 / 어미 / 감탄사 |
| `match` | 아니오 | `start` / `end` / `whole` / `any` | 매칭 위치(4장). 생략하면 type 기본값: word→`start`, ending→`end`, interjection→`whole` |
| `reversible` | 아니오 | 불리언, 기본 `true` | `false`면 표준어→사투리(s2d) 치환에서 뺀다. 표준어 쪽이 너무 흔한 글자라 엉뚱하게 바뀔 위험이 있을 때 |
| `explanation` | 예 | 1~200자 | 쉬운 표준어 설명 |
| `examples` | 예 | 1~3개, 각 `{ dialect, standard }` 1~100자 | 예문 쌍 |
| `verified` | 예 | 불리언. **처음엔 모두 `false`**. `true`는 사용자만 바꿈 | |
| `note` | 예 | 0~300자 문자열(빈 문자열 허용) | 확신이 낮은 이유·출처. 사용자가 검증할 때 참고 |

### 3.2 결과 한마디 필드

| 필드 | 필수 | 형식·제한 | 설명 |
|---|---|---|---|
| `id` | 예 | `r` + 두 자리, 유일 | |
| `minScore`, `maxScore` | 예 | 0~10 정수, `min <= max` | 10점 만점 환산 점수 구간 |
| `text` | 예 | 1~60자 | 사투리 한마디 |
| `standard` | 예 | 1~60자 | 표준어 뜻(화면에 작게) |
| `verified`, `note` | 예 | 항목과 같음 | |

### 3.3 서버 시작 때 검사 (실패하면 한국어 오류 출력 후 종료, PRD F1-1)

- 파일 없음 / JSON 깨짐 / `version !== 1` / 위 필수 필드·형식 위반 / `id` 중복 / `resultMessages`가 0~10을 **빈틈·겹침 없이** 덮지 않음 → `사투리 데이터 파일을 읽지 못했어요: lib/data/dialect.json — d007 항목의 standard가 비어 있어요.`처럼 **어느 항목 어느 필드인지** 출력하고 `process.exit(1)`. (3단계 데이터 작성·사용자 검증 중 실수를 바로 찾게 하려는 것)
- 경고만(시작은 함): 같은 `dialect`(또는 alias)가 두 항목에 있음, s2d 키(`standard`)가 겹침 → 콘솔 경고. 겹침 처리 규칙은 4.4.
- 데이터는 `Object.freeze`로 얼려 요청 처리 중 바뀌지 않게 한다. 문자열은 읽을 때 NFC로 정규화한다.
- 버전 필드는 두되, 형식이 바뀔 일이 없으므로 마이그레이션 코드는 만들지 않는다(바뀌면 그때 추가).

---

## 4. 사전 기반 치환 알고리즘 (`lib/translate.js`)

### 4.1 준비 (서버 시작 때 한 번)

방향별 "키 목록"을 만든다.

| 방향 | 키 (찾을 글자) | 바꿀 글자 | 포함 항목 |
|---|---|---|---|
| `d2s` | `dialect`와 각 `aliases` | `standard` | 전체 |
| `s2d` | `standard` | `dialect` | `reversible !== false`인 항목 |

각 키: `{ key, replacement, entry, match }`. 키를 **첫 글자별로 묶고, 묶음 안은 길이 내림차순**(같은 길이면 verified 우선, 그다음 데이터 순서)으로 정렬해 둔다.

### 4.2 매칭 (왼쪽에서 오른쪽으로 한 번 훑기, 긴 표현 우선)

```
i = 0, 조각 배열 = []
while i < 길이:
    후보 = 첫글자맵[text[i]]  (길이 긴 것부터)
    for 후보 키:
        if text가 i에서 key로 시작하고 경계 규칙(4.3) 통과:
            조각에 { text: replacement, changed: true, from: key, entryId } 추가
            i += key.length;  다음 while로
    아무것도 안 맞으면: 바뀌지 않은 글자를 직전 조각(changed:false)에 이어 붙이고 i += 1
```

- **긴 표현 우선**: 같은 위치에서 긴 키를 먼저 시도하므로 짧은 표현이 긴 표현의 일부를 먼저 바꾸지 않는다.
- **겹치지 않음·연쇄 치환 없음**: 바꾼 결과는 다시 훑지 않는다(A→B로 바꾼 B가 또 다른 키여도 안 바뀜). 원문만 기준으로 한 번 훑는다.
- 비교는 NFC 정규화된 문자열의 코드 유닛 단위(한글 음절은 모두 1유닛). 자모 분해 매칭은 하지 않는다.
- 결과: `segments`(조각 배열, 이어 붙이면 `dictResult.text`와 정확히 같음)와 `changes`(entryId별로 묶고 `count`).

**하이라이트 형식으로 start/end 대신 조각 배열을 정한 이유**: 화면이 조각마다 `textContent`로 `<span>`/`<mark>`를 만들어 붙이면 끝나서, 오프셋 계산 실수(UTF-16, 줄바꿈)나 `innerHTML` 사용 유혹이 없다.

### 4.3 경계 규칙 (`match`)

"어절 경계" = 문자열 시작·끝, 공백, 문장부호(`.,!?…~"'()[]` 등 한글·영문·숫자가 아닌 글자).

| `match` | 앞쪽 조건 | 뒤쪽 조건 | 주 용도 |
|---|---|---|---|
| `start` | 어절 경계 | 아무거나(조사가 붙어도 됨) | 단어 (`<사투리>가`, `<사투리>를`) |
| `end` | **한글 1자 이상**(어간이 있어야 함) | 어절 경계 | 어미 (`<어간><사투리 어미>`) |
| `whole` | 어절 경계 | 어절 경계 | 감탄사 (홀로 쓰이는 말) |
| `any` | 아무거나 | 아무거나 | 예외용. 3단계에서 꼭 필요할 때만, `note`에 이유 |

예(자리표시자): `match: end`인 어미 `<어미X>`는 `<어간><어미X>.`에서는 바뀌지만, 어절 맨 앞에 홀로 있거나 뒤에 다른 글자가 이어지면 바뀌지 않는다.

### 4.4 표준어 → 사투리(s2d) 겹침 규칙 (PRD 12장 미정 4번 확정안)

한 `standard`에 사투리 항목이 여럿이면 **`verified: true` 우선, 같으면 데이터 순서(id가 앞선 것)**. 나머지는 s2d에서 쓰지 않는다(사전 화면에서는 모두 보임). `aliases`는 s2d에 쓰지 않는다.

### 4.5 한계 (솔직하게)

1. **조사 받침 불일치**: `<받침 없는 사투리>가` → `<받침 있는 표준어>가`처럼 조사(이/가, 을/를, 은/는, 와/과, 로/으로)가 어색해질 수 있다. 이번에는 고치지 않는다(개선안: 바뀐 단어 뒤 조사 한 글자를 받침 유무에 맞춰 바꾸는 작은 규칙 — 시간 남으면 제안).
2. **어미 활용**: 어미는 글자 그대로 바꾸므로 모음 조화(아/어)·받침에 따라 어색한 결과가 나올 수 있다. 3단계 데이터는 "흔히 쓰이는 꼴" 그대로 등록하고, 자연스러운 문장은 AI 번역 칸이 맡는다.
3. **띄어쓰기**: 사투리는 띄어쓰기가 제각각이다. 공백이 들어간 표현은 `aliases`에 붙여 쓴 꼴을 따로 넣어야 잡힌다. 검색은 공백을 빼고 비교하지만 번역 매칭은 공백을 그대로 본다.
4. **동음이의·오탐**: 사투리 표현이 다른 표준어 단어의 앞부분과 같으면 `start` 규칙에서도 잘못 바뀔 수 있다(예: 짧은 1~2음절 단어). 3단계에서 그런 항목은 `whole`로 두거나 `note`에 적는다. s2d는 흔한 표준어 글자가 많아 오탐이 더 잦으므로 `reversible: false`로 뺀다.
5. **어절 중간 단어**: `start`라서 복합어 안쪽(`<접두어><사투리>`)은 못 잡는다(오탐을 줄이려는 의도적 선택).
6. 형태소 분석기가 없으므로(외부 패키지 금지) 이 정도가 "작고 확실한" 한계선이다. 결과 화면에 "사전 기반 결과는 표현을 글자 그대로 바꾼 것이라 어색할 수 있어요" 정도의 안내를 둘지 frontend와 정한다.

---

## 5. 보안 (로컬 시연 기준)

| 항목 | 방식 |
|---|---|
| 바인딩 | `127.0.0.1`에만 (로그인 없는 로컬 앱) |
| `/api` 출처 확인 | `Host`가 `localhost:PORT`·`127.0.0.1:PORT`가 아니면 403 `FORBIDDEN_HOST`(DNS 리바인딩 차단). `Origin`이 있는데 `http://localhost:PORT`·`http://127.0.0.1:PORT`가 아니면 403 `FORBIDDEN_ORIGIN` |
| 본문 형식·크기 | 본문 있는 POST가 `application/json`이 아니면 415 `UNSUPPORTED_TYPE`. 본문 4KB 초과 413 `TOO_LARGE`(200자 × 최대 4바이트 + 여유). JSON 파싱 실패 400 `BAD_JSON` |
| 입력 검증 | 2장 표대로 타입·길이·허용값을 서버에서 검사. 쿼리는 `new URL`로 파싱, 잘못된 퍼센트 인코딩은 400 |
| 정적 파일 | GET/HEAD만. `decodeURIComponent` 실패·NUL 문자 → 400. `path.resolve(PUBLIC_DIR, '.' + 경로)`가 `PUBLIC_DIR + path.sep`로 시작하지 않으면 404. `/` → `index.html`, 폴더 목록 없음, 확장자 허용 목록(html·css·js·svg·png·ico·json)만, `X-Content-Type-Options: nosniff` |
| CSP (frontend 동의 시) | 정적 응답에 `Content-Security-Policy: default-src 'self'` 한 줄. 인라인 `<script>`·`style=""`·`onclick=""`을 쓰지 않는 조건 (7장 질문) |
| `.env` | `process.loadEnvFile`로 읽음. 키 값은 로그·응답·문서에 쓰지 않음. `/api/health`는 참/거짓만. `.env`는 이미 `.gitignore`. 4단계에서 `chmod 600 .env` 안내, `.env.example`에 `OPENROUTER_API_KEY=` 추가 |
| 오류 숨기기 | `INTERNAL`·`AI_*`는 정리된 한국어 문구만. 원문 오류·스택은 서버 콘솔에만 |
| 로그 | 요청마다 `메서드 경로 상태 소요ms` 한 줄. **입력 문장은 로그에 남기지 않음** |
| 하지 않는 것 | 인증·속도 제한·HTTPS(로컬 시연, PRD 범위 제외). 서버 쪽 AI 호출 횟수 제한은 ai-engineer와 협의(7장) |

---

## 6. 정한 것 (PRD에 없거나 미정이던 것)

1. API 4개로 축소(결과 한마디 API 제거 → 퀴즈 응답에 포함).
2. 데이터 파일 1개 `lib/data/dialect.json`, `version: 1`. 사투리 항목 + `resultMessages`.
3. 항목 필드 추가: `aliases`(선택), `match`(선택, type별 기본값), `reversible`(선택, 기본 true). `standard`는 "치환용 표준어"로 의미를 좁히고 뜻풀이는 `explanation`에 둠.
4. 하이라이트는 `segments` 조각 배열(start/end 안 씀).
5. s2d 겹침: verified 우선 → 데이터 순서.
6. 데이터는 시작 때 한 번 읽음. **verified를 바꾸면 서버 재시작 필요**(파일 감시 안 함 — 편집 중 깨진 JSON을 읽는 문제를 피하려고).
7. 퀴즈 "verified만" 전환 기준 10개, 다시 풀기는 verified 필터 없음, 결과 한마디는 10점 환산.
8. 글자 수는 코드 포인트 기준, 입력은 NFC 정규화. 본문 한도 4KB.
9. 키가 없어도 서버 시작(AI만 꺼짐). 시험용 `ENV_FILE`·`DATA_DIR` 환경 변수.
10. AI 실패는 모두 HTTP 200 + `aiError`. `useAI` 생략 시 true.

---

## 7. 다른 영역과 맞출 점·질문

### ai-engineer (`lib/ai/`)

호출 경계 제안 — 서버는 이 함수 하나만 부른다:
```js
// lib/ai/index.js (ai-engineer 작성)
translateWithAI(
  { text, direction, dictText, matchedIds, entries },  // entries: 전체 항목(읽기 전용), matchedIds: 사전 치환에서 걸린 id
  { apiKey, signal, chatImpl }                          // signal: 브라우저 연결 끊김 + 전체 시간 제한
) → Promise<{ text, model, changes }>                   // 실패는 throw, err.code ∈ AI_RATE_LIMITED | AI_TIMEOUT | AI_BAD_OUTPUT | AI_UNAVAILABLE, err.message는 화면용 한국어
```
1. 함수 이름·파일(`lib/ai/index.js`)과 위 인자 모양이 괜찮은가? 프롬프트 v1의 "관련 항목 최대 15개"를 고르는 일은 AI 모듈이 `matchedIds`·`entries`로 하는 것으로 나눴다.
2. 오류 코드 4개와 코드별 한국어 문구를 AI 모듈이 정해 `err.code`·`err.message`로 주면 서버는 그대로 `aiError`에 넣는다. 코드 없는 예외는 서버가 `AI_UNAVAILABLE`로 바꾼다. 괜찮은가?
3. 시간 제한: 서버가 `AbortSignal.any([연결끊김, AbortSignal.timeout(22000)])`을 넘기고, 모델별 타임아웃·재시도·대체 모델은 AI 모듈 안에서 20초 안에 끝내는 것으로 하자. 대체 모델 1회 시도 여부는 ai-engineer 결정.
4. 하루 50회 한도 보호: 같은 `text+direction` 결과를 서버 메모리에 짧게 캐시(예: 최근 50개)할지? 시연 중 같은 문장을 반복할 때 한도를 아낀다. AI 모듈 안에서 할지 서버에서 할지 정하자(기본안: 하지 않음, 시간 남으면).
5. `ai.changes`의 `source: "ai"` 항목을 화면에 표시할지는 frontend와 결정.

### frontend-developer (`public/`)

1. 번역 하이라이트는 `dictResult.segments`를 순서대로 `textContent`로 만들고 `changed: true`만 `<mark>`로 감싸면 된다. 바뀐 목록은 `changes`(설명·`verified`·`note`).
2. 글자 수 카운터는 서버와 같게 `[...text].length`(코드 포인트)로 세 주면 "199자인데 200자 초과" 같은 불일치가 없다.
3. AI 칸: `ai`가 있으면 `ai.text` + 고정 문구 "AI 생성, 정확하지 않을 수 있음", `aiError`가 있으면 `aiError.message`, 둘 다 null이면(useAI 끔) 칸 숨김.
4. 결과 한마디: 퀴즈 응답의 `resultMessages`에서 브라우저가 고른다(2.5 규칙). 오답 노트에는 `entryId`를 저장해 다시 풀기 때 `GET /api/quiz?ids=...`로 보내면 된다(오답 10개 넘으면 최근 10개).
5. 사전 분류 필터는 받은 `items`를 브라우저에서 거른다.
6. CSP `default-src 'self'`를 걸어도 되는가(인라인 스크립트·스타일·이벤트 속성 없이 작성)?

### 사용자(또는 product-manager)에게 질문

1. 데이터 `verified`를 바꾼 뒤 **서버 재시작**이 필요한 방식으로 괜찮은가? (파일 감시 자동 반영은 작지만 편집 중 깨진 JSON 처리 등 신경 쓸 일이 늘어 기본안은 재시작)
2. 퀴즈를 "verified만"으로 바꾸는 기준을 PRD대로 10개로 두는가?

---

## 8. 시험 계획 (4단계)

### 8.1 문법·로직 (scratchpad의 Node 스크립트, 가짜 데이터·가짜 AI)

- `node --check server.js lib/*.js`
- 가짜 데이터: scratchpad에 자리표시자 글자(예: `가나`, `가나다`, `라마`처럼 뜻 없는 글자)로 만든 `dialect.json` → 실제 사투리를 시험 데이터로 쓰지 않는다.
- `translate`: ① 긴 키 우선(`가나다`가 `가나`보다 먼저) ② `start`/`end`/`whole` 경계 ③ 연쇄 치환 없음 ④ `segments`를 이어 붙이면 `text`와 같음 ⑤ s2d verified 우선 ⑥ 못 찾으면 `found:false`.
- `runTranslate`: 가짜 `translateWithAI`가 성공 / `AI_RATE_LIMITED` throw / 코드 없는 Error throw / 키 없음 → 모두 `dictResult`가 있고 `aiError.code`가 기대값.
- `quiz`: 200판 돌려 매 판 문제 수 10, entryId 중복 없음, 보기 4개·서로 다름·`choices[answerIndex]`가 정답 뜻. 대상 3개뿐인 데이터 → `NOT_ENOUGH_DATA`.
- `loadDictionary`: id 중복, `standard` 빈칸, 깨진 JSON, `resultMessages` 구간 빈틈 → 각각 한국어 오류 메시지.

### 8.2 서버 (curl)

```sh
# 시험 서버 (실제 데이터·키 대신 가짜 데이터, 키 없음)
S=/private/tmp/claude-501/s/982374978488/scratchpad
PORT=3100 DATA_DIR=$S/data ENV_FILE=$S/empty.env node server.js &   # 끝나면 이 PID만 kill

B=http://127.0.0.1:3100
curl -s $B/api/health                                   # {"ok":true,"ai":false,...}
curl -s "$B/api/dictionary"                              # 전체
curl -s "$B/api/dictionary?q=%EA%B0%80%EB%82%98"          # 부분 일치
curl -s "$B/api/dictionary?q=$(printf 'a%.0s' {1..31})"  # 400 QUERY_TOO_LONG

J='-H Content-Type:application/json'
curl -s $J -d '{"text":"가나다 라마.","direction":"d2s"}' $B/api/translate  # 200, dictResult + aiError AI_NO_KEY
curl -s $J -d '{"text":"   ","direction":"d2s"}' $B/api/translate          # 400 EMPTY_TEXT
curl -s $J -d "{\"text\":\"$(printf '가%.0s' {1..201})\",\"direction\":\"d2s\"}" $B/api/translate  # 400 TEXT_TOO_LONG
curl -s $J -d '{"text":"안녕","direction":"xx"}' $B/api/translate           # 400 BAD_REQUEST
curl -s $J -d '{bad' $B/api/translate                                       # 400 BAD_JSON
head -c 5000 /dev/zero | tr '\0' 'a' | curl -s $J --data-binary @- $B/api/translate  # 413 TOO_LARGE
curl -s -H 'Content-Type: text/plain' -d 'x' $B/api/translate               # 415
curl -s -H 'Origin: http://evil.example' $B/api/health                      # 403 FORBIDDEN_ORIGIN
curl -s -H 'Host: evil.example:3100' $B/api/health                          # 403 FORBIDDEN_HOST
curl -s -X DELETE $B/api/quiz                                               # 405

curl -s $B/api/quiz | node -e '...보기 4개·중복·정답 포함 검사...'           # 20판 반복
curl -s "$B/api/quiz?ids=d001,d002"                                          # 2문제
curl -s "$B/api/quiz?ids=../x"                                               # 400 BAD_IDS
curl -s "$B/api/quiz?ids=d999"                                               # 404 QUIZ_ITEMS_NOT_FOUND

curl -s -o /dev/null -w '%{http_code}\n' $B/../server.js                    # 404 (curl은 ..를 정리하므로 --path-as-is 사용)
curl -s --path-as-is -o /dev/null -w '%{http_code}\n' $B/%2e%2e/server.js   # 404
curl -s --path-as-is -o /dev/null -w '%{http_code}\n' $B/%2e%2e%2f.env      # 404
curl -s -o /dev/null -w '%{http_code}\n' $B/%E0%A4%A                        # 400
```
- 데이터 오류 시작: 깨진 `dialect.json`을 넣은 `DATA_DIR`로 띄워 한국어 오류와 종료 코드 1 확인.
- 실제 키 연동(ai-engineer와 함께): 실제 데이터로 1~2회만 `useAI:true` 호출해 `ai.text`가 오는지 확인. 나머지 AI 경로는 가짜로 시험.

### 8.3 PRD 완료 기준 중 서버 쪽 확인 항목

번역: 빈 입력·201자 오류, 못 찾음 `found:false`, 키 없음에도 `dictResult`. 사전: 전체·부분·표준어 검색, 0개. 퀴즈: 10문제·중복 없음·보기 4개·정답 포함(20판), `includesUnverified`. 공통: `.env` 없이 시작, 응답·로그에 키 없음(`git grep`).
