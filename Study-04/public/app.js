// 작성: 2026-12-14 19:08 / 수정: 2026-12-15 01:37 (2단계 레시피 생성 화면), 2026-12-15 01:50 (3단계 프로필·알레르기·저장)
// 1단계: 사진 고르기 → 줄이기 → /api/recognize → 재료 칩 편집
// 2단계: 조건 선택 → /api/recipes → 레시피 카드 (최대 5개)
// 3단계: 프로필(알레르기·싫어하는 재료·기본 조건), 레시피 저장, 내 레시피

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_SIDE = 1280;
const JPEG_QUALITY = 0.85;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];

// 페이지 상태 (저장하지 않음)
const state = {
  imageDataUrl: null, // 줄인 JPEG data URL
  ingredients: [], // [{ name, quantity, confidence }]
  busy: false,
  recipes: [], // 지금 화면의 레시피 (최신이 앞)
  recipeBusy: false,
  recipeKey: null, // recipes를 만든 재료·조건 (바뀌면 목록을 비움)
};
const MAX_RECIPES = 5;

const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $("dropzone"),
  dropzoneEmpty: $("dropzoneEmpty"),
  preview: $("previewImage"),
  fileInput: $("fileInput"),
  cameraInput: $("cameraInput"),
  cameraButton: $("cameraButton"),
  resetButton: $("resetButton"),
  recognizeButton: $("recognizeButton"),
  errorMessage: $("errorMessage"),
  loadingMessage: $("loadingMessage"),
  resultSection: $("resultSection"),
  ingredientCount: $("ingredientCount"),
  noteMessage: $("noteMessage"),
  emptyMessage: $("emptyMessage"),
  chipList: $("chipList"),
  addForm: $("addForm"),
  addInput: $("addInput"),
  recipeButton: $("recipeButton"),
  recipeSection: $("recipeSection"),
  optionsForm: $("optionsForm"),
  optServings: $("optServings"),
  optMinutes: $("optMinutes"),
  optCuisine: $("optCuisine"),
  optFridgeOnly: $("optFridgeOnly"),
  generateButton: $("generateButton"),
  moreButton: $("moreButton"),
  recipeError: $("recipeError"),
  recipeLoading: $("recipeLoading"),
  recipeList: $("recipeList"),
};

// 오류 문구 표시/숨김
function showError(message) {
  els.errorMessage.textContent = message;
  els.errorMessage.hidden = !message;
}

// 사진을 긴 변 MAX_SIDE 이하 JPEG로 줄인다
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      const ctx = canvas.getContext("2d");
      // 투명 PNG가 검게 나오지 않게 흰 배경
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", JPEG_QUALITY));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("사진을 열지 못했어요. 다른 사진으로 시도해 주세요."));
    };
    img.src = url;
  });
}

// 파일을 받아 검사·축소·미리보기
async function handleFile(file) {
  if (!file || state.busy || state.recipeBusy) return;
  showError("");
  if (!ALLOWED_TYPES.includes(file.type)) {
    showError("JPG, PNG, WebP 사진만 올릴 수 있어요.");
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    showError("사진이 20MB보다 커요. 더 작은 사진으로 시도해 주세요.");
    return;
  }
  try {
    state.imageDataUrl = await resizeImage(file);
  } catch (err) {
    showError(err.message);
    return;
  }
  els.preview.src = state.imageDataUrl;
  els.preview.hidden = false;
  els.dropzoneEmpty.hidden = true;
  els.resetButton.hidden = false;
  els.recognizeButton.disabled = false;
  els.resultSection.hidden = true;
}

// 처음 상태로
function resetAll() {
  if (state.busy || state.recipeBusy) return;
  state.imageDataUrl = null;
  state.ingredients = [];
  els.preview.hidden = true;
  els.preview.removeAttribute("src");
  els.dropzoneEmpty.hidden = false;
  els.resetButton.hidden = true;
  els.recognizeButton.disabled = true;
  els.resultSection.hidden = true;
  els.recipeSection.hidden = true;
  clearRecipes();
  els.allergyNotice.hidden = true;
  els.fileInput.value = "";
  els.cameraInput.value = "";
  showError("");
}

// 요청 중 버튼 잠금
function setBusy(busy) {
  state.busy = busy;
  els.loadingMessage.hidden = !busy;
  els.recognizeButton.disabled = busy || !state.imageDataUrl;
  els.resetButton.disabled = busy;
  els.cameraButton.disabled = busy;
  els.dropzone.setAttribute("aria-disabled", String(busy));
}

