// 작성: 2026-12-15 18:11 / 수정: 2026-12-15 19:07 (사전 검색어 한도 주석) / 수정: 2026-12-15 19:29 (QUIZ_SIZE 주석 정리)
// 서버 설정 상수 한 곳 (PRD_step2 4장). 한도·시간을 바꿀 때는 여기만 고친다.
const path = require("path");

const ROOT_DIR = path.join(__dirname, "..");

// 환경 변수로 바꿀 수 있는 값 (PORT, DATA_DIR, ENV_FILE)
const PORT = Number(process.env.PORT) || 3000;
const HOST = "127.0.0.1"; // 로그인 없는 로컬 앱이므로 이 컴퓨터에서만 접속
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT_DIR, "lib", "data");
const DATA_FILE = path.join(DATA_DIR, "dialect.json");
const ENV_FILE = process.env.ENV_FILE ? path.resolve(process.env.ENV_FILE) : path.join(ROOT_DIR, ".env");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");

// 입력·요청 한도
const MAX_TEXT_CHARS = 200; // 번역 입력 (코드 포인트 기준)
const MAX_QUERY_CHARS = 30; // 사전 검색어 (코드 포인트, 앞뒤 공백 제거 후)
const MAX_BODY_BYTES = 4 * 1024; // POST 본문 4KB
const QUIZ_SIZE = 10; // 한 판 문제 수

// AI 서버 쪽 안전망 시간 (ai 모듈 20초 + 여유, PRD_step2 7.5)
const AI_SERVER_TIMEOUT_MS = 22000;

// /api 요청을 받아 줄 Host·Origin (다른 사이트 요청·DNS 리바인딩 차단)
const ALLOWED_HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const ALLOWED_ORIGINS = ALLOWED_HOSTS.map((h) => `http://${h}`);

module.exports = {
  ROOT_DIR,
  PORT,
  HOST,
  DATA_DIR,
  DATA_FILE,
  ENV_FILE,
  PUBLIC_DIR,
  MAX_TEXT_CHARS,
  MAX_QUERY_CHARS,
  MAX_BODY_BYTES,
  QUIZ_SIZE,
  AI_SERVER_TIMEOUT_MS,
  ALLOWED_HOSTS,
  ALLOWED_ORIGINS,
};
