// 작성: 2026-12-15 01:20 / 수정: 2026-12-15 01:30 (reasoning effort low, max_tokens 8000, 양념 규칙, 단계 앞 번호 제거), 2026-12-15 01:43 (모델 교체: muse-ember), 2026-12-15 01:48 (3단계: 프로필 알레르기·싫어하는 재료 반영), 2026-12-15 02:18 (코드 리뷰 반영: options null 400 처리, 냉장고 재료만 재요청 1번으로 제한), 2026-12-15 02:46 (연결 끊김 signal 전달, 저장 검증과 같은 상한 적용, 설명 주석에서 모델 이름 대신 상수 이름), 2026-12-15 03:01 (UX: ONLY_ALLERGENS 문구에 할 일 추가)
// 2단계: 재료 목록 + 조건 → 레시피 1개 생성 (모델은 TEXT_MODEL)
// 3단계: profile이 있으면 알레르기 재료를 빼고, 결과를 서버가 다시 검사한다.
const crypto = require("crypto");
const { chat, extractJson, ApiError, throwIfAborted } = require("./openrouter");
const { sameIngredient, squash, keywordsFor, matchAllergen } = require("./allergens");

// 2026-12-15: liquid/lfm-3-1.7b:free는 조리법이 자주 어색하고 계정 하루 한도에 걸려 교체.
// muse-ember는 같은 프롬프트로 3~6초에 자연스러운 조리법을 냈다.
const TEXT_MODEL = "meta/muse-ember-1.1:free";
// 추론 모델이라 생각에 토큰을 쓴다. lfm-3 시험에서 4000토큰을 생각에 다 써 답이 빈 적이 있고,
// muse-ember도 max_tokens 2000에서 같은 일이 있었다. effort low + 8000이면 두 모델 모두 안정적.
const MAX_TOKENS = 8000;
const REASONING = { effort: "low" };
const TEMPERATURE = 0.7;
const MAX_FORMAT_RETRIES = 2; // 형식 실패 시 추가 요청 횟수 (총 3번)

// 집에 늘 있다고 보는 기본 양념 → "사야 할 재료"에 넣지 않음
const BASIC_SEASONINGS = ["소금", "후추", "설탕", "간장", "식용유", "다진 마늘", "참기름", "물"];
const CUISINES = ["아무거나", "한식", "양식", "중식", "일식"];
const MAX_MINUTES = [15, 30, 60, null];
const DIFFICULTIES = ["쉬움", "보통", "어려움"];
// 레시피 크기 상한: 생성(normalizeRecipe)과 저장 검증(profiles.sanitizeRecipe)이 함께 쓴다
const RECIPE_LIMITS = { maxSteps: 20, maxIngredients: 60, servings: [1, 20], minutes: [1, 1440] };
const inRange = (n, [min, max]) => Number.isFinite(n) && n >= min && n <= max;

const SYSTEM_PROMPT = `너는 집에 있는 재료로 만들 수 있는 요리를 알려 주는 한국어 요리 도우미다.
반드시 아래 JSON 하나만 출력하고, 다른 문장이나 코드 블록 표시는 쓰지 않는다.
{"title":"요리 이름","summary":"한 줄 소개","servings":숫자,"timeMinutes":숫자,"difficulty":"쉬움|보통|어려움","ingredients":[{"name":"재료명","amount":"분량"}],"steps":["1단계 설명","2단계 설명"],"tip":"요리 팁 또는 null"}
규칙:
- 냉장고 재료 목록에서 최소 2가지 이상을 주재료로 쓴다.
- 실제로 있는 요리만 추천한다. 조리 순서는 3~8단계로 쓴다.
- 조리 순서에 나오는 재료와 양념은 빠짐없이 ingredients에도 적는다.
- 모든 문장은 한국어로 쓴다.`;

// 재료명 비교(sameIngredient)는 lib/allergens.js: 공백 제거 후 포함 검사, 한 글자 이름은 완전 일치만

