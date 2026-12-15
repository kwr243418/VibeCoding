// 작성: 2026-12-15 18:14 / 수정: 2026-12-15 18:50 (D-6 사전 근거 판정에 가운데 표현·관련 항목 조합 인정, D-7 일반 Error의 내부 코드 변환) / 수정: 2026-12-15 18:58 (N-3 여러 항목을 묶은 사전 변경은 쓰인 항목이 모두 검증됐을 때만 verified)
// AI 문장 번역(PRD F1-4): 관련 사전 항목을 근거로 넣어 LLM에 번역을 맡기고, 출력을 서버가 다시 검사한다.
// 서버가 부르는 유일한 함수 translateWithAI를 내보낸다(PRD_step2 7.3 계약).
// 로그에는 모델·내부 코드·finish_reason·토큰 수만 남기고 입력 원문·키는 남기지 않는다.

const fs = require("node:fs");
const path = require("node:path");
const { chat: defaultChat, AiError } = require("./openrouter");
const { PRIMARY_MODEL, FALLBACK_MODEL, TIMEOUTS } = require("./models");

const PROMPT_VERSION = "translate_v1";
const LABEL = "AI 생성, 정확하지 않을 수 있음";
const MAX_RELATED = 15; // 프롬프트에 넣는 관련 사전 항목 최대 개수
const MAX_CHANGES = 20; // 모델 changes 최대 개수
const MAX_OUTPUT_CHARS = 400; // 번역문 최대 길이(입력 200자의 2배)

// ---------------------------------------------------------------------------
// 프롬프트 읽기: 시작 때 한 번 translate_v1.md의 ```system·```user 블록을 꺼낸다.
// 읽기 실패는 서버 시작(require) 때 바로 드러나게 예외를 그대로 던진다(결정 D6).
// 프롬프트 v1: 2단계 설계 그대로(사전 근거, 사전 밖 변경은 source "ai", <text> 구분자, few-shot 없음)
// ---------------------------------------------------------------------------
function loadPrompt(file) {
  const md = fs.readFileSync(file, "utf8");
  // 블록 끝은 줄 전체가 ``` 인 줄. 시스템 문구 중간의 "(```)"는 줄 끝이 아니므로 걸리지 않는다
  const pick = (name) => {
    const m = md.match(new RegExp("^```" + name + "\\r?\\n([\\s\\S]*?)\\r?\\n```[ \\t]*$", "m"));
    if (!m) throw new Error(`프롬프트 파일에 \`\`\`${name} 블록이 없어요: ${file}`);
    return m[1];
  };
  return { system: pick("system"), user: pick("user") };
}
const PROMPT = loadPrompt(path.join(__dirname, "prompts", `${PROMPT_VERSION}.md`));

// 자리표시자 채우기: 한 번만 훑으므로 채운 값 안의 {{...}}는 다시 바뀌지 않는다
function fillTemplate(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (all, key) => (key in values ? String(values[key]) : all));
}

// ---------------------------------------------------------------------------
// 공개 오류: 내부 코드 → 공개 코드 5개 + AI_ABORTED (PRD_step2 7.4)
// ---------------------------------------------------------------------------
const PUBLIC_ERRORS = {
  NO_API_KEY: ["AI_NO_KEY", 503, "AI 번역을 지금 쓸 수 없어요(API 키 미설정). 사전 기반 결과를 확인해 주세요."],
  DAILY_LIMIT: ["AI_RATE_LIMITED", 429, "오늘 쓸 수 있는 무료 AI 요청을 모두 썼어요. 매일 오전 9시에 다시 쓸 수 있어요. 사전 기반 결과는 그대로 볼 수 있어요."],
  RATE_LIMITED: ["AI_RATE_LIMITED", 429, "무료 AI 사용량이 몰려 있어요. 잠시 뒤 다시 시도해 주세요."],
  TIMEOUT: ["AI_TIMEOUT", 504, "AI 응답이 너무 오래 걸려요. 사전 기반 결과를 확인해 주세요."],
  NETWORK: ["AI_UNAVAILABLE", 502, "AI 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요."],
  UPSTREAM: ["AI_UNAVAILABLE", 502, "AI 서버에서 오류가 났어요. 다시 시도해 주세요."],
  AUTH: ["AI_UNAVAILABLE", 500, "AI 키 설정에 문제가 있어요. 사전 기반 결과를 확인해 주세요."],
  EMPTY_OUTPUT: ["AI_BAD_OUTPUT", 502, "AI가 답을 만들지 못했어요. 다시 시도해 주세요."],
  BAD_OUTPUT: ["AI_BAD_OUTPUT", 502, "AI 답 형식이 올바르지 않아요. 다시 시도해 주세요."],
  ABORTED: ["AI_ABORTED", 499, "요청이 취소됐어요."],
};
const UNKNOWN_ERROR = ["AI_UNAVAILABLE", 502, "AI 번역을 지금 쓸 수 없어요. 사전 기반 결과를 확인해 주세요."];

