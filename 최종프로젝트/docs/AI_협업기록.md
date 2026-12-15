<!-- 작성: 2026-12-15 17:14 -->
# AI 협업 기록

"목포 사투리 번역기 + 사투리 퀴즈" 프로젝트에서 AI(Claude Code, 서브에이전트, MCP)와 협업한 과정을 요청마다 기록합니다. "내 검토·판단"은 프로젝트 작성자가 직접 씁니다.

### [1] 2026-12-15 17:14 — 0단계 환경 점검과 준비
- 내 요청(원문): 아래 펼침 안에 그대로 옮김

<details>
<summary>요청 원문 펼치기</summary>

```
나는 "인공지능활용실습" 과목 개인 텀프로젝트로 "목포 사투리 번역기 + 사투리 퀴즈" 웹앱을 만들 거야. 너는 총괄 오케스트레이터로서 이 프로젝트 폴더의 서브에이전트 5개와 MCP 3개를 활용해 진행해줘.

## 서브에이전트 (.claude/agents/)
- product-manager: 기획·전체 일정 관리. 코드 수정 ✗ (문서만). 산출물: PRD_stepN.md, ROADMAP.md
- backend-developer: 서버 설계, API, 데이터, 보안·성능. 산출물: server.js, lib/
- ai-engineer: AI 서비스 연동, 프롬프트, AI 처리 흐름, 파인튜닝 검토. 산출물: lib/ai/
- frontend-developer: 화면 설계·구현, 휴대폰·PC 화면 대응, 접근성. 산출물: public/
- qa-engineer: 기능 테스트, 오류 처리 검증, 성능, 코드 리뷰, 사용성. 코드 수정 ✗ (읽기·실행만). 산출물: 버그 보고서

역할 경계를 지켜줘. product-manager와 qa-engineer는 코드를 고치지 않는다. qa-engineer가 찾은 버그는 해당 영역 담당(backend-developer / ai-engineer / frontend-developer)이 고치고, 고친 뒤 qa-engineer가 다시 확인한다. qa-engineer의 버그 보고서는 네가 docs/QA_보고서.md에 저장해줘.

## MCP 사용 규칙
- Sequential Thinking: PRD 작성, 기술 결정, 구조 설계처럼 판단이 필요한 단계에서 반드시 사용
- Context7: Node.js 라이브러리(Express 등)나 LLM API 코드를 쓰기 전에 반드시 최신 문서 확인. 모델 이름이나 엔드포인트를 추측하지 말 것
- Playwright: 화면 구현 후 실제 브라우저로 확인, QA 테스트, 휴대폰·PC 화면 스크린샷을 docs/screenshots/에 저장

## 프로젝트 개요
- 대상 사용자: 다른 지역에서 목포로 온 대학 신입생·유학생, 사투리가 궁금한 사람
- 구조: Node.js 서버(server.js) + 서버 로직(lib/) + AI 처리(lib/ai/) + 화면(public/)
- 핵심 기능
  1. 양방향 번역 (사투리 ↔ 표준어): 사전 기반 치환 + LLM 문장 번역, 바뀐 표현 하이라이트와 설명
  2. 사투리 사전: 검색, 뜻, 예문, 검증 여부 표시
  3. 사투리 퀴즈: 한 판 10문제, 4지선다, 점수와 결과 한마디(사투리로)
  4. 오답 노트: 틀린 문제 다시 보기·다시 풀기
- LLM 호출이 실패하거나 API 키가 없어도 사전 기반 번역과 퀴즈는 동작해야 함

## 꼭 지킬 규칙
1. 사투리 표현을 지어내지 말 것. AI가 만든 사투리 데이터는 모두 verified: false로 두고, 확신이 낮으면 note에 이유를 적을 것. verified: true는 내가 직접 검증한 뒤에만 바꾼다. 퀴즈는 verified 항목만 사용하되, 개발 중에는 "검증 전 데이터" 표시를 하고 전체 사용 가능.
2. API 키는 .env에만 두고 .gitignore에 추가할 것. 코드·문서·커밋에 키를 넣지 말 것. .env.example은 만들어 둘 것.
3. 1인 학생 프로젝트이고 마감이 가까우니 "작고 확실하게 동작하는 것"을 우선할 것. 요청하지 않은 기능은 추가하지 말고 제안만 할 것.
4. 단계마다 계획을 먼저 말하고, 끝나면 바꾼 파일과 내가 직접 확인할 방법을 알려줄 것. 각 단계가 끝나면 내 승인을 받고 다음으로 넘어갈 것.
5. 단계마다 git commit 할 것. 메시지 형식: [단계명] 내용

## AI 협업 기록 (평가 핵심이므로 반드시 지킬 것)
내 요청 하나를 처리할 때마다 docs/AI_협업기록.md 맨 아래에 아래 형식으로 추가해줘. 시간은 date 명령으로 확인해.

### [번호] YYYY-MM-DD HH:MM — 단계 이름
- 내 요청(원문): (내 프롬프트 그대로)
- 담당 서브에이전트 / 사용한 MCP:
- AI가 한 일:
- 바꾼 파일:
- 확신이 낮거나 내가 확인해야 할 것:
- 내 검토·판단: (비워 둘 것 — 내가 직접 작성)
- 결과: 성공 / 부분 성공 / 실패 (이유)

실패한 시도와 오류 해결 과정도 빼지 말고, 실제보다 좋게 쓰지 말 것.

## 진행 단계 (각 단계 끝마다 내 승인)
0단계 — 환경 점검과 준비 (너)
  - 명령어로 내 로컬 환경 확인: OS, 셸, Node.js·npm·git 버전, 서브에이전트 5개 인식 여부, MCP 3개 연결 상태. 표로 정리.
  - 없는 도구는 설치하지 말고 방법만 알려줄 것.
  - 위 규칙과 환경 요약을 담은 CLAUDE.md를 만들고, docs/AI_협업기록.md에 첫 기록을 남길 것.

1단계 — PRD 작성 (product-manager + Sequential Thinking + Context7)
  - PRD_step1.md에 포함: 문제와 기존 방식의 한계, 페르소나 2명과 사용 시나리오, 기능 우선순위(MoSCoW), 기능별 사용자 스토리와 완료 기준, 시스템 구조와 API 목록 초안, AI 활용 설계(무료로 쓸 수 있는 LLM 후보 비교, 환각 방지, 데이터 검증 방법), 비기능 요구사항(보안, 반응형, 접근성, LLM 실패 시 대체 동작), 리스크와 대응, 범위 제외 항목
  - ROADMAP.md: 단계별 일정과 담당 서브에이전트. 마감일은 먼저 나에게 물어보고 반영할 것

2단계 — 기술 설계 (backend-developer + ai-engineer + frontend-developer → product-manager가 정리)
  - backend-developer: 폴더 구조, API 명세, 데이터 형식
  - ai-engineer: AI 처리 흐름, 번역 프롬프트 v1(lib/ai/prompts/translate_v1.md), 파인튜닝 필요 여부 검토
  - frontend-developer: 화면 구성, 휴대폰·PC 레이아웃
  - product-manager가 세 설계안을 PRD_step2.md로 합치고, 서로 안 맞는 부분은 나에게 질문

3단계 — 사투리 데이터 초안 (ai-engineer + backend-developer)
  - 단어·어미·감탄사를 섞어 40개 정도, lib/ 아래 데이터 파일로. 모두 verified: false. 내가 검증할 목록을 따로 정리해줄 것. 나는 이 단계 후에 직접 검증할 거야.

4단계 — 기능 구현 (기능 하나씩: 번역 → 사전 → 퀴즈 → 오답노트)
  - 기능마다 backend-developer, ai-engineer, frontend-developer가 각자 영역을 구현하고, 끝나면 qa-engineer가 Playwright로 PRD 완료 기준을 확인해서 버그 보고서를 낼 것.

5단계 — 전체 QA (qa-engineer + Playwright)
  - PRD의 모든 완료 기준 테스트, 빈 입력·긴 입력·사전에 없는 단어·LLM 실패 상황 확인, 퀴즈 보기 중복·정답 누락 확인, 코드 리뷰와 사용성 개선안. 버그는 심각도 순으로 정리하고, 고치기 전에 내 확인을 받을 것.

6단계 — 제출 준비 (product-manager)
  - README.md(실행 방법, 기능, 사용한 AI 도구·서브에이전트·MCP, 알려진 한계), 협업 기록 점검, 최종 정리 자료 개요(문제와 사용자 → 구현 기능 → AI 활용 과정 → 주요 문제 해결 → 결과·시연 → 한계와 개선 방향)

지금은 0단계부터 시작하고, 0단계가 끝나면 멈추고 결과를 보고해줘.
```