// 서버에 인식 요청
async function recognize() {
  if (!state.imageDataUrl || state.busy || state.recipeBusy) return;
  showError("");
  setBusy(true);
  try {
    const res = await fetch("/api/recognize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: state.imageDataUrl }),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // 본문 없음
    }
    if (!res.ok) {
      throw new Error(data?.error?.message || "재료를 인식하지 못했어요. 다시 시도해 주세요.");
    }
    state.ingredients = data.ingredients || [];
    els.noteMessage.textContent = data.note || "";
    els.noteMessage.hidden = !data.note;
    els.resultSection.hidden = false;
    renderChips();
    els.resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError(err.message === "Failed to fetch" ? "서버에 연결하지 못했어요. 서버가 켜져 있는지 확인해 주세요." : err.message);
  } finally {
    setBusy(false);
  }
}

// 이름 중복 검사 (공백 무시)
const normalize = (name) => name.replace(/\s+/g, "");
function hasIngredient(name, exceptIndex = -1) {
  return state.ingredients.some((item, i) => i !== exceptIndex && normalize(item.name) === normalize(name));
}

// 재료 칩 그리기
function renderChips() {
  els.chipList.replaceChildren();
  state.ingredients.forEach((item, index) => {
    const li = document.createElement("li");
    li.className = "chip" + (item.confidence === "low" ? " low" : "");

    const nameBtn = document.createElement("button");
    nameBtn.type = "button";
    nameBtn.className = "chip-name";
    nameBtn.textContent = item.name;
    nameBtn.title = "눌러서 이름 고치기";
    nameBtn.addEventListener("click", () => startEdit(li, index));
    li.append(nameBtn);

    if (item.quantity) {
      const qty = document.createElement("span");
      qty.className = "chip-qty";
      qty.textContent = item.quantity;
      li.append(qty);
    }
    if (item.confidence === "low") {
      const badge = document.createElement("span");
      badge.className = "chip-badge";
      badge.textContent = "확인 필요";
      li.append(badge);
    }

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "chip-remove";
    removeBtn.textContent = "×";
    removeBtn.setAttribute("aria-label", `${item.name} 지우기`);
    removeBtn.addEventListener("click", () => {
      state.ingredients.splice(index, 1);
      renderChips();
    });
    li.append(removeBtn);

    els.chipList.append(li);
  });

  const count = state.ingredients.length;
  els.ingredientCount.textContent = count ? `(${count})` : "";
  els.emptyMessage.hidden = count > 0;
  els.recipeButton.disabled = count === 0;
  // 재료가 바뀌면 이전 레시피는 맞지 않으므로 비운다
  if (state.recipeKey && state.recipeKey !== currentRecipeKey()) clearRecipes();
  if (count === 0) els.recipeSection.hidden = true;
}

// 칩 이름을 그 자리에서 고치기 (Enter 저장, Esc 취소)
function startEdit(li, index) {
  const input = document.createElement("input");
  input.className = "chip-input";
  input.maxLength = 30;
  input.value = state.ingredients[index].name;
  li.querySelector(".chip-name").replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (save && value && !hasIngredient(value, index)) {
      // 사람이 고친 이름은 확인된 것으로 본다
      state.ingredients[index] = { ...state.ingredients[index], name: value, confidence: "high" };
    }
    renderChips();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

// 재료 직접 추가
els.addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const value = els.addInput.value.trim();
  if (value && !hasIngredient(value)) {
    state.ingredients.push({ name: value, quantity: null, confidence: "high" });
    renderChips();
  }
  els.addInput.value = "";
  els.addInput.focus();
});

// 사진 고르기: 클릭·키보드·드래그 앤 드롭
els.dropzone.addEventListener("click", () => { if (!state.busy) els.fileInput.click(); });
els.dropzone.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && !state.busy) { e.preventDefault(); els.fileInput.click(); }
});
els.dropzone.addEventListener("dragover", (e) => { e.preventDefault(); els.dropzone.classList.add("dragover"); });
els.dropzone.addEventListener("dragleave", () => els.dropzone.classList.remove("dragover"));
els.dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  els.dropzone.classList.remove("dragover");
  handleFile(e.dataTransfer.files[0]);
});
els.fileInput.addEventListener("change", () => handleFile(els.fileInput.files[0]));
els.cameraInput.addEventListener("change", () => handleFile(els.cameraInput.files[0]));
els.cameraButton.addEventListener("click", () => els.cameraInput.click());
els.resetButton.addEventListener("click", resetAll);
els.recognizeButton.addEventListener("click", recognize);


// ───────────── 2단계: 레시피 ─────────────

// 화면에서 고른 조건
function readOptions() {
  return {
    servings: Number(els.optServings.value),
    maxMinutes: els.optMinutes.value ? Number(els.optMinutes.value) : null,
    cuisine: els.optCuisine.value,
    fridgeOnly: els.optFridgeOnly.checked,
  };
}

// 재료+조건이 같은지 비교하는 키
function currentRecipeKey() {
  return JSON.stringify([state.ingredients.map((i) => i.name), readOptions()]);
}

