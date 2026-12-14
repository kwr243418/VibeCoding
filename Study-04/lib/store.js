// 작성: 2026-12-15 01:46
// 3단계: data/db.json 저장소. 메모리에 들고 있다가 바뀔 때마다 순서대로(큐) 안전하게(tmp → rename) 파일에 쓴다.
const fs = require("fs");
const path = require("path");

const EMPTY = () => ({ version: 1, profiles: [] });

// 파일 이름에 쓸 시각 (예: 20261215-014600)
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function createStore(dir) {
  const file = path.join(dir, "db.json");
  const tmp = `${file}.tmp`;
  fs.mkdirSync(dir, { recursive: true });

  // 시작할 때 한 번 읽기. 없으면 새로 만들고, 깨져 있으면 백업하고 빈 상태로 시작한다. (F3-3)
  let db;
  try {
    db = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!db || typeof db !== "object" || !Array.isArray(db.profiles)) throw new SyntaxError("형식이 맞지 않음");
  } catch (err) {
    if (err.code !== "ENOENT") {
      const backup = `${file}.broken-${stamp()}`;
      fs.renameSync(file, backup);
      console.warn(`[store] db.json을 읽지 못해 ${path.basename(backup)}로 옮기고 빈 상태로 시작합니다. (${err.message})`);
    }
    db = EMPTY();
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  }

  // 쓰기 큐: 앞 쓰기가 끝난 뒤에 다음 쓰기 (F3-2). 실패해도 큐는 계속 돈다.
  let queue = Promise.resolve();
  function persist() {
    const snapshot = JSON.stringify(db, null, 2);
    const job = queue.then(async () => {
      await fs.promises.writeFile(tmp, snapshot); // F3-1: 먼저 tmp에
      await fs.promises.rename(tmp, file); // 다 쓴 뒤 바꿔 넣기
    });
    queue = job.catch((err) => console.error("[store] 저장 실패:", err.message));
    return job;
  }

  return {
    // 읽기 전용으로 쓴다 (바꿀 때는 mutate)
    get db() {
      return db;
    },
    // fn이 db를 바꾸고 결과를 돌려주면, 파일에 쓴 뒤 그 결과를 돌려준다. fn이 던지면 쓰지 않는다.
    async mutate(fn) {
      const result = fn(db);
      await persist();
      return result;
    },
    file,
  };
}

module.exports = { createStore };
