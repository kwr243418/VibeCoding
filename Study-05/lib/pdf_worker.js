// 작성: 2026-12-15 05:52
// PDF 추출(lib/pdf.js, 동기 함수)을 워커 스레드에서 돌려 서버의 메인 이벤트 루프를 막지 않게 한다.
//   extractInWorker(buffer, { maxChars, timeLimitMs, signal }) → Promise<extractPdfText 결과>
// - 워커는 최대 MAX_WORKERS개를 만들어 재사용한다. 모두 바쁘면 MAX_QUEUE개까지 순서대로 기다리고, 그보다 많으면 503 BUSY.
// - 시간 상한(timeLimitMs)은 워커 안에서 먼저 지키고, 그래도 끝나지 않으면(긴 동기 압축 해제 등) 상한 + 1초에 worker.terminate()로 끊는다 → TOO_COMPLEX.
// - signal(브라우저 연결 끊김)이 오면 기다리던 작업은 빼고, 돌던 워커는 terminate한다 → ABORTED.
// - 같은 파일을 워커 진입점으로도 쓴다(isMainThread로 구분).
"use strict";

const { Worker, isMainThread, parentPort } = require("worker_threads");

// ───────────────────────── 워커 쪽 ─────────────────────────
if (!isMainThread && parentPort) {
  const { extractPdfText } = require("./pdf");
  parentPort.on("message", ({ data, options }) => {
    try {
      const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      parentPort.postMessage({ ok: true, result: extractPdfText(buf, options) });
    } catch (err) {
      // extractPdfText는 ApiError만 던지지만, 혹시 모를 예외도 정리해서 돌려준다
      parentPort.postMessage({
        ok: false,
        error: { status: err.status || 422, code: err.code || "BAD_PDF", message: err.message, reason: err.reason },
      });
    }
  });
}

// ───────────────────────── 메인 쪽 ─────────────────────────
const { ApiError } = require("./openrouter");

const MAX_WORKERS = 2; // 동시에 추출하는 수 (CPU·메모리 보호)
const MAX_QUEUE = 4; // 그 뒤로 기다릴 수 있는 수
const HARD_GRACE_MS = 1000; // 워커 안의 시간 상한이 듣지 않을 때 강제로 끊기까지 더 기다리는 시간
const WORKER_HEAP_MB = 512; // 워커 하나의 힙 상한 (넘으면 워커만 죽고 서버는 산다)

const tooComplex = () => new ApiError(422, "TOO_COMPLEX", "PDF가 너무 복잡해서 제시간에 읽지 못했어요. 쪽수를 줄여서 다시 시도해 주세요.");
const aborted = () => new ApiError(499, "ABORTED", "요청이 취소됐어요.");
const busy = () => new ApiError(503, "BUSY", "지금 다른 PDF를 읽고 있어요. 잠시 뒤 다시 시도해 주세요.");
const internal = () => new ApiError(500, "INTERNAL", "서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.");

const idle = []; // 놀고 있는 워커
const queue = []; // 기다리는 작업
let running = 0;

// 워커 만들기 (놀 때는 프로세스 종료를 막지 않게 unref)
function createWorker() {
  const w = new Worker(__filename, { resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB } });
  w.unref();
  return w;
}

// 기다리던 다음 작업 시작
function next() {
  while (running < MAX_WORKERS && queue.length) {
    const job = queue.shift();
    job.signal?.removeEventListener("abort", job.onQueuedAbort);
    start(job);
  }
}

// 작업 하나를 워커에서 실행
function start(job) {
  running++;
  const worker = idle.pop() || createWorker();
  let done = false;
  // 끝내기: keep이면 워커를 다시 쓰고, 아니면 terminate
  const finish = (settle, keep) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    job.signal?.removeEventListener("abort", onAbort);
    worker.off("message", onMessage);
    worker.off("error", onError);
    worker.off("exit", onExit);
    if (keep) idle.push(worker);
    else worker.terminate().catch(() => {});
    running--;
    settle();
    next();
  };
  const onMessage = (msg) => {
    if (msg && msg.ok) finish(() => job.resolve(msg.result), true);
    else {
      const e = msg?.error || {};
      const err = new ApiError(e.status || 500, e.code || "INTERNAL", e.message || "서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.");
      if (e.reason) err.reason = e.reason;
      finish(() => job.reject(err), true);
    }
  };
  const onError = (err) => {
    // 힙 상한 초과는 "너무 복잡한 PDF", 그 밖의 워커 오류는 서버 내부 문제
    const oom = err && err.code === "ERR_WORKER_OUT_OF_MEMORY";
    console.error(`[pdf] 추출 워커 오류: ${oom ? "메모리 상한 초과" : err?.message}`);
    finish(() => job.reject(oom ? tooComplex() : internal()), false);
  };
  const onExit = () => finish(() => job.reject(internal()), false);
  const onAbort = () => finish(() => job.reject(aborted()), false);
  const timer = setTimeout(() => {
    console.warn("[pdf] 추출이 시간 상한을 넘어 워커를 끊었어요");
    finish(() => job.reject(tooComplex()), false);
  }, job.options.timeLimitMs + HARD_GRACE_MS);
  worker.on("message", onMessage);
  worker.on("error", onError);
  worker.on("exit", onExit);
  job.signal?.addEventListener("abort", onAbort, { once: true });
  worker.postMessage({ data: job.buffer, options: job.options });
}

// PDF 추출을 워커에 맡긴다
function extractInWorker(buffer, { maxChars = 60000, timeLimitMs = 15000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const job = { buffer, options: { maxChars, timeLimitMs }, signal, resolve, reject };
    if (running < MAX_WORKERS) return start(job);
    if (queue.length >= MAX_QUEUE) return reject(busy());
    // 기다리는 동안 브라우저가 떠나면 줄에서 뺀다
    job.onQueuedAbort = () => {
      const i = queue.indexOf(job);
      if (i >= 0) queue.splice(i, 1);
      reject(aborted());
    };
    signal?.addEventListener("abort", job.onQueuedAbort, { once: true });
    queue.push(job);
  });
}

// 시험용: 지금 상태
const _stats = () => ({ running, queued: queue.length, idle: idle.length });

module.exports = { extractInWorker, MAX_WORKERS, MAX_QUEUE, _stats };
