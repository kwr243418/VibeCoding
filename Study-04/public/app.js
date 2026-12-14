// 작성: 2026-12-14 19:08 / 수정: 2026-12-15 01:37 (2단계 레시피 생성 화면), 2026-12-15 01:50 (3단계 프로필·알레르기·저장), 2026-12-15 02:18 (코드 리뷰 반영: 요청 중 프로필 변경 시 응답 버림, 메모 덮어쓰기 수정, 인식 중 레시피 요청 막기), 2026-12-15 02:46 (인식 중 버튼·칩 잠금, 칩 편집 덮어쓰기 방지, 프로필 연속 선택 경쟁, 페이지를 떠날 때 메모 저장, 경고 재료명 괄호, 같은 메모는 저장 안 함), 2026-12-15 03:00 (UX: 결과를 버릴 때 안내, 다시 그린 뒤 포커스 유지, 화면 전환 포커스, 알레르기 재료만 남을 때·오래 걸릴 때 안내, 단계별 주 버튼, 저장 오류를 카드에 표시, 문구 정리)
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

// 서버가 꺼졌거나 연결이 끊겼을 때 (fetch 실패)
const OFFLINE_MESSAGE = "서버에 연결하지 못했어요. 서버가 켜져 있는지 확인한 뒤 다시 시도해 주세요.";
// 인식 결과가 비었을 때 (PRD_step1 문구)
const EMPTY_FOUND_TEXT = "재료를 찾지 못했어요. 더 밝고 가까운 사진으로 다시 시도해 주세요.";
// 이 시간이 지나도 응답이 없으면 "더 걸릴 수 있어요" 안내로 바꾼다
const SLOW_MS = 20000;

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
  srStatus: $("srStatus"),
};

// 화면 읽기 프로그램에 짧게 알리기 (화면에는 보이지 않음)
function announce(text) {
  els.srStatus.textContent = "";
  setTimeout(() => { els.srStatus.textContent = text; }, 50); // 같은 문장도 다시 읽히게
}

// 로딩 문구: 처음 문구로 되돌리고, SLOW_MS가 지나도 계속 기다리면 더 걸릴 수 있다고 알린다
function startLoadingText(msgEl, slowText) {
  const textEl = msgEl.querySelector(".loading-text");
  textEl.dataset.base ??= textEl.textContent;
  textEl.textContent = textEl.dataset.base;
  clearTimeout(msgEl.slowTimer);
  msgEl.slowTimer = setTimeout(() => { if (!msgEl.hidden) textEl.textContent = slowText; }, SLOW_MS);
}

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
    showError("사진이 너무 커요. 20MB 이하 사진을 골라 주세요.");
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
  paintStepButtons();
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
  updateRecipeButtons(); // 인식 중에는 레시피 만들기 버튼도 잠근다
}

