// 작성: 2026-12-15 18:21 / 수정: 2026-12-15 19:07 (4-2 GET /api/dictionary 라우트 추가) / 수정: 2026-12-15 19:29 (4-3 GET /api/quiz 라우트 추가)
// 목포 사투리 번역기 서버: 시작(설정·.env·데이터 읽기), 공통 검사, 라우팅, 정적 파일. 기능 로직은 lib/에 둔다.
const http = require("http");
const path = require("path");
const config = require("./lib/config");
const { ApiError, MESSAGES, sendJson, sendError, readJsonBody, checkApiRequest, serveStatic } = require("./lib/http");
const { loadDictionary, DictionaryError, getEntries, countVerified, searchEntries } = require("./lib/dictionary");
const { buildMatchers, runTranslate } = require("./lib/translate");
const { makeQuiz, parseIds } = require("./lib/quiz");

// .env 읽기 (파일이 없어도 시작. 이미 있는 환경 변수는 덮어쓰지 않음. 키 값은 출력하지 않음)
try {
  process.loadEnvFile(config.ENV_FILE);
} catch (err) {
  if (err.code !== "ENOENT") console.warn(`[server] .env 파일을 읽지 못했어요(${err.code || "형식 오류"}). AI 없이 시작합니다.`);
}
const API_KEY = String(process.env.OPENROUTER_API_KEY || "").trim();

// 사투리 데이터 읽기 + 시작 검사 (실패하면 한국어 오류 후 종료 코드 1)
let dict;
try {
  dict = loadDictionary(config.DATA_FILE);
} catch (err) {
  console.error(err instanceof DictionaryError ? err.message : `[server] 데이터 읽기 중 오류: ${err.message}`);
  process.exit(1);
}
for (const w of dict.warnings) console.warn(`[데이터 경고] ${w}`);
const ENTRIES = getEntries(dict);
const ENTRY_BY_ID = new Map(ENTRIES.map((e) => [e.id, e]));
const MATCHERS = buildMatchers(ENTRIES);

// AI 모듈 (ai-engineer 담당 lib/ai/translate.js). 없거나 읽기 실패면 AI만 끄고 시작한다
let translateWithAI = null;
const AI_MODULE = path.join(__dirname, "lib", "ai", "translate.js");
try {
  ({ translateWithAI } = require(AI_MODULE));
  if (typeof translateWithAI !== "function") throw new Error("translateWithAI 함수를 내보내지 않아요.");
} catch (err) {
  translateWithAI = null;
  if (err.code === "MODULE_NOT_FOUND" && String(err.message).includes(AI_MODULE)) console.warn("[server] AI 모듈(lib/ai/translate.js)이 아직 없어 AI 번역을 끕니다.");
  else console.error("[server] AI 모듈을 읽지 못해 AI 번역을 끕니다:", err.message);
}
const AI_ENABLED = Boolean(API_KEY && translateWithAI);
if (!API_KEY) console.log("[server] AI 번역 꺼짐: OPENROUTER_API_KEY 없음");

// 응답을 다 보내기 전에 브라우저 연결이 끊기면 abort되는 signal
function clientGoneSignal(res) {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

// 허용 메서드 확인
function allow(req, ...methods) {
  if (!methods.includes(req.method)) throw new ApiError(405, "METHOD_NOT_ALLOWED", MESSAGES.METHOD_NOT_ALLOWED);
}

// GET /api/health — ai는 키·모듈이 있는지만(키 값은 보내지 않음)
function handleHealth(req, res) {
  allow(req, "GET");
  sendJson(res, 200, { ok: true, ai: AI_ENABLED, total: ENTRIES.length, verifiedCount: countVerified(dict) });
}

// POST /api/translate — 입력이 맞으면 AI가 실패해도 200 + dictResult
async function handleTranslate(req, res) {
  allow(req, "POST");
  const body = await readJsonBody(req, config.MAX_BODY_BYTES);
  const clientSignal = clientGoneSignal(res);
  const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(config.AI_SERVER_TIMEOUT_MS)]);
  const result = await runTranslate(body, {
    matchers: MATCHERS,
    entries: ENTRIES,
    entryById: ENTRY_BY_ID,
    apiKey: API_KEY,
    translateWithAI,
    signal,
    clientSignal,
    maxChars: config.MAX_TEXT_CHARS,
  });
  if (result === null) {
    console.log("[server] 브라우저 연결이 끊겨 AI 번역을 멈췄어요.");
    return;
  }
  sendJson(res, 200, result);
}