// 내부 오류를 화면용 공개 오류로 바꾼다(err.code 공개 코드, err.message 한국어, err.detail 내부 코드, err.status)
function toPublicError(internalCode) {
  const [code, status, message] = PUBLIC_ERRORS[internalCode] || UNKNOWN_ERROR;
  const err = new Error(message);
  err.name = "AiPublicError";
  err.code = code;
  err.status = status;
  err.detail = PUBLIC_ERRORS[internalCode] ? internalCode : "UNKNOWN";
  return err;
}

// 재시도·대체 없이 바로 끝내는 내부 코드
const NO_FALLBACK = new Set(["NO_API_KEY", "DAILY_LIMIT", "AUTH", "ABORTED"]);

// ---------------------------------------------------------------------------
// 입력 정리: NFC, 제어 문자 → 공백, <text>·</text> 문자열 제거, 공백 정리
// ---------------------------------------------------------------------------
function cleanText(s) {
  return String(s ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, " ")
    .replace(/<\s*\/?\s*text\s*>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 방향별 원문 쪽 표현(관련 항목 고르기용). d2s: dialect+aliases, s2d: standard(reversible !== false만)
function sourceKeys(entry, direction) {
  if (direction === "d2s") {
    return [entry.dialect, ...(Array.isArray(entry.aliases) ? entry.aliases : [])].filter((k) => typeof k === "string" && k);
  }
  if (entry.reversible === false) return [];
  return typeof entry.standard === "string" && entry.standard ? [entry.standard] : [];
}

// 방향별 결과 쪽 표현
function targetKey(entry, direction) {
  return direction === "d2s" ? entry.standard : entry.dialect;
}

// 관련 사전 항목 고르기(최대 15개): 사전 치환에 쓰인 항목 먼저, 그다음 원문 쪽 표현이 입력에 든 항목(긴 표현 먼저)
function selectRelatedEntries(text, direction, dictResult, entries) {
  const list = Array.isArray(entries) ? entries : [];
  const byId = new Map(list.map((e) => [e?.id, e]));
  const picked = new Map();
  const add = (e) => {
    if (e && typeof e.id === "string" && !picked.has(e.id) && picked.size < MAX_RELATED) picked.set(e.id, e);
  };
  // 1) 사전 치환 결과에 나온 항목(s2d에서 reversible:false는 빼는 규칙 유지)
  for (const ch of Array.isArray(dictResult?.changes) ? dictResult.changes : []) {
    const e = byId.get(ch?.entryId);
    if (e && sourceKeys(e, direction).length) add(e);
  }
  // 2) 원문 쪽 표현이 입력에 들어 있는 항목, 긴 표현부터(짧은 표현의 우연한 포함보다 우선)
  const candidates = [];
  for (const e of list) {
    if (!e || picked.has(e.id)) continue;
    const keys = sourceKeys(e, direction).filter((k) => text.includes(k.normalize("NFC")));
    if (keys.length) candidates.push({ e, len: Math.max(...keys.map((k) => k.length)) });
  }
  candidates.sort((a, b) => b.len - a.len);
  for (const c of candidates) add(c.e);
  return [...picked.values()];
}

// 프롬프트용 사전 항목 줄
function formatEntries(related) {
  if (!related.length) return "(관련 사전 항목 없음)";
  return related
    .map((e) => `- [${e.id}] 사투리: ${e.dialect} / 표준어: ${e.standard} / 종류: ${e.type} / 검증: ${e.verified === true ? "검증됨" : "검증 전"}`)
    .join("\n");
}

// 메시지 만들기
function buildMessages({ text, direction, dictText, related }) {
  const labels = direction === "d2s"
    ? { direction_label: "사투리 → 표준어", source_label: "목포 사투리", target_label: "표준어" }
    : { direction_label: "표준어 → 사투리", source_label: "표준어", target_label: "목포 사투리" };
  const values = { ...labels, dictionary_entries: formatEntries(related), dict_result: dictText || text, text };
  return [
    { role: "system", content: PROMPT.system },
    { role: "user", content: fillTemplate(PROMPT.user, values) },
  ];
}

// ---------------------------------------------------------------------------
// 출력 검증·정리(ai.md 4장 / PRD_step2 7.6). 모델 출력은 깨질 수 있다고 가정한다.
// ---------------------------------------------------------------------------
function extractJson(content) {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(content.slice(start, end + 1));
  } catch {
    return null;
  }
}

// 사전 항목과 from/to가 맞는지(D-6 수정): from을 "그대로 둔 글자"와 "이번에 넣은 관련 항목의 원문 쪽 표현"으로 나눠
// 표현마다 그 항목의 결과 쪽 표현으로 바꿨을 때 to와 정확히 같아지는 나눔이 하나라도 있고,
// 그 나눔에 주장한 항목(entry)이 한 번 이상 쓰였을 때만 맞다고 본다. 예: 좋+당께(d023)+라우(관련 항목) → 좋+다니까+요.
// 그대로 둔 글자는 양쪽이 같아야 하므로 사전에 없는 바뀜이 끼면 맞지 않고(→ "ai"로 낮춤), 환각 방지는 그대로다.
function matchesEntry(from, to, entry, direction, related = []) {
  return matchEntryDetail(from, to, entry, direction, related).ok;
}

// N-3 수정: 맞는지(ok)와 함께 검증 여부(verified)도 계산한다.
// verified는 맞는 나눔이 하나 이상 있고, 맞는 나눔 "모두"가 검증된 항목만 썼을 때만 true(가장 보수적으로 판단).
// 즉 미검증 항목을 하나라도 쓰는 맞는 나눔이 있으면 false.
function matchEntryDetail(from, to, entry, direction, related = []) {
  const NO = { ok: false, verified: false };
  const target = targetKey(entry, direction);
  if (typeof target !== "string" || !target) return NO;
  // 바꿀 수 있는 표현 목록: 주장한 항목 + 관련 항목(원문 쪽 → 결과 쪽, 둘 다 비어 있지 않은 것만)
  const rules = [];
  for (const e of [entry, ...(Array.isArray(related) ? related : [])]) {
    const t = targetKey(e, direction);
    if (typeof t !== "string" || !t) continue;
    const main = e === entry || e?.id === entry.id;
    // 주장한 항목과 같은 id면 주장한 항목의 verified를 따른다
    const verified = main ? entry.verified === true : e?.verified === true;
    for (const k of sourceKeys(e, direction)) rules.push({ key: k.normalize("NFC"), target: t.normalize("NFC"), main, verified });
  }
  if (!rules.some((r) => r.main)) return NO;
  // 위치 (i, j)에서 끝까지 맞추되, 끝났을 때 used(주장한 항목 사용)가 참이고 bad(미검증 항목 사용)가 wantBad와 같아지는 나눔이 있는지
  const memo = new Map();
  const go = (i, j, used, bad, wantBad) => {
    if (i === from.length) return j === to.length && used && bad === wantBad;
    const k = `${i},${j},${used ? 1 : 0},${bad ? 1 : 0},${wantBad ? 1 : 0}`;
    if (memo.has(k)) return memo.get(k);
    let ok = false;
    // 관련 항목 표현으로 바꾸기
    for (const r of rules) {
      if (from.startsWith(r.key, i) && to.startsWith(r.target, j) &&
          go(i + r.key.length, j + r.target.length, used || r.main, bad || !r.verified, wantBad)) { ok = true; break; }
    }
    // 글자 하나 그대로 두기
    if (!ok && j < to.length && from[i] === to[j]) ok = go(i + 1, j + 1, used, bad, wantBad);
    memo.set(k, ok);
    return ok;
  };
  const anyUnverified = go(0, 0, false, false, true);
  const allVerifiedExists = go(0, 0, false, false, false);
  return { ok: anyUnverified || allVerifiedExists, verified: allVerifiedExists && !anyUnverified };
}

// 모델 content → 결과 객체. 실패면 AiError(EMPTY_OUTPUT | BAD_OUTPUT)
function validateOutput(content, { text, direction, related }) {
  if (typeof content !== "string" || !content.trim()) throw new AiError("EMPTY_OUTPUT", "빈 응답");
  const data = extractJson(content);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new AiError("BAD_OUTPUT", "JSON 아님");

  // translation: 문자열, 정리 후 1~400자(코드 포인트)
  if (typeof data.translation !== "string") throw new AiError("BAD_OUTPUT", "translation 없음");
  const translation = cleanText(data.translation);
  const len = [...translation].length;
  if (len < 1 || len > MAX_OUTPUT_CHARS) throw new AiError("BAD_OUTPUT", `translation 길이 ${len}`);

  // changes: 배열이 아니면 [], 최대 20개, 근거 없는 항목은 버리거나 "ai"로 낮춘다
  const relatedById = new Map(related.map((e) => [e.id, e]));
  const rawChanges = Array.isArray(data.changes) ? data.changes.slice(0, MAX_CHANGES) : [];
  const changes = [];
  const seen = new Set();
  for (const c of rawChanges) {
    if (!c || typeof c !== "object") continue;
    const from = typeof c.from === "string" ? cleanText(c.from) : "";
    const to = typeof c.to === "string" ? cleanText(c.to) : "";
    // 원문에 없는 from, 번역문에 없는 to, 바뀌지 않은 항목은 버린다(시험 8 같은 모순 제거)
    if (!from || !to || from === to) continue;
    if (!text.includes(from) || !translation.includes(to)) continue;
    // 사전 근거 판정: 모델이 dictionary라고 해도 이번에 넣은 항목과 표현이 맞을 때만 인정
    const id = typeof c.id === "string" ? c.id.trim() : null;
    const entry = c.source === "dictionary" && id ? relatedById.get(id) : null;
    // N-3: verified는 그 나눔에 쓰인 모든 항목이 검증됐을 때만 true
    const m = entry ? matchEntryDetail(from, to, entry, direction, related) : null;
    const isDict = Boolean(m && m.ok);
    const item = isDict
      ? { from, to, source: "dictionary", entryId: entry.id, verified: m.verified }
      : { from, to, source: "ai", entryId: null, verified: false };
    const dedupeKey = `${item.from}\u0000${item.to}\u0000${item.entryId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    changes.push(item);
  }
  return { text: translation, changes };
}

// ---------------------------------------------------------------------------
// 한 모델 한 번 시도: 호출 → 검증. 실패는 AiError(내부 코드)
// ---------------------------------------------------------------------------
async function attempt(cfg, messages, ctx, { apiKey, signal, chatImpl, timeoutMs }) {
  const started = Date.now();
  let res;
  try {
    res = await chatImpl(
      { model: cfg.model, messages, max_tokens: cfg.max_tokens, temperature: cfg.temperature, reasoning: cfg.reasoning },
      { apiKey, signal, timeoutMs },
    );
  } catch (err) {
    // 바깥 signal이 끊겼으면 원인에 관계없이 중단으로 본다(서버 22초 상한이면 TIMEOUT)
    if (signal?.aborted) throw abortFromSignal(signal);
    if (err instanceof AiError || (err && typeof err.code === "string" && Object.hasOwn(PUBLIC_ERRORS, err.code))) throw err;
    console.warn(`[ai/translate] ${cfg.model} 예상 못 한 호출 오류: ${String(err?.message || err).slice(0, 200)}`);
    throw new AiError("UPSTREAM", "예상 못 한 오류");
  }
  const content = typeof res?.content === "string" ? res.content : "";
  const tokens = res?.usage?.completion_tokens ?? "?";
  try {
    const out = validateOutput(content, ctx);
    console.log(`[ai/translate] ${cfg.model} 성공 (${Date.now() - started}ms, finish_reason=${res?.finishReason}, 출력 토큰 ${tokens}, changes ${out.changes.length})`);
    return out;
  } catch (err) {
    console.warn(`[ai/translate] ${cfg.model} ${err.code} (finish_reason=${res?.finishReason}, 출력 토큰 ${tokens}, 길이 ${content.length})`);
    throw err;
  }
}

// 바깥 signal 중단 이유 판정: 서버 상한(AbortSignal.timeout)이면 TIMEOUT, 그 밖(연결 끊김)은 ABORTED
function abortFromSignal(signal) {
  const reason = signal?.reason;
  if (reason && reason.name === "TimeoutError") return new AiError("TIMEOUT", "서버 상한 초과");
  return new AiError("ABORTED", "요청이 취소됐어요.");
}

// ---------------------------------------------------------------------------
// 서버가 부르는 함수
// translateWithAI({ text, direction, dictResult, entries }, { apiKey, signal, chatImpl })
// 성공: { text, changes:[{ from, to, source, entryId, verified }], model, usedFallback, label, promptVersion }
// 실패: Error { code(공개 코드), message(화면용 한국어), detail(내부 코드), status }
// ---------------------------------------------------------------------------
async function translateWithAI({ text, direction, dictResult, entries } = {}, { apiKey, signal, chatImpl = defaultChat, now = Date.now } = {}) {
  const startedAt = now();
  try {
    // 기본 검사(서버가 이미 했어도 방어)
    if (!apiKey) throw new AiError("NO_API_KEY", "키 없음");
    if (direction !== "d2s" && direction !== "s2d") throw new AiError("BAD_INPUT", "방향 오류");
    const cleaned = cleanText(text);
    if (!cleaned) throw new AiError("BAD_INPUT", "빈 입력");
    if (signal?.aborted) throw abortFromSignal(signal);

    // 관련 사전 항목 고르기와 프롬프트 채우기
    const related = selectRelatedEntries(cleaned, direction, dictResult, entries);
    const messages = buildMessages({ text: cleaned, direction, dictText: cleanText(dictResult?.text), related });
    const ctx = { text: cleaned, direction, related };
    const remaining = () => TIMEOUTS.totalMs - (now() - startedAt);

    // 1) 기본 모델(최대 12초)
    let lastErr;
    try {
      const out = await attempt(PRIMARY_MODEL, messages, ctx, {
        apiKey, signal, chatImpl, timeoutMs: Math.min(TIMEOUTS.primaryMs, remaining()),
      });
      return result(out, PRIMARY_MODEL.model, false);
    } catch (err) {
      lastErr = err;
      if (NO_FALLBACK.has(err.code) || signal?.aborted) throw err; // 바깥에서 끊겼으면 대체도 안 함
    }

    // 2) 대체 모델 1회: 남은 시간이 6초 이상일 때만, 남은 시간을 상한으로
    const left = remaining();
    if (left < TIMEOUTS.fallbackMinMs) {
      console.warn(`[ai/translate] 남은 시간 ${left}ms라 대체 모델 생략 (마지막 오류 ${lastErr.code})`);
      throw lastErr;
    }
    console.warn(`[ai/translate] 기본 모델 실패(${lastErr.code}) → 대체 모델 ${FALLBACK_MODEL.model}`);
    const out = await attempt(FALLBACK_MODEL, messages, ctx, { apiKey, signal, chatImpl, timeoutMs: left });
    return result(out, FALLBACK_MODEL.model, true);
  } catch (err) {
    // 내부 코드 → 공개 코드로 바꿔 던진다. 모르는 예외는 AI_UNAVAILABLE
    // D-7 수정: AiError가 아니어도 err.code가 알려진 내부 코드면 그대로 쓴다(시험용 주입 오류 등)
    const known = err && typeof err.code === "string" && Object.hasOwn(PUBLIC_ERRORS, err.code);
    const internal = err instanceof AiError || known ? err.code : (signal?.aborted ? abortFromSignal(signal).code : "UNKNOWN");
    if (internal === "UNKNOWN" || internal === "BAD_INPUT") {
      console.warn(`[ai/translate] 내부 오류(${internal}): ${String(err?.message || err).slice(0, 200)}`);
    }
    throw toPublicError(internal);
  }
}

// 성공 결과 객체
function result(out, model, usedFallback) {
  return { text: out.text, changes: out.changes, model, usedFallback, label: LABEL, promptVersion: PROMPT_VERSION };
}

module.exports = {
  translateWithAI,
  PROMPT_VERSION,
  LABEL,
  // 시험용
  _internal: { cleanText, selectRelatedEntries, buildMessages, validateOutput, matchesEntry, matchEntryDetail, toPublicError, PROMPT },
};
