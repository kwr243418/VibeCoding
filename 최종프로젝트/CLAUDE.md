<!-- 작성: 2026-12-15 17:11 / 수정: 2026-12-15 17:14 (0단계: 목포 사투리 프로젝트 규칙·환경 요약 반영), 2026-12-15 17:40 (Sequential Thinking 사용 중단, 마감 반영), 2026-12-15 20:16 (5단계 F-2: 실행·시험 명령, 코드 구조 반영), 2026-12-15 20:19 (G-1: 사전 curl 예 인코딩) -->
# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 개요

"인공지능활용실습" 과목 개인 텀프로젝트 **목포 사투리 번역기 + 사투리 퀴즈** 웹앱. `VibeCoding` 저장소(git 루트는 상위 폴더)의 최종 프로젝트 폴더이며, 다른 폴더의 파일을 import·참조하지 않는다(참고용으로 읽기만).

- 대상 사용자: 다른 지역에서 목포로 온 대학 신입생·유학생, 사투리가 궁금한 사람
- 구조: Node.js 서버(`server.js`) + 서버 로직(`lib/`) + AI 처리(`lib/ai/`) + 화면(`public/`)
- 핵심 기능
  1. 양방향 번역(사투리 ↔ 표준어): 사전 기반 치환 + LLM 문장 번역, 바뀐 표현 하이라이트와 설명
  2. 사투리 사전: 검색, 뜻, 예문, 검증 여부 표시
  3. 사투리 퀴즈: 한 판 10문제, 4지선다, 점수와 결과 한마디(사투리로)
  4. 오답 노트: 틀린 문제 다시 보기·다시 풀기
- **LLM 호출이 실패하거나 API 키가 없어도 사전 기반 번역과 퀴즈는 동작해야 한다.**

요구사항은 `PRD_step*.md`(확정 설계·결정은 `PRD_step2.md`), 일정·진행 상태는 `ROADMAP.md`, 시험 결과는 `docs/QA_보고서.md`가 기준이다. 4단계에서 네 기능을 모두 구현했다.

## 진행 방식 (사용자 지시)

- 메인 Claude는 총괄 오케스트레이터로, 아래 서브에이전트에 일을 나눠 맡긴다.
- 단계: 0 환경 점검 → 1 PRD → 2 기술 설계 → 3 사투리 데이터 초안 → 4 기능 구현(번역 → 사전 → 퀴즈 → 오답노트) → 5 전체 QA → 6 제출 준비.
- **단계마다 계획을 먼저 말하고, 끝나면 바꾼 파일과 사용자가 직접 확인할 방법을 알린 뒤, 사용자 승인을 받고 다음 단계로 넘어간다.**
- 단계마다 git commit. 메시지 형식: `[단계명] 내용`(예: `[0단계 환경 점검] CLAUDE.md·협업기록 생성`). 커밋은 이 폴더의 파일만 대상으로 한다.
- 1인 학생 프로젝트, **마감은 2026-12-15 당일**(사용자 답변). "작고 확실하게 동작하는 것"을 우선하고, 요청하지 않은 기능은 추가하지 않고 제안만 한다.

## 서브에이전트 (`.claude/agents/`)

| 에이전트 | 맡는 일 | 코드 수정 | 산출물 |
|---|---|---|---|
| `product-manager` | 기획·전체 일정 관리 | ✗ (문서만) | `PRD_stepN.md`, `ROADMAP.md` |
| `backend-developer` | 서버 설계, API, 데이터, 보안·성능 | ✓ | `server.js`, `lib/` |
| `ai-engineer` | AI 서비스 연동, 프롬프트, AI 처리 흐름, 파인튜닝 검토 | ✓ | `lib/ai/` |
| `frontend-developer` | 화면 설계·구현, 휴대폰·PC 대응, 접근성 | ✓ | `public/` |
| `qa-engineer` | 기능 테스트, 오류 처리, 성능, 코드 리뷰, 사용성 | ✗ (읽기·실행만) | 버그 보고서 |

