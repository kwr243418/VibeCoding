// 작성: 2026-12-15 18:15 (4-1단계: 공통 틀 + 번역 탭) / 수정: 2026-12-15 18:49 (QA D-3 포커스 유지·aria-disabled, D-4 서버와 같은 입력 정리·입력 오류 위치, D-5 NFC 글자 수, 사전 결과 안내 한 줄) / 수정: 2026-12-15 18:57 (QA N-1 로딩 중 다른 문장·방향 재제출 허용·사전 요청 10초 제한, N-2 ZWJ·ZWNJ 유지·글자 수를 정리 후 기준으로) / 수정: 2026-12-15 19:22 (4-2단계: 사전 탭 검색·목록·상태) / 수정: 2026-12-15 19:29 (4-3단계: 퀴즈 탭 시작·문제·결과·오류, 오답 노트 저장) / 수정: 2026-12-15 19:55 (4-4단계: 오답 노트 탭 목록·다시 풀기·지우기·비우기, QA Q-1 정답 조사 받침 처리, Q-2 다시 풀기 400·404에 새 퀴즈 시작·오답 노트 보기)
"use strict";

/* ===== 상수 ===== */

// 탭 이름 목록 (주소 #hash와 같음)
const TABS = ["translate", "dictionary", "quiz", "notes"];

// 입력 최대 글자 수 (서버와 같게 코드 포인트 기준)
const MAX_TEXT = 200;

// 브라우저 쪽 AI 요청 제한 시간 (서버 22초 + 여유)
const AI_TIMEOUT_MS = 25000;

// 브라우저 쪽 사전 요청 제한 시간 (응답이 없으면 연결 오류 안내)
const DICT_TIMEOUT_MS = 10000;

// 화면 문구
const MSG = {
  empty: "문장을 입력하고 번역을 눌러 주세요.",
  emptyInput: "문장을 입력해 주세요.",
  tooLong: "200자 이하로 입력해 주세요.",
  over: "200자를 넘었어요",
  notFound: "사전에 있는 표현을 찾지 못했어요.",
  translating: "번역 중…",
  aiLoading: "AI 번역 중… 최대 20초 걸릴 수 있어요",
  aiFail: "AI 번역을 지금 쓸 수 없어요. 사전 기반 결과를 확인해 주세요.",
  aiOff: "서버에 AI 키가 없어 사전 기반 번역만 보여 드려요.",
  aiTimeout: "AI 번역이 너무 오래 걸려요. 사전 기반 결과를 확인해 주세요.",
  aiNoChanges: "AI가 바꾼 표현이 없어요.",
  offline: "서버에 연결하지 못했어요. 서버가 켜져 있는지 확인한 뒤 다시 시도해 주세요.",
  badResponse: "서버 응답을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  dictHint: "사전 기반 결과는 표현을 글자 그대로 바꾼 것이라 어색할 수 있어요.",
};

// 사전 검색: 입력 후 자동 검색까지 기다리는 시간
const DICT_DEBOUNCE_MS = 250;

// 사전 항목 종류 → 화면 글자
const TYPE_LABEL = { word: "단어", ending: "어미", interjection: "감탄사" };

// 사전 탭 문구
const DMSG = {
  loading: "불러오는 중…",
  noResult: "찾는 표현이 사전에 없어요. 다른 말로 검색해 보세요.",
  noData: "사전 데이터가 아직 없어요.",
  loadFail: "사전을 불러오지 못했어요.",
};

// 서버가 입력 문제로 돌려주는 오류 코드 (결과 카드가 아니라 입력창 아래에 보임)
const INPUT_ERROR_CODES = ["EMPTY_TEXT", "TEXT_TOO_LONG"];

// 서버와 같은 정리 규칙: 제어 문자(줄바꿈·탭 제외)와 제로폭 문자(U+200B, U+200E, U+200F, U+2060, U+FEFF) 제거
// U+200C(ZWNJ)·U+200D(ZWJ)는 이모지 결합에 쓰이므로 남긴다
// eslint-disable-next-line no-control-regex
const STRIP_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F\u200B\u200E\u200F\u2060\uFEFF]/g;

/* ===== 상태 (한 곳) ===== */

const state = {
  tab: "translate",
  aiAvailable: null, // GET /api/health 의 ai (null = 아직 모름 → AI 시도는 함)
  translate: {
    direction: "d2s",
    text: "",
    inputError: "",
    status: "idle", // "idle" | "loading" | "done" | "error"
    error: "",
    result: null, // 서버 dictResult 그대로
    ai: { status: "idle", text: "", model: "", changes: [], error: "" }, // status: idle|loading|done|error|off
    activeChange: null, // 강조 중인 바뀐 표현 번호(1부터)
    requestId: 0,
    controller: null,
    pending: null, // 사전 결과를 기다리는 요청의 { text(정리 후), direction }
  },
  dictionary: {
    input: "", // 검색창에 지금 있는 글자
    status: "idle", // "idle" | "loading" | "done" | "error"
    query: "", // 마지막으로 결과를 받은(또는 보낸) 검색어 (앞뒤 공백 제거)
    items: [], // 서버 items 그대로
    count: 0,
    total: 0,
    error: "",
    loaded: false, // 한 번이라도 결과를 받았는지 (처음 로딩 문구용)
    requestId: 0,
    controller: null,
    timer: null, // 디바운스 타이머
  },
};

/* ===== 서버 요청 래퍼 ===== */

// 오류 객체 만들기 (message는 화면에 보일 한국어)
function apiError(message, code, status) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

// 모든 서버 요청은 이 함수로. 취소(AbortError)는 그대로 던져 호출한 쪽이 무시한다.
async function api(path, { method = "GET", body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw apiError(MSG.offline, "NETWORK");
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw apiError(MSG.badResponse, "BAD_RESPONSE", res.status);
  }
  if (!res.ok) {
    const info = data && data.error ? data.error : {};
    throw apiError(info.message || MSG.badResponse, info.code || "HTTP_" + res.status, res.status);
  }
  return data;
}

/* ===== 그리기 도우미 ===== */

// 요소 만들기: 글자는 항상 textContent로 넣는다 (innerHTML 금지)
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

// 검증 배지: 기호는 aria-hidden, 글자만 읽힘
function verifiedBadge(verified) {
  const span = el("span", "badge " + (verified ? "badge--verified" : "badge--unverified"));
  const icon = el("span", null, verified ? "✓ " : "! ");
  icon.setAttribute("aria-hidden", "true");
  span.append(icon, verified ? "검증됨" : "검증 전");
  return span;
}

// 안내 상자 (ⓘ 아이콘 + 글자)
function notice(message, isError) {
  const box = el("div", "notice" + (isError ? " notice--error" : ""));
  const icon = el("span", "notice__icon", "ⓘ");
  icon.setAttribute("aria-hidden", "true");
  box.append(icon, el("p", null, message));
  return box;
}

// 움직임 줄이기 설정 확인
function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ===== 탭 ===== */