</details>

- 담당 서브에이전트 / 사용한 MCP: 서브에이전트 없음(0단계는 메인 Claude가 직접 수행) / Sequential Thinking, Context7, Playwright(각각 연결 확인용으로 1회씩 호출)
- AI가 한 일:
  - 명령어로 환경 확인: `sw_vers`, `uname -m`, `zsh --version`, `node -v`, `npm -v`, `git --version`, `claude --version`.
  - 서브에이전트 5개 확인: `.claude/agents/`의 5개 파일 `name:`을 읽고, 세션의 에이전트 목록에 5개가 모두 나타나는지 확인.
  - MCP 확인: `claude mcp list`로 연결 상태를 본 뒤, 실제 호출로 한 번씩 시험(Sequential Thinking 생각 1단계, Context7 `Express` 라이브러리 검색, Playwright `about:blank` 열기·닫기).
  - 규칙과 환경 요약을 담아 `CLAUDE.md`를 다시 씀(이 요청 전에 만들어 둔 일반용 `CLAUDE.md`를 프로젝트 내용으로 교체. 커밋 형식을 `최종프로젝트: 내용`에서 요청대로 `[단계명] 내용`으로 바꿈).
  - `.gitignore`(`.env`, `data/`, `.playwright-mcp/`, `node_modules/`)와 값 없는 `.env.example`을 만들고 `git check-ignore -v .env`로 제외되는 것을 확인.
  - 이 협업 기록 파일 생성.
  - (실패·오류와 해결) 처음 MCP 상태를 볼 때 `timeout 60 claude mcp list`를 썼는데 macOS에 `timeout` 명령이 없어 실패(`command not found: timeout`). `timeout` 없이 다시 실행해 해결.
  - (실패·오류와 해결) Playwright 시험 호출이 프로젝트 폴더에 작업 기록(`.playwright-mcp/`)과 페이지 기록 파일(`page-…yml`)을 만듦. 앱과 관계없는 파일이라 `page-…yml`은 지우고 `.playwright-mcp/`는 `.gitignore`에 추가.