// 레시피 목록 비우기
function clearRecipes() {
  state.recipes = [];
  state.recipeKey = null;
  els.recipeList.replaceChildren();
  els.recipeError.hidden = true;
  updateRecipeButtons();
}

function updateRecipeButtons() {
  const busy = state.recipeBusy;
  els.generateButton.disabled = busy || state.ingredients.length === 0;
  els.moreButton.hidden = state.recipes.length === 0;
  els.moreButton.disabled = busy || state.recipes.length >= MAX_RECIPES;
  els.moreButton.textContent = state.recipes.length >= MAX_RECIPES ? `최대 ${MAX_RECIPES}개까지 볼 수 있어요` : "다른 레시피 보기";
  els.recipeLoading.hidden = !busy;
  // 요청 중에는 조건·재료를 못 바꾸게
  [els.optServings, els.optMinutes, els.optCuisine, els.optFridgeOnly, els.recipeButton, els.resetButton].forEach((el) => { el.disabled = busy || (el === els.recipeButton && state.ingredients.length === 0); });
  els.chipList.classList.toggle("locked", busy);
  els.recognizeButton.disabled = busy || state.busy || !state.imageDataUrl;
  els.addForm.querySelector("button").disabled = busy;
  els.addInput.disabled = busy;
}

// 레시피 하나 요청. more=true면 기존 목록에 추가
async function requestRecipe(more) {
  if (state.recipeBusy) return;
  removeAllergenIngredients(); // 3단계: 알레르기 재료는 요청 전에 뺀다
  if (state.ingredients.length === 0) return;
  const key = currentRecipeKey();
  if (!more || state.recipeKey !== key) clearRecipes();
  if (state.recipes.length >= MAX_RECIPES) return;
  const options = readOptions();
  els.recipeError.hidden = true;
  state.recipeBusy = true;
  updateRecipeButtons();
  try {
    const res = await fetch("/api/recipes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ingredients: state.ingredients.map((i) => i.name),
        options,
        excludeTitles: state.recipes.map((r) => r.recipe.title),
        ...(state.profile ? { profileId: state.profile.id } : {}),
      }),
    });
    let data = null;
    try { data = await res.json(); } catch { /* 본문 없음 */ }
    if (!res.ok) throw new Error(data?.error?.message || "레시피를 만들지 못했어요. 다시 시도해 주세요.");
    // 그사이 재료·조건이 바뀌었으면 결과를 버린다
    if (currentRecipeKey() !== key) return;
    state.recipeKey = key;
    if (data.removedIngredients?.length) showAllergyNotice(data.removedIngredients);
    const entry = { recipe: data.recipe, options, warnings: data.warnings || [], sourceIngredients: state.ingredients.map((i) => i.name) };
    state.recipes.unshift(entry);
    const card = renderRecipeCard(entry);
    els.recipeList.prepend(card);
    card.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    els.recipeError.textContent = err.message === "Failed to fetch" ? "서버에 연결하지 못했어요. 서버가 켜져 있는지 확인해 주세요." : err.message;
    els.recipeError.hidden = false;
  } finally {
    state.recipeBusy = false;
    updateRecipeButtons();
  }
}

// 요소 만들기 도우미 (글자는 항상 textContent)
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const STATUS_GROUPS = [
  { status: "have", label: "냉장고에 있어요" },
  { status: "basic", label: "기본 양념" },
  { status: "buy", label: "사야 해요" },
];

