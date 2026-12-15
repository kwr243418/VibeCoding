<!-- 작성: 2026-12-15 17:42 / 수정: 2026-12-15 17:51 (1단계 완료 반영, 2단계 승인 대기, PRD_step2 결정 기록·미정 사항 갱신) -->
# 목포 사투리 번역기 + 사투리 퀴즈 개발 일정

> 마감: 2026-12-15 **23:59**(사용자 확정). 일정 작성 시각 17:42, 남은 시간 약 6시간 15분.
> 요구사항: [PRD_step1.md](PRD_step1.md) · 기술 설계: [PRD_step2.md](PRD_step2.md)(구현 기준, 설계안 `docs/design/*.md`보다 우선)
> 각 단계 끝에 사용자 승인을 받는다. 목표 시각에는 승인 대기 5~10분을 포함했다.

## 단계
| 단계 | 내용 | 담당 서브에이전트 | 문서 | 상태 | 목표 시각 | 완료 시각 |
|---|---|---|---|---|---|---|
| 0 | 환경 점검, CLAUDE.md, 협업 기록 시작 | 메인 Claude | CLAUDE.md | 완료 (커밋 `2a777dd`) | — | 2026-12-15 17:14 |
| 1 | PRD·일정 작성 | product-manager (Context7) | [PRD_step1.md](PRD_step1.md), ROADMAP.md | 완료 (커밋 `c60db43`) | 18:00 | 2026-12-15 17:42 |
| 2 | 기술 설계: 폴더·API·데이터 형식 / AI 흐름·프롬프트 v1·모델 시험 2~3회·파인튜닝 검토 / 화면·레이아웃 → PRD_step2.md로 통합 | backend-developer, ai-engineer, frontend-developer → product-manager (Context7) | [PRD_step2.md](PRD_step2.md), docs/design/*.md, lib/ai/prompts/translate_v1.md | 승인 대기 (문서 작성됨 17:51, 사용자 질문 5개) | 18:40 | |
| 3 | `.gitignore` 수정(`data/`→`/data/`) 후 사투리 데이터 초안 약 40개(단어·어미·감탄사) + 결과 한마디 4개 이상, 모두 `verified: false`, 검증 목록 | ai-engineer, backend-developer | lib/data/dialect.json, docs/검증목록.md (형식: PRD_step2 5장) | 예정 | 19:10 | |
| 3-검증 | **사용자 직접 검증** (`verified: true`로 바꾸기). 4-1 구현과 동시에 진행 | 사용자 | 데이터 파일 | 예정 | 20:30 (늦어도 22:00) | |
| 4-1 | 번역 구현: 서버 뼈대 + 사전 기반 번역(Must) + LLM 번역(Should) + 화면, QA | backend-developer, ai-engineer, frontend-developer → qa-engineer (Playwright) | server.js, lib/, lib/ai/, public/ | 예정 | 20:20 | |
| 4-2 | 사전 구현 + QA | backend-developer, frontend-developer → qa-engineer | lib/, public/ | 예정 | 20:50 | |
| 4-3 | 퀴즈 구현(10문제, 4지선다, 점수, 결과 한마디) + QA | backend-developer, frontend-developer → qa-engineer | lib/, public/ | 예정 | 21:40 | |
| 4-4 | 오답 노트 구현(localStorage, 다시 보기·다시 풀기) + QA | frontend-developer → qa-engineer | public/ | 예정 | 22:10 | |
| 5 | 전체 QA(모든 완료 기준, 빈/긴 입력, 사전 밖 단어, LLM 실패, 보기 중복·정답 누락, 코드 리뷰, 휴대폰·PC 스크린샷) → 사용자 확인 후 수정 | qa-engineer (Playwright) → 해당 담당 | docs/QA_보고서.md, docs/screenshots/ | 예정 | 22:50 | |
| 6 | 제출 준비: README.md, 협업 기록 점검, 최종 정리 자료 개요, 루트 README 표 한 줄 | product-manager (+ 메인 Claude) | README.md | 예정 | 23:20 | |
| 여유 | 늦어진 단계 흡수, 최종 커밋·제출 | — | — | — | 23:20~23:59 (39분) | |

## 다음 할 일
1. 사용자: PRD_step2.md 12장 질문 5개 답변(답이 없으면 기본안), 2단계 승인.
2. 메인 Claude: 2단계 커밋(`[2단계 기술 설계] PRD_step2·설계안 3개·프롬프트 v1`), 협업 기록 추가. `.env.example`의 미커밋 변경도 함께 확인.
3. 3단계 첫 작업(backend-developer): `.gitignore`의 `data/`를 `/data/`로 바꾸고 `git check-ignore -v lib/data/dialect.json`이 아무것도 출력하지 않는지 확인. 지금 상태로는 데이터 파일이 커밋되지 않는다.
4. 3단계(ai-engineer + backend-developer): PRD_step2 5장 스키마로 `lib/data/dialect.json`, `docs/검증목록.md` 작성.

## 위험 요소
| 위험 | 대응 |
|---|---|
| 단계가 목표 시각보다 늦어짐 | 21:40에 4-3이 끝나지 않았으면 PRD 4장 자르는 순서 적용: F1-12 분류 필터 → F1-13 문제 유형 섞기 → 표준어→사투리 방향 → 오답 다시 풀기(다시 보기만) → LLM 번역. 5단계 QA는 최소 30분 유지 |
| 사용자 검증이 늦어져 검증 항목 10개 미만 | 개발 중 규칙(전체 사용 + "검증 전" 표시)으로 시연하고 README 한계에 기록 |
| OpenRouter 무료 한도(하루 50회)·429 | 개발·시험 호출 수를 줄이고 시험은 `chatImpl` 가짜 응답으로. AI 번역 시연 스크린샷을 미리 저장 |
| 무료 모델 한국어 품질이 낮음 | 2단계에서 후보 비교, "AI 생성" 표시, 사전 결과를 주 결과로 |
| 2단계 설계안끼리 충돌(API 형식 등) | PRD_step2 3장에서 11건 해결. 구현 중 새 충돌은 PRD_step2를 기준으로 하고 끝에 "구현하며 정한 것"으로 덧붙임 |
| 기본 모델 선정 근거가 시험 2회뿐, 다른 후보 3종은 429로 비교 못 함 | 모델 이름은 `lib/ai/models.js` 한 곳. 4-1에서 실제 호출 1~2회로 재확인, 실패해도 사전 결과는 보임 |
| `.gitignore`의 `data/`가 `lib/data/`를 무시 | 3단계 첫 작업으로 `/data/`로 수정(PRD_step2 D11) |

## 결정 기록
- 2026-12-15 17:20 — LLM은 OpenRouter 무료 모델 사용(사용자가 OpenRouter 키만 보유). 엔드포인트·한도는 Context7로 확인. 키 이름 `OPENROUTER_API_KEY` 제안.
- 2026-12-15 17:30경 — Sequential Thinking MCP는 오류로 사용 중단(사용자 결정). PRD·설계 판단은 Context7·Playwright와 서브에이전트 검토로 진행.
- 2026-12-15 17:40 — 마감 오늘. 범위를 MoSCoW로 자름: Must = 데이터, 사전 기반 번역(사투리→표준어)·하이라이트, 사전, 퀴즈, 검증 전 표시, LLM 실패 대체. Should = LLM 문장 번역, 오답 노트, 표준어→사투리. Could = 분류 필터, 문제 유형 섞기.
- 2026-12-15 17:40 — 오답 노트는 브라우저 `localStorage`(서버 저장·로그인 없음, 가장 작음).
- 2026-12-15 17:40 — 퀴즈 결과 한마디는 LLM이 만들지 않고 데이터 파일 문구(`verified` 필드 포함)에서 고름. 사투리를 지어내지 않기 위함.
- 2026-12-15 17:40 — 파인튜닝·배포·음성·회원 기능은 범위 제외.
- 2026-12-15 17:41 — PRD에 사투리 예시 문장을 적지 않음(검증 전 표현이 문서에 퍼지지 않게). 시연 문장은 검증된 데이터로 만든다.
- 2026-12-15 17:45경 — 사용자 확정: 제출 23:59, Node 내장 모듈만(npm·Express 없음), 퀴즈는 브라우저 채점. `.env`에 `OPENROUTER_API_KEY` 준비됨.
- 2026-12-15 17:46 — 모델 시험(실제 호출 8회): 기본 `meta/muse-ember-1.1:free`(기대대로 2/2), 대체 `nvidia/nemotron-3.5-lightning:free`(reasoning 끔 필수, 모순 출력은 서버 검증으로 버림). gemma 2종·glm은 429로 비교 못 함. 사투리 정확성은 평가하지 않음.
- 2026-12-15 17:46 — 파인튜닝 하지 않음(데이터 부족·OpenRouter 지원 미확인·마감).
- 2026-12-15 17:51 — PRD_step2 확정: API 4개(결과 한마디 API 삭제 → 퀴즈 응답 `resultMessages`, 10점 환산), 하이라이트는 `segments`, id 필드는 `entryId`, 번역은 `useAI:false`→`useAI:true` 2번 호출, AI 오류는 내부 10개 → 공개 5개로 ai 모듈이 변환, `translateWithAI`는 `apiKey`를 인자로 받음, 시간 상한 20/22/25초. 상세는 PRD_step2 3장·11장.

## 미정 사항
해결: 제출 시각(23:59), npm 사용 여부(내장 모듈만).
1. PRD_step2 12장 질문 5개: verified 변경 후 재시작 / 퀴즈 verified-only 기준 10개 / 일반 퀴즈에서 맞히면 오답 노트에서 빼기 / 대체 모델 사용 / s2d 관련 항목 0개일 때 AI 호출.
2. 사용자 직접 검증은 언제, 몇 개까지 가능한가? (퀴즈 "verified만" 원칙에는 10개 이상 필요)
3. Should 항목 중 시간이 모자라면 가장 지키고 싶은 것은? 기본안: LLM 번역 > 오답 노트 다시 보기 > 다시 풀기 > 표준어→사투리.