// 서버에 인식 요청
async function recognize() {
  if (!state.imageDataUrl || state.busy || state.recipeBusy) return;
  showError("");
  setBusy(true);
  startLoadingText(els.loadingMessage, "재료를 찾는 중… AI가 바쁘면 1분 넘게 걸릴 수 있어요.");
  announce("재료를 찾는 중이에요.");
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
    els.emptyMessage.textContent = EMPTY_FOUND_TEXT;
    renderChips();
    announce(state.ingredients.length ? `재료 ${state.ingredients.length}개를 찾았어요.` : EMPTY_FOUND_TEXT);
    els.resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError(err.message === "Failed to fetch" ? OFFLINE_MESSAGE : err.message);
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
// focus: { index, part: "name"|"remove" } 이면 다시 그린 뒤 그 칩으로 키보드 포커스를 돌려준다 (A-12).
// 그 자리가 없으면 앞 칩, 칩이 하나도 없으면 재료 추가 칸으로.
function renderChips(focus) {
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
      if (!state.ingredients.length) els.emptyMessage.textContent = "재료를 모두 지웠어요. 아래 칸에 재료를 추가해 주세요.";
      renderChips({ index, part: "remove" });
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
  paintStepButtons();
  if (focus) {
    const chips = els.chipList.children;
    const li = chips[Math.min(focus.index, chips.length - 1)];
    const target = li ? li.querySelector(focus.part === "name" ? ".chip-name" : ".chip-remove") : els.addInput;
    target?.focus();
  }
}

// 지금 할 일의 버튼만 초록(주 버튼)으로: 인식 전 "재료 인식하기" → 인식 후 "이 재료로 레시피 만들기" → 조건을 연 뒤 "레시피 만들기"
function paintStepButtons() {
  const pairs = [[els.recognizeButton, els.resultSection.hidden], [els.recipeButton, els.recipeSection.hidden]];
  for (const [button, current] of pairs) {
    button.classList.toggle("btn-primary", current);
    button.classList.toggle("btn-ghost", !current);
  }
}

// 칩 이름을 그 자리에서 고치기 (Enter 저장, Esc 취소)
function startEdit(li, index) {
  const input = document.createElement("input");
  input.className = "chip-input";
  input.maxLength = 30;
  const original = state.ingredients[index].name; // 편집을 시작할 때의 이름
  input.value = original;
  li.querySelector(".chip-name").replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  // byKey: Enter·Esc로 끝냈으면 다시 그린 뒤 그 칩 이름으로 포커스를 돌려준다 (마우스로 다른 곳을 눌러 끝냈으면 그대로)
  const finish = (save, byKey = false) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    // 그사이 목록이 다시 그려져 index가 다른 재료를 가리키면 반영하지 않는다 (C-1)
    const same = state.ingredients[index]?.name === original;
    if (save && same && value && !hasIngredient(value, index)) {
      // 사람이 고친 이름은 확인된 것으로 본다
      state.ingredients[index] = { ...state.ingredients[index], name: value, confidence: "high" };
    }
    renderChips(byKey ? { index, part: "name" } : undefined);
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true, true); }
    if (e.key === "Escape") finish(false, true);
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

// 재료+조건+프로필(알레르기·싫어하는 재료)이 같은지 비교하는 키.
// 요청 중에 프로필을 바꾸거나 설정을 고치면 키가 달라져 응답을 버린다.
function currentRecipeKey() {
  const p = state.profile;
  const profileKey = p ? [p.id, p.allergies, p.dislikes] : null;
  return JSON.stringify([state.ingredients.map((i) => i.name), readOptions(), profileKey]);
}

// 레시피 목록 비우기
function clearRecipes() {
  state.recipes = [];
  state.recipeKey = null;
  els.recipeList.replaceChildren();
  showRecipeMessage("");
  updateRecipeButtons();
}

// 조건 패널 아래 문구. kind: "error"(실패, 빨강) | "note"(안내, 노랑)
function showRecipeMessage(text, kind = "error") {
  els.recipeError.className = `message ${kind}`;
  els.recipeError.textContent = text;
  els.recipeError.hidden = !text;
}

// 요청한 뒤 무엇이 바뀌어 결과를 버렸는지 알려 주는 문구 (A-6)
// before: 요청할 때의 프로필 { id, allergies, dislikes } 또는 null
function staleRecipeMessage(before) {
  const now = state.profile;
  if ((before?.id ?? null) !== (now?.id ?? null)) {
    return "프로필이 바뀌어서 만들던 레시피는 보여 드리지 않았어요. 필요하면 '레시피 만들기'를 다시 눌러 주세요.";
  }
  if (JSON.stringify([before?.allergies, before?.dislikes]) !== JSON.stringify([now?.allergies, now?.dislikes])) {
    return "프로필 설정이 바뀌어서 만들던 레시피는 보여 드리지 않았어요. 바뀐 설정으로 '레시피 만들기'를 다시 눌러 주세요.";
  }
  return "재료나 조건이 바뀌어서 만들던 레시피는 보여 드리지 않았어요. '레시피 만들기'를 다시 눌러 주세요.";
}