// 레시피 카드 그리기
// entry: { recipe, options(없으면 조건 안내 생략), warnings, sourceIngredients }, saved=true면 내 레시피 상세(저장 버튼 없음)
function renderRecipeCard(entry, { saved = false } = {}) {
  const { recipe, options, warnings = [] } = entry;
  const card = el("article", "card recipe-card");

  const head = el("header", "recipe-head");
  head.append(el("h3", "recipe-title", recipe.title));
  if (recipe.summary) head.append(el("p", "recipe-summary", recipe.summary));
  const badges = el("div", "badges");
  badges.append(el("span", "badge", `${recipe.servings}인분`));
  if (recipe.timeMinutes) badges.append(el("span", "badge", `${recipe.timeMinutes}분`));
  badges.append(el("span", "badge", recipe.difficulty));
  head.append(badges);
  card.append(head);

  // 3단계: 알레르기 경고(빨강) + 늘 함께 붙는 안내, 싫어하는 재료 표시 (F3-11~13)
  const allergenNames = warnings.filter((w) => w.startsWith("allergen:")).map((w) => w.slice(9).replace(/^.*\((.*)\)$/, "$1"));
  if (allergenNames.length) {
    card.append(el("p", "message danger", `⚠️ 알레르기 재료(${allergenNames.join(", ")})가 들어 있어요`));
    card.append(el("p", "danger-note", "AI 판단은 정확하지 않을 수 있어요. 재료 표시를 직접 확인해 주세요."));
  }
  const dislikeNames = warnings.filter((w) => w.startsWith("dislike:")).map((w) => w.slice(8));
  if (dislikeNames.length) card.append(el("p", "message note", `싫어하는 재료(${dislikeNames.join(", ")})가 들어 있어요`));

  // 조건과 맞지 않는 점 안내
  const buy = recipe.ingredients.filter((i) => i.status === "buy");
  if (options?.fridgeOnly && buy.length) card.append(el("p", "message note", "냉장고에 없는 재료가 포함됐어요."));
  if (options?.maxMinutes && recipe.timeMinutes && recipe.timeMinutes > options.maxMinutes) {
    card.append(el("p", "message note", `예상 시간이 조건(${options.maxMinutes}분)보다 길어요.`));
  }

  // 재료: 세 묶음
  const ingWrap = el("div", "ingredient-groups");
  for (const group of STATUS_GROUPS) {
    const items = recipe.ingredients.filter((i) => i.status === group.status);
    if (!items.length) continue;
    const box = el("div", `ing-group ${group.status}`);
    box.append(el("h4", null, group.label));
    const ul = el("ul");
    for (const item of items) {
      const li = el("li");
      li.append(el("span", "ing-name", item.name));
      if (item.amount) li.append(el("span", "ing-amount", item.amount));
      ul.append(li);
    }
    box.append(ul);
    ingWrap.append(box);
  }
  card.append(ingWrap);

  // 조리 순서
  card.append(el("h4", "steps-title", "만드는 법"));
  const ol = el("ol", "steps");
  recipe.steps.forEach((step) => ol.append(el("li", null, step)));
  card.append(ol);
  if (recipe.tip) card.append(el("p", "tip", `💡 ${recipe.tip}`));

  const foot = el("footer", "recipe-foot");
  foot.append(el("p", "disclaimer", "AI가 만든 레시피예요. 익힘 정도와 알레르기는 직접 확인해 주세요."));
  if (!saved) {
    // 저장 / 저장됨 ✓ 토글 (3단계)
    const save = el("button", "btn btn-ghost save-button");
    save.type = "button";
    save.dataset.recipeId = recipe.id;
    save.addEventListener("click", () => toggleSave(entry, save));
    paintSaveButton(save);
    foot.append(save);
  }
  card.append(foot);
  return card;
}

// 1단계 "이 재료로 레시피 만들기" → 조건 패널 열기
els.recipeButton.addEventListener("click", () => {
  removeAllergenIngredients();
  if (state.ingredients.length === 0) return;
  els.recipeSection.hidden = false;
  updateRecipeButtons();
  els.recipeSection.scrollIntoView({ behavior: "smooth", block: "start" });
});
els.generateButton.addEventListener("click", () => requestRecipe(false));
els.moreButton.addEventListener("click", () => requestRecipe(true));
// 조건이 바뀌면 이전 레시피를 비운다
els.optionsForm.addEventListener("change", () => { if (state.recipes.length) clearRecipes(); });


// ───────────── 3단계: 프로필 · 저장 · 내 레시피 ─────────────

const PROFILE_KEY = "fridgeChef.currentProfileId"; // localStorage에는 고른 프로필 id만 둔다
const MEMO_DELAY_MS = 1000;

Object.assign(state, {
  profiles: [], // 서버의 프로필 목록 (recipeCount 포함)
  profile: null, // 지금 프로필
  allergens: { options: [], keywords: {} }, // /api/allergens
  savedIds: new Set(), // 지금 프로필이 저장한 recipe.id
  savedItems: [], // 내 레시피 목록
  detail: null, // 내 레시피 상세에서 보고 있는 항목
  editingId: null, // 설정 화면: 고치는 프로필 id (null이면 새로 만들기)
  form: { allergies: [], dislikes: [] },
});

