// 작성: 2026-12-15 18:18 / 수정: 2026-12-15 18:50 (D-1 어미 뒤 존댓말 "요" 경계 인정, D-4 제로폭 문자 제거) / 수정: 2026-12-15 18:57 (N-2 제로폭 제거 범위에서 ZWNJ·ZWJ 제외, 이모지 결합 보존) / 수정: 2026-12-15 18:58 (N-3 AI가 낮춘 verified:false를 서버가 true로 덮어쓰지 않게)
// 사전 기반 양방향 치환 + 번역 요청 처리 (PRD_step2 6장·7.1~7.4, backend.md 4장)
const { ApiError } = require("./http");

// type별 match 기본값
const DEFAULT_MATCH = { word: "start", ending: "end", interjection: "whole" };
const MAX_CHAIN = 3; // 어미 연쇄로 이어 볼 최대 어미 수
const POLITE = "요"; // end 어미 뒤에 붙어도 경계로 인정하는 존댓말 조각(바꾸지 않음)

// AI 공개 오류 코드와 기본 문구 (ai 모듈이 message를 주면 그것을 쓴다)
const AI_PUBLIC_CODES = ["AI_NO_KEY", "AI_RATE_LIMITED", "AI_TIMEOUT", "AI_UNAVAILABLE", "AI_BAD_OUTPUT"];
const AI_DEFAULT_MESSAGE = "AI 번역을 지금 쓸 수 없어요. 사전 기반 결과를 확인해 주세요.";
const AI_MESSAGES = {
  AI_NO_KEY: "AI 번역을 지금 쓸 수 없어요(API 키 미설정). 사전 기반 결과를 확인해 주세요.",
  AI_TIMEOUT: "AI 응답이 너무 오래 걸려요. 사전 기반 결과를 확인해 주세요.",
  AI_UNAVAILABLE: AI_DEFAULT_MESSAGE,
};

// 어절 안 글자(한글·영문·숫자)인지. 그 밖의 글자·공백·문자열 처음·끝(i가 범위 밖)은 어절 경계
const isWordChar = (c) => /[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9]/.test(c);
const isHangul = (c) => /[가-힣]/.test(c);
const isBoundaryAt = (text, i) => i < 0 || i >= text.length || !isWordChar(text[i]);

// 방향별 키 목록 만들기: 첫 글자별로 묶고, 묶음 안은 긴 키 → verified → 데이터 순서
function buildMatchers(entries) {
  const d2s = [];
  const s2dByStd = new Map();
  entries.forEach((e, order) => {
    const match = e.match || DEFAULT_MATCH[e.type];
    for (const k of [e.dialect, ...(e.aliases || [])]) d2s.push({ key: k, replacement: e.standard, entry: e, match, order });
    // s2d: reversible이 false가 아닌 항목만, 같은 표준어면 verified 우선 → id 앞선 것
    if (e.reversible !== false) {
      const prev = s2dByStd.get(e.standard);
      const better = !prev || (e.verified === true && prev.entry.verified !== true) || (e.verified === prev.entry.verified && e.id < prev.entry.id);
      if (better) s2dByStd.set(e.standard, { key: e.standard, replacement: e.dialect, entry: e, match, order });
    }
  });
  return { d2s: group(d2s), s2d: group([...s2dByStd.values()]) };
}

// 첫 글자별 묶음 + 정렬
function group(keys) {
  const map = new Map();
  for (const k of keys) {
    const c = k.key[0];
    if (!map.has(c)) map.set(c, []);
    map.get(c).push(k);
  }
  for (const arr of map.values()) {
    arr.sort((a, b) => b.key.length - a.key.length || (b.entry.verified === true) - (a.entry.verified === true) || a.order - b.order);
  }
  return map;
}