function updateRecipeButtons() {
  const busy = state.recipeBusy;
  const anyBusy = busy || state.busy; // 레시피 요청 중이거나 사진 인식 중
  els.generateButton.disabled = busy || state.busy || state.ingredients.length === 0;
  els.moreButton.hidden = state.recipes.length === 0;
  els.moreButton.disabled = busy || state.busy || state.recipes.length >= MAX_RECIPES;
  els.moreButton.textContent = state.recipes.length >= MAX_RECIPES ? `최대 ${MAX_RECIPES}개까지 볼 수 있어요` : "다른 레시피 보기";
  els.recipeLoading.hidden = !busy;
  // 요청 중에는 조건·재료를 못 바꾸게
  [els.optServings, els.optMinutes, els.optCuisine, els.optFridgeOnly].forEach((el) => { el.disabled = busy; });
  // 다시 고르기·레시피 만들기는 인식 중에도 잠근다 (setBusy가 잠근 것을 여기서 풀지 않게)
  els.resetButton.disabled = anyBusy;
  els.recipeButton.disabled = anyBusy || state.ingredients.length === 0;
  // 재료 칩은 마우스뿐 아니라 키보드(Tab·Enter)로도 못 건드리게
  els.chipList.classList.toggle("locked", anyBusy);
  els.chipList.inert = anyBusy;
  els.recognizeButton.disabled = busy || state.busy || !state.imageDataUrl;
  els.addForm.querySelector("button").disabled = busy;
  els.addInput.disabled = busy;
  paintStepButtons();
}

// 레시피 하나 요청. more=true면 기존 목록에 추가
async function requestRecipe(more) {
  if (state.recipeBusy || state.busy) return; // 인식 중이면 곧 재료가 바뀌므로 요청하지 않는다
  removeAllergenIngredients(); // 3단계: 알레르기 재료는 요청 전에 뺀다
  if (state.ingredients.length === 0) return;
  const key = currentRecipeKey();
  if (!more || state.recipeKey !== key) clearRecipes();
  if (state.recipes.length >= MAX_RECIPES) return;
  const options = readOptions();
  const profileAtStart = state.profile ? { id: state.profile.id, allergies: state.profile.allergies, dislikes: state.profile.dislikes } : null;
  showRecipeMessage("");
  state.recipeBusy = true;
  updateRecipeButtons();
  startLoadingText(els.recipeLoading, "레시피를 만드는 중… AI가 바쁘면 1분 넘게 걸릴 수 있어요.");
  announce("레시피를 만드는 중이에요.");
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
    // 그사이 재료·조건·프로필이 바뀌었으면 결과를 버리고, 왜 안 나왔는지 알린다 (A-6)
    if (currentRecipeKey() !== key) {
      showRecipeMessage(staleRecipeMessage(profileAtStart), "note");
      return;
    }
    state.recipeKey = key;
    if (data.removedIngredients?.length) showAllergyNotice(data.removedIngredients);
    const entry = { recipe: data.recipe, options, warnings: data.warnings || [], sourceIngredients: state.ingredients.map((i) => i.name) };
    state.recipes.unshift(entry);
    const card = renderRecipeCard(entry);
    els.recipeList.prepend(card);
    card.scrollIntoView({ behavior: "smooth", block: "start" });
    announce(`레시피가 나왔어요: ${data.recipe.title}`);
  } catch (err) {
    showRecipeMessage(err.message === "Failed to fetch" ? OFFLINE_MESSAGE : err.message);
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
  const allergenNames = warnings.filter((w) => w.startsWith("allergen:")).map((w) => w.slice(9).replace(/^[^(]*\((.*)\)$/, "$1")); // 첫 "(" 기준: 재료명에 괄호가 있어도 전체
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
  // 저장·저장 취소 실패 안내는 누른 버튼 바로 아래에 (조건 패널은 화면 밖일 수 있음)
  if (!saved) {
    const saveError = el("p", "message error save-error");
    saveError.setAttribute("role", "alert");
    saveError.hidden = true;
    card.append(saveError);
  }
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
// keepalive: 페이지를 떠나는 중에도 요청이 끝까지 가게 (메모 저장)
async function api(method, url, body, { keepalive = false } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      keepalive,
    });
  } catch {
    throw new Error(OFFLINE_MESSAGE);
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
  // 키보드·화면 읽기 사용자가 숨겨진 화면에 남지 않게, 포커스가 새 화면 밖이면 새 화면 제목으로 옮긴다
  const screen = $(id);
  const active = document.activeElement;
  if (active && active !== document.body && !screen.contains(active)) focusHeading(screen);
}

