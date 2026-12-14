// 작성: 2026-12-15 01:46 / 수정: 2026-12-15 02:46 (레시피 상한을 recipes.js의 RECIPE_LIMITS와 공유, 경고 길이 70자)
// 3단계: 프로필과 저장 레시피 (검증 + 저장소 조작). 오류는 ApiError로 던진다.
const crypto = require("crypto");
const { ApiError } = require("./openrouter");
const { squash } = require("./allergens");
const { CUISINES, MAX_MINUTES, DIFFICULTIES, RECIPE_LIMITS } = require("./recipes");

const MAX_PROFILES = 10;
const MAX_SAVED = 200;
const STATUSES = ["have", "basic", "buy"];

const bad = (msg) => new ApiError(400, "BAD_REQUEST", msg);
const notFound = (msg) => new ApiError(404, "NOT_FOUND", msg);

// 문자열 목록 검사: 앞뒤 공백 제거, 공백 무시 중복 제거
function cleanList(list, { max, maxLen, label }) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > max) throw bad(`${label}은(는) 최대 ${max}개까지예요.`);
  const out = [];
  for (const item of list) {
    if (typeof item !== "string" || !item.trim() || item.trim().length > maxLen) throw bad(`${label}은(는) 1~${maxLen}자여야 해요.`);
    if (!out.some((o) => squash(o) === squash(item))) out.push(item.trim());
  }
  return out;
}

