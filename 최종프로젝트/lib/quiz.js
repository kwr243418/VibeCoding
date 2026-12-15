// 작성: 2026-12-15 19:29
// 퀴즈 출제 (PRD_step2 6장 출제 규칙, backend.md 2.5, 결정 D14·D15). 순수 함수 — 난수는 rng로 주입한다.
const crypto = require("crypto");

// 출제 설정 상수
const QUESTION_TEXT = "이 사투리의 뜻은?"; // kind d2m(사투리 → 뜻) 질문 문장
const CHOICE_COUNT = 4; // 보기 수
const VERIFIED_MODE_MIN = 10; // verified 항목이 이 수 이상이면 정답은 검증 항목만
const MAX_IDS = 10; // 다시 풀기 id 최대 개수
const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// D14: 뜻이 같거나 거의 같아 한 문제 보기에 같이 내면 안 되는 항목 묶음(entry id).
// 데이터 스키마를 바꾸지 않으려고 여기 상수로 둔다. 데이터에 없는 id는 무시된다.
// 이 묶음 말고도 표준어 뜻이 (공백 무시) 같은 항목끼리는 자동으로 같이 내지 않는다.
const CONFUSABLE_GROUPS = [
  ["d003", "d004"], // 매우 / 굉장히
  ["d023", "d024", "d025"], // 다니까 / 라니까 / 으니까
  ["d026", "d027"], // 요 / 지요
  ["d029", "d030"], // 는데 / 은데
  ["d033", "d034"], // 겠네 / 겠다
  ["d035", "d037"], // 어머 / 아이고머니
];

// id → 같은 묶음의 다른 id 집합
const CONFUSABLE = new Map();
for (const group of CONFUSABLE_GROUPS) {
  for (const id of group) {
    const set = CONFUSABLE.get(id) || new Set();
    for (const other of group) if (other !== id) set.add(other);
    CONFUSABLE.set(id, set);
  }
}

// 기본 난수: 0 이상 max 미만 정수
function defaultRng(max) {
  return crypto.randomInt(max);
}

// 보기 비교용: NFC + 모든 공백 제거
function compact(v) {
  return String(v).normalize("NFC").replace(/\s+/gu, "");
}

// Fisher–Yates 섞기 (새 배열 반환)
function shuffle(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 두 항목을 한 문제 보기에 같이 내면 안 되는지 (D14)
function isConfusable(a, b) {
  if (compact(a.standard) === compact(b.standard)) return true;
  return Boolean(CONFUSABLE.get(a.id)?.has(b.id));
}

// ids 쿼리 해석: 없으면 null(새 판), 형식 위반이면 { error: "BAD_IDS" }, 아니면 중복 뺀 id 배열
// 빈 값(ids=), 빈 조각(쉼표 연속·끝 쉼표), 11개 이상(중복 포함 개수), 형식 밖 글자는 모두 BAD_IDS
function parseIds(raw) {
  if (raw === null || raw === undefined) return null;
  const parts = String(raw).split(",").map((s) => s.trim());
  if (parts.length > MAX_IDS || parts.some((p) => !ID_PATTERN.test(p))) return { error: "BAD_IDS" };
  return [...new Set(parts)];
}

// 정답 항목 하나로 보기 4개 만들기. 오답은 같은 type 먼저, 모자라면 다른 type에서(섞은 순서로 고름).
// 만들 수 없으면 null
function buildChoices(answer, allEntries, rng) {
  const others = allEntries.filter((e) => e.id !== answer.id);
  const sameType = shuffle(others.filter((e) => e.type === answer.type), rng);
  const otherType = shuffle(others.filter((e) => e.type !== answer.type), rng);
  const picked = [answer];
  for (const cand of [...sameType, ...otherType]) {
    if (picked.length === CHOICE_COUNT) break;
    if (picked.some((p) => isConfusable(p, cand))) continue;
    picked.push(cand);
  }
  if (picked.length < CHOICE_COUNT) return null;
  const order = shuffle(picked, rng);
  return { choices: order.map((e) => e.standard), answerIndex: order.indexOf(answer) };
}

// 문제 하나 (kind d2m: 사투리 제시 → 표준어 뜻 고르기)
function makeQuestion(entry, allEntries, rng) {
  const built = buildChoices(entry, allEntries, rng);
  if (!built) return null;
  return {
    entryId: entry.id,
    kind: "d2m",
    question: QUESTION_TEXT,
    prompt: entry.dialect,
    choices: built.choices,
    answerIndex: built.answerIndex,
    explanation: entry.explanation,
    verified: entry.verified === true,
  };
}

// 퀴즈 한 판 만들기.
// entries: 전체 사투리 항목, resultMessages: 결과 한마디 목록
// ids: parseIds 결과(null이면 새 판), size: 한 판 문제 수, rng: (max) => 0..max-1 정수
// 반환: { questions, includesUnverified, resultMessages } 또는 { error: "QUIZ_ITEMS_NOT_FOUND" | "NOT_ENOUGH_DATA" }
function makeQuiz(entries, resultMessages, { ids = null, size = 10, rng = defaultRng } = {}) {
  // 서로 다른 뜻이 4개 미만이면 보기를 만들 수 없음
  if (new Set(entries.map((e) => compact(e.standard))).size < CHOICE_COUNT) return { error: "NOT_ENOUGH_DATA" };

  // 정답(문제) 대상 고르기
  let targets;
  let includesUnverified;
  if (ids) {
    // 다시 풀기: verified 필터 없음, 없는 id는 건너뜀, 준 개수만큼(채우지 않음)
    const byId = new Map(entries.map((e) => [e.id, e]));
    targets = shuffle(ids.map((id) => byId.get(id)).filter(Boolean), rng);
    if (targets.length === 0) return { error: "QUIZ_ITEMS_NOT_FOUND" };
    includesUnverified = targets.some((e) => e.verified !== true);
  } else {
    // 새 판: verified 10개 이상이면 그것만, 아니면 전체 (D15: 오답 보기는 어느 경우나 전체에서)
    const verified = entries.filter((e) => e.verified === true);
    const verifiedMode = verified.length >= VERIFIED_MODE_MIN;
    const pool = verifiedMode ? verified : entries;
    includesUnverified = !verifiedMode;
    targets = shuffle(pool, rng).slice(0, size);
  }

  const questions = [];
  for (const entry of targets) {
    const q = makeQuestion(entry, entries, rng);
    if (!q) return { error: "NOT_ENOUGH_DATA" };
    questions.push(q);
  }

  return {
    questions,
    includesUnverified,
    resultMessages: resultMessages.map((r) => ({ id: r.id, minScore: r.minScore, maxScore: r.maxScore, text: r.text, standard: r.standard, verified: r.verified === true })),
  };
}

module.exports = { makeQuiz, parseIds, isConfusable, compact, CONFUSABLE_GROUPS, MAX_IDS };
