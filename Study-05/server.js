// 작성: 2026-12-15 03:33 / 수정: 2026-12-15 05:18 (PDF 요약 앱: index_pdf.html, POST /api/pdf/extract·/api/pdf/summarize, FAKE_AI), 2026-12-15 05:32 (extract 응답에 unmappedRatio 전달), 2026-12-15 05:55 (워커 스레드 추출·503 BUSY·error.reason·totalCharsIsEstimate)
// Study-05 로컬 서버
//   AI 공감 다이어리: index.html + POST /api/diary/analyze (PRD_step1.md)
//   PDF 문서 요약: index_pdf.html + POST /api/pdf/extract, POST /api/pdf/summarize (PRD_pdf.md)
// API 키는 이 서버만 알고 브라우저로 보내지 않는다. 서버는 일기·PDF·요약을 저장하지 않는다(상태 없음).
const http = require("http");
const fs = require("fs");
const path = require("path");
const { performance } = require("perf_hooks");
const { ApiError } = require("./lib/openrouter");
const { analyzeDiary, validateText } = require("./lib/diary");
const { extractInWorker } = require("./lib/pdf_worker"); // lib/pdf.js를 워커 스레드에서 실행

const HOST = "127.0.0.1"; // 로그인이 없으므로 이 컴퓨터에서만 접속 허용
const PORT = Number(process.env.PORT) || 3000;
// 내보내는 화면 파일 (그 밖의 경로는 404)
const PAGES = {
  "/": { file: path.join(__dirname, "index.html"), name: "index.html" },
  "/index.html": { file: path.join(__dirname, "index.html"), name: "index.html" },
  "/index_pdf.html": { file: path.join(__dirname, "index_pdf.html"), name: "index_pdf.html" },
};
// 경로별 본문 상한: 다이어리 16KB(PRD F1-1), PDF 추출 10MB(PRD F-2), 요약 256KB(PRD F-3)
const MAX_BODY_BYTES = 16 * 1024;
const PDF_MAX_BYTES = 10 * 1024 * 1024;
const SUMMARIZE_MAX_BYTES = 256 * 1024;
const MAX_FILE_NAME_CHARS = 100;
// 시험 전용: FAKE_AI=1이면 요약에 실제 AI 대신 고정 답을 쓴다 (다이어리는 영향 없음)
const FAKE_AI = process.env.FAKE_AI === "1";

// 다른 사이트 요청·DNS 리바인딩을 막기 위한 허용 Host·Origin
const ALLOWED_HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const ALLOWED_ORIGINS = ALLOWED_HOSTS.map((h) => `http://${h}`);
// 파일로 연 index.html(file://)은 Origin이 "null"로 온다 → CORS 헤더를 주고 허용 (PRD 3. 출처 검사)
const NULL_ORIGIN = "null";
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "null",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-File-Name",
  "Access-Control-Max-Age": "600",
  Vary: "Origin",
};

// .env에서 키 읽기 (환경 변수가 있으면 그것을 씀). 값은 어디에도 출력하지 않는다.
function loadApiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
  try {
    const text = fs.readFileSync(path.join(__dirname, ".env"), "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim().replace(/^export\s+/, "");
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
  console.error("OPENROUTER_API_KEY를 찾지 못했어요. .env.example을 참고해 .env 파일에 키를 넣은 뒤 다시 실행해 주세요.");
  process.exit(1);
}

// JSON 응답 보내기 (API 응답은 캐시하지 않음)
function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(data));
}

// 오류 응답: 항상 { error: { code, message } }. 같은 code 안에서 안내를 나눌 때만 reason을 더한다(예: NO_TEXT + "FONT").
function sendError(res, status, code, message, headers, reason) {
  sendJson(res, status, { error: reason ? { code, reason, message } : { code, message } }, headers);
}

// 정적 경로의 짧은 안내 (HTML이 아닌 일반 글)
function sendText(res, status, text, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(text);
}