// 탭 전환: 패널 hidden 전환 + aria-current + 주소 #hash (뒤로 가기 기록은 쌓지 않음)
function showTab(name, { focus = true } = {}) {
  if (!TABS.includes(name)) name = "translate";
  state.tab = name;
  for (const btn of document.querySelectorAll(".tab")) {
    if (btn.dataset.tab === name) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
  for (const tab of TABS) {
    document.getElementById("panel-" + tab).hidden = tab !== name;
  }
  if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
  if (focus) document.querySelector("#panel-" + name + " .panel__title").focus();
  // 사전 탭을 처음 열 때 전체 목록 불러오기
  if (name === "dictionary" && state.dictionary.status === "idle") searchDictionary("");
  // 오답 노트 탭은 열 때마다 localStorage에서 다시 읽어 그림 (지난 안내 문구는 지움)
  if (name === "notes") {
    document.getElementById("n-status").textContent = "";
    loadNotes();
    renderNotes();
  }
}

/* ===== 번역: 입력 ===== */

// 글자 수 (서버와 같게 코드 포인트)
function countChars(text) {
  return [...text].length;
}

// 서버와 같은 순서로 입력 정리: NFC → 제어·제로폭 문자 제거 → 앞뒤 공백 제거
function cleanText(text) {
  return text.normalize("NFC").replace(STRIP_CHARS, "").trim();
}

// 보내기 전 입력 검사 (서버와 같은 정리 후 1~200자)
function validateText(text) {
  const trimmed = cleanText(text);
  if (trimmed === "") return MSG.emptyInput;
  if (countChars(trimmed) > MAX_TEXT) return MSG.tooLong;
  return "";
}

// 글자 수·입력 오류 표시 갱신
function renderInput() {
  const t = state.translate;
  const n = countChars(cleanText(t.text)); // 서버와 같은 정리(NFC·제어·제로폭 제거·앞뒤 공백) 뒤 셈
  const count = document.getElementById("t-count");
  count.textContent = n > MAX_TEXT ? `${n} / ${MAX_TEXT} · ${MSG.over}` : `${n} / ${MAX_TEXT}`;
  count.classList.toggle("is-over", n > MAX_TEXT);

  const input = document.getElementById("t-input");
  const error = document.getElementById("t-error");
  error.textContent = t.inputError;
  if (t.inputError) {
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", "t-count t-error");
  } else {
    input.removeAttribute("aria-invalid");
    input.setAttribute("aria-describedby", "t-count");
  }

  // 로딩 중에도 disabled는 쓰지 않음 (포커스가 body로 사라지지 않게). 중복 제출은 runTranslate에서 무시
  const submit = document.getElementById("t-submit");
  if (t.status === "loading") submit.setAttribute("aria-disabled", "true");
  else submit.removeAttribute("aria-disabled");
  submit.textContent = t.status === "loading" ? MSG.translating : "번역";
}

/* ===== 번역: 사전 기반 결과 카드 ===== */

// changes에서 entryId → 번호(1부터)
function changeNumbers(changes) {
  const map = new Map();
  changes.forEach((c, i) => {
    if (!map.has(c.entryId)) map.set(c.entryId, i + 1);
  });
  return map;
}

// 결과 문장: segments를 돌며 바뀐 조각은 <mark><button>…<sup>N</sup></button></mark>
function buildResultText(result) {
  const p = el("p", "result-text");
  const numbers = changeNumbers(result.changes || []);
  (result.segments || [{ text: result.text, changed: false }]).forEach((seg, i) => {
    const n = seg.changed ? numbers.get(seg.entryId) : undefined;
    if (!n) {
      p.append(document.createTextNode(seg.text));
      return;
    }
    const mark = el("mark", "hl");
    mark.dataset.change = String(n);
    const btn = el("button", "hl-btn", seg.text);
    btn.type = "button";
    btn.id = "hl-" + i;
    btn.dataset.change = String(n);
    btn.setAttribute("aria-describedby", "chg-" + n);
    const sup = el("sup", null, String(n));
    sup.setAttribute("aria-hidden", "true");
    btn.append(sup);
    mark.append(btn);
    p.append(mark);
  });
  return p;
}

// 바뀐 표현 목록: 번호. 원래 → 바뀐 + 배지 + 설명
function buildChangeList(changes) {
  const ol = el("ol", "change-list");
  changes.forEach((c, i) => {
    const n = i + 1;
    const li = el("li");
    li.id = "chg-" + n;
    li.tabIndex = -1;
    li.dataset.change = String(n);

    const line = el("p", "change__line");
    const num = el("span", "change__num", n + ".");
    num.setAttribute("aria-hidden", "true");
    const srNum = el("span", "sr-only", n + "번 바뀐 표현:");
    const expr = el("span", "change__expr", `${c.from} → ${c.to}`);
    line.append(srNum, num, expr, verifiedBadge(c.verified === true));
    if (c.count > 1) line.append(el("span", "muted small", `(${c.count}번)`));
    li.append(line);

    if (c.explanation) li.append(el("p", null, c.explanation));
    ol.append(li);
  });
  return ol;
}

// 사전 기반 결과 카드 전체 다시 그리기
function renderDictCard() {
  const t = state.translate;
  const card = document.getElementById("t-dict");
  const body = document.getElementById("t-dict-body");
  const frag = document.createDocumentFragment();

  if (t.status === "loading") {
    card.setAttribute("aria-busy", "true");
    frag.append(el("p", "muted", MSG.translating));
  } else {
    card.removeAttribute("aria-busy");
    if (t.status === "idle") {
      frag.append(el("p", "muted", MSG.empty));
    } else if (t.status === "error") {
      const block = el("div", "notice-block");
      const retry = el("button", "btn", "다시 시도");
      retry.type = "button";
      retry.id = "t-retry";
      block.append(notice(t.error, true), retry);
      frag.append(block);
    } else if (t.status === "done" && t.result) {
      const changes = t.result.changes || [];
      frag.append(buildResultText(t.result));
      if (changes.length === 0) {
        frag.append(el("p", "muted", MSG.notFound));
      } else {
        frag.append(el("h4", "card__subtitle", `바뀐 표현 ${changes.length}개`));
        const unverified = changes.filter((c) => c.verified !== true).length;
        if (unverified > 0) frag.append(el("p", "warn-line", `검증 전 표현이 ${unverified}개 있어요.`));
        frag.append(buildChangeList(changes));
        // 바뀐 표현이 있을 때만: 글자 그대로 바꾼 결과라는 안내
        frag.append(el("p", "muted dict-hint", MSG.dictHint));
      }
    }
  }
  body.replaceChildren(frag);
  applyActiveChange();
}

// 강조 중인 바뀐 표현 표시 (다시 그리지 않고 클래스만 바꿈)
function applyActiveChange() {
  const active = state.translate.activeChange;
  const body = document.getElementById("t-dict-body");
  for (const node of body.querySelectorAll(".hl, .change-list li")) {
    node.classList.toggle("is-active", active !== null && node.dataset.change === String(active));
  }
}

/* ===== 번역: AI 카드 ===== */

// AI 문장 번역 카드 다시 그리기
function renderAiCard() {
  const ai = state.translate.ai;
  const card = document.getElementById("t-ai");
  const body = document.getElementById("t-ai-body");
  const badge = document.getElementById("t-ai-badge");
  const frag = document.createDocumentFragment();

  card.hidden = ai.status === "idle";
  badge.hidden = ai.status !== "done";
  if (ai.status === "loading") card.setAttribute("aria-busy", "true");
  else card.removeAttribute("aria-busy");

  if (ai.status === "loading") {
    frag.append(el("p", "muted", MSG.aiLoading));
  } else if (ai.status === "off") {
    frag.append(notice(MSG.aiOff, false));
  } else if (ai.status === "error") {
    frag.append(notice(ai.error || MSG.aiFail, false));
  } else if (ai.status === "done") {
    frag.append(el("p", "ai-text", ai.text));
    if (ai.model) frag.append(el("p", "muted small", "모델: " + ai.model));
    if (ai.changes.length === 0) {
      frag.append(el("p", "muted", MSG.aiNoChanges));
    } else {
      const ul = el("ul", "change-list");
      for (const c of ai.changes) {
        const li = el("li");
        const line = el("p", "change__line");
        line.append(el("span", "change__expr", `${c.from} → ${c.to}`));
        const fromDict = c.source === "dictionary";
        line.append(el("span", "badge badge--source", fromDict ? "사전 근거" : "AI 추정"));
        if (fromDict) line.append(verifiedBadge(c.verified === true));
        li.append(line);
        ul.append(li);
      }
      frag.append(ul);
    }
  }
  body.replaceChildren(frag);
}

// 번역 탭 전체 다시 그리기
function renderTranslate() {
  renderInput();
  renderDictCard();
  renderAiCard();
}

/* ===== 번역: 요청 흐름 ===== */

// AI 카드의 기본 상태 (키 없음이면 안내, 아니면 숨김)
function aiIdleState() {
  return state.aiAvailable === false
    ? { status: "off", text: "", model: "", changes: [], error: "" }
    : { status: "idle", text: "", model: "", changes: [], error: "" };
}

// 번역 실행: useAI:false로 사전 결과 → health.ai가 false가 아니면 useAI:true로 AI 결과
async function runTranslate() {
  const t = state.translate;

  // 사전 결과를 기다리는 중 같은 문장(정리 후)·같은 방향이면 중복 제출 무시. 다르면 이전 요청을 끊고 새로 보냄
  if (t.status === "loading" && t.pending && t.pending.text === cleanText(t.text) && t.pending.direction === t.direction) return;

  // 이전 요청 끊기 + 번호 올리기 (늦게 온 응답은 번호로 버림)
  if (t.controller) t.controller.abort();
  const id = ++t.requestId;
  const controller = new AbortController();
  t.controller = controller;

  // 입력 검사 (통과 못 하면 결과 비우고 오류만)
  t.inputError = validateText(t.text);
  if (t.inputError) {
    t.status = "idle";
    t.result = null;
    t.error = "";
    t.activeChange = null;
    t.ai = aiIdleState();
    t.controller = null;
    t.pending = null;
    renderTranslate();
    document.getElementById("t-input").focus();
    return;
  }

  const payload = { text: t.text, direction: t.direction };
  t.status = "loading";
  t.pending = { text: cleanText(t.text), direction: t.direction };
  t.error = "";
  t.result = null;
  t.activeChange = null;
  t.ai = aiIdleState();
  renderTranslate();

  // 1) 사전 기반 번역 (LLM 호출 없음, 브라우저 10초 제한)
  let dictTimedOut = false;
  const dictTimer = setTimeout(() => {
    dictTimedOut = true;
    controller.abort();
  }, DICT_TIMEOUT_MS);

  let data;
  try {
    data = await api("/api/translate", { method: "POST", body: { ...payload, useAI: false }, signal: controller.signal });
  } catch (e) {
    clearTimeout(dictTimer);
    if (id !== t.requestId) return;
    if (controller.signal.aborted && !dictTimedOut) return;
    t.controller = null;
    t.pending = null;
    // 제한 시간 초과는 연결 오류로 안내 (다시 시도 버튼과 함께)
    if (dictTimedOut) {
      t.status = "error";
      t.error = MSG.offline;
      renderTranslate();
      return;
    }
    // 입력 문제(빈 값·너무 김)는 입력창 아래 오류로, 결과 카드는 빈 상태로
    if (INPUT_ERROR_CODES.includes(e.code)) {
      t.status = "idle";
      t.inputError = e.message || MSG.emptyInput;
      renderTranslate();
      document.getElementById("t-input").focus();
      return;
    }
    t.status = "error";
    t.error = e.message || MSG.badResponse;
    t.controller = null;
    renderTranslate();
    return;
  }
  clearTimeout(dictTimer);
  if (id !== t.requestId) return;
  t.pending = null;
  if (!data || !data.dictResult) {
    t.status = "error";
    t.error = MSG.badResponse;
    t.controller = null;
    renderTranslate();
    return;
  }
  t.status = "done";
  t.result = data.dictResult;

  // 서버에 키가 없으면 AI 요청을 보내지 않음 (무료 한도 절약)
  if (state.aiAvailable === false) {
    t.ai = aiIdleState();
    t.controller = null;
    renderTranslate();
    return;
  }

  // 2) AI 문장 번역 (브라우저 25초 제한)
  t.ai = { status: "loading", text: "", model: "", changes: [], error: "" };
  renderTranslate();

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AI_TIMEOUT_MS);

  let aiData;
  try {
    aiData = await api("/api/translate", { method: "POST", body: { ...payload, useAI: true }, signal: controller.signal });
  } catch (e) {
    clearTimeout(timer);
    if (id !== t.requestId) return;
    if (controller.signal.aborted && !timedOut) return;
    t.ai = { status: "error", text: "", model: "", changes: [], error: timedOut ? MSG.aiTimeout : e.message || MSG.aiFail };
    t.controller = null;
    renderAiCard();
    return;
  }
  clearTimeout(timer);
  if (id !== t.requestId) return;
  t.controller = null;

  if (aiData && aiData.ai && typeof aiData.ai.text === "string") {
    t.ai = {
      status: "done",
      text: aiData.ai.text,
      model: typeof aiData.ai.model === "string" ? aiData.ai.model : "",
      changes: Array.isArray(aiData.ai.changes) ? aiData.ai.changes : [],
      error: "",
    };
  } else {
    const message = aiData && aiData.aiError && aiData.aiError.message;
    t.ai = { status: "error", text: "", model: "", changes: [], error: message || MSG.aiFail };
  }
  renderAiCard();
}

