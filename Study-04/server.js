// 작성: 2026-12-14 19:08 / 수정: 2026-12-15 01:36 (2단계 /api/recipes 추가), 2026-12-15 01:48 (3단계 프로필·저장 API)
// 로컬 서버: public/ 정적 파일 + /api 라우트. API 키는 이 서버만 알고 브라우저로 보내지 않는다.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { ApiError } = require("./lib/openrouter");
const { recognizeIngredients, isValidImageDataUrl } = require("./lib/recognize");
const { generateRecipe } = require("./lib/recipes");
const { createStore } = require("./lib/store");
const profiles = require("./lib/profiles");
const { ALLERGEN_OPTIONS, ALLERGEN_KEYWORDS } = require("./lib/allergens");

const HOST = "127.0.0.1"; // 로그인이 없으므로 이 컴퓨터에서만 접속 허용
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 8 * 1024 * 1024; // 사진 업로드
const MAX_JSON_BYTES = 200 * 1024; // 그 밖의 요청 (PRD_step3: 전체 요청 200KB)
// 프로필·저장 레시피 파일 (DATA_DIR로 바꿀 수 있음: 테스트용)
const store = createStore(process.env.DATA_DIR || path.join(__dirname, "data"));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// .env 파일에서 키 읽기 (값은 어디에도 출력하지 않음)
function loadApiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
  try {
    const text = fs.readFileSync(path.join(__dirname, ".env"), "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("OPENROUTER_API_KEY=")) {
        return line.slice("OPENROUTER_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    // 파일 없음 → 아래에서 안내
  }
  return "";
}

const API_KEY = loadApiKey();
if (!API_KEY) {
  console.error("OPENROUTER_API_KEY를 찾지 못했어요. .env.example을 참고해 .env 파일에 키를 넣어 주세요.");
  process.exit(1);
}

// JSON 응답 보내기
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

// 요청 본문을 JSON으로 읽기 (크기 제한)
function readJsonBody(req, maxBytes = MAX_JSON_BYTES) {
  const tooLarge = maxBytes === MAX_BODY_BYTES ? "사진이 너무 커요. 더 작은 사진으로 시도해 주세요." : "요청이 너무 커요.";
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > maxBytes) {
      reject(new ApiError(413, "TOO_LARGE", tooLarge));
      return;
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > maxBytes) {
        failed = true;
        reject(new ApiError(413, "TOO_LARGE", tooLarge));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new ApiError(400, "BAD_JSON", "요청 형식이 올바르지 않아요."));
      }
    });
    req.on("error", reject);
  });
}

// POST /api/recognize
async function handleRecognize(req, res) {
  const body = await readJsonBody(req, MAX_BODY_BYTES);
  if (!body || !isValidImageDataUrl(body.image)) {
    throw new ApiError(400, "BAD_IMAGE", "JPG, PNG, WebP 사진만 올릴 수 있어요.");
  }
  const result = await recognizeIngredients(body.image, { apiKey: API_KEY });
  sendJson(res, 200, result);
}

// POST /api/recipes (요청 검사는 generateRecipe 안에서)
// profileId가 있으면 그 프로필의 알레르기·싫어하는 재료를 db에서 읽어 쓴다 (F3-9)
async function handleRecipes(req, res) {
  const body = await readJsonBody(req);
  let profile = null;
  if (body && body.profileId !== undefined) {
    if (typeof body.profileId !== "string") throw new ApiError(400, "BAD_REQUEST", "프로필 형식이 올바르지 않아요.");
    profile = profiles.findProfile(store.db, body.profileId);
  }
  const result = await generateRecipe(body, { apiKey: API_KEY, profile });
  sendJson(res, 200, result);
}

// 3단계 API: /api/allergens, /api/profiles[/:id[/recipes[/:recipeId]]]
const ID = "([A-Za-z0-9-]{1,64})";
const PROFILE_RE = new RegExp(`^/api/profiles/${ID}$`);
const SAVED_RE = new RegExp(`^/api/profiles/${ID}/recipes$`);
const SAVED_ONE_RE = new RegExp(`^/api/profiles/${ID}/recipes/${ID}$`);

// 처리했으면 true
async function handleProfileApi(req, res, pathname) {
  const m = req.method;
  let match;
  const method = (...allowed) => {
    if (!allowed.includes(m)) throw new ApiError(405, "METHOD", "허용되지 않은 요청이에요.");
  };
  if (pathname === "/api/allergens") {
    method("GET");
    sendJson(res, 200, { options: ALLERGEN_OPTIONS, keywords: ALLERGEN_KEYWORDS });
  } else if (pathname === "/api/profiles") {
    method("GET", "POST");
    if (m === "GET") sendJson(res, 200, { profiles: profiles.listProfiles(store) });
    else sendJson(res, 201, { profile: await profiles.createProfile(store, await readJsonBody(req)) });
  } else if ((match = pathname.match(PROFILE_RE))) {
    method("PUT", "DELETE");
    if (m === "PUT") sendJson(res, 200, { profile: await profiles.updateProfile(store, match[1], await readJsonBody(req)) });
    else { await profiles.deleteProfile(store, match[1]); res.writeHead(204).end(); }
  } else if ((match = pathname.match(SAVED_RE))) {
    method("GET", "POST");
    if (m === "GET") sendJson(res, 200, { items: profiles.listSaved(store, match[1]) });
    else {
      const { item, created } = await profiles.saveRecipe(store, match[1], await readJsonBody(req));
      sendJson(res, created ? 201 : 200, { item });
    }
  } else if ((match = pathname.match(SAVED_ONE_RE))) {
    method("PATCH", "DELETE");
    if (m === "PATCH") sendJson(res, 200, { item: await profiles.updateMemo(store, match[1], match[2], await readJsonBody(req)) });
    else { await profiles.deleteSaved(store, match[1], match[2]); res.writeHead(204).end(); }
  } else {
    return false;
  }
  return true;
}

// public/ 아래 파일만 내보낸다. 밖으로 나가는 경로는 404.
function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return sendError(res, 400, "BAD_PATH", "잘못된 주소예요.");
  }
  if (decoded.includes("\0") || decoded.split(/[\\/]/).includes("..")) {
    return sendError(res, 404, "NOT_FOUND", "찾을 수 없어요.");
  }
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendError(res, 404, "NOT_FOUND", "찾을 수 없어요.");
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendError(res, 404, "NOT_FOUND", "찾을 수 없어요.");
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (pathname === "/api/recognize") {
      if (req.method !== "POST") return sendError(res, 405, "METHOD", "허용되지 않은 요청이에요.");
      return await handleRecognize(req, res);
    }
    if (pathname === "/api/recipes") {
      if (req.method !== "POST") return sendError(res, 405, "METHOD", "허용되지 않은 요청이에요.");
      return await handleRecipes(req, res);
    }
    if (await handleProfileApi(req, res, pathname)) return;
    if (pathname.startsWith("/api/")) return sendError(res, 404, "NOT_FOUND", "없는 API예요.");
    if (req.method !== "GET" && req.method !== "HEAD") return sendError(res, 405, "METHOD", "허용되지 않은 요청이에요.");
    return serveStatic(req, res, pathname);
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 413) res.setHeader("Connection", "close");
      return sendError(res, err.status, err.code, err.message);
    }
    console.error("[server] 처리 중 오류:", err);
    return sendError(res, 500, "INTERNAL", "서버에서 문제가 생겼어요. 다시 시도해 주세요.");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`냉장고 레시피 서버 실행 중: http://localhost:${PORT}`);
});
