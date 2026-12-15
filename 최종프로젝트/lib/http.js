// 작성: 2026-12-15 18:13
// HTTP 공통 도구: 오류 형식, JSON 응답, 본문 읽기, /api 요청 검사, 정적 파일 (PRD_step2 6장·9장)
const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream");

// 응답으로 보낼 오류. message는 화면에 그대로 보여 줄 한국어 문장
class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// 자주 쓰는 오류 문구
const MESSAGES = {
  NOT_FOUND: "없는 주소예요. 주소를 확인해 주세요.",
  METHOD_NOT_ALLOWED: "허용되지 않은 요청 방식이에요.",
  INTERNAL: "서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.",
  BAD_PATH: "잘못된 주소예요.",
};

// JSON 응답 보내기 (API 응답은 캐시하지 않음)
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

// 오류 응답: 항상 { error: { code, message } }
function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

// 요청 본문을 JSON으로 읽기 (maxBytes 넘으면 413, 깨진 JSON이면 400)
function readJsonBody(req, maxBytes) {
  const tooLarge = () => new ApiError(413, "TOO_LARGE", "보낸 내용이 너무 커요. 문장을 줄여서 다시 시도해 주세요.");
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > maxBytes) {
      req.resume(); // 남은 본문은 버린다
      reject(tooLarge());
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
        reject(tooLarge());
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
    req.on("error", (err) => {
      if (!failed) reject(err);
    });
  });
}

// /api 요청 검사: 이 서버 주소로 온 요청만, 본문은 JSON만 (다른 사이트 요청·DNS 리바인딩 차단)
function checkApiRequest(req, { allowedHosts, allowedOrigins, port }) {
  const host = String(req.headers.host || "").toLowerCase();
  if (!allowedHosts.includes(host)) {
    throw new ApiError(403, "FORBIDDEN_HOST", `이 주소로는 요청할 수 없어요. http://localhost:${port} 에서 열어 주세요.`);
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedOrigins.includes(origin)) {
    throw new ApiError(403, "FORBIDDEN_ORIGIN", `다른 사이트에서 보낸 요청은 받지 않아요. http://localhost:${port} 화면에서 다시 시도해 주세요.`);
  }
  const hasBody = Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"] !== undefined;
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (hasBody && type !== "application/json") {
    throw new ApiError(415, "UNSUPPORTED_TYPE", "요청 형식이 올바르지 않아요. 페이지를 새로고침한 뒤 다시 시도해 주세요.");
  }
}

// 내보낼 수 있는 파일 종류 (허용 목록에 없는 확장자는 404)
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// public/ 안 파일만 내보낸다. 밖으로 나가는 경로·숨김 파일·허용 안 된 확장자는 404
function serveStatic(req, res, pathname, publicDir) {
  const notFound = () => sendError(res, 404, "NOT_FOUND", "찾을 수 없어요.");
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return sendError(res, 400, "BAD_PATH", MESSAGES.BAD_PATH);
  }
  if (decoded.includes("\0")) return sendError(res, 400, "BAD_PATH", MESSAGES.BAD_PATH);
  const parts = decoded.split(/[\\/]/);
  if (parts.includes("..") || parts.some((p) => p.startsWith("."))) return notFound();
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const filePath = path.resolve(publicDir, "." + path.sep + rel);
  if (!filePath.startsWith(publicDir + path.sep)) return notFound();
  const type = MIME[path.extname(filePath).toLowerCase()];
  if (!type) return notFound();

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return notFound();
    // 크기·수정 시각 ETag: 같으면 본문 없이 304
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = {
      "Content-Type": type,
      "Cache-Control": "no-cache",
      ETag: etag,
      "Content-Security-Policy": "default-src 'self'",
    };
    const ifNoneMatch = String(req.headers["if-none-match"] || "").split(",").map((t) => t.trim());
    if (ifNoneMatch.includes(etag)) {
      res.writeHead(304, headers);
      return res.end();
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { ...headers, "Content-Length": stat.size });
      return res.end();
    }
    // 파일이 열린 뒤 200을 보낸다. 읽기 오류가 나도 서버가 죽지 않게
    const stream = fs.createReadStream(filePath);
    stream.once("open", () => {
      res.writeHead(200, headers);
      pipeline(stream, res, () => {});
    });
    stream.on("error", (e) => {
      console.error(`[server] 파일 읽기 실패 ${rel}: ${e.code || e.message}`);
      if (!res.headersSent) sendError(res, 500, "INTERNAL", MESSAGES.INTERNAL);
      else res.destroy();
    });
  });
}

module.exports = { ApiError, MESSAGES, sendJson, sendError, readJsonBody, checkApiRequest, serveStatic };
