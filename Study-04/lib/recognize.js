// 작성: 2026-12-14 19:08 / 수정: 2026-12-15 01:13 (429·오류 시 대체 모델로 자동 전환), 2026-12-15 01:43 (모델 교체: muse-ember 기본, nemotron 대체), 2026-12-15 02:46 (연결 끊김 signal 전달, 설명 주석에서 모델 이름 대신 상수 이름)
// 1단계: 냉장고 사진에서 식재료 인식 (기본 IMAGE_MODEL, 막히면 FALLBACK_IMAGE_MODEL)
const { chat, extractJson, ApiError, throwIfAborted } = require("./openrouter");

// 2026-12-15: gemma-4-31b-it:free는 공용 풀 429가 잦고 계정 하루 한도(50회)에도 걸려 교체.
// muse-ember는 하루 한도가 소진된 상태에서도 응답했다(응답에 x-ratelimit 헤더 없음).
const IMAGE_MODEL = "meta/muse-ember-1.1:free";
const FALLBACK_IMAGE_MODEL = "nvidia/nemotron-3.5-super-vl:free";
// 이 오류면 대체 모델로 넘어간다 (공용 한도·제공자 오류·시간 초과)
const FALLBACK_CODES = ["RATE_LIMITED", "UPSTREAM", "TIMEOUT"];
const CONFIDENCES = ["high", "medium", "low"];
const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

const SYSTEM_PROMPT = `너는 냉장고 사진에서 식재료를 찾아내는 도우미다.
반드시 아래 JSON 하나만 출력하고, 다른 문장이나 코드 블록 표시는 쓰지 않는다.
{"ingredients":[{"name":"한국어 재료명","quantity":"보이는 양 또는 null","confidence":"high|medium|low"}],"note":"참고할 점 또는 null"}
규칙:
- 먹을 수 있는 식재료와 양념만 적는다. 용기, 선반, 포장재 자체는 적지 않는다.
- 상표명이 아니라 일반 재료명으로 적는다(예: "우유", "고추장").
- 같은 재료는 한 번만 적는다.
- 확실하지 않으면 confidence를 low로 적는다. 보이지 않는 재료를 지어내지 않는다.`;

// 이미지 data URL 형식 검사
function isValidImageDataUrl(image) {
  return typeof image === "string" && DATA_URL_RE.test(image);
}

// 모델이 준 JSON을 검증·정리한다. 형식이 틀리면 null.
function normalizeResult(parsed) {
  if (!parsed || !Array.isArray(parsed.ingredients)) return null;
  const seen = new Map();
  for (const item of parsed.ingredients) {
    if (!item || typeof item.name !== "string") continue;
    const name = item.name.trim().slice(0, 30);
    if (!name || seen.has(name)) continue;
    const quantity = typeof item.quantity === "string" && item.quantity.trim() && item.quantity.trim() !== "null"
      ? item.quantity.trim().slice(0, 30)
      : null;
    const confidence = CONFIDENCES.includes(item.confidence) ? item.confidence : "medium";
    seen.set(name, { name, quantity, confidence });
  }
  const note = typeof parsed.note === "string" && parsed.note.trim() && parsed.note.trim() !== "null"
    ? parsed.note.trim().slice(0, 200)
    : null;
  const result = { ingredients: [...seen.values()] };
  if (note) result.note = note;
  return result;
}

// 기본 모델을 재시도 없이 한 번 부르고, 막히면 대체 모델을 (429 재시도 포함) 부른다.
// 반환: { text, model }. signal이 끊기면 대체 모델로 넘어가지 않는다.
async function chatWithFallback({ apiKey, messages, chatImpl, signal }) {
  try {
    const text = await chatImpl({ apiKey, model: IMAGE_MODEL, messages, temperature: 0.2, delays: [], signal });
    return { text, model: IMAGE_MODEL };
  } catch (err) {
    if (!(err instanceof ApiError) || !FALLBACK_CODES.includes(err.code)) throw err;
    console.warn(`[recognize] ${IMAGE_MODEL} ${err.code} → ${FALLBACK_IMAGE_MODEL}로 전환`);
  }
  throwIfAborted(signal);
  const text = await chatImpl({ apiKey, model: FALLBACK_IMAGE_MODEL, messages, temperature: 0.2, signal });
  return { text, model: FALLBACK_IMAGE_MODEL };
}

// 사진 → 재료 목록. 파싱에 실패하면 한 번 더 요청한다. signal: 브라우저 연결이 끊기면 멈춤
async function recognizeIngredients(image, { apiKey, chatImpl = chat, signal } = {}) {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: [
        { type: "text", text: "이 사진 속 식재료를 찾아 줘." },
        { type: "image_url", image_url: { url: image } },
      ],
    },
  ];
  for (let attempt = 1; attempt <= 2; attempt++) {
    throwIfAborted(signal);
    const { text, model } = await chatWithFallback({ apiKey, messages, chatImpl, signal });
    const result = normalizeResult(extractJson(text));
    if (result) {
      console.log(`[recognize] ${model} → 재료 ${result.ingredients.length}개`);
      return { ...result, model };
    }
    console.warn(`[recognize] ${model} JSON 파싱 실패 (${attempt}/2): ${String(text).slice(0, 120)}`);
  }
  throw new ApiError(502, "BAD_OUTPUT", "인식 결과를 읽지 못했어요. 다시 시도해 주세요.");
}

module.exports = { recognizeIngredients, normalizeResult, isValidImageDataUrl, IMAGE_MODEL, FALLBACK_IMAGE_MODEL };