- 역할 경계를 지킨다. qa-engineer가 찾은 버그는 해당 영역 담당이 고치고, 고친 뒤 qa-engineer가 다시 확인한다.
- qa-engineer의 버그 보고서는 메인 Claude가 `docs/QA_보고서.md`에 저장한다. 5단계 버그는 고치기 전에 사용자 확인을 받는다.
- 서브에이전트는 커밋하지 않는다. 커밋은 메인 Claude가 단계 끝에 한다.
- 에이전트 공통 계약: API는 `/api/...` JSON, 오류는 `{ error: { code, message } }`(`message`는 화면에 보이는 한국어). 서버는 `PORT`·`DATA_DIR` 환경 변수를 받고, 시험은 `PORT=3100`에 따로 띄운다. 외부 서비스는 `fetchImpl`·`chatImpl` 주입으로 가짜 응답 시험. 외부 npm 패키지는 기본적으로 쓰지 않으며, 필요하면 2단계 기술 설계에서 이유를 들어 정한다.

## MCP 사용 규칙

- **Sequential Thinking**: 1단계 중 호출 오류가 나서 **사용자 결정으로 사용 중단**(2026-12-15). 판단이 필요한 단계는 메인 Claude가 직접 정리한다.
- **Context7**: Node.js 라이브러리(Express 등)나 LLM API 코드를 쓰기 전에 반드시 최신 문서 확인. 모델 이름·엔드포인트를 추측하지 않는다.
- **Playwright**: 화면 구현 후 실제 브라우저로 확인, QA 테스트. 휴대폰·PC 스크린샷은 `docs/screenshots/`에 저장. Playwright MCP는 작업 기록을 `.playwright-mcp/`에 남기므로 이 폴더는 `.gitignore`에 있다.

## 사투리 데이터 규칙

- 사투리 표현을 지어내지 않는다. AI가 만든 사투리 데이터는 모두 `verified: false`, 확신이 낮으면 `note`에 이유를 적는다.
- `verified: true`는 **사용자가 직접 검증한 뒤에만** 사용자가 바꾼다. Claude·서브에이전트는 `verified`를 `true`로 바꾸지 않는다.
- 퀴즈는 `verified` 항목만 쓰는 것이 원칙이다. 개발 중에는 "검증 전 데이터" 표시를 하고 전체 항목을 쓸 수 있다.

## AI 협업 기록 (평가 핵심)

사용자 요청 하나를 처리할 때마다 `docs/AI_협업기록.md` **맨 아래**에 아래 형식으로 추가한다. 시간은 `date '+%Y-%m-%d %H:%M'`로 확인한다. 실패한 시도와 오류 해결 과정도 빼지 말고, 실제보다 좋게 쓰지 않는다. "내 검토·판단"은 비워 둔다(사용자가 작성).

```
### [번호] YYYY-MM-DD HH:MM — 단계 이름
- 내 요청(원문): (사용자 프롬프트 그대로)
- 담당 서브에이전트 / 사용한 MCP:
- AI가 한 일:
- 바꾼 파일:
- 확신이 낮거나 내가 확인해야 할 것:
- 내 검토·판단:
- 결과: 성공 / 부분 성공 / 실패 (이유)
```

## API 키

- API 키는 `.env`에만 둔다. `.env`는 이 폴더의 `.gitignore`에 있다(`git check-ignore -v .env`로 확인). 값 없는 `.env.example`을 커밋한다. 코드·문서·커밋에 키를 넣지 않고, `.env` 내용을 출력하지 않는다.
- 브라우저에 키를 두지 않는다. LLM은 서버가 `.env`를 읽어 대신 호출한다(참고: `../Study-04/server.js`, `lib/openrouter.js`).

## 실행·시험

