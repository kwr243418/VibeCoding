<!-- 작성: 2026-12-15 04:10 / 수정: 2026-12-15 04:24 (1단계 완료), 2026-12-15 04:51 (PDF 문서 요약 앱 섹션 추가), 2026-12-15 06:07 (PDF 문서 요약 완료) -->
# AI 공감 다이어리 개발 일정

## 단계
| 단계 | 내용 | PRD | 상태 | 완료일 |
|---|---|---|---|---|
| 1 | 한 줄 일기 → 감정 분석·공감 메시지, 브라우저 저장, 위기 안내 | [PRD_step1.md](PRD_step1.md) | 완료 | 2026-12-15 |

## 결정 기록
- 2026-12-15 — API 키를 브라우저에 두지 않으려고 작은 로컬 서버(`server.js`)를 둔다. `index.html`을 파일로 열어도 쓰도록 `Origin: null` 요청을 허용한다(서버가 일기를 저장하지 않으므로 새는 데이터는 없고, 남이 무료 한도를 쓸 수 있는 정도의 위험).
- 2026-12-15 — 사용자 지시로 AI 연동(프롬프트 포함)을 backend-developer가 `lib/diary.js`에 직접 구현했다(ai-engineer의 `lib/ai/` 구조를 쓰지 않음).
- 2026-12-15 — `meta/muse-ember-1.1:free`는 추론 모델이라 `max_tokens` 700에서 빈 답이 났다. `reasoning: {effort: "low"}`, `max_tokens` 8000을 쓴다.
- 2026-12-15 — 위기 표현은 서버 키워드 검사와 모델 판단을 OR로 합친다. 놓치는 것보다 오탐이 낫지만, 명백한 일상 표현("일 다 끝내고 싶어서 야근")은 키워드에서 뺐다.
- 2026-12-15 — 글자 수는 화면·서버 모두 코드 포인트로 센다(이모지 1개 = 1자).
- 2026-12-15 — 위기 판정을 두 단계로 바꿨다: 자기 자신에 대한 명시 표현(강한 키워드)은 단독으로 위기, 애매한 표현(약·수면제·사라지고 싶 등)은 모델 판단에 맡긴다. 넓은 키워드가 일상 문장 30개 중 27개를 오탐했기 때문. 실제 모델로 애매한 위기 문장 4개 true, 일상 문장 3개 false를 확인했다.
- 2026-12-15 — QA 세 차례(결함 보통 3·낮음 7건 모두 수정). 실제 OpenRouter 호출은 이날 25회 사용.

## 미정 사항
- 실제(헤드리스가 아닌) Chrome에서 파일로 연 화면이 `127.0.0.1:3000`에 접근할 때 로컬 네트워크 접근 권한 창이 뜨는지, Safari·Firefox 동작.

---

# PDF 문서 요약 개발 일정

같은 `server.js`를 함께 쓰는 Study-05의 두 번째 앱. 화면은 `index_pdf.html`.

## 단계
| 단계 | 내용 | PRD | 상태 | 완료일 |
|---|---|---|---|---|
| 1 | PDF 업로드·텍스트 추출(내장 모듈만) → 한국어 요약(길이 3종, 긴 문서 최대 4회 호출), 복사·원문 미리보기·최근 요약 5개 | [PRD_pdf.md](PRD_pdf.md) | 완료 | 2026-12-15 |

## 다음 할 일
1. backend-developer와 ai-engineer를 동시에 시작한다(계약은 PRD F-1~F-4).
   - backend: `lib/pdf.js`(`extractPdfText`), `server.js`에 `POST /api/pdf/extract`·`POST /api/pdf/summarize`·`GET /index_pdf.html`, 경로별 본문 제한, CORS `X-File-Name`, `FAKE_AI=1` 스위치. 시험 PDF는 헤드리스 Chrome으로(PRD 8절). 실제 AI 호출 0회.
   - ai: `lib/ai/summarize.js`(`validateSummarizeInput`·`planChunks`·`summarize`), 가짜 `chatImpl`로 예산·실패 경로 시험, 실제 호출 최대 6회.