Object.assign(els, {
  topnav: $("topnav"),
  homeButton: $("homeButton"),
  profileButton: $("profileButton"),
  profileName: $("profileName"),
  profileMenu: $("profileMenu"),
  savedNavButton: $("savedNavButton"),
  allergyNotice: $("allergyNotice"),
  profileConstraints: $("profileConstraints"),
  profileList: $("profileList"),
  newProfileButton: $("newProfileButton"),
  settingsTitle: $("settingsTitle"),
  profileForm: $("profileForm"),
  profileNameInput: $("profileNameInput"),
  allergyOptions: $("allergyOptions"),
  customAllergyList: $("customAllergyList"),
  customAllergyInput: $("customAllergyInput"),
  customAllergyAdd: $("customAllergyAdd"),
  dislikeList: $("dislikeList"),
  dislikeInput: $("dislikeInput"),
  dislikeAdd: $("dislikeAdd"),
  defServings: $("defServings"),
  defMinutes: $("defMinutes"),
  defCuisine: $("defCuisine"),
  profileError: $("profileError"),
  deleteProfileButton: $("deleteProfileButton"),
  cancelProfileButton: $("cancelProfileButton"),
  saveProfileButton: $("saveProfileButton"),
  savedListView: $("savedListView"),
  savedDetailView: $("savedDetailView"),
  savedCount: $("savedCount"),
  savedSearch: $("savedSearch"),
  savedEmpty: $("savedEmpty"),
  savedError: $("savedError"),
  savedList: $("savedList"),
  savedBackButton: $("savedBackButton"),
  savedDetailCard: $("savedDetailCard"),
  memoInput: $("memoInput"),
  memoStatus: $("memoStatus"),
  sourceIngredients: $("sourceIngredients"),
  deleteSavedButton: $("deleteSavedButton"),
});

// 서버 API 호출. 실패하면 사용자에게 보여 줄 문장으로 Error를 던진다.
async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("서버에 연결하지 못했어요. 서버가 켜져 있는지 확인해 주세요.");
  }
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) {
    const err = new Error(data?.error?.message || "요청을 처리하지 못했어요. 다시 시도해 주세요.");
    err.status = res.status;
    throw err;
  }
  return data;
}

// ───── 화면 전환 (.screen에 active 클래스) ─────
function showScreen(id) {
  if (state.detail) flushMemo(); // 쓰던 메모는 화면을 떠나기 전에 저장
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  closeProfileMenu();
  // 메인 화면으로 돌아오면 저장 버튼 상태를 맞춘다 (내 레시피에서 지웠을 수 있음)
  if (id === "mainScreen") document.querySelectorAll(".save-button").forEach(paintSaveButton);
  window.scrollTo({ top: 0 });
}

// ───── 알레르기 ─────

// 서버(lib/allergens.js)와 같은 비교 규칙: 공백 제거 후 포함 검사, 한 글자는 완전 일치만
function sameIngredient(a, b) {
  const x = String(a).replace(/\s+/g, "");
  const y = String(b).replace(/\s+/g, "");
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 2 && long.includes(short);
}

function isAllergen(name) {
  const allergies = state.profile?.allergies || [];
  return allergies.some((a) => (state.allergens.keywords[a] || [a]).some((k) => sameIngredient(k, name)));
}

// 재료 목록에서 알레르기 재료를 빼고 안내 (F3-11 마지막 항목)
function removeAllergenIngredients() {
  const removed = state.ingredients.filter((i) => isAllergen(i.name)).map((i) => i.name);
  if (!removed.length) return;
  state.ingredients = state.ingredients.filter((i) => !removed.includes(i.name));
  renderChips();
  showAllergyNotice(removed);
}

function showAllergyNotice(names) {
  els.allergyNotice.textContent = `알레르기 재료라 제외했어요: ${names.join(", ")}`;
  els.allergyNotice.hidden = false;
}

// 조건 패널의 "알레르기: … 제외 중" 표시
function renderConstraints() {
  const p = state.profile;
  els.profileConstraints.replaceChildren();
  const parts = [];
  if (p?.allergies.length) parts.push(["알레르기", p.allergies, true]);
  if (p?.dislikes.length) parts.push(["싫어하는 재료", p.dislikes, false]);
  els.profileConstraints.hidden = parts.length === 0;
  parts.forEach(([label, list, danger], i) => {
    if (i) els.profileConstraints.append(" · ");
    els.profileConstraints.append(`${label}: `);
    els.profileConstraints.append(el(danger ? "strong" : "span", null, list.join(", ")));
    els.profileConstraints.append(" 제외 중");
  });
}

// ───── 프로필 고르기 ─────

async function loadProfiles() {
  state.profiles = (await api("GET", "/api/profiles")).profiles;
}

// 프로필을 지금 프로필로: 기본 조건 채우기, 저장 목록 읽기, 이전 레시피 비우기
async function selectProfile(profile) {
  state.profile = profile;
  localStorage.setItem(PROFILE_KEY, profile.id);
  els.profileName.textContent = profile.name;
  els.topnav.hidden = false;
  els.optServings.value = String(profile.defaults.servings);
  els.optMinutes.value = profile.defaults.maxMinutes === null ? "" : String(profile.defaults.maxMinutes);
  els.optCuisine.value = profile.defaults.cuisine;
  clearRecipes(); // 알레르기가 다를 수 있으므로 이전 프로필의 레시피는 비운다
  els.allergyNotice.hidden = true;
  renderConstraints();
  try {
    state.savedItems = (await api("GET", `/api/profiles/${profile.id}/recipes`)).items;
    state.savedIds = new Set(state.savedItems.map((i) => i.recipe.id));
  } catch {
    state.savedItems = [];
    state.savedIds = new Set();
  }
  showScreen("mainScreen");
}