/* ===== 사전 탭 ===== */

// 항목 카드 하나: 사투리(+다른 형태) · 종류 · 검증 배지 · 뜻 · 설명 · 예문 · 참고(접기)
function buildEntryCard(item) {
  const li = el("li", "card entry");

  // 머리: 사투리 제목 + 종류 칩 + 검증 배지
  const head = el("div", "entry__head");
  head.append(el("h3", "entry__dialect", item.dialect));
  const type = el("span", "chip", TYPE_LABEL[item.type] || item.type || "기타");
  head.append(type, verifiedBadge(item.verified === true));
  li.append(head);

  // 다른 형태(aliases)
  const aliases = Array.isArray(item.aliases) ? item.aliases.filter((a) => typeof a === "string" && a) : [];
  if (aliases.length > 0) li.append(el("p", "muted small", "다른 형태: " + aliases.join(", ")));

  // 뜻
  const meaning = el("p", "entry__meaning");
  meaning.append(el("span", "entry__label", "뜻: "), el("strong", null, item.standard));
  li.append(meaning);

  // 설명
  if (item.explanation) li.append(el("p", null, item.explanation));

  // 예문: 사투리 / 표준어
  const examples = Array.isArray(item.examples) ? item.examples : [];
  for (const ex of examples) {
    if (!ex) continue;
    const dl = el("dl", "example");
    if (ex.dialect) dl.append(el("dt", null, "사투리"), el("dd", null, ex.dialect));
    if (ex.standard) dl.append(el("dt", null, "표준어"), el("dd", null, ex.standard));
    if (dl.childElementCount > 0) li.append(dl);
  }

  // 참고(출처·확신): 길어서 접어 둠. 빈 문자열이면 숨김
  if (typeof item.note === "string" && item.note.trim() !== "") {
    const details = el("details", "entry__note");
    details.append(el("summary", null, "참고 (출처·확신)"), el("p", "small", item.note));
    li.append(details);
  }
  return li;
}

