// 작성: 2026-12-15 18:15 (4-1단계: 공통 틀 + 번역 탭) / 수정: 2026-12-15 18:49 (QA D-3 포커스 유지·aria-disabled, D-4 서버와 같은 입력 정리·입력 오류 위치, D-5 NFC 글자 수, 사전 결과 안내 한 줄) / 수정: 2026-12-15 18:57 (QA N-1 로딩 중 다른 문장·방향 재제출 허용·사전 요청 10초 제한, N-2 ZWJ·ZWNJ 유지·글자 수를 정리 후 기준으로) / 수정: 2026-12-15 19:22 (4-2단계: 사전 탭 검색·목록·상태)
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

/* ===== 시작 ===== */

// 서버 상태 확인: ai가 false면 AI 카드에 처음부터 안내 (실패해도 앱은 계속)
async function loadHealth() {
  try {
    const data = await api("/api/health");
    state.aiAvailable = typeof data.ai === "boolean" ? data.ai : null;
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
  bindEvents();
  showTab(location.hash.slice(1) || "translate", { focus: false });
  renderTranslate();
  loadHealth();
}

init();