function renderProfileList() {
  els.profileList.replaceChildren();
  for (const p of state.profiles) {
    const card = el("button", "profile-card" + (p.id === state.profile?.id ? " current" : ""));
    card.type = "button";
    card.append(el("strong", null, p.name));
    card.append(el("span", null, `저장한 레시피 ${p.recipeCount}개`));
    if (p.allergies.length) card.append(el("span", null, `알레르기: ${p.allergies.join(", ")}`));
    card.addEventListener("click", () => selectProfile(p));
    els.profileList.append(card);
  }
}

async function openProfileList() {
  try { await loadProfiles(); } catch (err) { alert(err.message); return; }
  if (!state.profiles.length) return openSettings(null);
  renderProfileList();
  showScreen("profileScreen");
}

// ───── 프로필 메뉴 ─────
function closeProfileMenu() {
  els.profileMenu.hidden = true;
  els.profileButton.setAttribute("aria-expanded", "false");
}
els.profileButton.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = els.profileMenu.hidden;
  els.profileMenu.hidden = !open;
  els.profileButton.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", (e) => { if (!els.profileMenu.contains(e.target)) closeProfileMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeProfileMenu(); });
els.profileMenu.addEventListener("click", (e) => {
  const action = e.target.closest("button")?.dataset.action;
  if (action === "switch") openProfileList();
  if (action === "settings") openSettings(state.profile);
  if (action === "new") openSettings(null);
});
els.homeButton.addEventListener("click", () => { if (state.profile) showScreen("mainScreen"); });
els.newProfileButton.addEventListener("click", () => openSettings(null));

// ───── 프로필 만들기·설정 ─────

// 칩 목록 그리기 (× 로 삭제)
function renderRemovableChips(listEl, items, onRemove) {
  listEl.replaceChildren();
  items.forEach((name, index) => {
    const li = el("li", "chip");
    li.append(el("span", "chip-name", name));
    const x = el("button", "chip-remove", "×");
    x.type = "button";
    x.setAttribute("aria-label", `${name} 빼기`);
    x.addEventListener("click", () => onRemove(index));
    li.append(x);
    listEl.append(li);
  });
}

function renderSettingsForm() {
  const f = state.form;
  // 정해진 알레르기 항목: 누르면 켜짐/꺼짐
  els.allergyOptions.replaceChildren();
  for (const name of state.allergens.options) {
    const b = el("button", "toggle-chip", name);
    b.type = "button";
    b.setAttribute("aria-pressed", String(f.allergies.includes(name)));
    b.addEventListener("click", () => {
      f.allergies = f.allergies.includes(name) ? f.allergies.filter((a) => a !== name) : [...f.allergies, name];
      renderSettingsForm();
    });
    els.allergyOptions.append(b);
  }
  // 직접 입력한 알레르기
  const custom = f.allergies.filter((a) => !state.allergens.options.includes(a));
  renderRemovableChips(els.customAllergyList, custom, (i) => { f.allergies = f.allergies.filter((a) => a !== custom[i]); renderSettingsForm(); });
  renderRemovableChips(els.dislikeList, f.dislikes, (i) => { f.dislikes.splice(i, 1); renderSettingsForm(); });
}

// 입력창의 값을 목록에 추가 (공백 무시 중복은 무시)
function addToList(input, key, max) {
  const value = input.value.trim();
  input.value = "";
  input.focus();
  if (!value) return;
  const list = state.form[key];
  if (list.some((x) => x.replace(/\s+/g, "") === value.replace(/\s+/g, ""))) return;
  if (list.length >= max) { showProfileError(`최대 ${max}개까지 넣을 수 있어요.`); return; }
  list.push(value);
  renderSettingsForm();
}
els.customAllergyAdd.addEventListener("click", () => addToList(els.customAllergyInput, "allergies", 30));
els.dislikeAdd.addEventListener("click", () => addToList(els.dislikeInput, "dislikes", 30));
// 입력창에서 Enter는 폼 제출 대신 추가
els.customAllergyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addToList(els.customAllergyInput, "allergies", 30); } });
els.dislikeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addToList(els.dislikeInput, "dislikes", 30); } });

function showProfileError(message) {
  els.profileError.textContent = message;
  els.profileError.hidden = !message;
}

