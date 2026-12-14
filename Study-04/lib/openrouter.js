// 작성: 2026-12-14 19:08 / 수정: 2026-12-15 01:30 (reasoning 옵션 추가, 빈 응답 로그, 하루 한도 구분), 2026-12-15 01:39 (하루 한도 문구에 초기화 시각 표시), 2026-12-15 02:46 (브라우저 연결이 끊기면 signal로 호출·재시도 중단), 2026-12-15 03:01 (UX: 하루 한도 초기화 시각을 모를 때 '잠시 뒤' 대신 오전 9시 안내)
// OpenRouter 호출 도우미: 429 재시도, 타임아웃, 모델 출력에서 JSON 꺼내기

const API_URL = "https://openrouter.ai/api/v1/chat/completions";

// 429일 때 기다릴 시간(밀리초). 테스트에서 바꿀 수 있게 내보낸다.
const RETRY_DELAYS_MS = [2000, 5000, 10000];
const TIMEOUT_MS = 60000;

// 브라우저에 그대로 보여 줄 수 있는 오류 (status: 우리 서버의 HTTP 상태)
class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// 브라우저 연결이 끊겨 더 할 필요가 없는 요청 (응답을 받을 사람이 없으므로 화면에 보이지 않음)
const abortedError = () => new ApiError(499, "ABORTED", "요청이 취소됐어요.");

// signal이 이미 끊겼으면 바로 멈춘다 (반복문·다음 시도 전에 확인)
function throwIfAborted(signal) {
  if (signal?.aborted) throw abortedError();
}

// 기다리기. signal이 끊기면 기다리지 않고 ABORTED로 끝낸다.
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortedError());
    const onAbort = () => { clearTimeout(timer); reject(abortedError()); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// 하루 한도 안내: OpenRouter가 알려 주는 초기화 시각(x-ratelimit-reset, 밀리초)을 보여 준다
function dailyLimitMessage(headers) {
  const limit = headers?.get?.("x-ratelimit-limit");
  const reset = Number(headers?.get?.("x-ratelimit-reset"));
  const head = `오늘 쓸 수 있는 무료 AI 요청${limit ? `(하루 ${limit}회)` : ""}을 모두 썼어요.`;
  if (!Number.isFinite(reset) || reset <= Date.now()) return `${head} 매일 오전 9시(한국 시간)에 다시 쓸 수 있어요.`; // 기다려도 그 전에는 풀리지 않음
  const when = new Date(reset).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `${head} ${when}부터 다시 쓸 수 있어요.`;
}

// 한 번 호출. 실패 종류에 따라 ApiError를 던진다.
// signal(브라우저 연결 끊김)이 오면 진행 중인 fetch도 취소한다.
async function requestOnce({ apiKey, body, fetchImpl, timeoutMs, signal }) {
  throwIfAborted(signal);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let res;
  try {
    res = await fetchImpl(API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "Fridge Recipe (Study-04)",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (signal?.aborted) throw abortedError(); // 시간 초과가 아니라 연결 끊김
    if (err.name === "AbortError") {
      throw new ApiError(504, "TIMEOUT", "응답이 너무 오래 걸려요. 잠시 뒤 다시 시도해 주세요.");
    }
    throw new ApiError(502, "NETWORK", "AI 서버에 연결하지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }

  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // 본문이 JSON이 아닐 수 있음
  }

  if (!res.ok || (data && data.error)) {
    const status = res.ok ? data.error.code : res.status;
    // 원문 오류는 서버 콘솔에만 요약해서 남긴다 (키는 들어 있지 않음)
    console.warn(`[openrouter] ${body.model} → HTTP ${status}: ${(data?.error?.message || text).slice(0, 200)}`);
    // 계정의 하루 무료 요청 한도: 기다리거나 모델을 바꿔도 풀리지 않으므로 재시도·전환하지 않는다
    if (status === 429 && /free-models-per-day/.test(data?.error?.message || text)) {
      throw new ApiError(429, "DAILY_LIMIT", dailyLimitMessage(res.headers));
    }
    if (status === 429) throw new ApiError(429, "RATE_LIMITED", "무료 모델 사용량이 몰려 있어요. 잠시 뒤 다시 시도해 주세요.");
    if (status === 401 || status === 403) throw new ApiError(500, "AUTH", "API 키 설정에 문제가 있어요. 서버 관리자에게 알려 주세요.");
    if (status === 402) throw new ApiError(502, "CREDITS", "AI 사용 한도를 넘었어요. 나중에 다시 시도해 주세요.");
    throw new ApiError(502, "UPSTREAM", "AI 서버에서 오류가 났어요. 다시 시도해 주세요.");
  }

  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  if (!content) {
    // 추론 모델이 max_tokens를 생각에 다 쓰면 finish_reason=length로 빈 답이 온다
    console.warn(`[openrouter] ${body.model} 빈 응답 (finish_reason=${choice?.finish_reason}, 토큰 ${data?.usage?.completion_tokens})`);
  }
  return typeof content === "string" ? content : "";
}

// 채팅 호출. 429면 RETRY_DELAYS_MS 간격으로 다시 시도한다. signal이 끊기면 기다림·다음 시도를 멈춘다.
async function chat({ apiKey, model, messages, maxTokens, temperature, reasoning, fetchImpl = fetch, delays = RETRY_DELAYS_MS, timeoutMs = TIMEOUT_MS, signal }) {
  const body = { model, messages };
  if (maxTokens) body.max_tokens = maxTokens;
  if (temperature !== undefined) body.temperature = temperature;
  if (reasoning) body.reasoning = reasoning; // 예: { effort: "low" }

  for (let attempt = 0; ; attempt++) {
    try {
      throwIfAborted(signal);
      return await requestOnce({ apiKey, body, fetchImpl, timeoutMs, signal });
    } catch (err) {
      if (err instanceof ApiError && err.code === "RATE_LIMITED" && attempt < delays.length) {
        console.warn(`[openrouter] 429 → ${delays[attempt] / 1000}초 뒤 재시도 (${attempt + 1}/${delays.length})`);
        await sleep(delays[attempt], signal);
        continue;
      }
      throw err;
    }
  }
}

// 모델 출력에서 첫 '{'부터 마지막 '}'까지 잘라 JSON으로 읽는다. 실패하면 null.
function extractJson(text) {
  if (typeof text !== "string") return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

module.exports = { chat, extractJson, ApiError, RETRY_DELAYS_MS, dailyLimitMessage, throwIfAborted };