// end 어미 키 k가 after에서 끝날 때 경계로 볼지: 어절 경계, 또는 존댓말 조각 "요" + 어절 경계(D-1, 사용자 결정)
// "요"는 바꾸지 않고 그대로 둔다. 바뀐 말이 이미 "요"로 끝나면(라우→요 등) "요요"가 되므로 인정하지 않는다
function endBoundaryOk(text, after, k) {
  if (isBoundaryAt(text, after)) return true;
  return text[after] === POLITE && isBoundaryAt(text, after + 1) && !k.replacement.endsWith(POLITE);
}

// 위치 j에서 시작하는 end 어미 키가 있고, 그 어미가 어절 경계(또는 "요"+경계)에서 끝나는지(어미 연쇄 허용, 사용자 결정)
function endChainOk(text, j, map, depth) {
  if (depth > MAX_CHAIN || j >= text.length || !isHangul(text[j - 1])) return false;
  for (const k of map.get(text[j]) || []) {
    if (k.match !== "end" || !text.startsWith(k.key, j)) continue;
    const after = j + k.key.length;
    if (endBoundaryOk(text, after, k) || endChainOk(text, after, map, depth + 1)) return true;
  }
  return false;
}

// 경계 규칙: start = 앞이 경계, end = 앞에 한글·뒤가 경계 또는 "요"+경계(또는 다른 end 어미가 이어져 경계로 끝남), whole = 앞뒤 경계, any = 제한 없음
function boundaryOk(text, i, k, map) {
  const after = i + k.key.length;
  const beforeB = isBoundaryAt(text, i - 1);
  const afterB = isBoundaryAt(text, after);
  switch (k.match) {
    case "start":
      return beforeB;
    case "end":
      return i > 0 && isHangul(text[i - 1]) && (endBoundaryOk(text, after, k) || endChainOk(text, after, map, 1));
    case "whole":
      return beforeB && afterB;
    default:
      return true;
  }
}

// 사전 치환: 왼쪽에서 오른쪽으로 한 번 훑기, 같은 위치는 긴 키 우선, 바꾼 결과는 다시 훑지 않음
function dictTranslate(text, direction, matchers) {
  const map = matchers[direction];
  const segments = [];
  const changes = new Map(); // entryId → change (처음 나온 순서)
  let plain = "";
  let out = "";
  let i = 0;
  while (i < text.length) {
    let hit = null;
    for (const k of map.get(text[i]) || []) {
      if (text.startsWith(k.key, i) && boundaryOk(text, i, k, map)) {
        hit = k;
        break;
      }
    }
    if (!hit) {
      plain += text[i];
      i += 1;
      continue;
    }
    if (plain) segments.push({ text: plain, changed: false });
    plain = "";
    const e = hit.entry;
    segments.push({ text: hit.replacement, changed: true, from: hit.key, entryId: e.id });
    out += hit.replacement;
    const c = changes.get(e.id);
    if (c) c.count += 1;
    else {
      changes.set(e.id, {
        entryId: e.id,
        from: hit.key,
        to: hit.replacement,
        type: e.type,
        explanation: e.explanation,
        verified: e.verified === true,
        note: e.note,
        count: 1,
      });
    }
    i += hit.key.length;
  }
  if (plain) segments.push({ text: plain, changed: false });
  const found = changes.size > 0;
  return {
    text: segments.map((s) => s.text).join(""),
    found,
    segments: found ? segments : [{ text, changed: false }],
    changes: [...changes.values()],
  };
}

// 입력 검사: text(NFC, 줄바꿈·탭 외 제어 문자·제로폭 문자(ZWNJ·ZWJ 제외) 제거, 앞뒤 공백 제거, 1~200자), direction, useAI
function validateTranslateInput(body, maxChars) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "BAD_REQUEST", "요청 형식이 올바르지 않아요. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
  }
  if (typeof body.text !== "string") throw new ApiError(400, "BAD_REQUEST", "번역할 문장을 보내 주세요.");
  if (body.direction !== "d2s" && body.direction !== "s2d") throw new ApiError(400, "BAD_REQUEST", "번역 방향을 다시 골라 주세요.");
  if (body.useAI !== undefined && typeof body.useAI !== "boolean") throw new ApiError(400, "BAD_REQUEST", "요청 형식이 올바르지 않아요. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
  // eslint-disable-next-line no-control-regex
  const text = body.text.normalize("NFC").replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B\u200E\u200F\u2060\uFEFF]/g, "").trim();
  if (!text) throw new ApiError(400, "EMPTY_TEXT", "문장을 입력해 주세요.");
  if ([...text].length > maxChars) throw new ApiError(400, "TEXT_TOO_LONG", `${maxChars}자 이하로 입력해 주세요.`);
  return { text, direction: body.direction, useAI: body.useAI !== false };
}