// profile이 null이면 새로 만들기
function openSettings(profile) {
  state.editingId = profile?.id || null;
  state.form = { allergies: [...(profile?.allergies || [])], dislikes: [...(profile?.dislikes || [])] };
  els.settingsTitle.textContent = profile ? "프로필 설정" : "프로필 만들기";
  els.profileNameInput.value = profile?.name || "";
  const d = profile?.defaults || { servings: 2, maxMinutes: 30, cuisine: "아무거나" };
  els.defServings.value = String(d.servings);
  els.defMinutes.value = d.maxMinutes === null ? "" : String(d.maxMinutes);
  els.defCuisine.value = d.cuisine;
  els.deleteProfileButton.hidden = !profile;
  // 프로필이 하나도 없으면 취소할 곳이 없다
  els.cancelProfileButton.hidden = !state.profile && !state.profiles.length;
  els.customAllergyInput.value = "";
  els.dislikeInput.value = "";
  showProfileError("");
  renderSettingsForm();
  showScreen("settingsScreen");
  els.profileNameInput.focus();
}

els.profileForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    name: els.profileNameInput.value.trim(),
    allergies: state.form.allergies,
    dislikes: state.form.dislikes,
    defaults: {
      servings: Number(els.defServings.value),
      maxMinutes: els.defMinutes.value ? Number(els.defMinutes.value) : null,
      cuisine: els.defCuisine.value,
    },
  };
  if (!body.name) { showProfileError("이름을 적어 주세요."); els.profileNameInput.focus(); return; }
  els.saveProfileButton.disabled = true;
  try {
    const { profile } = state.editingId
      ? await api("PUT", `/api/profiles/${state.editingId}`, body)
      : await api("POST", "/api/profiles", body);
    await loadProfiles();
    // 새로 만들었거나 지금 프로필을 고쳤으면 그 프로필로
    if (!state.editingId || state.editingId === state.profile?.id) await selectProfile(profile);
    else openProfileList();
  } catch (err) {
    showProfileError(err.message);
  } finally {
    els.saveProfileButton.disabled = false;
  }
});

els.cancelProfileButton.addEventListener("click", () => {
  if (state.profile) showScreen("mainScreen");
  else openProfileList();
});

els.deleteProfileButton.addEventListener("click", async () => {
  const p = state.profiles.find((x) => x.id === state.editingId);
  if (!p) return;
  if (!confirm(`'${p.name}' 프로필과 저장한 레시피 ${p.recipeCount}개가 모두 지워집니다. 지울까요?`)) return;
  try {
    await api("DELETE", `/api/profiles/${p.id}`);
  } catch (err) {
    showProfileError(err.message);
    return;
  }
  if (state.profile?.id === p.id) {
    state.profile = null;
    localStorage.removeItem(PROFILE_KEY);
    els.topnav.hidden = true;
    clearRecipes();
  }
  openProfileList();
});

// ───── 레시피 저장 (F3-14~16) ─────

function paintSaveButton(button) {
  const saved = state.savedIds.has(button.dataset.recipeId);
  button.textContent = saved ? "저장됨 ✓" : "저장";
  button.classList.toggle("saved", saved);
  button.setAttribute("aria-pressed", String(saved));
}

// 한 번 누르면 저장, 다시 누르면 저장 취소
async function toggleSave(entry, button) {
  if (!state.profile || button.disabled) return;
  const id = entry.recipe.id;
  const base = `/api/profiles/${state.profile.id}/recipes`;
  button.disabled = true;
  try {
    if (state.savedIds.has(id)) {
      await api("DELETE", `${base}/${id}`);
      state.savedIds.delete(id);
      state.savedItems = state.savedItems.filter((i) => i.recipe.id !== id);
    } else {
      const { item } = await api("POST", base, { recipe: entry.recipe, sourceIngredients: entry.sourceIngredients, warnings: entry.warnings });
      state.savedIds.add(id);
      state.savedItems = [item, ...state.savedItems.filter((i) => i.recipe.id !== id)];
    }
  } catch (err) {
    els.recipeError.textContent = err.message;
    els.recipeError.hidden = false;
  } finally {
    button.disabled = false;
    paintSaveButton(button);
  }
}

// ───── 내 레시피 ─────

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, "");

async function openSaved() {
  if (!state.profile) return;
  state.detail = null;
  els.savedDetailView.hidden = true;
  els.savedListView.hidden = false;
  els.savedError.hidden = true;
  showScreen("savedScreen");
  try {
    state.savedItems = (await api("GET", `/api/profiles/${state.profile.id}/recipes`)).items;
    state.savedIds = new Set(state.savedItems.map((i) => i.recipe.id));
  } catch (err) {
    els.savedError.textContent = err.message;
    els.savedError.hidden = false;
  }
  renderSavedList();
}