// 프로필 입력 검사 (POST·PUT 공통)
function validateProfileInput(body) {
  if (!body || typeof body !== "object") throw bad("요청 형식이 올바르지 않아요.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 20) throw bad("이름은 1~20자로 적어 주세요.");
  const allergies = cleanList(body.allergies, { max: 30, maxLen: 20, label: "알레르기" });
  const dislikes = cleanList(body.dislikes, { max: 30, maxLen: 20, label: "싫어하는 재료" });
  const d = body.defaults || {};
  const defaults = {
    servings: d.servings ?? 2,
    maxMinutes: d.maxMinutes === undefined ? 30 : d.maxMinutes,
    cuisine: d.cuisine ?? "아무거나",
  };
  if (![1, 2, 3, 4].includes(defaults.servings)) throw bad("기본 인분은 1~4 중에서 골라 주세요.");
  if (!MAX_MINUTES.includes(defaults.maxMinutes)) throw bad("기본 조리 시간이 올바르지 않아요.");
  if (!CUISINES.includes(defaults.cuisine)) throw bad("기본 요리 종류가 올바르지 않아요.");
  return { name, allergies, dislikes, defaults };
}

// 응답용 프로필 (저장 레시피 본문은 빼고 개수만)
function publicProfile(p) {
  const { savedRecipes, ...rest } = p;
  return { ...rest, recipeCount: savedRecipes.length };
}

function findProfile(db, id) {
  const p = db.profiles.find((x) => x.id === id);
  if (!p) throw notFound("프로필을 찾을 수 없어요.");
  return p;
}

function assertUniqueName(db, name, exceptId) {
  if (db.profiles.some((p) => p.id !== exceptId && p.name === name)) {
    throw new ApiError(409, "DUPLICATE_NAME", "이미 있는 이름이에요.");
  }
}

function listProfiles(store) {
  return store.db.profiles.map(publicProfile);
}

async function createProfile(store, body) {
  const input = validateProfileInput(body);
  return store.mutate((db) => {
    if (db.profiles.length >= MAX_PROFILES) throw new ApiError(409, "TOO_MANY", `프로필은 ${MAX_PROFILES}개까지 만들 수 있어요.`);
    assertUniqueName(db, input.name);
    const now = new Date().toISOString();
    const profile = { id: crypto.randomUUID(), ...input, createdAt: now, updatedAt: now, savedRecipes: [] };
    db.profiles.push(profile);
    return publicProfile(profile);
  });
}

async function updateProfile(store, id, body) {
  const input = validateProfileInput(body);
  return store.mutate((db) => {
    const profile = findProfile(db, id);
    assertUniqueName(db, input.name, id);
    Object.assign(profile, input, { updatedAt: new Date().toISOString() });
    return publicProfile(profile);
  });
}

async function deleteProfile(store, id) {
  return store.mutate((db) => {
    findProfile(db, id);
    db.profiles = db.profiles.filter((p) => p.id !== id);
  });
}

// ───── 저장 레시피 ─────

// 문자열 자르기 (빈 값이면 null)
const cut = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

// 저장 요청의 recipe를 2단계 응답 형식으로 다시 검증 (모르는 필드는 버리고 길이 제한)
function sanitizeRecipe(r) {
  if (!r || typeof r !== "object") throw bad("저장할 레시피가 없어요.");
  const id = typeof r.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(r.id) ? r.id : null;
  const title = cut(r.title, 40);
  if (!id || !title) throw bad("레시피 형식이 올바르지 않아요.");
  if (!Array.isArray(r.steps) || r.steps.length < 1 || r.steps.length > RECIPE_LIMITS.maxSteps) throw bad("레시피 형식이 올바르지 않아요.");
  const steps = r.steps.map((s) => cut(s, 300)).filter(Boolean);
  if (!steps.length) throw bad("레시피 형식이 올바르지 않아요.");
  if (!Array.isArray(r.ingredients) || r.ingredients.length > RECIPE_LIMITS.maxIngredients) throw bad("레시피 형식이 올바르지 않아요.");
  const ingredients = r.ingredients
    .map((i) => ({ name: cut(i?.name, 30), amount: cut(i?.amount, 30), status: STATUSES.includes(i?.status) ? i.status : "buy" }))
    .filter((i) => i.name);
  const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
  return {
    id,
    title,
    summary: cut(r.summary, 100),
    servings: int(r.servings, ...RECIPE_LIMITS.servings) ?? 2,
    timeMinutes: int(r.timeMinutes, ...RECIPE_LIMITS.minutes),
    difficulty: DIFFICULTIES.includes(r.difficulty) ? r.difficulty : "보통",
    ingredients,
    steps,
    tip: cut(r.tip, 200),
  };
}

function listSaved(store, profileId) {
  return findProfile(store.db, profileId).savedRecipes;
}

async function saveRecipe(store, profileId, body) {
  if (!body || typeof body !== "object") throw bad("요청 형식이 올바르지 않아요.");
  const recipe = sanitizeRecipe(body.recipe);
  const sourceIngredients = Array.isArray(body.sourceIngredients)
    ? body.sourceIngredients.slice(0, 40).map((s) => cut(s, 30)).filter(Boolean)
    : [];
  const warnings = Array.isArray(body.warnings)
    ? body.warnings.slice(0, 10).filter((w) => typeof w === "string" && /^(allergen|dislike):/.test(w)).map((w) => w.slice(0, 70)) // "allergen:항목(재료명 30자)"가 잘리지 않는 길이
    : [];
  return store.mutate((db) => {
    const profile = findProfile(db, profileId);
    const existing = profile.savedRecipes.find((s) => s.recipe.id === recipe.id);
    if (existing) return { item: existing, created: false }; // F3-15
    if (profile.savedRecipes.length >= MAX_SAVED) {
      throw new ApiError(409, "FULL", "저장 공간이 꽉 찼어요. 오래된 레시피를 지워 주세요.");
    }
    const item = { recipe, sourceIngredients, warnings, memo: "", savedAt: new Date().toISOString() };
    profile.savedRecipes.unshift(item); // 최신이 앞
    return { item, created: true };
  });
}

function findSaved(profile, recipeId) {
  const item = profile.savedRecipes.find((s) => s.recipe.id === recipeId);
  if (!item) throw notFound("저장한 레시피를 찾을 수 없어요.");
  return item;
}

async function updateMemo(store, profileId, recipeId, body) {
  const memo = body?.memo;
  if (typeof memo !== "string" || memo.length > 500) throw bad("메모는 500자까지 쓸 수 있어요.");
  return store.mutate((db) => {
    const item = findSaved(findProfile(db, profileId), recipeId);
    item.memo = memo;
    return item;
  });
}

async function deleteSaved(store, profileId, recipeId) {
  return store.mutate((db) => {
    const profile = findProfile(db, profileId);
    findSaved(profile, recipeId);
    profile.savedRecipes = profile.savedRecipes.filter((s) => s.recipe.id !== recipeId);
  });
}

module.exports = {
  listProfiles, createProfile, updateProfile, deleteProfile, findProfile,
  listSaved, saveRecipe, updateMemo, deleteSaved, sanitizeRecipe, validateProfileInput,
  MAX_PROFILES, MAX_SAVED,
};
