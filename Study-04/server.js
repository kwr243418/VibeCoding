// 작성: 2026-12-14 19:08 / 수정: 2026-12-15 01:36 (2단계 /api/recipes 추가), 2026-12-15 01:48 (3단계 프로필·저장 API), 2026-12-15 02:46 (잘못된 URL 400, 다른 사이트 요청 차단(Host·Origin·Content-Type), 연결 끊기면 AI 호출 중단, 정적 파일 ETag·304·nosniff, 파일 읽기 오류 처리), 2026-12-15 03:01 (UX: 오류 문구에 할 수 있는 일 추가, 기술 용어 제거)
// 로컬 서버: public/ 정적 파일 + /api 라우트. API 키는 이 서버만 알고 브라우저로 보내지 않는다.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream");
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
// 다른 웹사이트(CSRF)나 DNS 리바인딩으로 들어온 /api 요청을 막기 위한 허용 주소
const ALLOWED_HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const ALLOWED_ORIGINS = ALLOWED_HOSTS.map((h) => `http://${h}`);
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
  const tooLarge = maxBytes === MAX_BODY_BYTES ? "사진이 너무 커요. 더 작은 사진으로 시도해 주세요." : "보낸 내용이 너무 커요. 내용을 줄여서 다시 시도해 주세요.";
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
        reject(new ApiError(400, "BAD_JSON", "요청을 읽지 못했어요. 페이지를 새로고침한 뒤 다시 시도해 주세요."));
      }
    });
    req.on("error", reject);
  });
}

// /api 요청 검사: 이 컴퓨터의 이 서버 주소로 온 요청만, JSON 본문만 받는다 (A-3)
function checkApiRequest(req) {
  const host = String(req.headers.host || "").toLowerCase();
  if (!ALLOWED_HOSTS.includes(host)) {
    throw new ApiError(403, "FORBIDDEN_HOST", `이 주소로는 요청할 수 없어요. http://localhost:${PORT} 에서 열어 주세요.`);
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !ALLOWED_ORIGINS.includes(origin)) {
    throw new ApiError(403, "FORBIDDEN_ORIGIN", `다른 사이트에서 보낸 요청은 받지 않아요. http://localhost:${PORT} 화면에서 다시 시도해 주세요.`);
  }
  const hasBody = Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"] !== undefined;
  const type = String(req.headers["content-type"] || "").toLowerCase();
  if (["POST", "PUT", "PATCH"].includes(req.method) && hasBody && !type.startsWith("application/json")) {
    throw new ApiError(415, "UNSUPPORTED_TYPE", "요청 형식이 올바르지 않아요. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
  }
}

// 응답을 다 보내기 전에 브라우저 연결이 끊기면 abort되는 signal (AI 호출·재시도를 멈추는 데 씀, P-1)
function clientGoneSignal(res) {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

// POST /api/recognize
async function handleRecognize(req, res) {
  const signal = clientGoneSignal(res);
  const body = await readJsonBody(req, MAX_BODY_BYTES);
  if (!body || !isValidImageDataUrl(body.image)) {
    throw new ApiError(400, "BAD_IMAGE", "JPG, PNG, WebP 사진만 올릴 수 있어요.");
  }
  const result = await recognizeIngredients(body.image, { apiKey: API_KEY, signal });
  sendJson(res, 200, result);
}

// POST /api/recipes (요청 검사는 generateRecipe 안에서)
// profileId가 있으면 그 프로필의 알레르기·싫어하는 재료를 db에서 읽어 쓴다 (F3-9)
async function handleRecipes(req, res) {
  const signal = clientGoneSignal(res);
  const body = await readJsonBody(req);
  let profile = null;
  if (body && body.profileId !== undefined) {
    if (typeof body.profileId !== "string") throw new ApiError(400, "BAD_REQUEST", "프로필 형식이 올바르지 않아요.");
    profile = profiles.findProfile(store.db, body.profileId);
  }
  const result = await generateRecipe(body, { apiKey: API_KEY, profile, signal });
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
    // 크기·수정 시각으로 만든 ETag. 브라우저가 가진 것과 같으면 본문 없이 304 (P-6)
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = {
      "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
      ETag: etag,
    };
    const ifNoneMatch = String(req.headers["if-none-match"] || "").split(",").map((t) => t.trim());
    if (ifNoneMatch.includes(etag) || ifNoneMatch.includes("*")) {
      res.writeHead(304, headers);
      return res.end();
    }
    // 파일이 열린 뒤에 200을 보낸다. 읽기 오류가 나도 서버가 죽지 않게 처리 (A-13)
    const stream = fs.createReadStream(filePath);
    stream.once("open", () => {
      res.writeHead(200, headers);
      pipeline(stream, res, () => {}); // 끊기거나 실패하면 양쪽 정리 (오류는 아래 error에서 기록)
    });
    stream.on("error", (e) => {
      console.error(`[server] 파일 읽기 실패 ${rel}: ${e.message}`);
      if (!res.headersSent) sendError(res, 500, "READ_FAILED", "파일을 읽지 못했어요. 다시 시도해 주세요.");
      else res.destroy();
    });
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    // 주소 해석은 Host 헤더를 쓰지 않고 고정 기준으로, 실패하면 400 (A-2: 예전엔 처리 안 된 오류로 서버가 죽었음)
    let pathname;
    try {
      ({ pathname } = new URL(req.url, "http://localhost"));
    } catch {
      return sendError(res, 400, "BAD_PATH", "잘못된 주소예요.");
    }
    if (pathname.startsWith("/api/")) checkApiRequest(req);
    if (pathname === "/api/recognize") {
      if (req.method !== "POST") return sendError(res, 405, "METHOD", "허용되지 않은 요청이에요.");
      return await handleRecognize(req, res);
    }
    if (pathname === "/api/recipes") {
      if (req.method !== "POST") return sendError(res, 405, "METHOD", "허용되지 않은 요청이에요.");
      return await handleRecipes(req, res);
    }
    if (await handleProfileApi(req, res, pathname)) return;
    if (pathname.startsWith("/api/")) return sendError(res, 404, "NOT_FOUND", "없는 주소예요. 주소를 확인해 주세요.");
    if (req.method !== "GET" && req.method !== "HEAD") return sendError(res, 405, "METHOD", "허용되지 않은 요청이에요.");
    return serveStatic(req, res, pathname);
  } catch (err) {
    // 브라우저 연결이 이미 끊겼으면 보낼 곳이 없다
    if (err instanceof ApiError && err.code === "ABORTED") {
      console.log(`[server] 브라우저 연결이 끊겨 AI 요청을 멈췄어요 (${req.method} ${req.url})`);
      return;
    }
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
