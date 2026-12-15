// 쇼핑 리스트 — 아이템 추가 / 삭제 / 체크, localStorage에 자동 저장
const STORAGE_KEY = "shopping-list-items";

const form = document.getElementById("add-form");
const input = document.getElementById("item-input");
const listEl = document.getElementById("list");
const emptyEl = document.getElementById("empty");
const summaryEl = document.getElementById("summary");
const clearDoneBtn = document.getElementById("clear-done");

let items = load();

function load() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

function render() {
  listEl.innerHTML = "";

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "item" + (item.done ? " done" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = "item-" + item.id;
    checkbox.checked = item.done;
    checkbox.addEventListener("change", () => toggleItem(item.id));

    const label = document.createElement("label");
    label.htmlFor = checkbox.id;
    label.textContent = item.text; // textContent로 넣어 HTML 주입 방지

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "delete-btn";
    delBtn.textContent = "✕";
    delBtn.setAttribute("aria-label", `${item.text} 삭제`);
    delBtn.addEventListener("click", () => deleteItem(item.id));

    li.append(checkbox, label, delBtn);
    listEl.appendChild(li);
  }

  const total = items.length;
  const doneCount = items.filter((i) => i.done).length;
  emptyEl.hidden = total > 0;
  summaryEl.textContent = total
    ? `전체 ${total}개 · 남은 것 ${total - doneCount}개`
    : "장보기 목록을 만들어 보세요";
  clearDoneBtn.disabled = doneCount === 0;
}

function addItem(text) {
  items.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, done: false });
  save();
  render();
}

function toggleItem(id) {
  const item = items.find((i) => i.id === id);
  if (item) item.done = !item.done;
  save();
  render();
}

function deleteItem(id) {
  items = items.filter((i) => i.id !== id);
  save();
  render();
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  addItem(text);
  input.value = "";
  input.focus();
});

clearDoneBtn.addEventListener("click", () => {
  items = items.filter((i) => !i.done);
  save();
  render();
});

render();
input.focus();