2. frontend-developer: `index_pdf.html`(F-5~F-8), 목 서버 또는 `FAKE_AI=1` 시험 서버 + 헤드리스 Chrome. 실제 호출 0회.
3. qa-engineer: PRD 9절 완료 기준 점검, 다이어리 회귀 포함. 실제 호출 최대 8회.
4. 폴더 README에 PDF 요약 실행 방법 추가, CLAUDE.md 구조 설명 갱신(메인에서).

## 결정 기록
- 2026-12-15 — 다이어리와 같은 `server.js`를 확장한다(포트·출처 검사·오류 형식 공유). 화면은 별도 파일 `index_pdf.html`.
- 2026-12-15 — PDF 파싱 라이브러리 없이 Node 내장 모듈로 텍스트만 뽑는다. 지원: xref 테이블·스트림, 객체 스트림, FlateDecode, ToUnicode CMap, WinAnsi/표준 인코딩. 미지원: OCR(`NO_TEXT`), 암호화(`ENCRYPTED`), 손상(`BAD_PDF`).
- 2026-12-15 — 추출과 요약을 두 API로 나눈다. 길이를 바꿔 다시 요약할 때 업로드하지 않고, 요약 전에 예상 호출 수를 보여 주기 위해서.
- 2026-12-15 — 하루 50회 한도(오늘 25회 사용) 때문에 요약 입력은 60,000자, 조각 20,000자, 문서 하나당 호출 최대 4회(조각 ≤3 + 합치기 1, 형식 실패 다시 요청도 이 안에서). 합치기가 실패하고 예산이 없으면 서버가 조각 결과를 직접 합친다.
- 2026-12-15 — 모델 문맥은 약 100만 토큰이라 조각 나누기는 문맥이 아니라 응답 시간(호출당 60초)과 품질 때문이다. 조각 요약은 동시에 보낸다. 전체 상한 170초, 화면 제한 200초.
- 2026-12-15 — 원문 언어는 모델이 아니라 서버가 글자 비율로 판단한다(`sourceLanguage`). 요약은 항상 한국어.
- 2026-12-15 — 최근 요약 5개만 `localStorage`(`pdfSummary.recent`)에 결과만 저장한다(원문은 크고 민감할 수 있어 저장하지 않음).
- 2026-12-15 — 에이전트별 실제 호출 상한: product-manager 0, backend 0, ai-engineer 6, frontend 0, qa 8.

## 미정 사항
- 하루 한도가 계정마다 다를 수 있다(다른 자료는 200회). 지금은 50회로 가정.
- Chrome `--print-to-pdf` 출력이 xref 스트림·객체 스트림을 쓰는지(안 쓰면 그 경로는 직접 만든 PDF로 시험).
- 다음 단계 후보(사용자 결정 필요): 스캔 PDF OCR, 암호 PDF 열기, 여러 파일, 요약에 질문하기, 페이지 번호 인용, Word·HWP 지원.

### PDF 문서 요약 완료 기록 (2026-12-15)
- 구현: product-manager(PRD) → backend-developer(`lib/pdf.js`, `lib/pdf_worker.js`, `server.js`)·ai-engineer(`lib/ai/summarize.js`)·frontend-developer(`index_pdf.html`) 동시 → qa-engineer 두 차례.
- QA 결함 7건(높음 1: 요약 정리가 "58.4메가와트"를 "4메가와트"로 자름, 보통 2: 추출이 서버를 8초 멈춤·두 탭 최근 요약 덮어쓰기, 낮음 4)과 사용성 제안 3건 모두 수정, 재검증에서 남은 결함 없음.
- macOS Quartz 한글 PDF(ToUnicode 없음)를 내장 글꼴 cmap·Adobe-Korea1로 복원(원문과 100% 일치).
- 실제 OpenRouter 호출: 이날 두 앱 합계 40회.