- 실행: `node server.js` → http://localhost:3000 (외부 npm 패키지 없음, `npm install` 불필요). 포트는 명령줄로만 바꾼다: `PORT=3001 node server.js` (`.env`의 `PORT`는 읽히지 않음, QA F-3).
- 시험 서버: `PORT=3100 DATA_DIR=<scratchpad 데이터 사본> ENV_FILE=<빈 파일> node server.js` — 키 없이 띄워 실제 OpenRouter 호출을 막는다. 끝나면 띄운 PID만 종료한다.
- 문법 확인: `node --check server.js lib/*.js lib/ai/*.js public/app.js`
- API 확인 예: `curl http://localhost:3000/api/health`, `curl -G --data-urlencode "q=포도" http://localhost:3000/api/dictionary`(한글은 인코딩해야 함), `curl http://localhost:3000/api/quiz`, 번역은 `POST /api/translate` `{text, direction: "d2s"|"s2d", useAI}`.
- 테스트·린트 설정은 없다. 로직은 가짜 의존성(`chatImpl`·`rng` 주입)을 넣은 Node 스크립트, 화면은 headless Chrome(CDP, 서브에이전트)과 Playwright MCP(메인 Claude)로 점검한다. 시험 스크립트는 프로젝트 폴더가 아니라 세션 scratchpad에 둔다.

### 코드 구조 요약

- `server.js`: 라우트 표(`/api/health`, `/api/translate`, `/api/dictionary`, `/api/quiz`)와 정적 파일. `lib/http.js`가 Host·Origin 검사, JSON 본문, 오류 형식을 맡는다.
- `lib/dictionary.js`: `lib/data/dialect.json` 로드·시작 검사(어기면 한국어 오류 후 종료, 예문 불일치는 경고만), `searchEntries`.
- `lib/translate.js`: 사전 기반 양방향 치환(긴 키 우선, 어미 연쇄 최대 3) + AI 결과 병합. AI가 실패해도 항상 사전 결과로 200.
- `lib/ai/`: OpenRouter 호출(기본 모델 + 대체 모델, 전체 20초), 출력 검증. 프롬프트는 `lib/ai/prompts/`.
- `lib/quiz.js`: `makeQuiz`/`parseIds`, 헷갈리는 보기 쌍은 `CONFUSABLE_GROUPS` 상수.
- `public/app.js`: 탭별 상태(`state.translate`·`dictionary`·`quiz`·`notes`)와 render 함수. 오답 노트는 localStorage `mokpo-dialect.wrongNotes.v1`.

## 개발 환경 (0단계, 2026-12-15 확인)

| 항목 | 값 |
|---|---|
| OS | macOS 26.6.2 (arm64) |
| 셸 | zsh 5.9 |
| Node.js / npm | v24.11.0 / 11.6.1 |
| git | 2.50.1 |
| Claude Code | 2.1.347 |
| MCP | sequential-thinking, context7, playwright 모두 연결됨 (sequential-thinking은 1단계부터 사용 중단) |

macOS에는 GNU `timeout` 명령이 없다(명령 시간 제한은 다른 방법을 쓴다).

## 컨벤션 (Study-01~06에서 이어짐)

- 코드 주석, UI 문자열, 문서는 한국어. 각 블록 위에 짧은 한국어 설명 주석. 사용자에게 보이는 문자열과 외부 값은 `textContent`로 넣는다.
- 새 파일 맨 위에 생성 날짜·시간 주석(JS `// 작성: YYYY-MM-DD HH:MM`, Markdown/HTML `<!-- 작성: ... -->`), 기존 파일을 고치면 같은 줄에 `/ 수정: 날짜 시간 (변경 내용)`. JSON·`.env`는 예외. 단, `docs/AI_협업기록.md`는 사용자가 정한 형식을 따른다.
- 6단계에서 폴더 README를 쓰고, 루트 `../README.md`의 프로젝트 표에 한 줄을 추가한다(맨 위 `수정:` 주석도 갱신).
