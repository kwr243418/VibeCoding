// 작성: 2026-12-15 18:15 (4-1단계: 공통 틀 + 번역 탭) / 수정: 2026-12-15 18:49 (QA D-3 포커스 유지·aria-disabled, D-4 서버와 같은 입력 정리·입력 오류 위치, D-5 NFC 글자 수, 사전 결과 안내 한 줄) / 수정: 2026-12-15 18:57 (QA N-1 로딩 중 다른 문장·방향 재제출 허용·사전 요청 10초 제한, N-2 ZWJ·ZWNJ 유지·글자 수를 정리 후 기준으로)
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
}

// 첫 화면: 주소 #hash의 탭(없으면 번역), 번역 탭 빈 상태, 서버 상태 확인
function init() {
  const checked = document.querySelector('input[name="direction"]:checked');
  state.translate.direction = checked ? checked.value : "d2s";
  state.translate.text = document.getElementById("t-input").value;
  bindEvents();
  showTab(location.hash.slice(1) || "translate", { focus: false });
  renderTranslate();
  loadHealth();
}

init();