- 바꾼 파일: `CLAUDE.md`(다시 씀), `.gitignore`(새로), `.env.example`(새로), `docs/AI_협업기록.md`(새로). 함께 커밋: 이 요청 전에 만든 `.claude/agents/` 5개 파일(아직 커밋 전이었음).
- 확신이 낮거나 내가 확인해야 할 것:
  - `.env.example`에는 아직 LLM API 키 이름이 없음. 어떤 LLM 서비스를 쓸지는 1단계(PRD)에서 정한 뒤 추가할 예정.
  - 서브에이전트 지침에는 "외부 npm 패키지를 쓰지 않는 것이 기본"으로 되어 있음. Express 같은 라이브러리를 쓸지는 2단계 기술 설계에서 정해야 함.
  - Node.js v24.11.0은 이전 프로젝트들(Node 18 이상 기준)과 맞음. 다른 컴퓨터에서 시연하면 그쪽 Node 버전도 확인 필요.
  - 마감일을 아직 모름(1단계에서 질문 예정).
- 내 검토·판단:프로젝트를 진행할 주제 선정, 코드를 만들고 검토하는데 사용할 서브에이전트 5가지 생성과 MCP 3가지 설치 후 사용하여 프로젝트를 진생하도록하는 프롬프트 하달
- 결과: 성공 (환경 확인·MCP 연결 확인·CLAUDE.md·협업 기록 완료. `timeout` 명령 실패는 바로 다시 실행해 해결)

### [2] 2026-12-15 17:42 — 1단계 PRD 작성
- 내 요청(원문): "응, 1단계 진행해줘" / (마감일 질문에 대한 답) "늦었어 오늘안에 마감해서 제출해야해", LLM 키: "OpenRouter" / (Sequential Thinking 오류 후) "오류가 뜨네 Sequential Thinking mcp는 사용하지 않는걸로 변경하고 다시 진행해줘"
- 담당 서브에이전트 / 사용한 MCP: product-manager / Context7(OpenRouter 문서). Sequential Thinking은 호출 실패 후 사용 중단.
- AI가 한 일:
  - 마감일과 보유 LLM 키를 먼저 질문함 → 마감 오늘(2026-12-15), 키는 OpenRouter.
  - (실패) Sequential Thinking으로 범위 판단을 정리하려 했으나 호출이 끝나지 않고 오류로 중단됨. 사용자 지시로 이 MCP 사용을 중단하고 CLAUDE.md의 MCP 규칙을 고침. 판단은 메인 Claude가 직접 정리해 product-manager에게 전달.
  - Context7로 OpenRouter 공식 문서 확인: `POST https://openrouter.ai/api/v1/chat/completions`, Bearer 인증, 무료 모델(`:free`) 분당 20회·하루 50회(크레딧 10 미만).
  - 키 없이 쓰는 공개 모델 목록 API(`GET /api/v1/models`)를 curl로 조회해 현재 무료 모델 13개 확인.
  - product-manager가 `PRD_step1.md`(462줄: 문제·한계, 페르소나 2명, MoSCoW, F1-1~F1-13 사용자 스토리·완료 기준, 구조·API 초안 5개, 무료 LLM 후보 6개 비교, 환각 방지·데이터 검증, 비기능, 리스크, 범위 제외)와 `ROADMAP.md`(오늘 23:59까지 시각 단위 일정, 단계별 담당)를 작성.
  - product-manager는 처음 쓴 초안에 사투리 예시 문장을 넣었다가, 지어낸 표현이 될 수 있어 스스로 지웠다고 보고함.
