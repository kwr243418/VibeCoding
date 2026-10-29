---
description: (선생님 모드) 학생들이 내보낸 기록 JSON을 검증해 반 전체 데이터 하나로 합친다
argument-hint: "[학생 기록 폴더 (기본 class-data)]"
---
<!-- 작성: 2026-10-29 13:57 -->

학생들이 브라우저에서 내보낸 퀴즈 기록 파일을 모아 검증하고, 다른 선생님 모드 명령이 쓰는 반 전체 데이터 파일 하나로 합쳐 줘.

## 인자
- 학생 기록 폴더: `$0` (앞뒤 공백을 지우고 쓴다). 비어 있으면 `class-data`.
- 폴더가 없거나 `.json` 파일이 하나도 없으면, 아래 "학생 데이터 준비" 안내를 보여 주고 멈춘다.

## 학생 데이터 준비 (사용자 안내용)
1. 학생마다 게임을 연 브라우저의 개발자 도구 콘솔(맥 Chrome: ⌥⌘J)에서 다음을 실행한다.
   ```js
   copy(JSON.stringify({ profiles: JSON.parse(localStorage.getItem('quizGame.profiles')), history: JSON.parse(localStorage.getItem('quizGame.history')) }, null, 2))
   ```
2. 클립보드 내용을 `학생이름.json`(예: `class-data/김민수.json`)으로 저장한다. **파일 이름이 학생 이름이 된다.**
3. 여러 학생이 한 브라우저를 프로필로 나눠 썼다면, 그 파일 하나에 프로필이 여러 개 들어 있어도 된다(아래 학생 구분 규칙 참고).

## 학생 데이터 규칙
다른 `teacher-*` 명령도 이 절을 기준으로 삼는다.
- **기록 형식**: 키 이름과 기록 필드는 `storage.js`를 따른다. `storage.js`가 없으면 설계 문서 `docs/superpowers/specs/2026-10-29-leaderboard-design.md`의 "데이터 구조"를 따른다.
- **파일 형식**: `{ profiles, history }` 객체, 또는 `history` 배열 하나.
- **학생 구분**:
  - 파일 안의 기록이 한 프로필 것뿐이면, 학생 이름 = 파일 이름(확장자 제외)이다.
  - 기록이 여러 프로필에 걸쳐 있으면, 학생 이름 = `파일이름/프로필이름`이다. 배열만 있어 프로필 이름이 없으면 `파일이름/profileId`로 한다.
  - 프로필 이름 `Player`만으로는 학생을 구분하지 않는다(여러 학생이 기본 이름을 그대로 쓸 수 있다).
- **유효한 기록**: `mode`가 `full`/`category`/`speed`, `totalScore`·`correctAnswers`·`totalQuestions`가 0 이상의 숫자, `correctAnswers ≤ totalQuestions`, `timestamp`가 해석 가능한 날짜, `category` 모드면 `category`가 `script.js`의 `CATEGORIES`에 있어야 한다.
- **기간 인자**(분석 명령 공통): `today`(오늘 0시 이후), `week`(이번 주 월요일 0시 이후), `all`(기본). 기준 시각은 `date`로 확인한 지금이다.
- **점수 비교 원칙**: 모드마다 문제 수가 달라(전체 40·카테고리 10·스피드 20) 점수는 같은 모드끼리만 비교한다. 모드를 넘는 비교에는 정답률을 쓴다.

## 처리 순서
분석은 scratchpad에 둔 Node 스크립트로 한다.
1. 폴더의 `.json` 파일을 모두 읽는다(하위 폴더 `reports/`와 `merged.json`은 제외).
2. 파일마다 JSON 파싱과 형식을 확인한다. 깨진 파일은 건너뛰고 이유를 기록한다.
3. 기록마다 유효성을 확인한다. 유효하지 않은 기록은 건너뛰고 `파일:기록 순번:이유`로 기록한다.
4. 같은 기록 `id`가 여러 파일에 있으면(같은 파일을 두 번 넣은 경우 등) 하나만 남기고 중복으로 기록한다.
5. 학생 구분 규칙대로 학생별로 묶고, 기록을 시간순으로 정렬한다.
6. `<폴더>/merged.json`에 저장한다. 같은 이름이 있으면 덮어쓴다(원본 학생 파일은 건드리지 않는다).
   ```js
   {
     generatedAt: "2026-10-29T05:00:00.000Z",
     sourceDir: "class-data",
     students: [{ name: "김민수", sourceFile: "김민수.json", profileId: "p_…", records: [ … ] }],
     skipped: [{ file: "이영희.json", index: 3, reason: "correctAnswers > totalQuestions" }],
     duplicates: 2
   }
   ```

## 검증
- `merged.json`이 Node로 다시 읽히고, 학생 수·기록 수가 처리 결과와 같다.
- 학생 이름이 서로 겹치지 않는다. 겹치면(예: `김민수.json`과 `김민수 .json`) 저장하지 말고 멈춰서 파일 이름을 고치도록 안내한다.
- 유효한 기록이 하나도 없으면 실패로 보고 멈춘다.

## 출력
- 읽은 파일 수, 학생 수, 유효 기록 수, 건너뛴 기록 수, 중복 수
- 학생별 한 줄: 이름, 원본 파일, 기록 수, 첫 기록·마지막 기록 날짜
- 건너뛴 파일·기록과 그 이유
- `merged.json` 경로

## 주의
- 학생 원본 파일은 수정하지 않는다. 쓰는 파일은 `<폴더>/merged.json` 하나뿐이다.
- 학생 이름과 성적은 개인정보다. 결과를 외부 서비스로 보내지 않는다. `class-data/`를 git에 올리지 않도록 `.gitignore`에 넣었는지 확인하고, 없으면 넣자고 제안한다(직접 고치지는 않는다).