// GET /api/dictionary?q= — q 없으면 전체(데이터 순서), 0개도 200. q가 여러 개면 첫 값만 쓴다
function handleDictionary(req, res) {
  allow(req, "GET");
  const q = new URL(req.url, "http://localhost").searchParams.get("q");
  const result = searchEntries(ENTRIES, q, { maxChars: config.MAX_QUERY_CHARS });
  if (result.error) throw new ApiError(400, "QUERY_TOO_LONG", `검색어는 ${config.MAX_QUERY_CHARS}자 이하로 입력해 주세요.`);
  sendJson(res, 200, result);
}

// 퀴즈 오류 문구 (backend.md 2.5)
const QUIZ_ERRORS = {
  BAD_IDS: [400, "다시 풀 문제 정보가 올바르지 않아요."],
  QUIZ_ITEMS_NOT_FOUND: [404, "오답 노트의 문제를 사전에서 찾지 못했어요. 오답 노트를 비우고 새로 풀어 주세요."],
  NOT_ENOUGH_DATA: [422, "퀴즈를 만들 데이터가 부족해요."],
};

// GET /api/quiz?ids= — ids 없으면 새 판(10문제), 있으면 그 항목만 다시 풀기(최대 10개). 채점은 브라우저
function handleQuiz(req, res) {
  allow(req, "GET");
  const ids = parseIds(new URL(req.url, "http://localhost").searchParams.get("ids"));
  const result = ids?.error ? ids : makeQuiz(ENTRIES, dict.resultMessages, { ids, size: config.QUIZ_SIZE });
  if (result.error) {
    const [status, message] = QUIZ_ERRORS[result.error];
    throw new ApiError(status, result.error, message);
  }
  sendJson(res, 200, result);
}

// /api 라우트 표
const ROUTES = {
  "/api/health": handleHealth,
  "/api/dictionary": handleDictionary,
  "/api/translate": handleTranslate,
  "/api/quiz": handleQuiz,
};

const server = http.createServer(async (req, res) => {
  const started = performance.now();
  res.setHeader("X-Content-Type-Options", "nosniff");
  // 요청 로그: 메서드 경로 상태 소요ms (입력 문장·쿼리·키는 남기지 않음)
  res.on("finish", () => {
    const p = String(req.url || "").split("?")[0];
    console.log(`${req.method} ${p} ${res.statusCode} ${Math.round(performance.now() - started)}ms`);
  });
  let pathname = "";
  try {
    try {
      ({ pathname } = new URL(req.url, "http://localhost"));
    } catch {
      return sendError(res, 400, "BAD_PATH", MESSAGES.BAD_PATH);
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      checkApiRequest(req, { allowedHosts: config.ALLOWED_HOSTS, allowedOrigins: config.ALLOWED_ORIGINS, port: config.PORT });
      const handler = ROUTES[pathname];
      if (!handler) throw new ApiError(404, "NOT_FOUND", MESSAGES.NOT_FOUND);
      return await handler(req, res);
    }
    if (req.method !== "GET" && req.method !== "HEAD") throw new ApiError(405, "METHOD_NOT_ALLOWED", MESSAGES.METHOD_NOT_ALLOWED);
    return serveStatic(req, res, req.url.split("?")[0], config.PUBLIC_DIR);
  } catch (err) {
    if (res.headersSent) return res.destroy();
    if (err instanceof ApiError) {
      if (err.status === 413) res.setHeader("Connection", "close");
      return sendError(res, err.status, err.code, err.message);
    }
    console.error(`[server] 처리 중 오류 (${req.method} ${pathname}):`, err);
    return sendError(res, 500, "INTERNAL", MESSAGES.INTERNAL);
  }
});

// 포트를 이미 쓰는 등 시작 실패는 한국어로 알리고 종료
server.on("error", (err) => {
  console.error(err.code === "EADDRINUSE" ? `[server] ${config.PORT}번 포트를 이미 다른 프로그램이 쓰고 있어요. PORT 환경 변수로 다른 포트를 지정해 주세요.` : `[server] 서버를 시작하지 못했어요: ${err.message}`);
  process.exit(1);
});

server.listen(config.PORT, config.HOST, () => {
  console.log(`목포 사투리 번역기 서버 실행 중: http://localhost:${config.PORT} (사투리 항목 ${ENTRIES.length}개, 검증 ${countVerified(dict)}개)`);
});