// 레시피 재료의 상태: have(냉장고) · basic(기본 양념) · buy(사야 함)
function ingredientStatus(name, fridge) {
  if (fridge.some((f) => sameIngredient(f, name))) return "have";
  if (BASIC_SEASONINGS.some((b) => sameIngredient(b, name))) return "basic";
  return "buy";
}

// 요청 본문 검사. 틀리면 ApiError(400).
function validateRequest(body) {
  const bad = (msg) => new ApiError(400, "BAD_REQUEST", msg);
  if (!body || typeof body !== "object") throw bad("요청 형식이 올바르지 않아요.");
  const { ingredients, excludeTitles = [] } = body;
  const options = body.options ?? {};
  if (typeof options !== "object" || Array.isArray(options)) throw bad("조건 형식이 올바르지 않아요.");
  if (!Array.isArray(ingredients) || ingredients.length < 1 || ingredients.length > 40) {
    throw bad("재료는 1~40개여야 해요.");
  }
  const cleaned = [];
  for (const item of ingredients) {
    if (typeof item !== "string" || !item.trim() || item.trim().length > 30) throw bad("재료 이름은 1~30자여야 해요.");
    if (!cleaned.some((c) => squash(c) === squash(item))) cleaned.push(item.trim());
  }
  const servings = options.servings ?? 2;
  if (![1, 2, 3, 4].includes(servings)) throw bad("인분은 1~4 중에서 골라 주세요.");
  const maxMinutes = options.maxMinutes === undefined ? 30 : options.maxMinutes;
  if (!MAX_MINUTES.includes(maxMinutes)) throw bad("조리 시간 조건이 올바르지 않아요.");
  const cuisine = options.cuisine ?? "아무거나";
  if (!CUISINES.includes(cuisine)) throw bad("요리 종류가 올바르지 않아요.");
  const fridgeOnly = options.fridgeOnly === true;
  if (!Array.isArray(excludeTitles) || excludeTitles.length > 5 || excludeTitles.some((t) => typeof t !== "string" || t.length > 40)) {
    throw bad("제외할 레시피 목록이 올바르지 않아요.");
  }
  return { ingredients: cleaned, options: { servings, maxMinutes, cuisine, fridgeOnly }, excludeTitles };
}

// 사용자 메시지 만들기
function buildUserPrompt({ ingredients, options, excludeTitles, profile }, avoid = []) {
  const allergies = profile?.allergies || [];
  const lines = [
    `냉장고 재료: ${ingredients.join(", ")}`,
    `인분: ${options.servings}인분`,
    `조리 시간: ${options.maxMinutes ? `${options.maxMinutes}분 이내` : "상관없음"}`,
    `요리 종류: ${options.cuisine}`,
  ];
  if (options.fridgeOnly) {
    // 알레르기에 걸리는 기본 양념(예: 대두 → 간장)은 목록에서 뺀다
    const basics = BASIC_SEASONINGS.filter((b) => !matchAllergen(b, allergies));
    lines.push(`냉장고 재료와 기본 양념(${basics.join(", ")}) 외의 재료는 쓰지 않는다.`);
  }
  if (allergies.length) {
    // F3-10: 항목별 관련 단어를 몇 개 보여 준다. 예: 갑각류(갑각류, 새우, 게, 꽃게, 대게)
    const text = allergies.map((a) => { const k = keywordsFor(a).filter((w) => w !== a).slice(0, 5); return k.length ? `${a}(${k.join(", ")})` : a; });
    lines.push(`절대 쓰면 안 되는 재료(알레르기): ${text.join(", ")}`);
  }
  if (profile?.dislikes?.length) lines.push(`가능하면 쓰지 않을 재료(싫어함): ${profile.dislikes.join(", ")}`);
  if (avoid.length) lines.push(`다음 재료는 없으니 쓰지 말 것: ${avoid.join(", ")}`);
  if (excludeTitles.length) lines.push(`다음 요리는 제외한다: ${excludeTitles.join(", ")}`);
  return lines.join("\n");
}