// 제목(h2·h3)으로 포커스 (제목은 Tab 순서에는 넣지 않음)
function focusHeading(container) {
  const heading = [...container.querySelectorAll("h2, h3")].find((h) => h.offsetParent !== null);
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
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
  // 남은 재료가 없으면 조건 패널(안내가 있는 곳)이 닫히므로, 재료 칸에 이유와 할 일을 적는다
  if (!state.ingredients.length) {
    els.emptyMessage.textContent = `알레르기 재료라 제외했어요: ${removed.join(", ")}. 다른 재료를 추가해 주세요.`;
    announce(els.emptyMessage.textContent);
  }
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
// 빠르게 연달아 고르면 마지막 선택만 반영한다 (늦게 온 이전 응답은 버림)
let selectSeq = 0;
async function selectProfile(profile) {
  const seq = ++selectSeq;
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
  let items = [];
  try {
    items = (await api("GET", `/api/profiles/${profile.id}/recipes`)).items;
  } catch {
    // 목록을 못 읽으면 빈 목록
  }
  if (seq !== selectSeq) return; // 그사이 다른 프로필을 골랐음
  state.savedItems = items;
  state.savedIds = new Set(items.map((i) => i.recipe.id));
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
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || els.profileMenu.hidden) return;
  const inMenu = els.profileMenu.contains(document.activeElement);
  closeProfileMenu();
  if (inMenu) els.profileButton.focus(); // 닫힌 메뉴 안에 포커스가 남지 않게
});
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

// focus: { toggle: 이름 } 또는 { list: "custom"|"dislike", index } 이면 다시 그린 뒤 그 자리로 포커스 (A-12)
function renderSettingsForm(focus) {
  const f = state.form;
  // 정해진 알레르기 항목: 누르면 켜짐/꺼짐
  els.allergyOptions.replaceChildren();
  for (const name of state.allergens.options) {
    const b = el("button", "toggle-chip", name);
    b.type = "button";
    b.dataset.name = name;
    b.setAttribute("aria-pressed", String(f.allergies.includes(name)));
    b.addEventListener("click", () => {
      f.allergies = f.allergies.includes(name) ? f.allergies.filter((a) => a !== name) : [...f.allergies, name];
      renderSettingsForm({ toggle: name });
    });
    els.allergyOptions.append(b);
  }
  // 직접 입력한 알레르기
  const custom = f.allergies.filter((a) => !state.allergens.options.includes(a));
  renderRemovableChips(els.customAllergyList, custom, (i) => { f.allergies = f.allergies.filter((a) => a !== custom[i]); renderSettingsForm({ list: "custom", index: i }); });
  renderRemovableChips(els.dislikeList, f.dislikes, (i) => { f.dislikes.splice(i, 1); renderSettingsForm({ list: "dislike", index: i }); });

  if (focus?.toggle) [...els.allergyOptions.children].find((b) => b.dataset.name === focus.toggle)?.focus();
  if (focus?.list) {
    // 지운 자리의 다음 ×, 없으면 앞 ×, 하나도 없으면 입력칸
    const [listEl, input] = focus.list === "custom" ? [els.customAllergyList, els.customAllergyInput] : [els.dislikeList, els.dislikeInput];
    const xs = listEl.querySelectorAll(".chip-remove");
    (xs[Math.min(focus.index, xs.length - 1)] || input).focus();
  }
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
  const saveError = button.closest(".recipe-card")?.querySelector(".save-error");
  if (saveError) saveError.hidden = true;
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
    if (saveError) {
      saveError.textContent = err.message;
      saveError.hidden = false;
    } else {
      showRecipeMessage(err.message);
    }
  } finally {
    button.disabled = false;
    paintSaveButton(button);
  }
}