- 바꾼 파일: `PRD_step1.md`(새로), `ROADMAP.md`(새로), `CLAUDE.md`(Sequential Thinking 중단·마감 반영), `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - 제출 시각을 23:59로 가정함. 더 이르면 일정 재조정 필요.
  - 무료 모델들의 한국어·사투리 번역 품질은 아직 한 번도 시험하지 않음(2단계에서 소수 호출로 비교 예정).
  - 퀴즈 정답 판정을 브라우저에서 하는 설계라 정답이 응답에 포함됨(학습용이라 허용했으나 확인 필요).
  - ROADMAP 결정 기록의 Sequential Thinking 중단 시각 "17:30경"은 추정임.
  - PRD 완료 기준은 문서로만 썼고 아직 아무것도 실행해 보지 않음.
- 내 검토·판단:실패와 오류를 발견하고 Sequential Thinking MCP를 사용하는데서 문제가 생기는 것을 확인 후 이 MCP는 사용하지 않는 것으로 수정 후 재진행
- 결과: 부분 성공 (PRD·ROADMAP 작성 완료. 단, 요청한 MCP 중 Sequential Thinking은 오류로 사용하지 못함)

### [3] 2026-12-15 17:52 — 2단계 기술 설계
- 내 요청(원문): "응, 23:59 맞고 기본 모듈로 2단계 진행해줘" / (API 키 질문 답) "Study-05 키 복사 (Recommended)"
- 담당 서브에이전트 / 사용한 MCP: backend-developer, frontend-developer, ai-engineer(세 명 동시 진행) → product-manager(통합) / Context7(1단계에서 확인한 OpenRouter 문서 내용을 ai-engineer에게 전달. 이번 단계에서 새로 호출하지는 않음)
- AI가 한 일:
  - 이 폴더에 `.env`가 없어 사용자 선택에 따라 Study-05/.env에서 `OPENROUTER_API_KEY` 줄만 복사(권한 600, 값은 출력하지 않음, `.gitignore`로 제외 확인). `.env.example`에 값 없는 `OPENROUTER_API_KEY=` 추가.
  - backend-developer: `docs/design/backend.md` — 폴더 구조, API 5개→4개로 축소(결과 한마디 API를 퀴즈 응답에 합침), 데이터 스키마(`lib/data/dialect.json`), 사전 치환 알고리즘(긴 표현 우선, 조각 배열로 하이라이트)과 한계(조사·어미 활용·띄어쓰기·동음이의), 보안, 시험 계획.
  - frontend-developer: `docs/design/frontend.md` — 탭 4개 화면, 상태별 화면, 하이라이트 접근성(색+밑줄+번호, 진짜 버튼), 360px·1280px 와이어프레임, 오답 노트 localStorage 키.
  - ai-engineer: `docs/design/ai.md`, `lib/ai/prompts/translate_v1.md` — 실제 호출 8회로 무료 모델 시험. 성공 근거는 muse-ember 2회뿐이고, gemma 2종·glm은 공용 풀 429로 시험 못 함, nemotron은 reasoning 켜면 빈 응답·끄면 한 번 모순 출력. 기본 muse-ember, 대체 nemotron 1회로 정함. 파인튜닝은 하지 않기로(데이터 부족·미검증, OpenRouter 지원 확인 못 함, 마감). 사투리 문장은 지어내지 않고 가짜 표기 `〔시험표현〕`으로 시험.
  - product-manager: 세 설계를 `PRD_step2.md`로 통합. 메인이 찾은 불일치 9건 + 본인이 찾은 2건, 총 11건의 해결안 표, 결정 D1~D11, 사용자 질문 5개.
  - (실패·오류와 해결) 0단계에서 메인이 만든 `.gitignore`의 `data/` 규칙이 `lib/data/dialect.json`까지 무시하는 실수를 product-manager가 발견. 메인이 `/data/`로 고치고 `git check-ignore`로 확인.
- 바꾼 파일: `PRD_step2.md`(새로), `docs/design/backend.md`·`frontend.md`·`ai.md`(새로), `lib/ai/prompts/translate_v1.md`(새로), `ROADMAP.md`, `.gitignore`, `.env.example`, `docs/AI_협업기록.md`. (`.env`는 만들었지만 커밋 제외)
- 확신이 낮거나 내가 확인해야 할 것:
  - 모델 선택 근거가 성공 호출 2회뿐임. 다른 모델과 공정하게 비교하지 못함(429 때문).
  - 사투리 번역 정확성은 전혀 평가하지 않음 — 데이터 검증(3단계 이후) 전까지 AI 번역은 "AI 생성" 표시에 의존.
  - 사전 치환은 형태소 분석 없이 문자열 매칭이라 조사·어미 활용·동음이의에서 틀릴 수 있음(설계 문서 4.5에 한계 명시).
  - PRD_step2 12장의 사용자 질문 5개.
- 내 검토·판단:PRD가 잘 만들어져 그대로 진행 확인
- 결과: 부분 성공 (설계 통합 완료. 모델 비교는 429로 일부만 됨, .gitignore 실수는 발견 후 수정)

### [4] 2026-12-15 18:09 — 3단계 사투리 데이터 초안
- 내 요청(원문): "응, 기본안대로 3단계 진행해줘"
- 담당 서브에이전트 / 사용한 MCP: ai-engineer(데이터 작성, WebSearch로 출처 조사) → backend-developer(서버 관점 검사) / MCP 사용 없음(이 단계는 웹 검색과 Node 스크립트로 진행)
- AI가 한 일:
  - 2단계 질문 5개는 사용자 답에 따라 모두 기본안으로 확정.
  - ai-engineer: `lib/data/dialect.json`(항목 40개: 단어 22·어미 12·감탄사 6, 결과 한마디 4개)과 `docs/검증목록.md` 작성. 출처를 찾은 표현만 넣으라는 지시에 따라 국립국어원 우리말샘(33개 항목), 국립국어원 간행물(이기갑 1998, 이돈주 1987, 새국어소식 2002), 한국학중앙연구원 교육용 위키(보조, 학생 작성)를 근거로 씀. 확신 높음 12·중간 25·낮음 3, 결과 한마디 4개는 모두 낮음("AI가 조합한 문장"). 예문 25개는 출처 예문이 없어 AI가 작성(note에 표시). 목표 감탄사 8개 중 출처 있는 6개만 넣음. 거시기·징하다·오지다(표준어로 등재)·싸게(오치환)·솔찬히(전북) 등은 넣지 않음.
  - 메인 Claude가 따로 확인: 항목 40개 모두 `verified: false`, 결과 한마디 4개도 false, note 없는 항목 0개.
  - backend-developer: 스키마 검사 통과(오류 0, 경고 1), 치환 시뮬레이션(사투리→표준어 예문 40개 중 33개가 예문과 글자까지 일치, 표준어→사투리 35개 중 27개), 퀴즈 2000판 시뮬레이션(보기 중복 0, 정답 누락 0), 점수 구간 빈틈 없음. 데이터 파일은 고치지 않음.
- 바꾼 파일: `lib/data/dialect.json`(새로), `docs/검증목록.md`(새로), `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - **목포 고유 표현은 0개 확인됨.** 전부 전남(전라) 공통 또는 여러 지역 방언. "목포 사투리"라고 부를 수 있는지 검토 필요.
  - 확신 낮음: d004 허벌나게, d032 브렀다, d034 겄다. 결과 한마디 r01 "해 보소", r02 "하소"는 출처에 없는 꼴.
  - 스캔 PDF에서 옮긴 예문(d020·d021·d030)은 글자가 깨졌을 수 있음. d021 예문에 "안"이 세 번 나옴.
  - d022 예문 표준어가 `standard`(어저께)와 다름(어제).
  - 오치환 위험: 어미가 이어지면 앞 어미를 못 잡음("갔는디라우"→"갔는디요"), "이것네"→"이겠네", "한간디"→"한기에", "아짐씨"→"아주머니씨".
  - 뜻이 거의 같은 보기 쌍(매우/굉장히, 다니까/라니까/으니까 등)이 퀴즈에 같이 나오면 헷갈림.