// 결과 수 문구
function dictCountText(d) {
  if (d.status !== "done") return "";
  if (d.total === 0) return "";
  return d.query ? `'${d.query}' 검색 결과 ${d.count}개` : `전체 ${d.count}개`;
}

// 사전 탭 다시 그리기 (결과 수 + 목록 자리)
function renderDictionary() {
  const d = state.dictionary;
  const body = document.getElementById("d-body");
  const count = document.getElementById("d-count");

  // 로딩 중에는 결과 수를 그대로 둬서 스크린 리더가 매 글자마다 읽지 않게 함
  if (d.status !== "loading") {
    const text = dictCountText(d);
    if (count.textContent !== text) count.textContent = text;
  }

  if (d.status === "loading") {
    body.setAttribute("aria-busy", "true");
    // 처음 불러올 때만 로딩 문구. 검색 중에는 이전 목록을 흐리게 두어 깜빡임을 줄임
    if (!d.loaded) body.replaceChildren(el("p", "empty", DMSG.loading));
    body.classList.toggle("is-loading", d.loaded);
    return;
  }
  body.removeAttribute("aria-busy");
  body.classList.remove("is-loading");

  const frag = document.createDocumentFragment();
  if (d.status === "error") {
    const block = el("div", "notice-block");
    const box = notice(DMSG.loadFail, true);
    if (d.error) box.querySelector("p").append(document.createElement("br"), d.error);
    box.setAttribute("role", "alert");
    const retry = el("button", "btn", "다시 시도");
    retry.type = "button";
    retry.id = "d-retry";
    block.append(box, retry);
    frag.append(block);
  } else if (d.status === "done") {
    if (d.total === 0) {
      frag.append(el("p", "empty", DMSG.noData));
    } else if (d.items.length === 0) {
      frag.append(el("p", "empty", DMSG.noResult));
    } else {
      const ul = el("ul", "entry-list");
      ul.setAttribute("aria-label", "사전 항목");
      for (const item of d.items) ul.append(buildEntryCard(item));
      frag.append(ul);
    }
  }
  body.replaceChildren(frag);
}

// 사전 검색 요청 (이전 요청은 끊고, 늦게 온 응답은 번호로 버림)
async function searchDictionary(rawQuery) {
  const d = state.dictionary;
  clearTimeout(d.timer);
  d.timer = null;
  const q = String(rawQuery).trim();

  // 같은 검색어 결과가 이미 보이거나 불러오는 중이면 다시 보내지 않음
  if (q === d.query && (d.status === "done" || d.status === "loading")) return;

  if (d.controller) d.controller.abort();
  const id = ++d.requestId;
  const controller = new AbortController();
  d.controller = controller;
  d.query = q;
  d.status = "loading";
  d.error = "";
  renderDictionary();

  // 10초 안에 응답이 없으면 연결 오류로 안내
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DICT_TIMEOUT_MS);

  let data;
  try {
    const path = q ? "/api/dictionary?q=" + encodeURIComponent(q) : "/api/dictionary";
    data = await api(path, { signal: controller.signal });
  } catch (e) {
    clearTimeout(timer);
    if (id !== d.requestId) return;
    if (controller.signal.aborted && !timedOut) return;
    d.controller = null;
    d.status = "error";
    d.error = timedOut ? MSG.offline : e.message || MSG.badResponse;
    renderDictionary();
    return;
  }
  clearTimeout(timer);
  if (id !== d.requestId) return;
  d.controller = null;

  if (!data || !Array.isArray(data.items)) {
    d.status = "error";
    d.error = MSG.badResponse;
    renderDictionary();
    return;
  }
  d.status = "done";
  d.loaded = true;
  d.items = data.items;
  d.count = typeof data.count === "number" ? data.count : data.items.length;
  d.total = typeof data.total === "number" ? data.total : data.items.length;
  renderDictionary();
}

// 입력 후 250ms 동안 더 입력이 없으면 검색
function scheduleDictionarySearch() {
  const d = state.dictionary;
  clearTimeout(d.timer);
  d.timer = setTimeout(() => searchDictionary(d.input), DICT_DEBOUNCE_MS);
}

/* ===== 퀴즈 탭 ===== */

// 퀴즈 문구 (PRD·설계 문구 그대로, 결과 한마디는 서버 resultMessages에서만)
const QMSG = {
  intro: (n) => `사투리 뜻 맞히기, 한 판 ${n}문제예요.`,
  start: "퀴즈 시작",
  loading: "문제 준비 중…",
  band: "검증 전 데이터가 포함된 퀴즈입니다.",
  loadFail: "퀴즈를 불러오지 못했어요.",
  notEnough: "퀴즈를 만들 데이터가 부족해요.",
  correct: "정답이에요!",
  wrong: (answer) => `아쉬워요. 정답은 '${answer}'${ieyo(answer)}.`,
  next: "다음 문제",
  showResult: "결과 보기",
  again: "다시 하기",
  toNotes: "오답 노트 보기",
  noStorage: "이 브라우저에서는 오답 노트를 저장할 수 없어요.",
  noMessage: "결과 한마디를 불러오지 못했어요.",
  newQuiz: "새 퀴즈 시작",
  retryLabel: (n) => `오답 다시 풀기 · ${n}문제`,
  retryResult: "오답 다시 풀기 결과",
};