// ───── 내 레시피 ─────

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, "");

async function openSaved() {
  if (!state.profile) return;
  flushMemo(); // 쓰던 메모는 state.detail을 비우기 전에 저장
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
    card.dataset.recipeId = r.id;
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
  flushMemo(); // 이전 레시피의 메모가 다음 레시피로 넘어가지 않게
  state.detail = item;
  els.savedDetailCard.replaceChildren(renderRecipeCard({ recipe: item.recipe, warnings: item.warnings }, { saved: true }));
  els.memoInput.value = item.memo || "";
  els.memoStatus.textContent = "";
  els.sourceIngredients.textContent = item.sourceIngredients.length ? item.sourceIngredients.join(", ") : "기록 없음";
  els.savedListView.hidden = true;
  els.savedDetailView.hidden = false;
  window.scrollTo({ top: 0 });
  focusHeading(els.savedDetailCard); // 누른 목록 카드가 숨겨지므로 레시피 제목으로
}

// 메모 자동 저장: 입력을 멈추고 1초 뒤 (F3-17)
async function saveMemo(item, memo, { keepalive = false } = {}) {
  els.memoStatus.textContent = "저장 중…";
  try {
    const { item: updated } = await api("PATCH", `/api/profiles/${state.profile.id}/recipes/${item.recipe.id}`, { memo }, { keepalive });
    item.memo = updated.memo;
    if (state.detail === item) els.memoStatus.textContent = "메모를 저장했어요.";
  } catch (err) {
    if (state.detail === item) els.memoStatus.textContent = err.message;
  }
}
// 기다리는 메모가 있으면 바로 저장. keepalive=true는 페이지를 떠날 때(탭 닫기·새로고침)
function flushMemo(keepalive = false) {
  if (!memoTimer) return;
  clearTimeout(memoTimer);
  memoTimer = null;
  const item = state.detail;
  if (item && els.memoInput.value !== item.memo) saveMemo(item, els.memoInput.value, { keepalive });
}
els.memoInput.addEventListener("input", () => {
  clearTimeout(memoTimer);
  els.memoStatus.textContent = "입력 중…";
  const item = state.detail;
  const memo = els.memoInput.value; // 입력한 순간의 값 (나중에 입력칸이 다른 레시피로 바뀌어도 섞이지 않게)
  memoTimer = setTimeout(() => {
    memoTimer = null;
    // 고쳤다가 원래대로 돌렸으면 저장하지 않는다
    if (memo !== item.memo) saveMemo(item, memo);
    else if (state.detail === item) els.memoStatus.textContent = "";
  }, MEMO_DELAY_MS);
});
// 탭을 닫거나 새로고침·다른 앱으로 갈 때 기다리던 메모를 바로 보낸다 (1초 디바운스 중 유실 방지)
window.addEventListener("pagehide", () => flushMemo(true));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushMemo(true); });

els.savedBackButton.addEventListener("click", () => {
  flushMemo();
  const back = state.detail;
  state.detail = null;
  els.savedDetailView.hidden = true;
  els.savedListView.hidden = false;
  renderSavedList();
  // 보던 레시피의 목록 카드로 포커스를 돌려준다 (검색에 안 걸리면 목록 제목으로)
  const card = back && [...els.savedList.children].find((c) => c.dataset.recipeId === back.recipe.id);
  if (card) card.focus(); else focusHeading(els.savedListView);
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
  focusHeading(els.savedListView);
  announce("레시피를 지웠어요.");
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