// 요청 본문을 Buffer로 읽기 (maxBytes를 넘으면 tooLarge()로 413)
function readBody(req, maxBytes, tooLarge) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"] || 0) > maxBytes) {
      req.resume(); // 받지 않고 흘려보낸다(메모리에 쌓지 않음)
      return reject(tooLarge());
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk) => {
      if (failed) return; // 넘친 뒤에는 버리면서 끝까지 받는다(응답이 상대에게 닿도록)
      size += chunk.length;
      if (size > maxBytes) {
        failed = true;
        chunks.length = 0;
        return reject(tooLarge());
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!failed) resolve(Buffer.concat(chunks, size));
    });
    req.on("error", reject);
  });
}

// 요청 본문을 JSON으로 읽기 (상한 초과는 413, 깨진 JSON은 400)
async function readJsonBody(req, maxBytes, tooLarge) {
  const body = await readBody(req, maxBytes, tooLarge);
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new ApiError(400, "BAD_REQUEST", "요청을 읽지 못했어요. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
  }
}
const diaryTooLarge = () => new ApiError(413, "TOO_LARGE", "보낸 내용이 너무 커요. 일기를 줄여서 다시 시도해 주세요.");
const summarizeTooLarge = () => new ApiError(413, "TOO_LARGE", "보낸 글이 너무 커요.");
const pdfTooLarge = () => new ApiError(413, "TOO_LARGE", "PDF가 10MB보다 커요. 더 작은 파일로 시도해 주세요.");

// /api 출처 검사: Host가 이 서버 주소, Origin은 없음·이 서버·null만 허용 (그 밖은 403)
function checkOrigin(req) {
  const host = String(req.headers.host || "").toLowerCase();
  if (!ALLOWED_HOSTS.includes(host)) {
    throw new ApiError(403, "FORBIDDEN", `이 주소로는 요청할 수 없어요. http://localhost:${PORT} 에서 열어 주세요.`);
  }
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== NULL_ORIGIN && !ALLOWED_ORIGINS.includes(origin)) {
    throw new ApiError(403, "FORBIDDEN", "다른 사이트에서 보낸 요청은 받지 않아요.");
  }
}

// 본문 형식(Content-Type) 검사: 기대한 형식이 아니면 415
function mediaType(req) {
  return String(req.headers["content-type"] || "").toLowerCase().split(";")[0].trim();
}
function checkJsonType(req) {
  if (mediaType(req) !== "application/json") {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "요청 형식이 올바르지 않아요. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
  }
}
function checkPdfType(req) {
  if (mediaType(req) !== "application/pdf") {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "PDF 파일로 보내 주세요. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
  }
}

// X-File-Name 정리: encodeURIComponent를 풀고 → 경로 부분·제어 문자·방향 바꾸기 문자 제거 → 100자. 실패·빈 값은 null.
// 응답에 돌려줄 뿐 로그·디스크 등 다른 곳에는 쓰지 않는다.
function sanitizeFileName(raw) {
  if (typeof raw !== "string" || !raw) return null;
  let name;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  name = name.split(/[\\/]/).pop()
    .replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .normalize("NFC") // macOS 파일 이름(자모 분리형)도 화면에 한 글자로 보이게
    .trim();
  name = Array.from(name).slice(0, MAX_FILE_NAME_CHARS).join("").trim();
  return name || null;
}