// "이에요/예요" 고르기 (QA Q-1): 끝의 공백·문장부호를 빼고 마지막 글자가 한글 음절이면 받침으로,
// 한글이 아니면(숫자·영문 등) 어느 쪽이든 어색하지 않은 "(이)에요"
function ieyo(word) {
  const trimmed = String(word).replace(/[\s.,!?…~'"()\[\]·]+$/u, "");
  const code = trimmed.codePointAt(trimmed.length - 1);
  if (code === undefined || code < 0xac00 || code > 0xd7a3) return "(이)에요";
  return (code - 0xac00) % 28 === 0 ? "예요" : "이에요";
}

// 다시 풀기 ids가 맞지 않을 때의 서버 오류 코드 (같은 ids로 다시 시도해도 소용없음, QA Q-2)
const QUIZ_IDS_ERRORS = ["BAD_IDS", "QUIZ_ITEMS_NOT_FOUND"];

// 오답 노트 localStorage 키 (형식이 바뀌면 v2로 새 키)
const NOTES_KEY = "mokpo-dialect.wrongNotes.v1";

// 퀴즈 요청 제한 시간 (사전 요청과 같게)
const QUIZ_TIMEOUT_MS = 10000;

// 퀴즈·오답 노트 상태 (state에 붙임)
state.health = { total: null, verifiedCount: null }; // GET /api/health 값 (시작 화면 문제 수·경고 띠)
state.quiz = {
  phase: "start", // "start" | "loading" | "play" | "result" | "error"
  mode: "normal", // "normal" | "retry"(오답 다시 풀기, 4-4에서 사용)
  retryIds: null, // 다시 풀기 때 보낸 entryId 목록 (다시 시도용)
  error: "",
  errorCode: "",
  questions: [], // 서버 questions 그대로
  includesUnverified: false,
  resultMessages: [],
  index: 0, // 지금 문제 번호(0부터)
  picked: null, // 지금 문제에서 고른 보기 번호, null = 아직
  score: 0,
  saveFailed: false, // 이번 답을 오답 노트에 저장하지 못함
  requestId: 0,
  controller: null,
};
state.notes = { storageOk: true, items: [] };

/* --- 오답 노트 저장 (localStorage) --- */

// 저장 가능 여부: 시험 키를 썼다 지워 본다
function checkStorage() {
  try {
    const k = NOTES_KEY + ".test";
    localStorage.setItem(k, "1");
    localStorage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

// 오답 노트 읽기: 깨졌거나 배열이 아니면 빈 목록, entryId·prompt·answer가 문자열인 항목만
function readNotes() {
  try {
    const data = JSON.parse(localStorage.getItem(NOTES_KEY) || "[]");
    if (!Array.isArray(data)) return [];
    const seen = new Set();
    return data.filter((n) => {
      if (!n || typeof n !== "object" || typeof n.entryId !== "string" || typeof n.prompt !== "string" || typeof n.answer !== "string") return false;
      if (!n.entryId || seen.has(n.entryId)) return false;
      seen.add(n.entryId);
      return true;
    });
  } catch {
    return [];
  }
}

// 답할 때마다 저장: 틀리면 같은 entryId를 지우고 맨 앞에, 맞히면 같은 entryId를 뺀다. 실패하면 false
function recordAnswer(q, pickedIndex) {
  if (!state.notes.storageOk) return false;
  try {
    const items = readNotes().filter((n) => n.entryId !== q.entryId);
    if (pickedIndex !== q.answerIndex) {
      items.unshift({
        entryId: q.entryId,
        prompt: q.prompt,
        question: q.question,
        myAnswer: q.choices[pickedIndex],
        answer: q.choices[q.answerIndex],
        explanation: q.explanation || "",
        verified: q.verified === true,
        wrongAt: new Date().toISOString(),
      });
    }
    localStorage.setItem(NOTES_KEY, JSON.stringify(items));
    state.notes.items = items;
    return true;
  } catch {
    return false;
  }
}

/* --- 퀴즈 데이터 --- */

// 서버 문제 모양 확인: 보기 4개(문자열), answerIndex 0~3, entryId·prompt 문자열
function validQuestion(q) {
  return (
    q &&
    typeof q.entryId === "string" &&
    typeof q.prompt === "string" &&
    Array.isArray(q.choices) &&
    q.choices.length === 4 &&
    q.choices.every((c) => typeof c === "string") &&
    Number.isInteger(q.answerIndex) &&
    q.answerIndex >= 0 &&
    q.answerIndex < 4
  );
}

// 결과 한마디 고르기: score10 = round(맞힌 수×10÷문제 수), minScore ≤ score10 ≤ maxScore (없으면 null)
function pickResultMessage(score, total, messages) {
  if (!total || !Array.isArray(messages)) return null;
  const score10 = Math.round((score * 10) / total);
  return (
    messages.find(
      (m) => m && typeof m.text === "string" && m.text && typeof m.minScore === "number" && typeof m.maxScore === "number" && m.minScore <= score10 && score10 <= m.maxScore,
    ) || null
  );
}

// 시작 화면에 보일 한 판 문제 수 (health 기준, 모르면 10)
function plannedCount() {
  const h = state.health;
  if (typeof h.total !== "number") return 10;
  if (typeof h.verifiedCount === "number" && h.verifiedCount >= 10) return 10;
  return Math.min(10, h.total);
}

// 검증 전 데이터 경고 띠 (아이콘 + 글자 + 배경, 색만으로 구분하지 않음)
function quizBand() {
  const band = el("p", "q-band");
  const icon = el("span", "q-band__icon", "!");
  icon.setAttribute("aria-hidden", "true");
  band.append(icon, el("span", null, QMSG.band));
  return band;
}

/* --- 퀴즈 그리기 --- */

// 시작 화면 (loading이면 시작 버튼만 잠그고 글자를 바꿈)
function buildQuizStart(loading) {
  const frag = document.createDocumentFragment();
  const h = state.health;
  // 새 판 기준: 검증 항목이 10개 미만이면 검증 전 데이터가 섞임
  if (typeof h.verifiedCount === "number" && h.verifiedCount < 10) frag.append(quizBand());
  frag.append(el("p", "q-intro", QMSG.intro(plannedCount())));
  if (!state.notes.storageOk) frag.append(notice(QMSG.noStorage, false));
  const btn = el("button", "btn btn--primary q-main-btn", loading ? QMSG.loading : QMSG.start);
  btn.type = "button";
  btn.id = "q-start";
  if (loading) btn.setAttribute("aria-disabled", "true");
  frag.append(btn);
  return frag;
}

// 오류 화면: 데이터 부족(422)은 서버 문구만, 그 밖은 "불러오지 못했어요" + 서버 문구 + 다시 시도.
// 다시 풀기 ids 오류(400·404)는 다시 시도 대신 "새 퀴즈 시작"(+ 다시 풀기였으면 "오답 노트 보기")
function buildQuizError() {
  const q = state.quiz;
  const block = el("div", "notice-block");
  let box;
  if (q.errorCode === "NOT_ENOUGH_DATA") {
    box = notice(q.error || QMSG.notEnough, true);
  } else {
    box = notice(QMSG.loadFail, true);
    if (q.error) box.querySelector("p").append(document.createElement("br"), q.error);
  }
  box.setAttribute("role", "alert");
  block.append(box);
  if (QUIZ_IDS_ERRORS.includes(q.errorCode)) {
    const actions = el("div", "q-actions");
    const fresh = el("button", "btn btn--primary", QMSG.newQuiz);
    fresh.type = "button";
    fresh.id = "q-again";
    actions.append(fresh);
    if (q.mode === "retry") {
      const notes = el("button", "btn", QMSG.toNotes);
      notes.type = "button";
      notes.id = "q-to-notes";
      actions.append(notes);
    }
    block.append(actions);
  } else if (q.errorCode !== "NOT_ENOUGH_DATA") {
    const retry = el("button", "btn", "다시 시도");
    retry.type = "button";
    retry.id = "q-retry";
    block.append(retry);
  }
  return block;
}

// 문제 화면: 띠, 진행, 질문·사투리·배지, 보기 4개, 피드백(role=status), 다음 버튼
function buildQuizPlay() {
  const s = state.quiz;
  const q = s.questions[s.index];
  const total = s.questions.length;
  const frag = document.createDocumentFragment();

  if (s.includesUnverified) frag.append(quizBand());
  if (s.mode === "retry") frag.append(el("p", "q-mode muted small", QMSG.retryLabel(total)));

  // 진행: "3 / 10" + progress
  const prog = el("div", "q-progress");
  const label = el("p", "q-progress__text");
  label.append(el("span", "sr-only", "문제 "), `${s.index + 1} / ${total}`);
  const bar = document.createElement("progress");
  bar.max = total;
  bar.value = s.index + 1;
  bar.setAttribute("aria-label", "진행");
  prog.append(label, bar);
  frag.append(prog);

  // 질문 문장(서버 question 그대로) + 사투리(h3, 문제 바뀔 때 포커스)
  frag.append(el("p", "q-question muted", q.question || "이 사투리의 뜻은?"));
  const head = el("div", "q-head");
  const prompt = el("h3", "q-prompt", q.prompt);
  prompt.id = "q-prompt";
  prompt.tabIndex = -1;
  head.append(prompt, verifiedBadge(q.verified === true));
  frag.append(head);

  // 보기 4개
  const ol = el("ol", "q-choices");
  ol.setAttribute("aria-label", "보기");
  q.choices.forEach((choice, i) => {
    const li = el("li");
    const btn = el("button", "q-choice");
    btn.type = "button";
    btn.dataset.index = String(i);
    const num = el("span", "q-choice__num", String(i + 1));
    num.setAttribute("aria-hidden", "true");
    btn.append(num, el("span", "q-choice__text", choice), el("span", "q-choice__mark"));
    li.append(btn);
    ol.append(li);
  });
  frag.append(ol);

  // 피드백 자리 (처음부터 있어야 스크린 리더가 바뀐 내용을 읽음)
  const fb = el("div", "q-feedback");
  fb.id = "q-feedback";
  fb.setAttribute("role", "status");
  frag.append(fb);

  // 다음 문제 / 결과 보기 (답한 뒤 보임)
  const next = el("button", "btn btn--primary q-main-btn", s.index + 1 < total ? QMSG.next : QMSG.showResult);
  next.type = "button";
  next.id = "q-next";
  next.hidden = true;
  frag.append(next);
  return frag;
}

// 답한 뒤 모습을 그 자리에서 갱신: 보기 잠금(aria-disabled), ✓ 정답 / ✗ 내 답 글자, 피드백, 다음 버튼
function paintAnswer() {
  const s = state.quiz;
  if (s.phase !== "play" || s.picked === null) return;
  const q = s.questions[s.index];
  for (const btn of document.querySelectorAll("#q-body .q-choice")) {
    const i = Number(btn.dataset.index);
    btn.setAttribute("aria-disabled", "true");
    const mark = btn.querySelector(".q-choice__mark");
    btn.classList.toggle("is-correct", i === q.answerIndex);
    btn.classList.toggle("is-wrong", i === s.picked && i !== q.answerIndex);
    if (i === q.answerIndex) mark.textContent = "✓ 정답";
    else if (i === s.picked) mark.textContent = "✗ 내 답";
    else mark.textContent = "";
  }
  const fb = document.getElementById("q-feedback");
  const ok = s.picked === q.answerIndex;
  const frag = document.createDocumentFragment();
  frag.append(el("p", "q-feedback__title " + (ok ? "is-ok" : "is-bad"), ok ? QMSG.correct : QMSG.wrong(q.choices[q.answerIndex])));
  if (q.explanation) frag.append(el("p", null, q.explanation));
  if (s.saveFailed) frag.append(el("p", "muted small", QMSG.noStorage));
  fb.replaceChildren(frag);
  fb.classList.add("is-shown");
  document.getElementById("q-next").hidden = false;
}

// 결과 화면: 점수(h3, 포커스), 결과 한마디 + 표준어 뜻 + 검증 배지, 다시 하기·오답 노트 보기
function buildQuizResult() {
  const s = state.quiz;
  const total = s.questions.length;
  const frag = document.createDocumentFragment();
  if (s.includesUnverified) frag.append(quizBand());
  if (s.mode === "retry") frag.append(el("p", "q-mode muted small", QMSG.retryResult));

  const score = el("h3", "q-score", `${s.score} / ${total}`);
  score.id = "q-score";
  score.tabIndex = -1;
  score.prepend(el("span", "q-score__label", "점수 "));
  frag.append(score);

  const box = el("div", "card q-message");
  const msg = pickResultMessage(s.score, total, s.resultMessages);
  if (msg) {
    box.append(el("p", "q-message__text", msg.text));
    const std = el("p", "muted");
    std.append("표준어: " + (typeof msg.standard === "string" ? msg.standard : ""));
    box.append(std, verifiedBadge(msg.verified === true));
  } else {
    box.append(el("p", "muted", QMSG.noMessage));
  }
  frag.append(box);

  const actions = el("div", "q-actions");
  // 다시 풀기 판에서 "다시 하기"는 헷갈리므로(같은 오답을 또 푸는지) "새 퀴즈 시작"으로
  const again = el("button", "btn btn--primary", s.mode === "retry" ? QMSG.newQuiz : QMSG.again);
  again.type = "button";
  again.id = "q-again";
  const notes = el("button", "btn", QMSG.toNotes);
  notes.type = "button";
  notes.id = "q-to-notes";
  actions.append(again, notes);
  frag.append(actions);
  return frag;
}

// 퀴즈 탭 다시 그리기 (단계별로 q-body를 통째로 바꿈)
function renderQuiz() {
  const s = state.quiz;
  const body = document.getElementById("q-body");

  // 로딩: 시작 버튼이 화면에 있으면 다시 그리지 않고 잠금만 (포커스 유지)
  if (s.phase === "loading") {
    body.setAttribute("aria-busy", "true");
    const start = s.mode === "normal" ? document.getElementById("q-start") : null;
    if (start) {
      start.setAttribute("aria-disabled", "true");
      start.textContent = QMSG.loading;
    } else {
      body.replaceChildren(el("p", "empty", QMSG.loading));
    }
    return;
  }
  body.removeAttribute("aria-busy");

  if (s.phase === "start") body.replaceChildren(buildQuizStart(false));
  else if (s.phase === "error") body.replaceChildren(buildQuizError());
  else if (s.phase === "play") {
    body.replaceChildren(buildQuizPlay());
    paintAnswer();
  } else if (s.phase === "result") body.replaceChildren(buildQuizResult());
}

/* --- 퀴즈 흐름 --- */

// 문제 받아 오기: ids가 있으면 다시 풀기. 늦게 온 응답은 번호로 버림
async function startQuiz(ids) {
  const s = state.quiz;
  if (s.phase === "loading") return; // 중복 요청 무시
  if (s.controller) s.controller.abort();
  const id = ++s.requestId;
  const controller = new AbortController();
  s.controller = controller;
  s.mode = ids && ids.length ? "retry" : "normal";
  s.retryIds = s.mode === "retry" ? ids.slice(0, 10) : null;
  s.phase = "loading";
  s.error = "";
  s.errorCode = "";
  // 시작 버튼이 없으면(결과 화면 등) 포커스를 패널 제목으로 옮겨 잃지 않게
  const hadStart = s.mode === "normal" && Boolean(document.getElementById("q-start"));
  renderQuiz();
  if (!hadStart) document.getElementById("h-quiz").focus();

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, QUIZ_TIMEOUT_MS);

  let data;
  try {
    const path = s.retryIds ? "/api/quiz?ids=" + encodeURIComponent(s.retryIds.join(",")) : "/api/quiz";
    data = await api(path, { signal: controller.signal });
  } catch (e) {
    clearTimeout(timer);
    if (id !== s.requestId) return;
    if (controller.signal.aborted && !timedOut) return;
    s.controller = null;
    s.phase = "error";
    s.errorCode = timedOut ? "TIMEOUT" : e.code || "";
    s.error = timedOut ? MSG.offline : e.message || MSG.badResponse;
    renderQuiz();
    const firstBtn = document.querySelector("#q-body button");
    if (firstBtn) firstBtn.focus();
    else document.getElementById("h-quiz").focus();
    return;
  }
  clearTimeout(timer);
  if (id !== s.requestId) return;
  s.controller = null;

  // 응답 모양이 맞지 않으면 오류 화면
  if (!data || !Array.isArray(data.questions) || data.questions.length === 0 || !data.questions.every(validQuestion)) {
    s.phase = "error";
    s.errorCode = "BAD_RESPONSE";
    s.error = MSG.badResponse;
    renderQuiz();
    document.getElementById("q-retry").focus();
    return;
  }
  s.questions = data.questions;
  s.includesUnverified = data.includesUnverified === true;
  s.resultMessages = Array.isArray(data.resultMessages) ? data.resultMessages : [];
  s.index = 0;
  s.picked = null;
  s.score = 0;
  s.saveFailed = false;
  s.phase = "play";
  renderQuiz();
  document.getElementById("q-prompt").focus();
}

// 보기 고르기: 한 번만, 점수·오답 노트 저장 후 그 자리 갱신, 포커스는 다음 버튼으로
function pickChoice(index) {
  const s = state.quiz;
  if (s.phase !== "play" || s.picked !== null) return;
  const q = s.questions[s.index];
  s.picked = index;
  if (index === q.answerIndex) s.score += 1;
  s.saveFailed = !recordAnswer(q, index);
  paintAnswer();
  document.getElementById("q-next").focus();
}

// 다음 문제 또는 결과
function nextQuestion() {
  const s = state.quiz;
  if (s.phase !== "play" || s.picked === null) return;
  if (s.index + 1 < s.questions.length) {
    s.index += 1;
    s.picked = null;
    s.saveFailed = false;
    renderQuiz();
    document.getElementById("q-prompt").focus();
  } else {
    s.phase = "result";
    renderQuiz();
    document.getElementById("q-score").focus();
  }
}

// 퀴즈 탭 이벤트 (q-body 안 버튼은 다시 그려지므로 위임)
function bindQuizEvents() {
  document.getElementById("q-body").addEventListener("click", (e) => {
    const s = state.quiz;
    const choice = e.target.closest(".q-choice");
    if (choice) {
      if (choice.getAttribute("aria-disabled") === "true") return;
      pickChoice(Number(choice.dataset.index));
      return;
    }
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.id === "q-start") startQuiz();
    else if (btn.id === "q-retry") startQuiz(s.retryIds);
    else if (btn.id === "q-next") nextQuestion();
    else if (btn.id === "q-again") startQuiz();
    else if (btn.id === "q-to-notes") showTab("notes");
  });
}

/* ===== 오답 노트 탭 ===== */

// 오답 노트 문구 (PRD·설계 문구 그대로)
const NMSG = {
  empty: "아직 틀린 문제가 없어요.",
  toQuiz: "퀴즈 풀러 가기",
  noStorage: "이 브라우저에서는 오답 노트를 저장할 수 없어요. (사생활 보호 모드 등)",
  count: (n) => `틀린 문제 ${n}개`,
  retry: (n) => `다시 풀기 (${n}문제)`,
  limit: "다시 풀기는 최근 10개만 풀어요.",
  clear: "오답 노트 비우기",
  confirmClear: "오답 노트를 모두 지울까요? 되돌릴 수 없어요.",
  cleared: "오답 노트를 비웠어요.",
  removed: (p) => `오답 노트에서 '${p}' 문제를 지웠어요.`,
  remove: "지우기",
  saveFail: "오답 노트를 바꾸지 못했어요. 새로고침한 뒤 다시 시도해 주세요.",
};

// 다시 풀기 최대 문제 수 (서버 ids 최대 10개)
const RETRY_MAX = 10;

// localStorage에서 다시 읽어 state에 넣기 (저장 불가면 빈 목록)
function loadNotes() {
  state.notes.items = state.notes.storageOk ? readNotes() : [];
}

// 오답 목록 저장 (실패하면 false)
function writeNotes(items) {
  try {
    if (items.length) localStorage.setItem(NOTES_KEY, JSON.stringify(items));
    else localStorage.removeItem(NOTES_KEY);
    state.notes.items = items;
    return true;
  } catch {
    return false;
  }
}

// 틀린 때 표시: "12월 15일 18:03" (날짜가 깨졌으면 빈 문자열)
function formatWrongAt(iso) {
  if (typeof iso !== "string") return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 오답 카드 한 장: 사투리(h3)+검증 배지 / ✗ 내 답 / ✓ 정답 / 설명 / 틀린 때 / 지우기
function buildNoteCard(n) {
  const li = el("li", "card n-card");
  const head = el("div", "card__head");
  head.append(el("h3", "card__title n-prompt", n.prompt), verifiedBadge(n.verified === true));
  li.append(head);

  // 내 답·정답: 기호는 aria-hidden, 글자로 구분
  const rows = el("dl", "n-rows");
  const addRow = (cls, mark, label, value) => {
    const dt = el("dt", "n-row__label " + cls);
    const icon = el("span", null, mark + " ");
    icon.setAttribute("aria-hidden", "true");
    dt.append(icon, label);
    rows.append(dt, el("dd", "n-row__value", value));
  };
  if (typeof n.myAnswer === "string" && n.myAnswer) addRow("is-bad", "✗", "내 답", n.myAnswer);
  addRow("is-ok", "✓", "정답", n.answer);
  li.append(rows);

  if (typeof n.explanation === "string" && n.explanation) li.append(el("p", "n-expl", n.explanation));

  const foot = el("div", "n-foot");
  const when = formatWrongAt(n.wrongAt);
  foot.append(el("p", "muted small", when ? "틀린 때: " + when : ""));
  const del = el("button", "btn n-remove", NMSG.remove);
  del.type = "button";
  del.dataset.entryId = n.entryId;
  del.setAttribute("aria-label", `${n.prompt} ${NMSG.remove}`);
  foot.append(del);
  li.append(foot);
  return li;
}

// 오답 노트 탭 다시 그리기: 저장 불가 / 빈 상태 / 개수·버튼 줄·목록
function renderNotes() {
  const body = document.getElementById("n-body");
  if (!state.notes.storageOk) {
    body.replaceChildren(notice(NMSG.noStorage, false));
    return;
  }
  const items = state.notes.items;
  if (!items.length) {
    const block = el("div", "notice-block");
    block.append(el("p", "empty", NMSG.empty));
    const go = el("button", "btn btn--primary", NMSG.toQuiz);
    go.type = "button";
    go.id = "n-to-quiz";
    block.append(go);
    body.replaceChildren(block);
    return;
  }

  const frag = document.createDocumentFragment();
  frag.append(el("p", "n-count", NMSG.count(items.length)));

  const actions = el("div", "q-actions n-actions");
  const retry = el("button", "btn btn--primary", NMSG.retry(Math.min(RETRY_MAX, items.length)));
  retry.type = "button";
  retry.id = "n-retry";
  const clear = el("button", "btn btn--danger", NMSG.clear);
  clear.type = "button";
  clear.id = "n-clear";
  actions.append(retry, clear);
  frag.append(actions);
  if (items.length > RETRY_MAX) frag.append(el("p", "muted small n-limit", NMSG.limit));

  const ul = el("ul", "n-list");
  ul.setAttribute("aria-label", "틀린 문제 목록");
  for (const n of items) ul.append(buildNoteCard(n));
  frag.append(ul);
  body.replaceChildren(frag);
}

// 다시 풀기: 최신 10개 entryId로 퀴즈 탭에서 바로 시작 (시작 화면 건너뜀)
function retryNotes() {
  loadNotes();
  const ids = state.notes.items.slice(0, RETRY_MAX).map((n) => n.entryId);
  if (!ids.length) {
    renderNotes();
    return;
  }
  showTab("quiz");
  startQuiz(ids);
}

// 항목 하나 지우기: 다시 그린 뒤 같은 자리(없으면 앞) 카드의 지우기 버튼, 목록이 비면 제목으로 포커스
function removeNote(entryId) {
  loadNotes();
  const before = state.notes.items;
  const idx = before.findIndex((n) => n.entryId === entryId);
  if (idx < 0) {
    renderNotes();
    return;
  }
  const removed = before[idx];
  const status = document.getElementById("n-status");
  if (!writeNotes(before.filter((n) => n.entryId !== entryId))) {
    status.textContent = NMSG.saveFail;
    return;
  }
  renderNotes();
  status.textContent = NMSG.removed(removed.prompt);
  const buttons = document.querySelectorAll("#n-body .n-remove");
  if (buttons.length) buttons[Math.min(idx, buttons.length - 1)].focus();
  else document.getElementById("h-notes").focus();
}

// 전체 비우기: 브라우저 확인창(키보드·스크린 리더 지원) 후 삭제, 포커스는 제목으로
function clearNotes() {
  if (!window.confirm(NMSG.confirmClear)) return;
  const status = document.getElementById("n-status");
  if (!writeNotes([])) {
    status.textContent = NMSG.saveFail;
    return;
  }
  renderNotes();
  status.textContent = NMSG.cleared;
  document.getElementById("h-notes").focus();
}

// 오답 노트 탭 이벤트 (n-body 안 버튼은 다시 그려지므로 위임)
function bindNotesEvents() {
  document.getElementById("n-body").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.id === "n-retry") retryNotes();
    else if (btn.id === "n-clear") clearNotes();
    else if (btn.id === "n-to-quiz") showTab("quiz");
    else if (btn.classList.contains("n-remove")) removeNote(btn.dataset.entryId);
  });
}

