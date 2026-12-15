// 작성: 2026-12-15 18:12
// OpenRouter 채팅 호출 클라이언트: Node 내장 fetch로 한 번 호출하고, 실패를 내부 오류 코드로 분류한다.
// 재시도·대체 모델 판단은 translate.js가 한다(여기서는 기다렸다 재시도하지 않음).
// API 키는 Authorization 헤더에만 쓰고 로그·오류 메시지·반환값 어디에도 넣지 않는다.

const API_URL = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_TIMEOUT_MS = 12000;

// AI 모듈 내부 오류. code는 내부 코드(NO_API_KEY, DAILY_LIMIT, RATE_LIMITED, TIMEOUT, NETWORK,
// UPSTREAM, AUTH, EMPTY_OUTPUT, BAD_OUTPUT, ABORTED). 밖으로 낼 때 translate.js가 공개 코드로 바꾼다.
class AiError extends Error {
  constructor(code, message, extra = {}) {
    super(message || code);
    this.name = "AiError";
    this.code = code;
    Object.assign(this, extra);
  }
}

// 오류 원문은 서버 콘솔에만 짧게 남긴다(키는 들어 있지 않음, 입력 원문은 넣지 않음)
function logWarn(text) {
  console.warn(`[ai/openrouter] ${text}`);
}

// 한 번 호출한다.
// body: { model, messages, max_tokens, temperature, reasoning } — OpenRouter 본문 그대로
// opts: { apiKey, signal(바깥 중단), fetchImpl(시험용), timeoutMs(이 호출의 상한) }
// 반환: { content, finishReason, model, usage }  (content는 빈 문자열일 수 있음 — 판단은 호출한 쪽)
async function chat(body, { apiKey, signal, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!apiKey) throw new AiError("NO_API_KEY", "API 키가 없어요.");
  if (signal?.aborted) throw new AiError("ABORTED", "요청이 취소됐어요.", { reason: signal.reason });

  // 이 호출 전용 타임아웃 + 바깥 signal을 하나로 묶는다
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  const model = body?.model;
  try {
    // 요청 보내기
    let res;
    try {
      res = await fetchImpl(API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (signal?.aborted) throw new AiError("ABORTED", "요청이 취소됐어요.", { reason: signal.reason });
      if (timedOut) throw new AiError("TIMEOUT", `${timeoutMs}ms 초과`);
      logWarn(`${model} 연결 실패: ${String(err?.message || err).slice(0, 200)}`);
      throw new AiError("NETWORK", "연결 실패");
    }

    // 본문 읽기(본문을 읽는 중에도 타임아웃·중단이 걸릴 수 있음)
    let raw;
    try {
      raw = await res.text();
    } catch {
      if (signal?.aborted) throw new AiError("ABORTED", "요청이 취소됐어요.", { reason: signal.reason });
      if (timedOut) throw new AiError("TIMEOUT", `${timeoutMs}ms 초과`);
      throw new AiError("NETWORK", "응답 본문 읽기 실패");
    }
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      // 본문이 JSON이 아닐 수 있음(아래에서 상태 코드로 판단)
    }

    // HTTP 오류 또는 200 안의 error 객체 분류
    if (!res.ok || data?.error) {
      const status = Number(res.ok ? data.error.code : res.status) || res.status;
      const errMsg = String(data?.error?.message || raw || "");
      logWarn(`${model} → HTTP ${status}: ${errMsg.slice(0, 200)}`);
      // 계정의 하루 무료 한도: 기다리거나 모델을 바꿔도 풀리지 않는다
      if (status === 429 && /free-models-per-day/.test(errMsg + raw)) {
        throw new AiError("DAILY_LIMIT", "하루 한도", { httpStatus: status, resetAt: Number(res.headers?.get?.("x-ratelimit-reset")) || null });
      }
      if (status === 429) throw new AiError("RATE_LIMITED", "공용 풀 429", { httpStatus: status });
      if (status === 401 || status === 403) throw new AiError("AUTH", "인증 실패", { httpStatus: status });
      throw new AiError("UPSTREAM", `HTTP ${status}`, { httpStatus: status });
    }

    // 정상 응답: content와 finish_reason을 꺼낸다
    const choice = data?.choices?.[0];
    const content = choice?.message?.content;
    return {
      content: typeof content === "string" ? content : "",
      finishReason: choice?.finish_reason ?? null,
      model: data?.model || model,
      usage: data?.usage || null,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

module.exports = { chat, AiError, API_URL };