- 내 검토·판단:PRD대로 제대로 진행되는것을 확인
- 결과: 성공 (40개 모두 출처 있음, 형식·퀴즈 검사 통과. 단, 목포 고유 여부와 사투리 정확성은 사용자 검증 필요)

### [5] 2026-12-15 19:04 — 4-1단계 번역 기능 구현
- 내 요청(원문): "응, 기본안대로 4단계 번역 진행해줘" / (QA 결함 질문 답) D-1 "규칙 고침 (Recommended)", 나머지 "전부 고침"
- 담당 서브에이전트 / 사용한 MCP: backend-developer, ai-engineer, frontend-developer(구현·결함 수정), qa-engineer(QA 3회), product-manager(문서 정리) / Context7(OpenRouter reasoning·오류 형식 확인), Playwright(메인 Claude가 실제 서버로 화면 확인·스크린샷)
- AI가 한 일:
  - 3단계 질문 3개는 사용자 답에 따라 기본안 확정(어미 연쇄 허용, 헷갈리는 보기 쌍 금지, verified 모드 오답은 전체 사전에서).
  - Context7로 OpenRouter `reasoning`(effort / max_tokens / enabled 중 하나, exclude) 설정과 429 오류 응답 형식을 확인해 ai-engineer에게 전달.
  - 구현(세 명 동시): backend — `server.js`, `lib/config.js`, `lib/http.js`, `lib/dictionary.js`, `lib/translate.js`(사전 양방향 치환, 어미 연쇄, 보안·오류 처리). ai — `lib/ai/models.js`, `openrouter.js`, `translate.js`(기본 muse-ember 12초 + 대체 nemotron, 전체 20초, 출력 검증). frontend — `public/index.html`, `style.css`, `app.js`, `favicon.svg`(번역 탭, 하이라이트, 접근성).
  - 메인 Claude가 실제 서버·실제 키로 Playwright 확인(d2s, 이후 s2d), 스크린샷 저장.
  - QA 1차: 결함 7개(보통 2, 낮음 5) → 사용자 결정에 따라 모두 수정 → QA 재확인: 7개 해결, 수정으로 새 결함 3개(N-1~N-3, 낮음) → 수정 → QA 재확인 2: 모두 해결, 회귀 없음, 완료 기준 통과. 새로 찾은 N-4(낮음)는 고치는 일이 반복되지 않도록 보류.
  - 실제 OpenRouter 호출: 이번 단계 약 5회(ai-engineer 2, frontend 1, 메인 Playwright 2). 오늘 누적 약 15회. QA는 모두 가짜 응답으로 시험.
  - (실패·오류와 해결) 서브에이전트에 Playwright 도구를 주려고 `.claude/agents/frontend-developer.md`, `qa-engineer.md`의 tools 목록에 Playwright를 추가했으나 **세션에 반영되지 않아** 두 에이전트는 Playwright를 쓰지 못함. 대신 headless Chrome + CDP로 확인했고, Playwright 확인은 메인 Claude가 직접 함.
  - (실패·오류와 해결) QA의 키 입력 도우미가 Enter에 `\r`을 넣지 않아 "로딩 중 Enter" 시험이 실제로 제출되지 않은 상태를 봤을 수 있음을 frontend-developer가 발견 → 고친 도우미로 다시 시험해 통과.
  - (정정) 기록 [4]에 한계로 적은 "갔는디라우→갔는디요"는 이번 단계 어미 연쇄 구현으로 해결되어 지금은 "갔는데요"가 됨.
  - (실패·오류와 해결) N-3은 ai-engineer가 AI 모듈만 고쳐서는 해결되지 않는다고 보고(서버가 verified를 덮어씀). 메인이 서버 한 줄 + AI 모듈 수정 방안을 정해 두 담당에게 나눠 맡기고, 서버를 거친 결과를 직접 확인.