/* ===== 시작 ===== */

// 서버 상태 확인: ai가 false면 AI 카드에 처음부터 안내 (실패해도 앱은 계속)
async function loadHealth() {
  try {
    const data = await api("/api/health");
    state.aiAvailable = typeof data.ai === "boolean" ? data.ai : null;
    // 퀴즈 시작 화면용: 항목 수·검증 항목 수
    if (typeof data.total === "number") state.health.total = data.total;
    if (typeof data.verifiedCount === "number") state.health.verifiedCount = data.verifiedCount;
    if (state.quiz.phase === "start") {
      const hadFocus = document.activeElement && document.activeElement.id === "q-start";
      renderQuiz();
      if (hadFocus) document.getElementById("q-start").focus();
    }
  } catch {
    state.aiAvailable = null;
  }
  const t = state.translate;
  if (state.aiAvailable === false && t.ai.status === "idle") {
    t.ai = aiIdleState();
    renderAiCard();
  }
}

// 이벤트 연결
function bindEvents() {
  // 탭 버튼
  document.querySelector(".tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab");
    if (btn) showTab(btn.dataset.tab);
  });

  // 주소 #hash가 바뀌면 해당 탭 (포커스는 옮기지 않음)
  window.addEventListener("hashchange", () => {
    showTab(location.hash.slice(1), { focus: false });
  });

  // 방향 선택
  document.getElementById("t-form").addEventListener("change", (e) => {
    if (e.target.name === "direction") state.translate.direction = e.target.value;
  });

  // 입력: 글자 수만 갱신 (입력 오류는 고치기 시작하면 지움)
  document.getElementById("t-input").addEventListener("input", (e) => {
    const t = state.translate;
    t.text = e.target.value;
    if (t.inputError && !validateText(t.text)) t.inputError = "";
    renderInput();
  });

  // 번역 (폼 제출: 버튼 클릭·Enter 모두)
  document.getElementById("t-form").addEventListener("submit", (e) => {
    e.preventDefault();
    runTranslate();
  });

  // 결과 카드: 다시 시도 버튼, 하이라이트 누름
  const dictBody = document.getElementById("t-dict-body");
  dictBody.addEventListener("click", (e) => {
    if (e.target.closest("#t-retry")) {
      // 다시 그리면 "다시 시도" 버튼이 사라지므로 포커스를 번역 버튼으로 옮김
      runTranslate();
      document.getElementById("t-submit").focus();
      return;
    }
    const hl = e.target.closest(".hl-btn");
    if (!hl) return;
    state.translate.activeChange = Number(hl.dataset.change);
    applyActiveChange();
    const item = document.getElementById("chg-" + hl.dataset.change);
    if (item) item.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  });

  // 하이라이트에 포커스가 오면 해당 설명 항목 강조
  dictBody.addEventListener("focusin", (e) => {
    const hl = e.target.closest(".hl-btn");
    if (!hl) return;
    state.translate.activeChange = Number(hl.dataset.change);
    applyActiveChange();
  });

  // 사전 검색창: 입력하면 디바운스 검색
  document.getElementById("d-q").addEventListener("input", (e) => {
    state.dictionary.input = e.target.value;
    scheduleDictionarySearch();
  });

  // 사전 검색 폼 제출(Enter·검색 버튼): 바로 검색
  document.getElementById("d-form").addEventListener("submit", (e) => {
    e.preventDefault();
    state.dictionary.input = document.getElementById("d-q").value;
    searchDictionary(state.dictionary.input);
  });

  // 사전 오류의 다시 시도: 같은 검색어로 다시 요청, 포커스는 검색창으로
  document.getElementById("d-body").addEventListener("click", (e) => {
    if (!e.target.closest("#d-retry")) return;
    const d = state.dictionary;
    d.status = "idle";
    document.getElementById("d-q").focus();
    searchDictionary(d.input);
  });
}

// 첫 화면: 주소 #hash의 탭(없으면 번역), 번역 탭 빈 상태, 서버 상태 확인
function init() {
  const checked = document.querySelector('input[name="direction"]:checked');
  state.translate.direction = checked ? checked.value : "d2s";
  state.translate.text = document.getElementById("t-input").value;
  state.dictionary.input = document.getElementById("d-q").value;
  state.notes.storageOk = checkStorage();
  if (state.notes.storageOk) state.notes.items = readNotes();
  bindEvents();
  bindQuizEvents();
  bindNotesEvents();
  renderQuiz();
  showTab(location.hash.slice(1) || "translate", { focus: false });
  renderTranslate();
  loadHealth();
}

init();