// 응답을 다 보내기 전에 브라우저 연결이 끊기면 abort되는 signal (AI 호출·재시도를 멈추는 데 씀)
function clientGoneSignal(res) {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

// POST /api/diary/analyze
async function handleAnalyze(req, res, corsHeaders) {
  checkJsonType(req);
  const signal = clientGoneSignal(res);
  const text = validateText(await readJsonBody(req, MAX_BODY_BYTES, diaryTooLarge));
  const result = await analyzeDiary(text, { apiKey: API_KEY, signal });
  sendJson(res, 200, result, corsHeaders);
}

// 요약 모듈(lib/ai/summarize.js, ai-engineer 담당)을 불러온다. 없거나 깨졌으면 null(서버·다이어리는 계속 동작).
// 불러오기에 실패하면 다음 요청 때 다시 시도한다(Node는 실패한 require를 캐시하지 않음).
let summarizeModule = null;
function loadSummarizeModule() {
  if (summarizeModule) return summarizeModule;
  try {
    const mod = require("./lib/ai/summarize");
    if (typeof mod.summarize === "function" && typeof mod.validateSummarizeInput === "function") summarizeModule = mod;
    else console.error("[server] lib/ai/summarize.js에 summarize·validateSummarizeInput이 없어요.");
  } catch (err) {
    console.error(`[server] lib/ai/summarize.js를 불러오지 못했어요: ${err.message.split("\n")[0]}`);
  }
  return summarizeModule;
}

// 예상 AI 호출 수 (PRD F-2: planChunks(text).calls). 요약 모듈이 없을 때만 같은 규칙(2만 자마다 1조각, 여러 조각이면 +1)으로 셈.
function estimateCalls(text) {
  const mod = loadSummarizeModule();
  if (mod && typeof mod.planChunks === "function") return mod.planChunks(text).calls;
  const n = Array.from(text).length;
  return n <= 20000 ? 1 : Math.ceil(n / 20000) + 1;
}

// POST /api/pdf/extract: PDF 바이너리 → 추출 텍스트 (디스크에 쓰지 않고, 파일 이름·본문을 로그에 남기지 않음)
async function handleExtract(req, res, corsHeaders) {
  checkPdfType(req);
  const body = await readBody(req, PDF_MAX_BYTES, pdfTooLarge);
  if (!body.length) throw new ApiError(400, "BAD_REQUEST", "파일이 비어 있어요.");
  if (body.subarray(0, 1024).indexOf("%PDF-") < 0) {
    throw new ApiError(400, "NOT_PDF", "PDF 파일이 아니에요. 확장자만 .pdf로 바꾼 파일은 읽을 수 없어요.");
  }
  const fileName = sanitizeFileName(req.headers["x-file-name"]);
  const started = performance.now();
  // 워커 스레드에서 추출 (시간 상한 15초, 동시 2개·대기 4개, 넘치면 503 BUSY). 브라우저가 떠나면 추출도 멈춘다.
  const result = await extractInWorker(body, { signal: clientGoneSignal(res) });
  console.log(`[pdf] 추출 ${(body.length / 1024).toFixed(0)}KB, ${result.pages}쪽, ${result.totalChars}자 → ${Math.round(performance.now() - started)}ms`);
  sendJson(res, 200, {
    fileName,
    pages: result.pages,
    pagesWithText: result.pagesWithText,
    chars: result.chars,
    totalChars: result.totalChars,
    truncated: result.truncated,
    estimatedCalls: estimateCalls(result.text),
    // 일부 글자를 글꼴 정보가 없어 못 읽었을 때만 (0~1, PRD에 없는 추가 필드 — 화면 경고 배지용)
    ...(result.unmappedRatio ? { unmappedRatio: result.unmappedRatio } : {}),
    // 글이 충분해 뒤쪽을 읽지 않고 멈췄을 때만 true: totalChars는 "적어도 이만큼" (PRD에 없는 추가 필드)
    ...(result.totalCharsIsEstimate ? { totalCharsIsEstimate: true } : {}),
    text: result.text,
  }, corsHeaders);
}

// 시험 전용 가짜 AI (FAKE_AI=1): 0.5초 뒤 형식에 맞는 고정 JSON. 브라우저 연결이 끊기면 바로 멈춘다.
const FAKE_SUMMARY = JSON.stringify({
  title: "가짜 요약 문서",
  oneLine: "가짜 AI 모드에서 만든 고정 요약이며 실제 문서 내용과 관계없다.",
  points: ["첫째 요점은 시험용 고정 문장이다.", "둘째 요점은 화면 배치를 확인하기 위한 문장이다.", "셋째 요점은 요점 개수 정리를 확인한다.",
    "넷째 요점은 보통 길이에서 보인다.", "다섯째 요점은 보통 길이의 마지막 요점이다.", "여섯째 요점은 자세히에서만 보인다.", "일곱째 요점은 자세히의 마지막 요점이다."],
  keywords: ["가짜 AI", "시험", "요약", "PDF", "화면", "고정 답", "개수", "확인"],
  sections: [{ heading: "앞부분", summary: "앞부분 섹션의 시험용 요약이다." }, { heading: "뒷부분", summary: "뒷부분 섹션의 시험용 요약이다." }],
});
function fakeChat({ signal } = {}) {
  return new Promise((resolve, reject) => {
    const aborted = () => new ApiError(499, "ABORTED", "요청이 취소됐어요.");
    if (signal?.aborted) return reject(aborted());
    const onAbort = () => { clearTimeout(timer); reject(aborted()); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(FAKE_SUMMARY); }, 500);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// POST /api/pdf/summarize: { text, length } → 요약 결과 (검증·요약은 lib/ai/summarize.js)
async function handleSummarize(req, res, corsHeaders) {
  checkJsonType(req);
  const signal = clientGoneSignal(res);
  const body = await readJsonBody(req, SUMMARIZE_MAX_BYTES, summarizeTooLarge);
  const ai = loadSummarizeModule();
  if (!ai) throw new ApiError(500, "INTERNAL", "요약 기능을 준비하지 못했어요. 서버 콘솔을 확인해 주세요.");
  const { text, length } = ai.validateSummarizeInput(body);
  const options = { length, apiKey: API_KEY, signal };
  if (FAKE_AI) options.chatImpl = fakeChat;
  const result = await ai.summarize(text, options);
  sendJson(res, 200, FAKE_AI ? { ...result, model: "fake" } : result, corsHeaders);
}

// API 경로 → 처리 함수
const API_ROUTES = {
  "/api/diary/analyze": handleAnalyze,
  "/api/pdf/extract": handleExtract,
  "/api/pdf/summarize": handleSummarize,
};

// 화면 파일 보내기 (ETag가 같으면 304). 파일이 아직 없으면 안내와 함께 404.
function servePage(req, res, page) {
  fs.stat(page.file, (statErr, stat) => {
    if (statErr || !stat.isFile()) {
      return sendText(res, 404, `${page.name}이 아직 없어요. Study-05 폴더에 ${page.name}을 만든 뒤 새로고침해 주세요.`);
    }
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
      ETag: etag,
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    };
    const ifNoneMatch = String(req.headers["if-none-match"] || "").split(",").map((t) => t.trim());
    if (ifNoneMatch.includes(etag)) {
      res.writeHead(304, headers);
      return res.end();
    }
    fs.readFile(page.file, (readErr, data) => {
      if (readErr) {
        console.error(`[server] ${page.name} 읽기 실패: ${readErr.message}`);
        return sendText(res, 500, "화면 파일을 읽지 못했어요. 잠시 뒤 새로고침해 주세요.");
      }
      res.writeHead(200, { ...headers, "Content-Length": data.length });
      res.end(req.method === "HEAD" ? undefined : data);
    });
  });
}

// 요청 처리 (라우팅)
async function route(req, res, pathname) {
  // 화면: PAGES에 적힌 경로만. 그 밖의 파일(.env, server.js 등)은 내보내지 않는다.
  if (!pathname.startsWith("/api/")) {
    const page = Object.hasOwn(PAGES, pathname) ? PAGES[pathname] : null;
    if (!page) return sendText(res, 404, "찾을 수 없어요.");
    if (req.method !== "GET" && req.method !== "HEAD") return sendText(res, 405, "허용되지 않은 요청이에요.", { Allow: "GET, HEAD" });
    return servePage(req, res, page);
  }

  // API: 출처 검사를 먼저 한다 (막힌 요청에는 CORS 헤더를 주지 않음)
  checkOrigin(req);
  const corsHeaders = req.headers.origin === NULL_ORIGIN ? CORS_HEADERS : {};
  try {
    const handler = Object.hasOwn(API_ROUTES, pathname) ? API_ROUTES[pathname] : null;
    if (!handler) throw new ApiError(404, "NOT_FOUND", "없는 주소예요. 주소를 확인해 주세요.");
    if (req.method === "OPTIONS") {
      // 사전 요청: 파일로 연 화면(null 출처)이 POST를 보낼 수 있게 허락한다
      // 브라우저가 사설 네트워크 접근 허락을 물으면(Chrome Private Network Access) null 출처에만 허락한다
      const extra = corsHeaders === CORS_HEADERS && req.headers["access-control-request-private-network"] === "true"
        ? { "Access-Control-Allow-Private-Network": "true" } : {};
      res.writeHead(204, { ...corsHeaders, ...extra, "Cache-Control": "no-store" });
      return res.end();
    }
    if (req.method !== "POST") {
      throw new ApiError(405, "METHOD_NOT_ALLOWED", "허용되지 않은 요청이에요.");
    }
    return await handler(req, res, corsHeaders);
  } catch (err) {
    // 오류에도 CORS 헤더를 붙여야 파일로 연 화면이 message를 읽을 수 있다
    err.headers = { ...corsHeaders, ...(err.status === 405 ? { Allow: "POST, OPTIONS" } : {}) };
    throw err;
  }
}

const server = http.createServer(async (req, res) => {
  const started = performance.now();
  res.setHeader("X-Content-Type-Options", "nosniff");
  // 요청별 소요 시간 로그 (API만, 본문·키는 남기지 않음)
  res.on("finish", () => {
    if (req.url.startsWith("/api/")) {
      console.log(`[req] ${req.method} ${req.url.slice(0, 100)} → ${res.statusCode} (${Math.round(performance.now() - started)}ms)`);
    }
  });
  try {
    // 주소 해석은 Host 헤더가 아니라 고정 기준으로 한다 (잘못된 주소는 400)
    let pathname;
    try {
      ({ pathname } = new URL(req.url, "http://localhost"));
    } catch {
      return sendError(res, 400, "BAD_REQUEST", "잘못된 주소예요.");
    }
    await route(req, res, pathname);
  } catch (err) {
    // 브라우저 연결이 이미 끊겼으면 보낼 곳이 없다
    if (err instanceof ApiError && err.code === "ABORTED") {
      console.log(`[server] 브라우저 연결이 끊겨 처리를 멈췄어요 (${req.method} ${req.url})`);
      return;
    }
    if (res.headersSent) return res.destroy();
    const headers = err?.headers || {};
    if (err instanceof ApiError) {
      if (err.status === 413) headers.Connection = "close";
      if (err.status === 503) headers["Retry-After"] = "5";
      return sendError(res, err.status, err.code, err.message, headers, err.reason);
    }
    console.error("[server] 처리 중 오류:", err);
    return sendError(res, 500, "INTERNAL", "서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.", headers);
  }
});

// 포트가 이미 쓰이고 있으면 안내하고 끝낸다
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`포트 ${PORT}가 이미 쓰이고 있어요. 켜져 있는 서버를 끄거나 PORT=3001 node server.js 처럼 다른 포트로 실행해 주세요.`);
  } else {
    console.error("[server] 시작 실패:", err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`AI 공감 다이어리 서버 실행 중: http://localhost:${PORT}  (index.html을 더블클릭해 열어도 돼요)`);
  console.log(`PDF 문서 요약: http://localhost:${PORT}/index_pdf.html  (index_pdf.html을 더블클릭해 열어도 돼요)`);
  if (FAKE_AI) console.log("가짜 AI 모드: 실제 요약이 아니에요 (FAKE_AI=1, 다이어리는 실제 AI)");
  if (!loadSummarizeModule()) console.warn("[server] 요약 모듈이 없어 /api/pdf/summarize는 500을 돌려줘요.");
});