const str = (v, max) => (typeof v === "string" && v.trim() && v.trim() !== "null" ? v.trim().slice(0, max) : null);

// 모델 출력 → 검증된 레시피. 형식이 틀리면 null.
function normalizeRecipe(parsed, req) {
  if (!parsed || typeof parsed !== "object") return null;
  const title = str(parsed.title, 40);
  if (!title) return null;
  if (req.excludeTitles.some((t) => squash(t) === squash(title))) return null;

  if (Array.isArray(parsed.steps) && parsed.steps.length > RECIPE_LIMITS.maxSteps) return null;
  const steps = Array.isArray(parsed.steps)
    ? parsed.steps.map((s) => {
        const text = typeof s === "string" ? s : s?.description ?? s?.text;
        // 화면이 번호를 붙이므로 모델이 붙인 "1. " "2) " "3단계:" 같은 앞 번호는 뗀다
        return str(typeof text === "string" ? text.replace(/^\s*(\d+\s*[.)](?!\d)|\d+\s*단계\s*[:.]?|step\s*\d+\s*[:.]?)\s*/i, "") : text, 300);
      })
    : [];
  if (steps.length < 2 || steps.some((s) => !s)) return null;

  const ingredients = [];
  for (const item of Array.isArray(parsed.ingredients) ? parsed.ingredients : []) {
    const name = str(typeof item === "string" ? item : item?.name, 30);
    if (!name || ingredients.some((i) => squash(i.name) === squash(name))) continue;
    const rawAmount = item?.amount;
    const amount = typeof rawAmount === "number" ? String(rawAmount) : str(rawAmount, 30);
    ingredients.push({ name, amount, status: ingredientStatus(name, req.ingredients) });
  }
  if (!ingredients.some((i) => i.status === "have")) return null;
  if (ingredients.length > RECIPE_LIMITS.maxIngredients) return null;

  // 범위를 벗어나면 인분은 요청 인분, 시간은 null (저장 검증과 같은 범위)
  const rounded = Number.isFinite(parsed.servings) ? Math.round(parsed.servings) : NaN;
  const servings = inRange(rounded, RECIPE_LIMITS.servings) ? rounded : req.options.servings;
  const minutes = Math.round(Number(parsed.timeMinutes));
  return {
    id: crypto.randomUUID(),
    title,
    summary: str(parsed.summary, 100),
    servings,
    timeMinutes: inRange(minutes, RECIPE_LIMITS.minutes) ? minutes : null,
    difficulty: DIFFICULTIES.includes(parsed.difficulty) ? parsed.difficulty : "보통",
    ingredients,
    steps,
    tip: str(parsed.tip, 200),
  };
}

// 레시피 재료 중 알레르기에 걸리는 것 → ["갑각류(새우)", ...]
function allergenHits(recipe, allergies) {
  const hits = [];
  for (const i of recipe.ingredients) {
    const m = matchAllergen(i.name, allergies);
    if (m) hits.push(`${m.allergy}(${i.name})`);
  }
  return hits;
}

// 형식이 맞고 알레르기 재료가 없는 레시피가 나올 때까지 최대 1+MAX_FORMAT_RETRIES번 요청 (F2-5, F3-11)
// 끝까지 알레르기 재료가 걸리면 마지막 것을 hits와 함께 돌려준다. 형식이 맞는 게 하나도 없으면 null.
// maxAttempts: 요청 횟수 (기본 1+MAX_FORMAT_RETRIES, "냉장고 재료만" 재요청은 1)
// signal: 브라우저 연결이 끊기면 다음 요청을 하지 않는다
async function requestValidRecipe(req, avoid, { apiKey, chatImpl, signal, maxAttempts = 1 + MAX_FORMAT_RETRIES }) {
  const allergies = req.profile?.allergies || [];
  let flagged = null;
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserPrompt(req, avoid) },
  ];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);
    const text = await chatImpl({ apiKey, model: TEXT_MODEL, messages, maxTokens: MAX_TOKENS, temperature: TEMPERATURE, reasoning: REASONING, signal });
    const recipe = normalizeRecipe(extractJson(text), req);
    if (!recipe) {
      console.warn(`[recipes] 형식 실패 (${attempt}/${maxAttempts}): ${String(text).slice(0, 120).replace(/\s+/g, " ")}`);
      continue;
    }
    const hits = allergenHits(recipe, allergies);
    if (!hits.length) return { recipe, hits };
    console.warn(`[recipes] 알레르기 재료 포함 (${attempt}/${maxAttempts}): ${hits.join(", ")}`);
    flagged = { recipe, hits };
  }
  return flagged;
}