- 바꾼 파일: `server.js`, `lib/config.js`, `lib/http.js`, `lib/dictionary.js`, `lib/translate.js`, `lib/ai/models.js`, `lib/ai/openrouter.js`, `lib/ai/translate.js`, `public/index.html`, `public/style.css`, `public/app.js`, `public/favicon.svg`, `docs/QA_보고서.md`, `docs/screenshots/4-1_*.png`(6개), `PRD_step2.md`(D12~D15, 구현하며 정한 것), `ROADMAP.md`, `.claude/agents/frontend-developer.md`·`qa-engineer.md`(Playwright 도구 추가, 반영 안 됨), `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - 사전 치환의 알려진 한계: `아짐씨`→`아주머니씨`, `이것네`→`이겠네`, `한간디`→`한기에`, `그랑께요`→`그라니까요` 오탐, s2d `그런데요`·`그러니까요`는 그대로.
  - AI 문장 번역의 사투리 정확성은 평가하지 않음(사전 밖 표현은 "AI 추정"으로 표시).
  - 사투리→표준어 AI 응답이 8.9초까지 걸린 적 있음(12초 제한에 가까움).
  - N-4(ZWJ·ZWNJ만 입력 시 빈 입력으로 처리 안 됨)는 보류.
  - 사투리 데이터 검증은 아직 0개.
- 내 검토·판단:결함 확인
- 결과: 성공 (완료 기준 통과, QA 결함 10개 해결. 단 Playwright를 서브에이전트에 주는 시도는 실패해 메인이 대신 확인)

### [6] 2026-12-15 19:17 — 4-2단계 사전 기능 구현
- 내 요청(원문): "응, N-4는 한계로 두고 4-2단계 사전 진행해줘"
- 담당 서브에이전트 / 사용한 MCP: backend-developer, frontend-developer(구현), qa-engineer(QA) / Playwright(메인 Claude가 실제 서버로 화면 확인·스크린샷). ai-engineer는 사전에 AI가 없어 참여하지 않음.
- AI가 한 일:
  - 4-1의 N-4는 사용자 결정대로 알려진 한계로 둠.
  - backend: `lib/dictionary.js`에 `searchEntries`(사투리·다른 표기·표준어에서 부분 일치, 공백 무시, 30자 제한), `server.js`에 `GET /api/dictionary`. 지시는 "뜻(설명)도 검색"이었으나, 설계 문서와 PRD의 "표준어 뜻"이 표준어 칸을 가리키고, 설명까지 찾으면 한 글자 검색이 거의 전부 걸린다는 이유로 설명은 빼고 보고함 → 메인이 근거를 확인하고 그대로 둠.
  - frontend: 사전 탭(검색 250ms 디바운스, 늦은 응답 무시, 카드에 뜻·예문·검증 배지·참고 접기, 768px 이상 2열, 로딩·0개·오류·데이터 없음 상태). 분류 필터는 Could라 만들지 않음.
  - qa: 완료 기준 모두 통과, 결함 낮음 2개(L-1 31자 오류 표시, L-2 제로폭 공백만 검색). 둘 다 일반 입력으로는 생기지 않아 메인이 수정을 보류하고 사용자에게 판단을 넘김.
  - 메인 Playwright 확인: 360px·1280px 검색, 콘솔 오류 0, 스크린샷 2장. 실제 AI 호출 0회.
- 바꾼 파일: `lib/dictionary.js`, `lib/config.js`(주석), `server.js`, `public/index.html`, `public/app.js`, `public/style.css`, `docs/QA_보고서.md`, `docs/screenshots/4-2_사전_*_playwright.png`, `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - 검색 범위에서 설명을 뺀 결정(원래 지시와 다름).
  - L-1, L-2 수정 여부.
  - 화면 낭독기(VoiceOver)로 실제 읽어 보지는 않음.
- 내 검토·판단:한계 확인
- 결과: 성공 (완료 기준 통과, 결함 낮음 2개는 보류)

### [7] 2026-12-15 19:38 — 4-3단계 퀴즈 기능 구현
- 내 요청(원문): "응, 기본안대로 4-3단계 퀴즈 진행해줘"
- 담당 서브에이전트 / 사용한 MCP: backend-developer, frontend-developer(구현), qa-engineer(QA) / Playwright(메인 Claude가 실제 서버로 한 판 풀기·스크린샷). ai-engineer는 퀴즈에 AI가 없어 참여하지 않음.
- AI가 한 일:
  - 4-2의 L-1·L-2와 검색 범위(설명 제외)는 사용자 답("기본안대로")에 따라 그대로 둠.
  - backend: `lib/quiz.js`(새 파일, 10문제 4지선다, 같은 종류 오답 우선, 헷갈리는 쌍은 `CONFUSABLE_GROUPS` 상수 + 같은 표준어 자동 차단, 검증 10개 이상이면 검증 항목만 정답), `server.js`에 `GET /api/quiz?ids=`. 자체 시뮬레이션 5000판 × 3가지 데이터 위반 0.
  - frontend: 퀴즈 탭(시작 → 문제 → 결과, 검증 전 경고 띠, 답 잠금·정답/오답 글자 표시, 결과 한마디는 서버 데이터 문구만 사용), 틀린 문제 localStorage 저장(오답 노트 탭 화면은 4-4).
  - qa: 사용자가 요청한 "보기 중복·정답 누락"을 독립적으로 1만 판 이상 + API 2,000회 점검 → 위반 0. 완료 기준 6개 통과, 결함 낮음 2개(Q-1 조사 "'조금'예요", Q-2 다시 풀기 오류에 효과 없는 버튼).
  - 메인 Playwright: 한 판 끝까지 풀기, 결과 한마디가 데이터 문구와 같은지 grep으로 확인, 콘솔 오류 0. 처음엔 사전 검색칸 id(`#d-query`)를 추측해 선택자 오류가 났고, 역할(searchbox)로 다시 찾음(4-2 때). 실제 AI 호출 0회.