// AI 모듈 오류를 공개 aiError로 바꾸기 (모르는 코드·버그는 AI_UNAVAILABLE + 기본 문구)
function toAiError(err) {
  const code = err && AI_PUBLIC_CODES.includes(err.code) ? err.code : "AI_UNAVAILABLE";
  const msg = code === err?.code && typeof err.message === "string" && err.message.trim() ? err.message : AI_MESSAGES[code] || AI_DEFAULT_MESSAGE;
  return { code, message: msg };
}

// AI 결과의 verified는 서버가 사전에서 다시 붙인다(AI가 true를 주장하지 못하게, AI가 낮춘 false는 유지)
function attachVerified(ai, entryById) {
  if (!Array.isArray(ai.changes)) return { ...ai, changes: [] };
  return {
    ...ai,
    changes: ai.changes.map((c) => {
      const entry = c && typeof c.entryId === "string" ? entryById.get(c.entryId) : null;
      return { ...c, entryId: entry ? entry.id : null, verified: entry ? entry.verified === true && c.verified !== false : false };
    }),
  };
}

// 번역 요청 처리. deps: { matchers, entries, entryById, apiKey, translateWithAI, signal, clientSignal, maxChars }
// 브라우저 연결이 끊겨 AI가 중단되면 null(응답하지 않음)
async function runTranslate(body, deps) {
  const { text, direction, useAI } = validateTranslateInput(body, deps.maxChars);
  const dictResult = dictTranslate(text, direction, deps.matchers);
  const result = { direction, dictResult, ai: null, aiError: null };
  if (!useAI) return result;
  if (!deps.apiKey) {
    result.aiError = { code: "AI_NO_KEY", message: AI_MESSAGES.AI_NO_KEY };
    return result;
  }
  if (typeof deps.translateWithAI !== "function") {
    result.aiError = { code: "AI_UNAVAILABLE", message: AI_DEFAULT_MESSAGE };
    return result;
  }
  try {
    const ai = await deps.translateWithAI(
      { text, direction, dictResult, entries: deps.entries },
      { apiKey: deps.apiKey, signal: deps.signal }
    );
    if (deps.clientSignal?.aborted) return null;
    if (!ai || typeof ai !== "object" || typeof ai.text !== "string" || !ai.text) {
      result.aiError = { code: "AI_BAD_OUTPUT", message: "AI 답 형식이 올바르지 않아요. 다시 시도해 주세요." };
    } else {
      result.ai = attachVerified(ai, deps.entryById);
    }
  } catch (err) {
    // 브라우저가 떠났으면 응답하지 않는다
    if (deps.clientSignal?.aborted) return null;
    // 연결은 살아 있는데 중단됐다면 서버 22초 안전망에 걸린 것 → 시간 초과
    if (err?.code === "AI_ABORTED" || err?.name === "AbortError" || err?.name === "TimeoutError") {
      result.aiError = { code: "AI_TIMEOUT", message: AI_MESSAGES.AI_TIMEOUT };
    } else {
      if (!AI_PUBLIC_CODES.includes(err?.code)) console.error("[translate] AI 모듈 예외:", err?.stack || err);
      else console.warn(`[translate] AI 실패 ${err.code}${err.detail ? ` (${err.detail})` : ""}`);
      result.aiError = toAiError(err);
    }
  }
  return result;
}

module.exports = { buildMatchers, dictTranslate, validateTranslateInput, runTranslate, toAiError, AI_PUBLIC_CODES };
