<!-- 작성: 2026-10-29 09:44 / 수정: 2026-10-29 09:46 (퀴즈 게임 구조) -->
# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 개요

`VibeCoding` 저장소(git 루트는 상위 폴더)의 세 번째 연습 프로젝트로, 순수 HTML/CSS/자바스크립트 퀴즈 게임이다(전체 도전·카테고리별·스피드 모드, 힌트·일시정지·콤보 점수). 라이브러리·빌드 도구·npm·서버를 쓰지 않으며, `index.html`을 브라우저로 열면(`open index.html`) 바로 실행된다. 테스트·린트 설정은 없다(로직 점검은 DOM을 흉내 낸 Node 스크립트나 헤드리스 Chrome으로 따로 한다).

저장소의 각 `Study-NN` 폴더는 서로 독립적으로 실행된다. 다른 Study 폴더의 파일을 import하거나 참조하지 않으며, 의존성·`.gitignore`도 이 폴더 안에 둔다(루트 `.gitignore`에는 `.DS_Store`만 있다). 같은 순수 웹 구성의 참고 사례는 `../Study-02/`(할 일 관리 앱)이다.

## 구조

- `index.html`이 `questions.js` → `script.js` 순서로 일반 `<script>`로 로드한다(모듈 아님). `questions.js`는 전역 배열 `quizQuestions` 하나만 정의하고, `script.js`가 이를 전역으로 읽는다.
- 문제 객체 형식: `{ id, category, difficulty, question, options[4], correctAnswer(정답 인덱스), explanation }`. `id`는 전체에서 고유해야 한다(`pickQuestions`의 고정 문제 중복 제거에 쓰임). `difficulty`는 데이터에만 있고 게임 로직에서는 쓰지 않는다. `questions.js`의 카테고리 구역 주석에 적힌 문제 수는 문제를 추가하면 어긋날 수 있으니 `grep -o 'category: "[^"]*"' questions.js | sort | uniq -c`로 확인한다.
- 게임 모드는 `script.js` 맨 위 `gameModes`에 있다: `full`(전체 도전, 40문제), `category`(카테고리별, 10문제), `speed`(스피드, 20문제, 문제당 `timeLimit` 15초). 시작 화면의 `.mode-card[data-mode]` 버튼은 `initGame(mode)`, `.category-chip[data-category]` 버튼은 `initGame("category", category)`를 부른다.
- 한 판의 흐름: `initGame(mode, category)` → `pickQuestions(mode, category)`가 `activeQuestions`를 채움(전체 도전은 카테고리마다 같은 수씩 뽑아 섞고, 스피드는 전체에서 무작위, 문제가 모자라면 그만큼만 출제) → `loadQuestion()`(문제별 타이머 시작) → `handleAnswer(index)`(시간 초과면 `handleAnswer(null)`, 1초 뒤 피드백 모달) → `nextQuestion()` → 마지막이면 `endGame()` → `buildResultData()`(결과 객체를 `gameState.result`에 저장) → `displayResults()`.
- `pickQuestions()`에는 특례가 있다: 카테고리별 도전에서 세계지리는 "세계에서 가장 긴 강은? (통설 기준)" 문제를 항상 첫 문제로 고정한다(문구 문자열로 찾으므로 문제 문구를 바꾸면 함께 고친다). 전체 도전·스피드에는 적용되지 않는다.
- 점수는 `ScoreManager.getBreakdown()`이 계산한다: 정답 10점, 10초 미만 +3, 힌트 미사용 +2, 연속 정답 보너스(`getConsecutiveBonus`: 3연속 +2, 5연속 +5, 10연속 +10). 오답·시간 초과는 0점이고 콤보가 끊긴다.
- 타이머는 `questionTimer` 객체가 `performance.now()`로 경과 시간을 재며, 일시정지한 시간은 빠진다. 스피드 모드의 응답 시간은 제한 시간으로 잘린다. 힌트(`useHint`)는 오답 2개에 `removed` 클래스와 `disabled`를 붙이고, 게임당 `MAX_HINTS`(3)회, 문제당 1회다. 일시정지(`pauseGame`/`resumeGame`)는 답하기 전에만 되고, `pauseOverlay`가 문제를 가린다.
- 상태는 `activeQuestions`와 `gameState`(`createGameState()`로 만듦) 두 개이며 저장하지 않는다(localStorage 없음). 화면 전환은 세 `.screen`(`startScreen`/`quizScreen`/`resultScreen`)에 `active` 클래스를 옮기는 방식이고, 피드백 모달과 일시정지 화면은 `show` 클래스로 띄운다.
- 키보드: 퀴즈 화면에서 답하기 전에는 1–4로 선택(힌트로 지운 선택지 제외), H 힌트, P/Esc 일시정지. 일시정지 중에는 P/Esc로 재개만 된다. 피드백 모달이 떠 있으면 Enter로 다음 문제. 이 분기는 `gameState.isPaused`·`isAnswered`와 화면/모달 클래스로 판단한다.
- 카테고리를 추가·변경하려면 `script.js`의 `CATEGORIES` 배열, `index.html`의 `.category-chip` 버튼, `questions.js`의 `category` 값을 모두 맞춘다. 전체 도전 문제 수(40)는 카테고리 수로 나눠 카테고리마다 뽑으므로, 카테고리 수가 바뀌면 `gameModes.full.questions`도 확인한다.
- 색은 `style.css`의 `:root` 변수로 관리한다. 다크 모드는 없고, 반응형 분기는 `@media (max-width: 600px)` 하나다.

## 컨벤션 (Study-01·02에서 이어짐)

- 코드 주석, UI 문자열, 문서는 한국어로 작성한다. 각 블록 위에 짧은 한국어 설명 주석을 다는 스타일을 따른다. 사용자에게 보이는 문자열은 `textContent`로 넣는다.
- 새로 만드는 모든 파일의 맨 위에 생성 날짜와 시간을 해당 언어의 주석 문법으로 표시한다(예: JS `// 작성: 2026-10-29 09:46`, Markdown/HTML `<!-- 작성: ... -->`). 기존 파일을 수정하면 같은 줄에 `/ 수정: 날짜 시간 (변경 내용)`을 덧붙인다. 시간은 추측하지 말고 `date '+%Y-%m-%d %H:%M'`로 확인한다. JSON처럼 주석을 쓸 수 없는 형식은 예외로 한다. (기존 네 파일은 `작성:` 없이 `수정:` 줄만 맨 위에 있다.)
- 프로젝트를 추가하면 폴더 README를 쓰고, 루트 `../README.md`의 프로젝트 표에 한 줄을 추가한다. (Study-03은 아직 폴더 README가 없고, 루트 README 표에도 행이 없다.)

퀴즈 문제 교차 검증 가이드라인

모든 문제 작성 시 확인 사항
1. 정답이 하나뿐인가?
 - 다른 해석 가능 시 조건 명시 (예: 면적 기준, 2024년 기준)
2. 최상급 표현에 기준이 있는가?
 - '가장 큰', '최초의' 등 표현에 측정 기준 명시
3. 시간과 범위가 명확한가?
 - 변할 수 있는 정보는 시점 명시
 - 지리적, 분류적 범위 한정
4. 교차 검증했는가?
 - 의심스러운 정보는 2개 이상 출처 확인
 - 논란 있는 내용은 주류 학설 기준