- 바꾼 파일: `lib/quiz.js`(새), `server.js`, `lib/config.js`(주석), `public/index.html`, `public/app.js`, `public/style.css`, `docs/QA_보고서.md`, `docs/screenshots/4-3_퀴즈*_playwright.png`, `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - 헷갈리는 쌍 목록은 표준어 뜻을 보고 AI가 고른 것. 아따·어머처럼 비슷한 감탄사는 막지 않음.
  - 사투리 데이터가 아직 검증 0개라 퀴즈는 전체(검증 전) 데이터로 나옴.
  - Q-1, Q-2 수정 시점.
- 내 검토·판단:수정 진행
- 결과: 성공 (완료 기준 통과, 결함 낮음 2개는 4-4에서 함께 고치기를 제안)

### [8] 2026-12-15 20:04 — 4-4단계 오답 노트 구현
- 내 요청(원문): "응, Q-1·Q-2 같이 고치고 4-4단계 오답노트 진행해줘"
- 담당 서브에이전트 / 사용한 MCP: frontend-developer(구현·Q-1·Q-2 수정), qa-engineer(QA·재확인) / Playwright(메인 Claude가 실제 서버로 틀림→노트→다시 풀기 흐름 확인·스크린샷). 서버 API는 4-3에서 이미 만들어 backend·ai-engineer는 참여하지 않음.
- AI가 한 일:
  - frontend: 오답 노트 탭(최신순 카드, 내 답·정답·설명·틀린 때, 항목별 지우기, 전체 비우기 confirm, 빈 상태, 저장 불가 안내, 깨진 저장값 건너뛰기), 다시 풀기(최신 10개, 시작 화면 건너뜀, 실제 문제 수로 점수). Q-1 받침에 따라 "이에요/예요", Q-2 400·404에서 "새 퀴즈 시작"·"오답 노트 보기". 자체 확인 63개 중 62개 통과(남은 1개는 일부러 낸 404·400의 브라우저 자원 로그로, JS 예외는 0).
  - qa: 완료 기준 6개 통과, Q-1·Q-2 해결 확인, 새 결함 낮음 2개(L-3 로딩 중 다시 풀기 무시, L-4 빈 prompt 저장값) → 메인이 수정을 보류하고 사용자에게 판단을 넘김.
  - 메인 Playwright: 한 판 풀기(5개 틀림, 조사 확인) → 노트 5개 → 다시 풀기 5/5 → 노트 0개, 콘솔 오류 0, 스크린샷 3장. 실제 AI 호출 0회.
- 바꾼 파일: `public/index.html`, `public/app.js`, `public/style.css`, `docs/QA_보고서.md`, `docs/screenshots/4-4_*_playwright.png`(3개), `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - L-3, L-4 수정 여부.
  - 새 퀴즈 도중 "다시 풀기"를 누르면 진행 중인 판이 확인 없이 사라짐(QA 사용성 제안).
  - 오답 노트는 브라우저(localStorage)에만 저장되어 다른 기기·브라우저와 공유되지 않음.
  - 실제 사생활 보호 모드 Safari에서는 시험하지 않음.
- 내 검토·판단:수정 진행
- 결과: 성공 (완료 기준 통과, Q-1·Q-2 해결, 새 결함 낮음 2개는 보류)

### [9] 2026-12-15 20:17 — 5단계 전체 QA
- 내 요청(원문): "응, L-3·L-4는 한계로 두고 5단계 전체 QA 진행해줘" / (결함 확인 답) "응, 의견대로 고치고 F-4는 그대로 둬줘"
- 담당 서브에이전트 / 사용한 MCP: qa-engineer(전체 QA·재확인), backend-developer(F-3), product-manager(F-1·F-5), 메인 Claude(F-2·G-1, 보고서 정리) / Playwright(메인이 실제 키로 번역·네 탭 확인, 실제 AI 호출 1회 — 오늘 누적 약 16회)
- AI가 한 일:
  - qa 전체 QA: 처음 사용자 흐름(키보드만), AI 실패 9가지(가짜 fetch로 실제 호출 차단), 보안(git 이력 전체 키 검색 — 없음), 데이터(전부 verified:false), 360/768/1280, 성능, 코드 리뷰. Must·Should 완료 기준 모두 통과, 결함 6건(치명·높음 0, 보통 2 — 둘 다 문서 갱신 누락, 낮음 4).
  - 규칙대로 고치기 전에 사용자 확인 → 사용자 결정: F-1·F-2·F-3·F-5 수정, F-4·F-6 그대로.
  - 수정: product-manager가 ROADMAP(F-1)·PRD_step2 "구현하며 정한 것"(F-5), backend가 `.env.example`에서 PORT 줄 제거·명령줄 안내(F-3, 코드는 그대로), 메인이 CLAUDE.md 실행·시험·코드 구조(F-2).
  - qa 재확인: 네 건 해결, 앱 코드 변경 없음. 새 문제 G-1(메인이 CLAUDE.md에 쓴 curl 예가 한글 미인코딩으로 실패) → 메인이 고치고 직접 실행해 확인.
  - (실패·오류) 메인이 Playwright에서 번역 입력칸 Enter로 번역된다고 잘못 알고 시험해 25초 대기 후 실패 → 설계 문서를 확인해 보니 번역은 버튼으로 하는 것이 정해진 동작(Enter는 줄바꿈). 버튼 선택자도 탭 버튼과 이름이 같아 한 번 실패 후 `#t-submit`으로 다시 함.
  - (실수) 메인이 CLAUDE.md에 시험하지 않은 curl 예를 적었다가 QA에서 실패(G-1)가 나옴.