// 요청 본문 → { recipe, warnings?, removedIngredients? }
// profile: { allergies, dislikes } (서버가 db에서 읽은 것. 브라우저가 보낸 값은 쓰지 않음, F3-9)
// signal: 브라우저 연결이 끊기면 AI 호출·재시도를 멈춘다
async function generateRecipe(body, { apiKey, chatImpl = chat, profile = null, signal } = {}) {
  const req = validateRequest(body);
  req.profile = profile;
  const allergies = profile?.allergies || [];

  // 요청 재료 중 알레르기 재료는 미리 뺀다 (화면에서도 빼지만 서버가 한 번 더)
  const removedIngredients = req.ingredients.filter((i) => matchAllergen(i, allergies));
  if (removedIngredients.length) {
    req.ingredients = req.ingredients.filter((i) => !removedIngredients.includes(i));
    if (!req.ingredients.length) throw new ApiError(400, "ONLY_ALLERGENS", "알레르기 재료를 빼고 나니 남은 재료가 없어요. 다른 재료를 추가해 주세요.");
  }

  const first = await requestValidRecipe(req, [], { apiKey, chatImpl, signal });
  if (!first) throw new ApiError(502, "BAD_OUTPUT", "레시피를 만들지 못했어요. 다시 시도해 주세요.");
  let { recipe, hits } = first;

  // 냉장고 재료만 쓰기: 사야 할 재료가 있으면 그 재료를 빼고 한 번 더
  if (req.options.fridgeOnly) {
    const buy = recipe.ingredients.filter((i) => i.status === "buy").map((i) => i.name);
    if (buy.length) {
      console.log(`[recipes] fridgeOnly인데 사야 할 재료 있음(${buy.join(", ")}) → 다시 요청`);
      // PRD F2-6대로 1번만 (하루 무료 한도를 아끼기 위해 형식 실패·알레르기여도 더 요청하지 않음)
      const retry = await requestValidRecipe(req, buy, { apiKey, chatImpl, signal, maxAttempts: 1 }).catch((err) => {
        if (err?.code === "ABORTED") throw err; // 끊긴 요청은 끝까지 멈춘다
        return null;
      });
      // 알레르기 재료가 새로 생기지 않고, 사야 할 재료가 줄었을 때만 바꾼다
      if (retry && retry.hits.length <= hits.length && retry.recipe.ingredients.filter((i) => i.status === "buy").length < buy.length) {
        ({ recipe, hits } = retry);
      }
    }
  }

  const warnings = hits.map((h) => `allergen:${h}`);
  for (const i of recipe.ingredients) {
    const d = (profile?.dislikes || []).find((x) => sameIngredient(x, i.name));
    if (d) warnings.push(`dislike:${i.name}`); // F3-12: 경고 없이 표시만
  }
  console.log(`[recipes] "${recipe.title}" (재료 ${recipe.ingredients.length}, 단계 ${recipe.steps.length}${warnings.length ? `, ${warnings.join(" ")}` : ""})`);
  const result = { recipe };
  if (warnings.length) result.warnings = warnings;
  if (removedIngredients.length) result.removedIngredients = removedIngredients;
  return result;
}

module.exports = { generateRecipe, normalizeRecipe, validateRequest, ingredientStatus, sameIngredient, buildUserPrompt, BASIC_SEASONINGS, TEXT_MODEL, CUISINES, MAX_MINUTES, DIFFICULTIES, RECIPE_LIMITS };