// 검색: 제목과 재료명 (대소문자·공백 무시, F3-18)
function renderSavedList() {
  const q = norm(els.savedSearch.value);
  const items = state.savedItems.filter((i) => !q || norm(i.recipe.title).includes(q) || i.recipe.ingredients.some((g) => norm(g.name).includes(q)));
  els.savedCount.textContent = state.savedItems.length ? `(${state.savedItems.length})` : "";
  els.savedList.replaceChildren();
  for (const item of items) {
    const r = item.recipe;
    const card = el("button", "saved-card");
    card.type = "button";
    card.append(el("span", "saved-title", r.title));
    const meta = el("span", "saved-meta");
    meta.append(el("span", null, `${new Date(item.savedAt).toLocaleDateString("ko-KR")} 저장`));
    if (r.timeMinutes) meta.append(el("span", "badge", `${r.timeMinutes}분`));
    meta.append(el("span", "badge", r.difficulty));
    if (item.warnings.some((w) => w.startsWith("allergen:"))) meta.append(el("span", "badge danger", "⚠️ 알레르기 재료"));
    if (item.memo) meta.append(el("span", "badge", "📝 메모"));
    card.append(meta);
    card.addEventListener("click", () => openDetail(item));
    els.savedList.append(card);
  }
  els.savedEmpty.hidden = items.length > 0;
  els.savedEmpty.textContent = state.savedItems.length ? "검색 결과가 없어요." : "아직 저장한 레시피가 없어요. 레시피 카드의 '저장'을 눌러 보세요.";
}
els.savedSearch.addEventListener("input", renderSavedList);
els.savedNavButton.addEventListener("click", openSaved);

// 상세: 카드 + 메모 + 이때 쓴 재료 + 삭제
let memoTimer = null;
function openDetail(item) {
  state.detail = item;
  els.savedDetailCard.replaceChildren(renderRecipeCard({ recipe: item.recipe, warnings: item.warnings }, { saved: true }));
  els.memoInput.value = item.memo || "";
  els.memoStatus.textContent = "";
  els.sourceIngredients.textContent = item.sourceIngredients.length ? item.sourceIngredients.join(", ") : "기록 없음";
  els.savedListView.hidden = true;
  els.savedDetailView.hidden = false;
  window.scrollTo({ top: 0 });
}

// 메모 자동 저장: 입력을 멈추고 1초 뒤 (F3-17)
async function saveMemo(item, memo) {
  els.memoStatus.textContent = "저장 중…";
  try {
    const { item: updated } = await api("PATCH", `/api/profiles/${state.profile.id}/recipes/${item.recipe.id}`, { memo });
    item.memo = updated.memo;
    if (state.detail === item) els.memoStatus.textContent = "메모를 저장했어요.";
  } catch (err) {
    if (state.detail === item) els.memoStatus.textContent = err.message;
  }
}
function flushMemo() {
  if (!memoTimer) return;
  clearTimeout(memoTimer);
  memoTimer = null;
  const item = state.detail;
  if (item && els.memoInput.value !== item.memo) saveMemo(item, els.memoInput.value);
}
els.memoInput.addEventListener("input", () => {
  clearTimeout(memoTimer);
  els.memoStatus.textContent = "입력 중…";
  const item = state.detail;
  memoTimer = setTimeout(() => { memoTimer = null; saveMemo(item, els.memoInput.value); }, MEMO_DELAY_MS);
});

els.savedBackButton.addEventListener("click", () => {
  flushMemo();
  state.detail = null;
  els.savedDetailView.hidden = true;
  els.savedListView.hidden = false;
  renderSavedList();
});

els.deleteSavedButton.addEventListener("click", async () => {
  const item = state.detail;
  if (!item || !confirm(`'${item.recipe.title}'을(를) 내 레시피에서 지울까요?`)) return;
  clearTimeout(memoTimer);
  memoTimer = null;
  try {
    await api("DELETE", `/api/profiles/${state.profile.id}/recipes/${item.recipe.id}`);
  } catch (err) {
    els.memoStatus.textContent = err.message;
    return;
  }
  state.savedItems = state.savedItems.filter((i) => i !== item);
  state.savedIds.delete(item.recipe.id);
  // 메인 화면의 같은 레시피 저장 버튼도 갱신
  document.querySelectorAll(".save-button").forEach(paintSaveButton);
  state.detail = null;
  els.savedDetailView.hidden = true;
  els.savedListView.hidden = false;
  renderSavedList();
});

// ───── 시작 ─────
// 프로필이 없으면 만들기, localStorage의 프로필이 있으면 바로, 아니면 선택 화면
async function init() {
  try {
    const [allergens] = await Promise.all([api("GET", "/api/allergens"), loadProfiles()]);
    state.allergens = allergens;
  } catch (err) {
    showScreen("mainScreen");
    showError(err.message);
    return;
  }
  if (!state.profiles.length) return openSettings(null);
  const saved = state.profiles.find((p) => p.id === localStorage.getItem(PROFILE_KEY));
  if (saved) return selectProfile(saved);
  localStorage.removeItem(PROFILE_KEY);
  renderProfileList();
  showScreen("profileScreen");
}
init();