- 바꾼 파일: `docs/QA_보고서.md`, `ROADMAP.md`, `PRD_step2.md`, `CLAUDE.md`, `.env.example`, `docs/screenshots/5_전체_번역_*_playwright.png`(2개), `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - F-4(d022 예문 "어제" vs 항목 "어저께") 경고는 서버 시작 때마다 나옴(그대로 두기로 함).
  - 사전에 없는 말은 그대로 남음(예: `들어가자잉`의 `잉`).
  - 실제 VoiceOver·iOS Safari는 시험하지 않음.
  - 사투리 데이터 검증 0/40 — 제출 전 검증 여부.
- 내 검토·판단:결함 확인
- 결과: 성공 (완료 기준 모두 통과, 승인한 결함 4건 + 재확인 중 나온 G-1 해결)

### [10] 2026-12-15 20:31 — 6단계 제출 준비
- 내 요청(원문): "응, 6단계 제출 준비 진행해줘"
- 담당 서브에이전트 / 사용한 MCP: product-manager(README·최종 정리 개요·ROADMAP), 메인 Claude(루트 README 표, 협업 기록 점검, README 검토) / MCP 사용 없음
- AI가 한 일:
  - product-manager: `README.md`(실행 방법, 기능 4개 + 스크린샷 6장, 폴더 구조, 사용한 AI 도구·서브에이전트·MCP·모델, 데이터 출처·검증 상태, 시험 결과, 알려진 한계, 커밋 표), `docs/최종정리_개요.md`(문제와 사용자 → 구현 기능 → AI 활용 과정 → 주요 문제 해결 7개 → 결과·시연 순서 → 한계와 개선 방향), `ROADMAP.md` 5단계 완료·6단계 진행 반영. 처음에 새 파일 작성 시각을 실제보다 늦게 적었다가 `date`로 확인해 고쳤다고 스스로 보고함.
  - 메인: 루트 `../README.md` 표에 최종프로젝트 한 줄 추가와 `수정:` 주석 갱신. 협업 기록 [1]~[9] 점검(커밋 10개와 단계 대응, 7개 항목 모두 있음, "내 검토·판단" 칸 비어 있음, 실패·실수 기록 포함). README 검토: "127.0.0.1에만 열림"을 `lib/config.js`로 확인, 스크린샷 링크 확인, 데이터 verified:true 0개 확인, 마지막 줄의 "커밋은 뒤에 추가됩니다"(커밋은 자기 해시를 담을 수 없음)를 커밋 메시지 줄로 바꿈.
  - 루트 `../README.md`는 이 폴더 밖 파일이지만, 사용자 지시(6단계 루트 README 표 추가)에 따라 이 커밋에 그 파일 하나만 함께 넣음.
- 바꾼 파일: `README.md`(새), `docs/최종정리_개요.md`(새), `ROADMAP.md`, `../README.md`, `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것:
  - README·개요의 수치(실제 OpenRouter 호출 약 16회, 단계별 결함 합계)는 기록에서 옮기거나 직접 센 값.
  - 무료 모델 한도(하루 50회 등)는 1단계 확인값으로 다시 확인하지 않음.
  - 사투리 데이터는 검증 0/40인 채로 제출(README에 한계로 적음).
  - 각 기록의 "내 검토·판단" 칸 작성은 사용자 몫.
- 내 검토·판단:프로젝트 결과 확인
- 결과: 성공 (제출 문서 준비 완료. 사용자 검증·검토 칸은 남아 있음)

### [11] 2026-12-15 20:34 — 6단계 제출 준비 (ROADMAP 완료 처리)
- 내 요청(원문): "응, ROADMAP 6단계 완료로 바꿔줘"
- 담당 서브에이전트 / 사용한 MCP: product-manager(ROADMAP 수정), 메인 Claude(diff 확인·커밋) / MCP 사용 없음
- AI가 한 일: ROADMAP 단계 표의 6단계를 "완료 (커밋 `64d7778`)"로, 일정 점검을 0~6단계 모두 완료로, "다음 할 일"을 사용자 몫(협업 기록 "내 검토·판단" 작성, 시연 리허설, 23:59 전 제출, 선택: 사투리 검증 0/40)만 남기도록 갱신. 메인이 diff로 ROADMAP 한 파일만 바뀐 것을 확인하고 커밋.
- 바꾼 파일: `ROADMAP.md`, `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것: 없음(문서 상태 갱신만).
- 내 검토·판단:검토, 판단 작성함
- 결과: 성공

### [12] 2026-12-15 20:51 — 제출 (커밋·GitHub 푸시)
- 내 요청(원문): "내 검토 판단 모두 작성했으니 커밋하고 깃허브에 푸쉬해줘"
- 담당 서브에이전트 / 사용한 MCP: 메인 Claude / MCP 사용 없음
- AI가 한 일: 바뀐 파일이 `docs/AI_협업기록.md` 하나이고 변경 줄이 모두 "내 검토·판단" 칸뿐인지, 키 모양 문자열이 없는지 확인. 이 기록을 추가해 `[6단계 제출 준비]` 커밋 후 `origin main`(GitHub)으로 푸시. 원격에 없던 최종프로젝트 커밋(0~6단계)이 함께 올라감.
- 바꾼 파일: `docs/AI_협업기록.md`
- 확신이 낮거나 내가 확인해야 할 것: GitHub 저장소 페이지에서 `최종프로젝트/` 폴더와 README가 보이는지.
- 내 검토·판단:
- 결과: 성공 (푸시 결과는 아래 명령 출력 기준)
