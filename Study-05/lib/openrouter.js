// 작성: 2026-12-15 03:33 / 수정: 2026-12-15 03:38 (추론 모델 빈 답 대응: reasoning effort low, max_tokens 8000), 2026-12-15 05:55 (하루 한도 문구를 두 앱 공용으로)
// OpenRouter 호출 도우미: 타임아웃, 공용 한도(429) 재시도, 하루 한도 구분, 브라우저 연결 끊김(signal) 처리
// 참고: ../Study-04/lib/openrouter.js (가져다 쓰지 않고 이 폴더에 새로 씀)

const API_URL = "https://openrouter.ai/api/v1/chat/completions";

// 공용 풀 429일 때 기다릴 시간(밀리초): 2초, 5초 뒤 최대 2번 재시도 (PRD F1-1)
const RETRY_DELAYS_MS = [2000, 5000];
// 호출 한 번의 제한 시간 (PRD F1-1: 60초)
const TIMEOUT_MS = 60000;

// 화면에 그대로 보여 줄 수 있는 오류 (status: 우리 서버가 돌려줄 HTTP 상태)
class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// 브라우저 연결이 끊겨 더 할 필요가 없는 요청 (받을 사람이 없으므로 화면에 보이지 않음)
const abortedError = () => new ApiError(499, "ABORTED", "요청이 취소됐어요.");

// signal이 이미 끊겼으면 바로 멈춘다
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

// 하루 한도 안내 문구: OpenRouter가 알려 주는 초기화 시각(x-ratelimit-reset, 밀리초)이 있으면 보여 준다
function dailyLimitMessage(headers) {
  const head = "오늘 쓸 수 있는 무료 AI 사용량을 모두 썼어요."; // 다이어리·PDF 요약 공용 문구
  const reset = Number(headers?.get?.("x-ratelimit-reset"));
  if (!Number.isFinite(reset) || reset <= Date.now()) {
    return `${head} 매일 오전 9시(한국 시간)에 다시 쓸 수 있어요.`;
  }
  const when = new Date(reset).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  return `${head} ${when}(한국 시간)부터 다시 쓸 수 있어요.`;
}

// OpenRouter 오류를 우리 오류로 바꾼다. 원문은 서버 콘솔에만 남긴다(키는 들어 있지 않음).
function toApiError(status, rawMessage, headers, model) {
  console.warn(`[openrouter] ${model} → HTTP ${status}: ${String(rawMessage).slice(0, 200)}`);
  // 계정의 하루 무료 한도: 기다려도 풀리지 않으므로 재시도하지 않는다
  if (status === 429 && /free-models-per-day|per-day/i.test(rawMessage)) {
    return new ApiError(429, "DAILY_LIMIT", dailyLimitMessage(headers));
  }
  if (status === 429) return new ApiError(429, "RATE_LIMITED", "지금 AI를 쓰는 사람이 많아요. 잠시 뒤 다시 시도해 주세요.");
  if (status === 401 || status === 403) return new ApiError(500, "AUTH", "AI 키 설정에 문제가 있어요. 서버의 .env 파일을 확인해 주세요.");
  return new ApiError(502, "UPSTREAM", "AI 서버에서 오류가 났어요. 잠시 뒤 다시 시도해 주세요.");
}

// 한 번 호출. 실패 종류에 따라 ApiError를 던지고, 성공하면 모델이 쓴 글(문자열)을 돌려준다.
async function requestOnce({ apiKey, body, fetchImpl, timeoutMs, signal }) {
  throwIfAborted(signal);
  // 시간 초과와 브라우저 연결 끊김 둘 다 fetch를 멈추게 한다 (Node 18에는 AbortSignal.any가 없어 직접 묶음)
  // AbortSignal.timeout은 타이머가 프로세스를 붙잡지 않아(unref) 시험 스크립트에서 끝나 버리므로 setTimeout을 쓴다
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const onClientGone = () => controller.abort();
  signal?.addEventListener("abort", onClientGone, { once: true });

  let res;
  let text;
  try {
    res = await fetchImpl(API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "Empathy Diary (Study-05)",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    text = await res.text(); // 본문을 받는 동안에도 제한 시간이 적용된다
  } catch (err) {
    if (signal?.aborted) throw abortedError(); // 시간 초과가 아니라 연결 끊김
    if (timedOut) throw new ApiError(504, "TIMEOUT", "AI 답장이 너무 오래 걸려요. 잠시 뒤 다시 시도해 주세요.");
    console.warn(`[openrouter] 연결 실패: ${err?.message}`);
    throw new ApiError(502, "NETWORK", "AI 서버에 연결하지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onClientGone);
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // 본문이 JSON이 아닐 수 있음 (아래에서 처리)
  }

  // HTTP 오류이거나, 200인데 본문에 error가 담긴 경우
  if (!res.ok || data?.error) {
    const status = res.ok ? Number(data.error.code) || 502 : res.status;
    throw toApiError(status, data?.error?.message || text, res.headers, body.model);
  }

  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    console.warn(`[openrouter] ${body.model} 빈 응답 (finish_reason=${choice?.finish_reason})`);
    return "";
  }
  return content;
}

// 채팅 호출. 공용 풀 429(RATE_LIMITED)면 delays 간격으로 다시 시도한다.
// fetchImpl·delays·timeoutMs는 시험에서 가짜로 바꿀 수 있다. signal이 끊기면 기다림·다음 시도를 멈춘다.
async function chat({
  apiKey, model, messages, maxTokens, temperature, reasoning,
  fetchImpl = fetch, delays = RETRY_DELAYS_MS, timeoutMs = TIMEOUT_MS, signal,
}) {
  const body = { model, messages };
  if (maxTokens) body.max_tokens = maxTokens;
  if (temperature !== undefined) body.temperature = temperature;
  if (reasoning) body.reasoning = reasoning; // 추론 모델의 생각 분량 (예: { effort: "low" })

  for (let attempt = 0; ; attempt++) {
    throwIfAborted(signal);
    try {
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

// 모델 출력에서 JSON 객체 꺼내기: 코드 블록 표시를 걷어내고 첫 '{'부터 마지막 '}'까지 읽는다. 실패하면 null.
function extractJson(text) {
  if (typeof text !== "string") return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

module.exports = { chat, extractJson, ApiError, throwIfAborted, dailyLimitMessage, RETRY_DELAYS_MS, TIMEOUT_MS };
