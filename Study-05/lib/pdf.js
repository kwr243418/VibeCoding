// 작성: 2026-12-15 05:08 / 수정: 2026-12-15 05:32 (ToUnicode 없는 글꼴: 내장 TrueType cmap·CFF 글리프 이름·Adobe-Korea1 한글로 복원, unmappedRatio·NO_TEXT 글꼴 판정), 2026-12-15 05:55 (maxChars 넘으면 해석 중단·totalCharsIsEstimate, NO_TEXT 글꼴은 reason FONT)
// PDF 텍스트 추출 (PRD_pdf.md F-1). 외부 패키지 없이 Node 내장 zlib만 쓴다.
// extractPdfText(buffer, { maxChars, timeLimitMs }) → { pages, pagesWithText, text, chars, totalChars, truncated, unmappedRatio?, totalCharsIsEstimate? }
// 실패하면 ApiError(422, ENCRYPTED | BAD_PDF | NO_TEXT | TOO_COMPLEX)를 던진다.
// 신뢰할 수 없는 입력을 다루므로 압축 해제량·시간·중첩 깊이에 상한을 두고, 내부 예외는 모두 위 코드로 바꾼다.
"use strict";

const zlib = require("zlib");
const { performance } = require("perf_hooks");
const { ApiError } = require("./openrouter");

// ───────────────────────── 한도 ─────────────────────────
const MAX_STREAM_BYTES = 50 * 1024 * 1024; // 스트림 하나의 압축 해제 상한
const MAX_TOTAL_INFLATE = 200 * 1024 * 1024; // 문서 전체 압축 해제 합계 상한
const MAX_NESTING = 64; // 배열·사전 중첩 깊이 상한 (스택 넘침 방지)
const MAX_FORM_DEPTH = 3; // 폼 XObject 안의 폼까지 몇 단계 따라갈지
const MAX_GSTATE_DEPTH = 256; // q/Q 저장 깊이 상한
const MIN_TEXT_CHARS = 20; // 공백을 뺀 글자가 이보다 적으면 NO_TEXT

// ───────────────────────── 오류 ─────────────────────────
const MESSAGES = {
  ENCRYPTED: "암호가 걸린 PDF는 읽을 수 없어요. 암호를 푼 PDF로 다시 저장해서 올려 주세요.",
  BAD_PDF: "PDF 파일이 손상됐거나 읽을 수 없는 형식이에요. 다른 프로그램에서 PDF로 다시 저장해 보세요.",
  NO_TEXT: "이 PDF에서 글자를 찾지 못했어요. 스캔한 이미지로 된 PDF는 지원하지 않아요(글자를 선택·복사할 수 있는 PDF만 요약할 수 있어요).",
  NO_TEXT_FONT: "이 PDF는 글꼴 정보가 빠져 있어 글자를 읽을 수 없어요. 원본 프로그램에서 PDF로 다시 저장하거나 '인쇄 → PDF로 저장'으로 만든 파일을 올려 주세요.",
  TOO_COMPLEX: "PDF가 너무 복잡해서 제시간에 읽지 못했어요. 쪽수를 줄여서 다시 시도해 주세요.",
};
// reason: 같은 code 안에서 화면 안내를 나누는 값 (예: NO_TEXT + "FONT" = 글꼴 정보 없음)
const pdfError = (code, messageKey = code, reason) => {
  const err = new ApiError(422, code, MESSAGES[messageKey]);
  if (reason) err.reason = reason;
  return err;
};
const MAX_UNMAPPED_RATIO = 0.5; // 매핑 못 한 글리프가 이 비율 이상이면 NO_TEXT(글꼴 정보 없음)

// 내부 전용: 시간·압축 해제 한도 초과 (어디서 나든 TOO_COMPLEX로 끝낸다)
class TooComplexError extends Error {}
// 내부 전용: 구조를 읽지 못함 (그 객체·스트림만 건너뛰거나 BAD_PDF로 바뀜)
class FormatError extends Error {}
// 내부 전용: 모은 글이 충분해(maxChars 초과) 더 해석하지 않고 멈춤
class StopError extends Error {}

// ───────────────────────── 기본 자료형 ─────────────────────────
// 이름(/Font 등). 같은 이름은 같은 객체를 쓴다.
class Name {
  constructor(name) { this.name = name; }
}
const NAMES = new Map();
function nameOf(str) {
  let n = NAMES.get(str);
  if (!n) {
    n = new Name(str);
    if (NAMES.size < 10000) NAMES.set(str, n); // 악성 파일이 이름 표를 키우지 못하게
  }
  return n;
}
const isName = (v, str) => v instanceof Name && (str === undefined || v.name === str);
// 간접 참조(12 0 R)
class Ref {
  constructor(num, gen) { this.num = num; this.gen = gen; }
}
// 사전 << ... >>
class Dict {
  constructor() { this.m = Object.create(null); }
  get(key) { return this.m[key]; }
  has(key) { return key in this.m; }
}
// 스트림: 사전 + 원본 바이트(압축된 채)
class Stream {
  constructor(dict, raw) { this.dict = dict; this.raw = raw; this.decoded = undefined; }
}

// ───────────────────────── 어휘 분석기 ─────────────────────────
const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const ch of "()<>[]{}/%") DELIM[ch.charCodeAt(0)] = 1;
const HEX = new Int8Array(256).fill(-1);
for (let i = 0; i < 10; i++) HEX[48 + i] = i;
for (let i = 0; i < 6; i++) { HEX[65 + i] = 10 + i; HEX[97 + i] = 10 + i; }

// 토큰 종류
const T_EOF = 0, T_NUM = 1, T_STR = 2, T_NAME = 3, T_KW = 4, T_ARR_S = 5, T_ARR_E = 6, T_DICT_S = 7, T_DICT_E = 8, T_BRACE = 9;

class Lexer {
  constructor(buf, pos = 0, end = buf.length) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
  }

  // 공백과 주석(% ... 줄 끝) 건너뛰기
  skipWs() {
    const buf = this.buf, end = this.end;
    let p = this.pos;
    while (p < end) {
      const c = buf[p];
      if (WS[c]) p++;
      else if (c === 37) {
        while (p < end && buf[p] !== 10 && buf[p] !== 13) p++;
      } else break;
    }
    this.pos = p;
  }

  next() {
    this.skipWs();
    const buf = this.buf;
    if (this.pos >= this.end) return { t: T_EOF };
    const c = buf[this.pos];
    switch (c) {
      case 40: return { t: T_STR, v: this.readLiteral() }; // (
      case 60: // <
        if (buf[this.pos + 1] === 60) { this.pos += 2; return { t: T_DICT_S }; }
        return { t: T_STR, v: this.readHex() };
      case 62: // >
        this.pos++;
        if (buf[this.pos] === 62) { this.pos++; return { t: T_DICT_E }; }
        return this.next(); // 짝 없는 > 는 무시
      case 91: this.pos++; return { t: T_ARR_S };
      case 93: this.pos++; return { t: T_ARR_E };
      case 123: case 125: this.pos++; return { t: T_BRACE };
      case 41: this.pos++; return this.next(); // 짝 없는 ) 는 무시
      case 47: return { t: T_NAME, v: this.readName() };
      default: return this.readRegular();
    }
  }

  // 숫자 또는 키워드(연산자, true/false/null, obj, R 등)
  readRegular() {
    const buf = this.buf, end = this.end, start = this.pos;
    let p = start;
    while (p < end && !WS[buf[p]] && !DELIM[buf[p]]) p++;
    this.pos = p;
    const c0 = buf[start];
    if ((c0 >= 48 && c0 <= 57) || c0 === 43 || c0 === 45 || c0 === 46) {
      let i = start, neg = false;
      while (i < p && (buf[i] === 43 || buf[i] === 45)) { if (buf[i] === 45) neg = true; i++; }
      let int = 0, frac = 0, div = 1, dot = false, digits = 0;
      for (; i < p; i++) {
        const d = buf[i];
        if (d >= 48 && d <= 57) {
          if (dot) { if (div < 1e15) { frac = frac * 10 + (d - 48); div *= 10; } } else int = int * 10 + (d - 48);
          digits++;
        } else if (d === 46 && !dot) dot = true;
        else break; // "1.2.3", "12abc" 같은 이상한 숫자는 읽은 데까지
      }
      const v = digits ? (int + frac / div) * (neg ? -1 : 1) : 0;
      return { t: T_NUM, v, int: !dot && digits > 0 };
    }
    return { t: T_KW, v: buf.toString("latin1", start, p) };
  }

  // (문자열): 괄호 짝, 이스케이프, 줄 이음 처리
  readLiteral() {
    const buf = this.buf, end = this.end;
    let p = this.pos + 1;
    // 이스케이프가 없는 흔한 경우는 그대로 잘라 쓴다
    let depth = 1, q = p, simple = true;
    for (; q < end; q++) {
      const c = buf[q];
      if (c === 92 || c === 13) { simple = false; break; }
      if (c === 40) depth++;
      else if (c === 41 && --depth === 0) break;
    }
    if (simple) {
      this.pos = Math.min(q + 1, end);
      return Buffer.from(buf.subarray(p, Math.min(q, end)));
    }
    const out = [];
    depth = 1;
    while (p < end) {
      let c = buf[p++];
      if (c === 40) depth++;
      else if (c === 41) { if (--depth === 0) break; }
      else if (c === 92) {
        if (p >= end) break;
        c = buf[p++];
        switch (c) {
          case 110: out.push(10); continue; // \n
          case 114: out.push(13); continue; // \r
          case 116: out.push(9); continue; // \t
          case 98: out.push(8); continue; // \b
          case 102: out.push(12); continue; // \f
          case 13: if (buf[p] === 10) p++; continue; // 줄 이음
          case 10: continue;
          default:
            if (c >= 48 && c <= 55) { // \ddd 8진수
              let v = c - 48;
              for (let k = 0; k < 2 && p < end && buf[p] >= 48 && buf[p] <= 55; k++) v = v * 8 + (buf[p++] - 48);
              out.push(v & 255);
              continue;
            }
            out.push(c); // \( \) \\ 와 그 밖의 문자
            continue;
        }
      } else if (c === 13) { // 줄 끝 \r\n, \r → \n
        if (buf[p] === 10) p++;
        c = 10;
      }
      out.push(c);
    }
    this.pos = p;
    return Buffer.from(out);
  }

  // <16진 문자열>: 공백 무시, 홀수 자리면 0을 붙임
  readHex() {
    const buf = this.buf, end = this.end;
    let p = this.pos + 1;
    const out = [];
    let hi = -1;
    while (p < end && buf[p] !== 62) {
      const h = HEX[buf[p++]];
      if (h < 0) continue;
      if (hi < 0) hi = h;
      else { out.push(hi * 16 + h); hi = -1; }
    }
    if (hi >= 0) out.push(hi * 16);
    this.pos = Math.min(p + 1, end);
    return Buffer.from(out);
  }

  // /이름: #XX 이스케이프 처리
  readName() {
    const buf = this.buf, end = this.end;
    let p = this.pos + 1;
    const start = p;
    let hasHash = false;
    while (p < end && !WS[buf[p]] && !DELIM[buf[p]]) { if (buf[p] === 35) hasHash = true; p++; }
    this.pos = p;
    if (!hasHash) return nameOf(buf.toString("latin1", start, p));
    const bytes = [];
    for (let i = start; i < p; i++) {
      if (buf[i] === 35 && i + 2 < p + 1 && HEX[buf[i + 1]] >= 0 && HEX[buf[i + 2]] >= 0) {
        bytes.push(HEX[buf[i + 1]] * 16 + HEX[buf[i + 2]]);
        i += 2;
      } else bytes.push(buf[i]);
    }
    return nameOf(Buffer.from(bytes).toString("latin1"));
  }
}

// 토큰 하나에서 값을 만든다. allowRefs면 "12 0 R"을 참조로 읽는다(내용 스트림에는 참조가 없음).
function parseValue(lex, tok, allowRefs, depth = 0) {
  if (depth > MAX_NESTING) throw new FormatError("중첩이 너무 깊음");
  switch (tok.t) {
    case T_NUM:
      if (allowRefs && tok.int && tok.v >= 0) {
        const save = lex.pos;
        const t2 = lex.next();
        if (t2.t === T_NUM && t2.int && t2.v >= 0) {
          const t3 = lex.next();
          if (t3.t === T_KW && t3.v === "R") return new Ref(tok.v, t2.v);
        }
        lex.pos = save;
      }
      return tok.v;
    case T_STR:
    case T_NAME:
      return tok.v;
    case T_ARR_S: {
      const arr = [];
      for (;;) {
        const t = lex.next();
        if (t.t === T_ARR_E || t.t === T_EOF) break;
        if (t.t === T_DICT_E) continue;
        if (t.t === T_KW && !allowRefs && !/^(true|false|null)$/.test(t.v)) { arr.push(t.v); continue; }
        arr.push(parseValue(lex, t, allowRefs, depth + 1));
      }
      return arr;
    }
    case T_DICT_S: {
      const dict = new Dict();
      for (;;) {
        const t = lex.next();
        if (t.t === T_DICT_E || t.t === T_EOF) break;
        if (t.t !== T_NAME) { // 이름이 아닌 키는 버린다
          if (t.t === T_ARR_S || t.t === T_DICT_S) parseValue(lex, t, allowRefs, depth + 1);
          continue;
        }
        const vt = lex.next();
        if (vt.t === T_DICT_E || vt.t === T_EOF) { dict.m[t.v.name] = null; break; }
        dict.m[t.v.name] = parseValue(lex, vt, allowRefs, depth + 1);
      }
      return dict;
    }
    case T_KW:
      if (tok.v === "true") return true;
      if (tok.v === "false") return false;
      return null; // null 과 그 밖의 낯선 키워드
    default:
      return null;
  }
}

// ───────────────────────── 필터(압축 해제) ─────────────────────────
const isTooLargeError = (e) => e && (e.code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError);

// FlateDecode. 끝이 잘린 스트림은 읽은 데까지 살린다.
function inflate(data, ctx) {
  const remaining = MAX_TOTAL_INFLATE - ctx.inflated;
  if (remaining <= 0) throw new TooComplexError("압축 해제 합계 초과");
  const maxOutputLength = Math.min(MAX_STREAM_BYTES, remaining);
  const attempts = [
    () => zlib.inflateSync(data, { maxOutputLength }),
    () => zlib.inflateSync(data, { maxOutputLength, finishFlush: zlib.constants.Z_SYNC_FLUSH }),
    () => zlib.inflateRawSync(data, { maxOutputLength, finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  ];
  for (const attempt of attempts) {
    try {
      const out = attempt();
      ctx.inflated += out.length;
      return out;
    } catch (e) {
      if (isTooLargeError(e)) throw new TooComplexError("압축 해제 상한 초과");
    }
  }
  throw new FormatError("압축 해제 실패");
}

// PNG(10~15)·TIFF(2) 예측자 되돌리기
function unpredict(data, parms) {
  if (!(parms instanceof Dict)) return data;
  const pred = num(parms.get("Predictor"), 1);
  if (pred <= 1) return data;
  const colors = Math.max(1, Math.min(64, num(parms.get("Colors"), 1)));
  const bpc = Math.max(1, Math.min(16, num(parms.get("BitsPerComponent"), 8)));
  const columns = Math.max(1, Math.min(1 << 20, num(parms.get("Columns"), 1)));
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * columns) / 8);
  if (pred === 2) {
    if (bpc !== 8) return data;
    const out = Buffer.from(data);
    for (let r = 0; r + rowLen <= out.length; r += rowLen) {
      for (let i = bpp; i < rowLen; i++) out[r + i] = (out[r + i] + out[r + i - bpp]) & 255;
    }
    return out;
  }
  if (pred < 10) return data;
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = Buffer.alloc(rows * rowLen);
  let prev = Buffer.alloc(rowLen);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLen + 1)];
    const src = r * (rowLen + 1) + 1;
    const cur = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const raw = data[src + i];
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev[i];
      const upLeft = i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (type) {
        case 1: v = raw + left; break;
        case 2: v = raw + up; break;
        case 3: v = raw + ((left + up) >> 1); break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
          v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default: v = raw;
      }
      cur[i] = v & 255;
    }
    prev = cur;
  }
  return out;
}

// ASCIIHexDecode
function asciiHexDecode(data) {
  const out = [];
  let hi = -1;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 62) break;
    const h = HEX[c];
    if (h < 0) continue;
    if (hi < 0) hi = h;
    else { out.push(hi * 16 + h); hi = -1; }
  }
  if (hi >= 0) out.push(hi * 16);
  return Buffer.from(out);
}

// ASCII85Decode
function ascii85Decode(data) {
  const out = [];
  const group = [];
  let i = 0;
  if (data[0] === 60 && data[1] === 126) i = 2; // <~
  for (; i < data.length; i++) {
    const c = data[i];
    if (c === 126) break; // ~>
    if (WS[c]) continue;
    if (c === 122 && group.length === 0) { out.push(0, 0, 0, 0); continue; } // z
    if (c < 33 || c > 117) continue;
    group.push(c - 33);
    if (group.length === 5) {
      let v = 0;
      for (const g of group) v = v * 85 + g;
      out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
      group.length = 0;
    }
  }
  if (group.length > 1) {
    const n = group.length;
    while (group.length < 5) group.push(84);
    let v = 0;
    for (const g of group) v = v * 85 + g;
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, n - 1));
  }
  return Buffer.from(out);
}

// LZWDecode (EarlyChange 기본 1)
function lzwDecode(data, earlyChange, ctx) {
  const chunks = [];
  let total = 0;
  let dict = [];
  const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict.push(Buffer.from([i])); dict.push(null, null); };
  reset();
  let codeLen = 9, bitBuf = 0, bitCount = 0, prev = null;
  for (let i = 0; i < data.length; i++) {
    bitBuf = ((bitBuf << 8) | data[i]) >>> 0;
    bitCount += 8;
    while (bitCount >= codeLen) {
      const code = (bitBuf >>> (bitCount - codeLen)) & ((1 << codeLen) - 1);
      bitCount -= codeLen;
      bitBuf &= (1 << bitCount) - 1;
      if (code === 256) { reset(); codeLen = 9; prev = null; continue; }
      if (code === 257) return Buffer.concat(chunks);
      let entry;
      if (code < dict.length && dict[code]) entry = dict[code];
      else if (prev) entry = Buffer.concat([prev, prev.subarray(0, 1)]);
      else throw new FormatError("LZW 코드 오류");
      chunks.push(entry);
      total += entry.length;
      if (total > MAX_STREAM_BYTES || ctx.inflated + total > MAX_TOTAL_INFLATE) throw new TooComplexError("LZW 상한 초과");
      if (prev && dict.length < 4096) dict.push(Buffer.concat([prev, entry.subarray(0, 1)]));
      prev = entry;
      const limit = dict.length + earlyChange;
      if (limit >= 4096) codeLen = 12;
      else if (limit >= 2048) codeLen = 12;
      else if (limit >= 1024) codeLen = 11;
      else if (limit >= 512) codeLen = 10;
    }
  }
  const out = Buffer.concat(chunks);
  ctx.inflated += out.length;
  return out;
}

// RunLengthDecode
function runLengthDecode(data) {
  const out = [];
  for (let i = 0; i < data.length;) {
    const n = data[i++];
    if (n === 128) break;
    if (n < 128) { for (let k = 0; k <= n && i < data.length; k++) out.push(data[i++]); }
    else { const b = data[i++]; for (let k = 0; k < 257 - n; k++) out.push(b); }
    if (out.length > MAX_STREAM_BYTES) throw new TooComplexError("RunLength 상한 초과");
  }
  return Buffer.from(out);
}

// 숫자 값 꺼내기 (숫자가 아니면 기본값)
function num(v, dflt) {
  return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}

// ───────────────────────── 문서(객체 표·객체 읽기) ─────────────────────────
const MISMATCH = Symbol("mismatch");

class PdfDocument {
  constructor(buf, ctx) {
    this.buf = buf;
    this.ctx = ctx;
    this.entries = new Map(); // 객체 번호 → { type: 1, offset } | { type: 2, stm, idx }
    this.cache = new Map();
    this.resolving = new Set();
    this.objStms = new Map();
    this.trailers = [];
    this.scanTable = null; // 복구용 표 (필요할 때 만든다)
    this.recovered = false;
    this.headerOffset = Math.max(0, buf.indexOf("%PDF-"));
  }

  // 간접 객체 하나 가져오기 (캐시, 순환 참조 방지, 실패하면 null)
  getObject(numKey) {
    if (this.cache.has(numKey)) return this.cache.get(numKey);
    if (this.resolving.has(numKey)) return null;
    this.ctx.check();
    this.resolving.add(numKey);
    let value = null;
    try {
      const e = this.entries.get(numKey);
      if (e && e.type === 1) {
        value = this.parseIndirectAt(e.offset, numKey);
        if (value === MISMATCH && this.headerOffset > 0) value = this.parseIndirectAt(e.offset + this.headerOffset, numKey);
      } else if (e && e.type === 2) {
        value = this.fromObjStm(e.stm, e.idx, numKey);
      } else value = MISMATCH;
      // 표가 틀렸으면(오프셋 어긋남·표에 없음) 파일을 훑은 표에서 다시 찾는다
      if (value === MISMATCH && !this.recovered) {
        const s = this.getScanTable().get(numKey);
        if (s !== undefined) value = this.parseIndirectAt(s, numKey);
      }
      if (value === MISMATCH) value = null;
    } catch (err) {
      if (err instanceof TooComplexError) throw err;
      value = null;
    } finally {
      this.resolving.delete(numKey);
    }
    this.cache.set(numKey, value);
    return value;
  }

  // 참조를 따라가 실제 값으로
  resolve(v) {
    for (let i = 0; i < 16 && v instanceof Ref; i++) v = this.getObject(v.num);
    return v instanceof Ref ? null : v;
  }

  // 사전(또는 스트림 사전)에서 키를 꺼내 참조까지 푼다
  dget(d, key) {
    if (d instanceof Stream) d = d.dict;
    if (!(d instanceof Dict)) return undefined;
    return this.resolve(d.get(key));
  }

  // 오프셋에서 "N G obj ..." 를 읽는다. 번호가 다르면 MISMATCH.
  parseIndirectAt(offset, expectNum) {
    if (!(offset >= 0 && offset < this.buf.length)) return MISMATCH;
    const lex = new Lexer(this.buf, offset);
    const t1 = lex.next(), t2 = lex.next(), t3 = lex.next();
    if (t1.t !== T_NUM || t2.t !== T_NUM || t3.t !== T_KW || t3.v !== "obj") return MISMATCH;
    if (expectNum !== undefined && t1.v !== expectNum) return MISMATCH;
    const value = parseValue(lex, lex.next(), true);
    if (!(value instanceof Dict)) return value;
    // 사전 뒤에 stream 이 오면 스트림
    const save = lex.pos;
    const t = lex.next();
    if (t.t !== T_KW || t.v !== "stream") { lex.pos = save; return value; }
    return this.readStreamBody(value, lex.pos);
  }

  // "stream" 키워드 뒤의 본문 범위 정하기 (/Length가 틀리면 endstream을 찾는다)
  readStreamBody(dict, p) {
    const buf = this.buf;
    while (buf[p] === 32) p++;
    if (buf[p] === 13 && buf[p + 1] === 10) p += 2;
    else if (buf[p] === 10 || buf[p] === 13) p++;
    let end = -1;
    const length = this.resolve(dict.get("Length"));
    if (Number.isInteger(length) && length >= 0 && p + length <= buf.length) {
      let q = p + length;
      while (q < buf.length && WS[buf[q]]) q++;
      if (buf.toString("latin1", q, q + 9) === "endstream") end = p + length;
    }
    if (end < 0) {
      const idx = buf.indexOf("endstream", p, "latin1");
      if (idx < 0) end = buf.length; // 끝이 잘린 파일: 남은 데까지
      else {
        end = idx;
        if (buf[end - 1] === 10) end--;
        if (buf[end - 1] === 13) end--;
      }
    }
    return new Stream(dict, buf.subarray(p, Math.max(p, end)));
  }

  // 객체 스트림(/Type /ObjStm) 안의 객체
  fromObjStm(stmNum, idx, numKey) {
    let os = this.objStms.get(stmNum);
    if (os === undefined) {
      os = null;
      const stm = this.getObject(stmNum);
      if (stm instanceof Stream) {
        const data = this.decodeStream(stm);
        const n = Math.min(num(this.dget(stm, "N"), 0), 1e6);
        const first = num(this.dget(stm, "First"), 0);
        const lex = new Lexer(data, 0, Math.min(first, data.length));
        const pairs = [];
        for (let i = 0; i < n; i++) {
          const a = lex.next(), b = lex.next();
          if (a.t !== T_NUM || b.t !== T_NUM) break;
          pairs.push([a.v, b.v]);
        }
        os = { data, first, pairs };
      }
      this.objStms.set(stmNum, os);
    }
    if (!os) return MISMATCH;
    let pair = os.pairs[idx];
    if (!pair || pair[0] !== numKey) pair = os.pairs.find((p) => p[0] === numKey);
    if (!pair) return MISMATCH;
    const lex = new Lexer(os.data, os.first + pair[1]);
    return parseValue(lex, lex.next(), true);
  }

  // 스트림 풀기 (필터 차례대로). 지원하지 않는 필터(이미지 등)는 FormatError.
  decodeStream(stream) {
    if (stream.decoded !== undefined) return stream.decoded;
    this.ctx.check();
    let filters = this.dget(stream, "Filter");
    let parms = this.dget(stream, "DecodeParms");
    if (parms === undefined) parms = this.dget(stream, "DP");
    if (!Array.isArray(filters)) filters = filters ? [filters] : [];
    if (!Array.isArray(parms)) parms = [parms];
    let data = stream.raw;
    filters.forEach((f, i) => {
      const fname = isName(this.resolve(f)) ? this.resolve(f).name : "";
      const p = this.resolve(parms[i]);
      switch (fname) {
        case "FlateDecode": case "Fl":
          data = unpredict(inflate(data, this.ctx), p);
          break;
        case "LZWDecode": case "LZW":
          data = unpredict(lzwDecode(data, p instanceof Dict ? num(p.get("EarlyChange"), 1) : 1, this.ctx), p);
          break;
        case "ASCIIHexDecode": case "AHx": data = asciiHexDecode(data); break;
        case "ASCII85Decode": case "A85": data = ascii85Decode(data); break;
        case "RunLengthDecode": case "RL": data = runLengthDecode(data); break;
        default: throw new FormatError(`지원하지 않는 필터 ${fname}`);
      }
      this.ctx.check();
    });
    stream.decoded = data;
    return data;
  }

  // ── 상호 참조(xref) 읽기 ──
  // startxref → 표/스트림 → /Prev 를 따라간다. 먼저 읽은(최신) 항목이 이긴다.
  loadXref() {
    const buf = this.buf;
    const sx = buf.lastIndexOf("startxref", buf.length, "latin1");
    if (sx < 0) throw new FormatError("startxref 없음");
    const lex = new Lexer(buf, sx + 9);
    const t = lex.next();
    if (t.t !== T_NUM) throw new FormatError("startxref 값 없음");
    const queue = [t.v];
    const seen = new Set();
    while (queue.length) {
      const off = queue.shift();
      if (seen.has(off) || seen.size > 1000) continue;
      seen.add(off);
      this.ctx.check();
      let trailer = this.readXrefSection(off);
      if (!trailer && this.headerOffset > 0) trailer = this.readXrefSection(off + this.headerOffset);
      if (!trailer) {
        if (this.trailers.length) break; // 오래된 구간이 깨졌으면 여기까지만
        throw new FormatError("xref 읽기 실패");
      }
      this.trailers.push(trailer);
      const prev = this.resolve(trailer.get("Prev"));
      if (Number.isInteger(prev)) queue.push(prev);
    }
  }

  // 오프셋 하나의 xref 구간 읽기 → 트레일러 사전 (실패하면 null)
  readXrefSection(off) {
    if (!(off >= 0 && off < this.buf.length)) return null;
    const lex = new Lexer(this.buf, off);
    lex.skipWs();
    if (this.buf.toString("latin1", lex.pos, lex.pos + 4) === "xref") {
      lex.pos += 4;
      return this.readXrefTable(lex);
    }
    let obj;
    try { obj = this.parseIndirectAt(off); } catch (e) { if (e instanceof TooComplexError) throw e; return null; }
    if (!(obj instanceof Stream) || !isName(obj.dict.get("Type"), "XRef")) return null;
    this.readXrefStream(obj);
    return obj.dict;
  }

  // 고전 xref 표: "시작 개수" 뒤에 "오프셋 세대 n|f" 줄들, 그다음 trailer 사전
  readXrefTable(lex) {
    for (;;) {
      const t = lex.next();
      if (t.t === T_KW && t.v === "trailer") break;
      if (t.t !== T_NUM) return null;
      const c = lex.next();
      if (c.t !== T_NUM) return null;
      const start = t.v;
      const count = Math.min(c.v, 10_000_000);
      for (let i = 0; i < count; i++) {
        const o = lex.next(), g = lex.next(), k = lex.next();
        if (o.t !== T_NUM || g.t !== T_NUM || k.t !== T_KW) return null;
        if ((i & 1023) === 0) this.ctx.check();
        // 비어 있는(f) 항목은 등록하지 않는다 → 혼합형 파일의 /XRefStm 이 채운다
        if (k.v === "n" && o.v > 0 && !this.entries.has(start + i)) this.entries.set(start + i, { type: 1, offset: o.v });
      }
    }
    const trailer = parseValue(lex, lex.next(), true);
    if (!(trailer instanceof Dict)) return null;
    // 혼합형(hybrid) 파일: 표에 없는 객체는 /XRefStm 스트림에 있다
    const xs = trailer.get("XRefStm");
    if (Number.isInteger(xs)) {
      try {
        const obj = this.parseIndirectAt(xs);
        if (obj instanceof Stream) this.readXrefStream(obj);
      } catch (e) { if (e instanceof TooComplexError) throw e; }
    }
    return trailer;
  }

  // xref 스트림: /W 폭, /Index 구간, (예측자는 decodeStream이 처리)
  readXrefStream(stream) {
    const data = this.decodeStream(stream);
    const w = this.dget(stream, "W");
    if (!Array.isArray(w) || w.length < 3) throw new FormatError("W 없음");
    const [w1, w2, w3] = w.map((x) => Math.max(0, Math.min(8, num(this.resolve(x), 0))));
    const rowLen = w1 + w2 + w3;
    if (!rowLen) throw new FormatError("W 폭 0");
    let index = this.dget(stream, "Index");
    if (!Array.isArray(index)) index = [0, num(this.dget(stream, "Size"), 0)];
    const read = (pos, width) => { let v = 0; for (let i = 0; i < width; i++) v = v * 256 + data[pos + i]; return v; };
    let pos = 0;
    for (let s = 0; s + 1 < index.length; s += 2) {
      const start = num(index[s], 0), count = num(index[s + 1], 0);
      for (let i = 0; i < count && pos + rowLen <= data.length; i++, pos += rowLen) {
        const type = w1 ? read(pos, w1) : 1;
        const f2 = read(pos + w1, w2), f3 = read(pos + w1 + w2, w3);
        const n = start + i;
        if (this.entries.has(n)) continue;
        if (type === 1 && f2 > 0) this.entries.set(n, { type: 1, offset: f2 });
        else if (type === 2) this.entries.set(n, { type: 2, stm: f2, idx: f3 });
      }
    }
  }

  // ── 복구: 파일 전체에서 "N G obj" 를 훑어 표를 만든다 ──
  getScanTable() {
    if (this.scanTable) return this.scanTable;
    this.ctx.check();
    const table = new Map();
    const text = this.buf.toString("latin1");
    // 줄 머리에 있는 것만 먼저 (스트림 속 우연한 글자를 덜 잡도록), 없으면 아무 데서나
    const patterns = [/(?:^|[\r\n])[ \t]*(\d{1,10})[ \t\r\n\f\0]+(\d{1,5})[ \t\r\n\f\0]+obj(?![A-Za-z0-9])/g,
      /(?<![0-9.])(\d{1,10})[ \t\r\n\f\0]+(\d{1,5})[ \t\r\n\f\0]+obj(?![A-Za-z0-9])/g];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(text))) {
        const offset = m.index + m[0].indexOf(m[1]); // 앞의 줄바꿈·공백을 뺀 번호 위치
        table.set(Number(m[1]), offset); // 뒤에 나온 것(증분 저장)이 이긴다
      }
      if (table.size) break;
    }
    this.scanTable = table;
    this.scanText = text;
    return table;
  }

  // 복구 모드로 전환: 훑은 표를 쓰고, 트레일러·카탈로그·객체 스트림을 다시 찾는다
  recover() {
    this.recovered = true;
    const table = this.getScanTable();
    if (!table.size) throw new FormatError("객체 없음");
    // xref 스트림에서 얻은 객체 스트림 항목은 남기고, 직접 객체는 훑은 위치로 바꾼다
    const kept = new Map();
    for (const [k, e] of this.entries) if (e.type === 2) kept.set(k, e);
    this.entries = new Map();
    for (const [k, off] of table) this.entries.set(k, { type: 1, offset: off });
    for (const [k, e] of kept) if (!this.entries.has(k)) this.entries.set(k, e);
    this.cache.clear();
    this.objStms.clear();
    // trailer 사전들
    const trailers = [];
    const re = /trailer[\s]*<</g;
    let m;
    while ((m = re.exec(this.scanText))) {
      try {
        const lex = new Lexer(this.buf, m.index + 7);
        const d = parseValue(lex, lex.next(), true);
        if (d instanceof Dict) trailers.push(d);
      } catch (e) { if (e instanceof TooComplexError) throw e; }
    }
    // 객체를 훑으며 xref 스트림(트레일러 역할)·카탈로그·객체 스트림을 찾는다
    let catalog = null;
    for (const k of [...table.keys()].sort((a, b) => a - b)) {
      const obj = this.getObject(k);
      const d = obj instanceof Stream ? obj.dict : obj;
      if (!(d instanceof Dict)) continue;
      const type = d.get("Type");
      if (isName(type, "XRef")) trailers.push(d);
      else if (isName(type, "Catalog")) catalog = new Ref(k, 0);
      else if (isName(type, "ObjStm") && obj instanceof Stream) {
        try {
          const data = this.decodeStream(obj);
          const n = Math.min(num(this.dget(obj, "N"), 0), 1e6);
          const lex = new Lexer(data, 0, Math.min(num(this.dget(obj, "First"), 0), data.length));
          for (let i = 0; i < n; i++) {
            const a = lex.next(), b = lex.next();
            if (a.t !== T_NUM || b.t !== T_NUM) break;
            if (!this.entries.has(a.v)) this.entries.set(a.v, { type: 2, stm: k, idx: i });
          }
        } catch (e) { if (e instanceof TooComplexError) throw e; }
      }
    }
    // 카탈로그가 객체 스트림 안에만 있는 경우
    if (!catalog) {
      for (const [k, e] of this.entries) {
        if (e.type !== 2) continue;
        const d = this.getObject(k);
        if (d instanceof Dict && isName(d.get("Type"), "Catalog")) { catalog = new Ref(k, 0); break; }
      }
    }
    this.trailers = trailers.reverse(); // 파일 뒤쪽(최신)이 먼저
    this.fallbackCatalog = catalog;
  }

  // 트레일러들에서 /Root (최신 우선), /Encrypt (하나라도 있으면)
  rootRef() {
    for (const t of this.trailers) if (t.get("Root")) return t.get("Root");
    return this.fallbackCatalog || null;
  }
  isEncrypted() {
    return this.trailers.some((t) => t.get("Encrypt") !== undefined && t.get("Encrypt") !== null);
  }

  // ── 페이지 트리 ──
  // /Pages 트리를 순서대로 훑어 잎(/Page)과 상속된 /Resources 를 모은다
  collectPages() {
    const root = this.resolve(this.rootRef());
    if (!(root instanceof Dict)) return [];
    const pages = [];
    const seen = new Set();
    const walk = (node, inheritedRes, depth) => {
      if (!(node instanceof Dict) || seen.has(node) || depth > 64) return;
      seen.add(node);
      this.ctx.check();
      const res = this.dget(node, "Resources");
      const resources = res instanceof Dict ? res : inheritedRes;
      const kids = this.dget(node, "Kids");
      const type = this.dget(node, "Type");
      if (Array.isArray(kids) && !isName(type, "Page")) {
        for (const kid of kids) walk(this.resolve(kid), resources, depth + 1);
      } else if (!isName(type, "Pages")) {
        pages.push({ dict: node, resources });
      }
    };
    walk(this.dget(root, "Pages"), null, 0);
    return pages;
  }

  // 복구 모드 마지막 수단: /Type /Page 객체를 번호 순서로 (부모의 /Resources를 거슬러 찾음)
  scanPages() {
    const pages = [];
    for (const k of [...this.entries.keys()].sort((a, b) => a - b)) {
      const d = this.getObject(k);
      if (!(d instanceof Dict) || !isName(d.get("Type"), "Page")) continue;
      let resources = null;
      let node = d;
      for (let i = 0; i < 32 && node instanceof Dict; i++) {
        const r = this.dget(node, "Resources");
        if (r instanceof Dict) { resources = r; break; }
        node = this.dget(node, "Parent");
      }
      pages.push({ dict: d, resources });
    }
    return pages;
  }
}

// ───────────────────────── 글자 인코딩 표 ─────────────────────────
// 아스키 글리프 이름 (0x20~0x7E 순서)
const ASCII_NAMES = ("space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash " +
  "zero one two three four five six seven eight nine colon semicolon less equal greater question at " +
  "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave " +
  "a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde").split(" ");
// 라틴-1 글리프 이름 (0xA1~0xFF 순서, 0xAD는 소프트 하이픈)
const LATIN1_NAMES = ("exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot sfthyphen registered macron " +
  "degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown " +
  "Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis " +
  "Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls " +
  "agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis " +
  "eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis").split(" ");
// 글리프 이름 → 유니코드 (흔한 라틴 글자·숫자·문장부호)
const GLYPHS = Object.create(null);
ASCII_NAMES.forEach((n, i) => { GLYPHS[n] = String.fromCharCode(0x20 + i); });
LATIN1_NAMES.forEach((n, i) => { GLYPHS[n] = String.fromCharCode(0xa1 + i); });
Object.assign(GLYPHS, {
  nbspace: " ", nonbreakingspace: " ", hyphen: "-", sfthyphen: "", middot: "·", minus: "−",
  Euro: "€", quotesinglbase: "‚", florin: "ƒ", quotedblbase: "„", ellipsis: "…", dagger: "†", daggerdbl: "‡",
  circumflex: "ˆ", perthousand: "‰", Scaron: "Š", guilsinglleft: "‹", OE: "Œ", Zcaron: "Ž", quoteleft: "‘",
  quoteright: "’", quotedblleft: "“", quotedblright: "”", bullet: "•", endash: "–", emdash: "—", tilde: "˜",
  trademark: "™", scaron: "š", guilsinglright: "›", oe: "œ", zcaron: "ž", Ydieresis: "Ÿ",
  fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", fraction: "⁄", dotlessi: "ı", Lslash: "Ł", lslash: "ł",
  breve: "˘", dotaccent: "˙", ring: "˚", hungarumlaut: "˝", ogonek: "˛", caron: "ˇ",
  arrowright: "→", arrowleft: "←", arrowup: "↑", arrowdown: "↓", checkmark: "✓", Omega: "Ω", pi: "π",
  degreesign: "°", periodcentered: "·", copyrightsans: "©", registersans: "®", trademarksans: "™",
});

// 글리프 이름을 글자로. 모르는 이름(g12, cid123 등)은 ""(버림).
function glyphToUnicode(name) {
  if (GLYPHS[name] !== undefined) return GLYPHS[name];
  let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name);
  if (m) {
    let s = "";
    for (let i = 0; i < m[1].length; i += 4) s += String.fromCharCode(parseInt(m[1].slice(i, i + 4), 16));
    return s;
  }
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) {
    const cp = parseInt(m[1], 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  }
  if (name.includes(".")) { // a.sc, one.oldstyle
    const base = name.slice(0, name.indexOf("."));
    return base ? glyphToUnicode(base) : "";
  }
  if (name.includes("_")) return name.split("_").map(glyphToUnicode).join(""); // f_i 합자
  return "";
}

// 단순 글꼴 인코딩 표 (256칸)
function buildAscii(overrides) {
  const t = new Array(256).fill("");
  for (let c = 0x20; c <= 0x7e; c++) t[c] = String.fromCharCode(c);
  Object.assign(t, overrides);
  return t;
}
const WIN_ANSI = (() => {
  const t = buildAscii({});
  const hi = { 0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹", 0x8c: "Œ", 0x8e: "Ž",
    0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›", 0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ" };
  Object.assign(t, hi);
  for (let c = 0xa0; c <= 0xff; c++) t[c] = String.fromCharCode(c);
  t[0xa0] = " ";
  t[0xad] = "-";
  return t;
})();
const STANDARD = (() => {
  const t = buildAscii({ 0x27: "’", 0x60: "‘" });
  const names = { 0xa1: "exclamdown", 0xa2: "cent", 0xa3: "sterling", 0xa4: "fraction", 0xa5: "yen", 0xa6: "florin", 0xa7: "section", 0xa8: "currency",
    0xa9: "quotesingle", 0xaa: "quotedblleft", 0xab: "guillemotleft", 0xac: "guilsinglleft", 0xad: "guilsinglright", 0xae: "fi", 0xaf: "fl",
    0xb1: "endash", 0xb2: "dagger", 0xb3: "daggerdbl", 0xb4: "periodcentered", 0xb6: "paragraph", 0xb7: "bullet", 0xb8: "quotesinglbase",
    0xb9: "quotedblbase", 0xba: "quotedblright", 0xbb: "guillemotright", 0xbc: "ellipsis", 0xbd: "perthousand", 0xbf: "questiondown",
    0xc1: "grave", 0xc2: "acute", 0xc3: "circumflex", 0xc4: "tilde", 0xc5: "macron", 0xc6: "breve", 0xc7: "dotaccent", 0xc8: "dieresis",
    0xca: "ring", 0xcb: "cedilla", 0xcd: "hungarumlaut", 0xce: "ogonek", 0xcf: "caron", 0xd0: "emdash", 0xe1: "AE", 0xe3: "ordfeminine",
    0xe8: "Lslash", 0xe9: "Oslash", 0xea: "OE", 0xeb: "ordmasculine", 0xf1: "ae", 0xf5: "dotlessi", 0xf8: "lslash", 0xf9: "oslash", 0xfa: "oe", 0xfb: "germandbls" };
  for (const [c, n] of Object.entries(names)) t[c] = glyphToUnicode(n);
  return t;
})();
const MAC_ROMAN = (() => {
  const t = buildAscii({});
  const hi = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
  for (let i = 0; i < 128; i++) t[0x80 + i] = hi[i];
  return t;
})();
const BASE_ENCODINGS = { WinAnsiEncoding: WIN_ANSI, StandardEncoding: STANDARD, MacRomanEncoding: MAC_ROMAN, PDFDocEncoding: WIN_ANSI };

// 표준 14 글꼴의 아스키 글자 폭(1/1000 em, 0x20~0x7E). /Widths가 없을 때 위치 추정용.
const HELVETICA_W = [278, 278, 355, 556, 556, 889, 667, 222, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667,
  944, 667, 667, 611, 278, 278, 278, 469, 556, 222, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
  278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const TIMES_W = [250, 333, 408, 500, 500, 833, 778, 333, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500,
  278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722,
  944, 722, 722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389,
  278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541];
// 글꼴 이름으로 256칸 폭 표를 한 번 만든다
function standardWidths(baseFont) {
  const t = new Array(256).fill(500);
  if (/Courier/i.test(baseFont)) return t.fill(600);
  const src = /Times|Serif/i.test(baseFont) ? TIMES_W : HELVETICA_W;
  for (let c = 0x20; c <= 0x7e; c++) t[c] = src[c - 0x20];
  return t;
}

// UTF-16BE 바이트 → 문자열
function utf16be(bytes) {
  if (bytes.length < 2) return bytes.length ? String.fromCharCode(bytes[0]) : "";
  const b = Buffer.from(bytes.subarray(0, bytes.length & ~1));
  b.swap16();
  return b.toString("utf16le");
}
// PDF 텍스트 문자열(/ActualText 등): BOM이 있으면 UTF-16BE/UTF-8, 아니면 PDFDocEncoding(≈ WinAnsi)
function pdfTextString(bytes) {
  if (!Buffer.isBuffer(bytes)) return "";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return utf16be(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString("utf8");
  let s = "";
  for (const b of bytes) s += WIN_ANSI[b] || (b < 0x20 ? "" : String.fromCharCode(b));
  return s;
}

// 바이트열 → 정수 코드 (큰 쪽 먼저)
function bytesToCode(bytes) {
  let v = 0;
  for (const b of bytes) v = v * 256 + b;
  return v;
}

// ───────────────────────── CMap (ToUnicode·인코딩) ─────────────────────────
// 코드 공간(바이트 수)과 코드 → 유니코드 대응을 읽는다
function parseCMap(data) {
  const cmap = { codespace: [], chars: new Map(), ranges: [] };
  const lex = new Lexer(data);
  const readStrOrArr = () => {
    const t = lex.next();
    if (t.t === T_ARR_S) return parseValue(lex, t, false);
    return t;
  };
  let guard = 0;
  for (;;) {
    const t = lex.next();
    if (t.t === T_EOF) break;
    if (++guard > 2_000_000) break;
    if (t.t !== T_KW) {
      if (t.t === T_ARR_S || t.t === T_DICT_S) parseValue(lex, t, false);
      continue;
    }
    if (t.v === "begincodespacerange") {
      for (;;) {
        const a = lex.next();
        if (a.t !== T_STR) break;
        const b = lex.next();
        if (b.t !== T_STR || !a.v.length || a.v.length !== b.v.length || a.v.length > 4) continue;
        cmap.codespace.push({ len: a.v.length, lo: [...a.v], hi: [...b.v] });
      }
    } else if (t.v === "beginbfchar") {
      for (;;) {
        const a = lex.next();
        if (a.t !== T_STR) break;
        const b = lex.next();
        let dst = "";
        if (b.t === T_STR) dst = utf16be(b.v);
        else if (b.t === T_NAME) dst = glyphToUnicode(b.v.name);
        if (cmap.chars.size < 200000) cmap.chars.set(bytesToCode(a.v), dst);
      }
    } else if (t.v === "beginbfrange") {
      for (;;) {
        const a = lex.next();
        if (a.t !== T_STR) break;
        const b = lex.next();
        const c = readStrOrArr();
        if (b.t !== T_STR) continue;
        const lo = bytesToCode(a.v), hi = bytesToCode(b.v);
        if (hi < lo || cmap.ranges.length > 100000) continue;
        if (Array.isArray(c)) {
          // 배열형: 코드마다 대상 문자열
          c.forEach((s, i) => { if (Buffer.isBuffer(s) && lo + i <= hi) cmap.chars.set(lo + i, utf16be(s)); });
        } else if (c.t === T_STR) {
          // 시작값 증가형: 마지막 코드 단위를 하나씩 늘린다
          cmap.ranges.push({ lo, hi, dst: utf16be(c.v) });
        }
      }
    }
  }
  return cmap;
}

// CMap에서 코드 하나의 글자 찾기 (bfchar 우선, 그다음 bfrange)
function cmapLookup(cmap, code) {
  const c = cmap.chars.get(code);
  if (c !== undefined) return c;
  for (const r of cmap.ranges) {
    if (code >= r.lo && code <= r.hi) {
      const d = r.dst;
      if (!d) return "";
      const last = d.charCodeAt(d.length - 1) + (code - r.lo);
      return d.slice(0, -1) + String.fromCharCode(last & 0xffff);
    }
  }
  return undefined;
}

// 코드 공간에 따라 바이트열을 코드들로 나눈다
function splitCodes(bytes, codespace, fixedLen) {
  const codes = [];
  if (fixedLen) {
    for (let i = 0; i + fixedLen <= bytes.length; i += fixedLen) codes.push(bytesToCode(bytes.subarray(i, i + fixedLen)));
    return codes;
  }
  for (let i = 0; i < bytes.length;) {
    let taken = 0;
    for (let len = 1; len <= 4 && !taken; len++) {
      if (i + len > bytes.length) break;
      for (const r of codespace) {
        if (r.len !== len) continue;
        let ok = true;
        for (let k = 0; k < len; k++) if (bytes[i + k] < r.lo[k] || bytes[i + k] > r.hi[k]) { ok = false; break; }
        if (ok) { taken = len; break; }
      }
    }
    if (!taken) taken = 1;
    codes.push(bytesToCode(bytes.subarray(i, i + taken)));
    i += taken;
  }
  return codes;
}

// ───────────────────────── 내장 글꼴 프로그램에서 유니코드 되찾기 ─────────────────────────
// ToUnicode가 없을 때 쓰는 보조 수단. 어떤 실패도 밖으로 내보내지 않고 null을 돌려준다(다음 단계로 넘어감).
const MAX_FONT_MAPPINGS = 200000;

// TrueType/OpenType(sfnt) 표 목록: 태그 → { off, len }
function sfntTables(buf) {
  if (buf.length < 12) return null;
  const ver = buf.readUInt32BE(0);
  if (ver !== 0x00010000 && ver !== 0x74727565 && ver !== 0x4f54544f) return null; // 1.0, 'true', 'OTTO'
  const n = buf.readUInt16BE(4);
  const tables = new Map();
  for (let i = 0; i < n && 12 + i * 16 + 16 <= buf.length; i++) {
    const r = 12 + i * 16;
    const off = buf.readUInt32BE(r + 8), len = buf.readUInt32BE(r + 12);
    if (off + len <= buf.length) tables.set(buf.toString("latin1", r, r + 4), { off, len });
  }
  return tables;
}

// cmap 서브테이블 하나 → Map(코드 → GID). 형식 0, 4, 6, 12.
function readCmapSubtable(buf, off, end) {
  const map = new Map();
  const u16 = (o) => (o + 2 <= end ? buf.readUInt16BE(o) : 0);
  const u32 = (o) => (o + 4 <= end ? buf.readUInt32BE(o) : 0);
  const fmt = u16(off);
  if (fmt === 0) {
    for (let c = 0; c < 256 && off + 6 + c < end; c++) if (buf[off + 6 + c]) map.set(c, buf[off + 6 + c]);
  } else if (fmt === 4) {
    const seg = u16(off + 6) >> 1;
    const ends = off + 14, starts = ends + seg * 2 + 2, deltas = starts + seg * 2, ranges = deltas + seg * 2;
    for (let i = 0; i < seg; i++) {
      const e = u16(ends + i * 2), st = u16(starts + i * 2), delta = u16(deltas + i * 2), ro = u16(ranges + i * 2);
      for (let c = st; c <= e && c !== 0xffff; c++) {
        let g;
        if (ro === 0) g = (c + delta) & 0xffff;
        else {
          g = u16(ranges + i * 2 + ro + (c - st) * 2);
          if (g) g = (g + delta) & 0xffff;
        }
        if (g) map.set(c, g);
        if (map.size > MAX_FONT_MAPPINGS) return map;
      }
    }
  } else if (fmt === 6) {
    const first = u16(off + 6), count = u16(off + 8);
    for (let i = 0; i < count; i++) { const g = u16(off + 10 + i * 2); if (g) map.set(first + i, g); }
  } else if (fmt === 12) {
    const groups = Math.min(u32(off + 12), MAX_FONT_MAPPINGS);
    for (let i = 0; i < groups; i++) {
      const r = off + 16 + i * 12;
      const st = u32(r), e = Math.min(u32(r + 4), 0x10ffff), g0 = u32(r + 8);
      for (let c = st; c <= e; c++) {
        map.set(c, g0 + (c - st));
        if (map.size > MAX_FONT_MAPPINGS) return map;
      }
    }
  }
  return map;
}

// TrueType 글꼴 → { gidToUni: Map(GID → 글자), codeToGid(code) } (단순 글꼴용 코드 → GID 포함)
function parseTrueType(buf) {
  try {
    const tables = sfntTables(buf);
    const cmap = tables && tables.get("cmap");
    if (!cmap) return null;
    const base = cmap.off, end = cmap.off + cmap.len;
    const n = buf.readUInt16BE(base + 2);
    const subs = new Map(); // "플랫폼,인코딩" → Map(코드 → GID)
    for (let i = 0; i < n && base + 4 + i * 8 + 8 <= end; i++) {
      const r = base + 4 + i * 8;
      const key = `${buf.readUInt16BE(r)},${buf.readUInt16BE(r + 2)}`;
      const off = base + buf.readUInt32BE(r + 4);
      if (off < end && !subs.has(key)) subs.set(key, readCmapSubtable(buf, off, end));
    }
    // 유니코드 서브테이블을 뒤집어 GID → 글자 (형식 12가 들어 있는 (3,10)·(0,4)·(0,6) 먼저, 사용자 영역보다 일반 글자 우선)
    const gidToUni = new Map();
    // 사용자 영역·제어 문자(예: 공백 글리프에 함께 매핑된 U+000D)는 다른 후보가 있으면 쓰지 않는다
    const isPua = (cp) => (cp >= 0xe000 && cp <= 0xf8ff) || cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);
    for (const key of ["3,10", "0,6", "0,4", "3,1", "0,3", "0,2", "0,1", "0,0"]) {
      const sub = subs.get(key);
      if (!sub) continue;
      for (const [cp, gid] of sub) {
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) continue;
        const prev = gidToUni.get(gid);
        if (prev === undefined || (isPua(prev.codePointAt(0)) && !isPua(cp))) gidToUni.set(gid, String.fromCodePoint(cp));
      }
    }
    // 단순 글꼴의 1바이트 코드 → GID: (3,0) 기호 표(0xF000+코드), 그다음 (1,0) 매킨토시 표
    const sym = subs.get("3,0"), mac = subs.get("1,0");
    const codeToGid = (code) => (sym && (sym.get(0xf000 + code) || sym.get(code))) || (mac && mac.get(code)) || 0;
    return { gidToUni, codeToGid, hasCodeTable: !!(sym || mac) };
  } catch {
    return null;
  }
}

// CFF(FontFile3) → GID → 글자 (이름 기반 CFF의 charset 글리프 이름으로). CID 기반 CFF는 이름이 없어 null.
function parseCffNames(buf) {
  try {
    let pos = buf[2]; // 머리글 크기
    const readIndex = () => {
      const count = buf.readUInt16BE(pos);
      if (!count) { pos += 2; return []; }
      const osz = buf[pos + 2];
      const offAt = (k) => { let v = 0; for (let b = 0; b < osz; b++) v = v * 256 + buf[pos + 3 + k * osz + b]; return v; };
      const dataBase = pos + 3 + (count + 1) * osz - 1;
      const items = [];
      for (let k = 0; k < count; k++) items.push(buf.subarray(dataBase + offAt(k), dataBase + offAt(k + 1)));
      pos = dataBase + offAt(count);
      return items;
    };
    readIndex(); // Name
    const top = readIndex()[0];
    const strings = readIndex();
    if (!top) return null;
    // Top DICT: 연산자 앞의 피연산자 → { 연산자: [값...] }
    const dict = {};
    let ops = [];
    for (let i = 0; i < top.length;) {
      const b = top[i];
      if (b <= 21) {
        let op = b; i++;
        if (b === 12) op = 1200 + top[i++];
        dict[op] = ops; ops = [];
      } else if (b === 28) { ops.push(top.readInt16BE(i + 1)); i += 3; }
      else if (b === 29) { ops.push(top.readInt32BE(i + 1)); i += 5; }
      else if (b === 30) { i++; while (i < top.length) { const x = top[i++]; if ((x & 15) === 15 || (x >> 4) === 15) break; } ops.push(0); }
      else if (b >= 32 && b <= 246) { ops.push(b - 139); i++; }
      else if (b >= 247 && b <= 250) { ops.push((b - 247) * 256 + top[i + 1] + 108); i += 2; }
      else if (b >= 251 && b <= 254) { ops.push(-(b - 251) * 256 - top[i + 1] - 108); i += 2; }
      else i++;
    }
    if (dict[1230]) return null; // ROS = CID 기반 CFF: 글리프 이름이 없다
    const csOff = dict[17]?.[0];
    if (!csOff) return null;
    pos = csOff;
    const nGlyphs = readIndex().length;
    const charsetOff = dict[15]?.[0] ?? 0;
    const sidName = (sid) => (sid >= 1 && sid <= 95 ? STANDARD[0x1f + sid] : sid >= 391 ? strings[sid - 391]?.toString("latin1") ?? "" : "");
    const gidToUni = new Map();
    const add = (gid, sid) => {
      const n = sidName(sid);
      const u = n.length === 1 && sid <= 95 ? n : glyphToUnicode(n);
      if (u) gidToUni.set(gid, u);
    };
    if (charsetOff === 0) { for (let g = 1; g < nGlyphs && g < 229; g++) add(g, g); } // ISOAdobe
    else if (charsetOff > 2) {
      let p = charsetOff;
      const fmt = buf[p++];
      let g = 1;
      while (g < nGlyphs && p < buf.length) {
        if (fmt === 0) { add(g++, buf.readUInt16BE(p)); p += 2; }
        else {
          const first = buf.readUInt16BE(p);
          const left = fmt === 1 ? buf[p + 2] : buf.readUInt16BE(p + 2);
          p += fmt === 1 ? 3 : 4;
          for (let k = 0; k <= left && g < nGlyphs; k++) add(g++, first + k);
        }
      }
    }
    return gidToUni.size ? gidToUni : null;
  } catch {
    return null;
  }
}

// Adobe-Korea1 CID → 글자 (ToUnicode 없는 Identity-H 한글 글꼴용. macOS Quartz가 이렇게 만든다)
// 한글 음절 2,350자는 CID 1086부터 KS X 1001 순서, 호환 자모(KS X 1001 4행)는 CID 358부터, CID 1~95는 아스키.
// 한자·기호 행은 KS X 1001 순서와 달라 표 없이는 알 수 없으므로 매핑하지 않는다.
// KS X 1001 순서는 Node 내장 TextDecoder("euc-kr")로 만든다(표를 코드에 넣지 않음).
let korea1Table;
function korea1ToUnicode(cid) {
  if (korea1Table === undefined) {
    korea1Table = null;
    try {
      const td = new TextDecoder("euc-kr");
      const t = new Map();
      for (let c = 1; c <= 95; c++) if (c !== 61) t.set(c, String.fromCharCode(0x1f + c)); // 61(0x5C)은 원화 기호일 수 있어 뺌
      const row = (r, baseCid) => { for (let c = 0xa1; c <= 0xfe; c++) { const ch = td.decode(Buffer.from([r, c])); if (ch.length === 1 && ch !== "\uFFFD") t.set(baseCid + (c - 0xa1), ch); } };
      row(0xa4, 358);
      for (let r = 0xb0; r <= 0xc8; r++) row(r, 1086 + (r - 0xb0) * 94);
      korea1Table = t;
    } catch {
      korea1Table = null; // ICU가 없는 Node: 이 단계는 건너뜀
    }
  }
  return korea1Table ? korea1Table.get(cid) : undefined;
}

// 글꼴 서술자의 내장 글꼴 프로그램 → { kind: "truetype"|"cff", ... } (없거나 못 읽으면 null)
function loadFontProgram(doc, descriptor) {
  if (!(descriptor instanceof Dict)) return null;
  try {
    const ff2 = doc.dget(descriptor, "FontFile2");
    if (ff2 instanceof Stream) return parseTrueType(doc.decodeStream(ff2));
    const ff3 = doc.dget(descriptor, "FontFile3");
    if (ff3 instanceof Stream) {
      const data = doc.decodeStream(ff3);
      if (isName(doc.dget(ff3, "Subtype"), "OpenType")) return parseTrueType(data);
      const names = parseCffNames(data);
      return names ? { gidToUni: names, codeToGid: (c) => c, hasCodeTable: false } : null;
    }
  } catch (e) {
    if (e instanceof TooComplexError) throw e;
  }
  return null;
}

// ───────────────────────── 글꼴 ─────────────────────────
// 글꼴 사전 → { decode(bytes, cb(text, widthEm, isSpaceCode)) }
// 글자 찾는 순서: ToUnicode → (합성) UCS2 인코딩 → 내장 글꼴의 cmap/글리프 이름 → (Identity) Adobe-Korea1 한글. 못 찾으면 "".
function buildFont(doc, dict) {
  const subtype = isName(doc.dget(dict, "Subtype")) ? doc.dget(dict, "Subtype").name : "";
  const baseFont = isName(doc.dget(dict, "BaseFont")) ? doc.dget(dict, "BaseFont").name : "";
  let toUnicode = null;
  const tu = doc.dget(dict, "ToUnicode");
  if (tu instanceof Stream) {
    try { toUnicode = parseCMap(doc.decodeStream(tu)); } catch (e) { if (e instanceof TooComplexError) throw e; }
  }
  const memo = new Map(); // 코드 → 글자 (자주 나오는 코드는 한 번만 찾는다)

  if (subtype === "Type0") {
    // 합성 글꼴: 코드 길이는 /Encoding CMap 기준, 글자는 ToUnicode
    const enc = doc.dget(dict, "Encoding");
    let fixedLen = 0, codespace = [], ucs2 = false;
    if (isName(enc)) {
      if (/^Identity-[HV]$/.test(enc.name)) fixedLen = 2;
      else if (/^Uni.*-(UCS2|UTF16)-[HV]$/.test(enc.name)) { fixedLen = 2; ucs2 = true; }
    } else if (enc instanceof Stream) {
      try { codespace = parseCMap(doc.decodeStream(enc)).codespace; } catch (e) { if (e instanceof TooComplexError) throw e; }
    }
    if (!fixedLen && !codespace.length) codespace = toUnicode?.codespace || [];
    if (!fixedLen && !codespace.length) fixedLen = 2;
    if (!fixedLen && codespace.every((r) => r.len === codespace[0].len)) fixedLen = codespace[0].len;
    // 글자 폭: /DW 기본값, /W [c [w ...]] 또는 [c1 c2 w]
    let desc = doc.dget(dict, "DescendantFonts");
    desc = Array.isArray(desc) ? doc.resolve(desc[0]) : null;
    const dw = num(doc.dget(desc, "DW"), 1000);
    const widths = new Map();
    const wranges = [];
    const w = doc.dget(desc, "W");
    if (Array.isArray(w)) {
      for (let i = 0; i < w.length && widths.size < 200000;) {
        const first = doc.resolve(w[i]);
        const second = doc.resolve(w[i + 1]);
        if (typeof first !== "number") break;
        if (Array.isArray(second)) {
          second.forEach((x, k) => widths.set(first + k, num(doc.resolve(x), dw)));
          i += 2;
        } else if (typeof second === "number") {
          wranges.push([first, second, num(doc.resolve(w[i + 2]), dw)]);
          i += 3;
        } else break;
      }
    }
    const widthOf = (cid) => {
      const v = widths.get(cid);
      if (v !== undefined) return v;
      for (const [a, b, x] of wranges) if (cid >= a && cid <= b) return x;
      return dw;
    };
    // ToUnicode가 없거나 빠진 코드용 보조 수단 (처음 필요할 때 한 번만 준비)
    const identity = isName(enc) && /^Identity-[HV]$/.test(enc.name);
    let fallback;
    const fallbackLookup = (cid) => {
      if (fallback === undefined) {
        fallback = { program: null, cidToGid: null, korea1: false };
        if (identity) {
          fallback.program = loadFontProgram(doc, doc.dget(desc, "FontDescriptor"));
          const c2g = doc.dget(desc, "CIDToGIDMap");
          if (c2g instanceof Stream) { try { fallback.cidToGid = doc.decodeStream(c2g); } catch (e) { if (e instanceof TooComplexError) throw e; } }
          const csi = doc.dget(desc, "CIDSystemInfo");
          const ordering = doc.dget(csi, "Ordering");
          fallback.korea1 = Buffer.isBuffer(ordering) && ordering.toString("latin1") === "Korea1";
        }
      }
      if (fallback.program) {
        let gid = cid;
        if (fallback.cidToGid) gid = cid * 2 + 1 < fallback.cidToGid.length ? fallback.cidToGid.readUInt16BE(cid * 2) : 0;
        const u = fallback.program.gidToUni.get(gid);
        if (u) return u;
      }
      if (fallback.korea1) return korea1ToUnicode(cid) || "";
      return "";
    };
    return {
      decode(bytes, cb) {
        for (const code of splitCodes(bytes, codespace, fixedLen)) {
          let text = memo.get(code);
          if (text === undefined) {
            text = toUnicode ? cmapLookup(toUnicode, code) : undefined;
            if (text === undefined) text = ucs2 ? String.fromCharCode(code) : fallbackLookup(code);
            memo.set(code, text);
          }
          cb(text, widthOf(code) / 1000, false);
        }
      },
    };
  }

  // 단순 글꼴(Type1, TrueType, Type3, MMType1): 1바이트 코드
  const encObj = doc.dget(dict, "Encoding");
  let base = null;
  let diffs = null;
  if (isName(encObj)) base = BASE_ENCODINGS[encObj.name] || null;
  else if (encObj instanceof Dict) {
    const be = doc.dget(encObj, "BaseEncoding");
    if (isName(be)) base = BASE_ENCODINGS[be.name] || null;
    diffs = doc.dget(encObj, "Differences");
  }
  const symbolic = /Symbol|Dingbats/i.test(baseFont);
  // 인코딩도 ToUnicode도 없는 TrueType: 내장 글꼴의 cmap으로 코드 → GID → 글자
  let program = null;
  if (subtype === "TrueType" && encObj === undefined && !toUnicode) {
    const fd = doc.dget(dict, "FontDescriptor");
    program = loadFontProgram(doc, fd);
    if (program && program.hasCodeTable) {
      const t = new Array(256).fill("");
      for (let c = 0; c < 256; c++) t[c] = program.gidToUni.get(program.codeToGid(c)) || "";
      // 기호 글꼴(Flags 4)이면 찾지 못한 코드는 비워 둔다(아무 인코딩으로 읽으면 깨진 글자). 아니면 WinAnsi로 채움.
      const flags = num(doc.dget(fd, "Flags"), 0);
      if (!(flags & 4)) for (let c = 0; c < 256; c++) if (!t[c]) t[c] = WIN_ANSI[c];
      base = t;
    }
  }
  if (!base) base = symbolic ? new Array(256).fill("") : subtype === "TrueType" ? WIN_ANSI : STANDARD;
  const table = base.slice();
  if (Array.isArray(diffs)) {
    let code = 0;
    for (const d0 of diffs) {
      const d = doc.resolve(d0);
      if (typeof d === "number") code = d;
      else if (isName(d)) { if (code >= 0 && code < 256) table[code] = glyphToUnicode(d.name); code++; }
    }
  }
  // 폭: /FirstChar + /Widths, 없으면 표준 14 글꼴 표. Type3는 /FontMatrix로 1/1000 em 단위로 바꾼다.
  const firstChar = num(doc.dget(dict, "FirstChar"), 0);
  const wArr = doc.dget(dict, "Widths");
  const widths = Array.isArray(wArr) ? wArr.map((x) => num(doc.resolve(x), 0)) : null;
  let scale = 1;
  if (subtype === "Type3") {
    const fm = doc.dget(dict, "FontMatrix");
    scale = Array.isArray(fm) ? Math.abs(num(doc.resolve(fm[0]), 0.001)) * 1000 : 1;
  }
  const missing = num(doc.dget(doc.dget(dict, "FontDescriptor"), "MissingWidth"), 0);
  // 코드별 폭(1/1000 em)을 미리 256칸 표로
  const widthTable = widths ? new Array(256) : standardWidths(baseFont);
  if (widths) {
    for (let c = 0; c < 256; c++) {
      const v = widths[c - firstChar];
      widthTable[c] = (v === undefined ? missing : v) * scale;
    }
  }
  return {
    decode(bytes, cb) {
      for (const code of bytes) {
        let text = memo.get(code);
        if (text === undefined) {
          text = toUnicode ? cmapLookup(toUnicode, code) : undefined;
          if (text === undefined) text = table[code] || "";
          memo.set(code, text);
        }
        cb(text, widthTable[code] / 1000, code === 32);
      }
    },
  };
}

// 글꼴을 찾지 못했을 때(잘린 파일, Tf 전에 Tj 등): 코드가 무엇을 뜻하는지 모르므로 글자는 버리고 위치만 옮긴다
// (아무 인코딩으로나 읽으면 깨진 글자가 요약에 들어간다)
const MISSING_FONT = {
  missing: true,
  decode(bytes, cb) { for (const code of bytes) cb("", 0.5, code === 32); },
};

// ───────────────────────── 행렬 ─────────────────────────
// [a b c d e f] 곱: m1 다음 m2
function mul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2], m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2], m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4], m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}
const IDENTITY = [1, 0, 0, 1, 0, 0];
const toMatrix = (arr) => (Array.isArray(arr) && arr.length >= 6 && arr.slice(0, 6).every((x) => typeof x === "number" && Number.isFinite(x)) ? arr.slice(0, 6) : null);

// ───────────────────────── 글 모으기(줄바꿈·띄어쓰기 추정) ─────────────────────────
// 공백 글자인지 (정규식보다 빠르게)
const isWs = (ch) => ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === "\u00A0" || ch === "\u3000";

// 글자마다 기기 좌표의 시작·끝 위치와 크기를 받아, 줄이 바뀌었는지·띄어 썼는지 정한다
class TextCollector {
  // budget: { left } 문서 전체에서 더 모아도 되는 글자 수(UTF-16 단위). 다 쓰면 StopError로 해석을 멈춘다.
  constructor(budget) {
    this.budget = budget;
    this.parts = [];
    this.last = null; // { x, y, ex, ey, size }
    this.pitch = 0; // 이 쪽에서 본 보통 줄 간격
    this.lastChar = "";
  }

  push(s) {
    if (!s) return;
    this.parts.push(s);
    this.lastChar = s[s.length - 1];
    if (this.budget && (this.budget.left -= s.length) < 0) throw new StopError("글자 수 상한");
  }

  // 위치 정보 없이 덧붙이기 (/ActualText 가 글리프 없이 끝난 경우)
  appendRaw(text) {
    if (text === " " && (!this.lastChar || isWs(this.lastChar))) return;
    this.push(text);
  }

  // text: 글자("" 이면 매핑 못 한 글리프), (x,y)→(ex,ey): 기기 좌표의 시작·끝, (ux,uy): 글줄 방향 단위 벡터
  add(text, x, y, ex, ey, size, ux, uy) {
    const last = this.last;
    if (!text) {
      // 매핑 못 한 글리프: 버리되, 같은 줄이면 끝 위치만 늘려 가짜 띄어쓰기를 막는다
      if (last && Math.abs((x - last.x) * -uy + (y - last.y) * ux) <= 0.5 * Math.min(size, last.size)) { last.ex = ex; last.ey = ey; }
      return;
    }
    if (last) {
      const ref = Math.min(size, last.size) || size || 1;
      const across = (x - last.x) * -uy + (y - last.y) * ux; // 글줄에 수직인 이동
      const dist = Math.abs(across);
      if (dist > 0.5 * ref) {
        // 줄바꿈. 보통 줄 간격의 1.5배 이상이면 빈 줄(문단).
        const pitch = this.pitch && this.pitch >= 0.9 * ref && this.pitch <= 2.0 * ref ? this.pitch : 1.2 * ref;
        if (dist >= 1.5 * pitch) this.push("\n\n");
        else {
          this.push("\n");
          if (dist >= 0.9 * ref && dist <= 2.0 * ref) this.pitch = dist;
        }
      } else {
        // 같은 줄: 앞 글자 끝에서 0.2em 이상 떨어졌거나 크게 되돌아가면 공백
        const gap = (x - last.ex) * ux + (y - last.ey) * uy;
        if ((gap > 0.199 * ref || gap < -1.5 * ref) && !isWs(this.lastChar) && !isWs(text[0])) this.push(" ");
      }
    }
    if (!(text === " " && (!this.lastChar || isWs(this.lastChar)))) this.push(text); // 공백 글리프가 연달아 오면 하나만
    this.last = { x, y, ex, ey, size };
  }

  // 쪽이 끝나면 다음 쪽은 처음부터
  text() { return this.parts.join(""); }
}

// ───────────────────────── 내용 스트림 해석 ─────────────────────────
class PageInterpreter {
  constructor(doc, collector) {
    this.doc = doc;
    this.ctx = doc.ctx;
    this.out = collector;
    this.fontCache = doc.fontCache || (doc.fontCache = new Map());
    this.actual = null; // 진행 중인 /ActualText { text, depth, emitted }
    this.mcDepth = 0;
  }

  // 글꼴 이름(/F1) → 글꼴 해석기 (글꼴 사전 객체별로 캐시)
  loadFont(resources, fontName) {
    const fonts = this.doc.dget(resources, "Font");
    const dict = fonts instanceof Dict ? this.doc.resolve(fonts.get(fontName)) : null;
    if (!(dict instanceof Dict)) return MISSING_FONT;
    let f = this.fontCache.get(dict);
    if (!f) {
      try { f = buildFont(this.doc, dict); } catch (e) { if (e instanceof TooComplexError) throw e; f = MISSING_FONT; }
      this.fontCache.set(dict, f);
    }
    return f;
  }

  // 내용 스트림 하나 실행. gs: 그래픽 상태(이 안에서 바뀐 것은 끝나면 되돌림)
  run(data, resources, gs, formDepth, formChain) {
    const lex = new Lexer(data);
    const doc = this.doc;
    let operands = [];
    const stack = [];
    let tm = IDENTITY.slice(), tlm = IDENTITY.slice();
    let count = 0;
    gs = { ...gs };

    // 글자열 그리기: 글자마다 위치를 계산해 collector에 넘기고 글자 행렬을 앞으로 옮긴다
    const show = (bytes) => {
      if (!Buffer.isBuffer(bytes)) return;
      const font = gs.font || MISSING_FONT;
      if (font.missing && bytes.length) this.ctx.missingFonts++;
      const fs = gs.fontSize, th = gs.th, ctm = gs.ctm;
      // 글자열 안에서는 글자 행렬의 이동(e, f)만 바뀌므로 방향·크기는 한 번만 계산한다
      const m = mul(tm, ctm);
      const hs = Math.hypot(m[0], m[1]) || 1;
      const vs = Math.hypot(m[2], m[3]);
      const size = Math.abs(fs) * vs || Math.abs(fs) || 1;
      const ux = m[0] / hs, uy = m[1] / hs;
      font.decode(bytes, (text, w, isSpace) => {
        const adv = (w * fs + gs.tc + (isSpace ? gs.tw : 0)) * th;
        const x = tm[4] * ctm[0] + tm[5] * ctm[2] + ctm[4];
        const y = tm[4] * ctm[1] + tm[5] * ctm[3] + ctm[5];
        const ex = x + ux * adv * hs, ey = y + uy * adv * hs;
        // 비율은 공백이 아닌 글리프 기준 (줄을 공백 글리프로 채우는 PDF가 비율을 묽게 만들지 않게)
        if (!this.actual && !(text && text.trim() === "")) {
          this.ctx.glyphs++;
          if (!text) { this.ctx.unmapped++; if (font.missing) this.ctx.unmappedMissing++; }
        }
        if (this.actual) {
          // /ActualText 구간: 글리프 대신 대체 글을 한 번만
          if (!this.actual.emitted) {
            this.actual.emitted = true;
            this.out.add(this.actual.text, x, y, ex, ey, size, ux, uy);
          } else if (this.out.last) { this.out.last.ex = ex; this.out.last.ey = ey; }
        } else this.out.add(text, x, y, ex, ey, size, ux, uy);
        tm[4] += adv * tm[0];
        tm[5] += adv * tm[1];
      });
    };
    const moveText = (tx, ty) => {
      tlm = mul([1, 0, 0, 1, tx, ty], tlm);
      tm = tlm.slice();
    };
    const n = (i) => num(operands[i], 0);

    for (;;) {
      const tok = lex.next();
      if (tok.t === T_EOF) break;
      if ((++count & 1023) === 0) this.ctx.check();
      if (tok.t !== T_KW) {
        let v;
        try { v = parseValue(lex, tok, false); } catch (e) {
          if (!(e instanceof FormatError)) throw e;
          operands = []; // 너무 깊은 배열 등: 그 값만 버리고 다음 토큰부터 계속
          continue;
        }
        if (operands.length < 64) operands.push(v);
        continue;
      }
      const op = tok.v;
      switch (op) {
        case "q":
          if (stack.length < MAX_GSTATE_DEPTH) stack.push({ ...gs });
          break;
        case "Q":
          if (stack.length) gs = stack.pop();
          break;
        case "cm": {
          const m = toMatrix(operands.slice(-6));
          if (m) gs.ctm = mul(m, gs.ctm);
          break;
        }
        case "BT": tm = IDENTITY.slice(); tlm = IDENTITY.slice(); break;
        case "Tf": {
          const fname = operands[operands.length - 2];
          if (isName(fname)) gs.font = this.loadFont(resources, fname.name);
          gs.fontSize = num(operands[operands.length - 1], gs.fontSize);
          break;
        }
        case "Tc": gs.tc = n(0); break;
        case "Tw": gs.tw = n(0); break;
        case "Tz": gs.th = n(0) / 100; break;
        case "TL": gs.tl = n(0); break;
        case "Td": moveText(n(0), n(1)); break;
        case "TD": gs.tl = -n(1); moveText(n(0), n(1)); break;
        case "Tm": {
          const m = toMatrix(operands.slice(-6));
          if (m) { tlm = m; tm = m.slice(); }
          break;
        }
        case "T*": moveText(0, -gs.tl); break;
        case "Tj": show(operands[operands.length - 1]); break;
        case "'": moveText(0, -gs.tl); show(operands[operands.length - 1]); break;
        case "\"":
          gs.tw = n(0); gs.tc = n(1);
          moveText(0, -gs.tl);
          show(operands[2]);
          break;
        case "TJ": {
          const arr = operands[operands.length - 1];
          if (!Array.isArray(arr)) break;
          for (const el of arr) {
            if (Buffer.isBuffer(el)) show(el);
            else if (typeof el === "number") {
              // 간격 조정: -n/1000 em 만큼 옮긴다 (큰 음수면 collector가 공백으로 본다)
              const tx = (-el / 1000) * gs.fontSize * gs.th;
              tm[4] += tx * tm[0];
              tm[5] += tx * tm[1];
            }
          }
          break;
        }
        case "BDC": case "BMC": {
          this.mcDepth++;
          let props = operands[operands.length - 1];
          if (isName(props)) { // /Properties 자원에 있는 속성 사전
            const pr = doc.dget(resources, "Properties");
            props = pr instanceof Dict ? doc.resolve(pr.get(props.name)) : null;
          }
          if (!this.actual && op === "BDC" && props instanceof Dict) {
            const at = doc.resolve(props.get("ActualText"));
            if (Buffer.isBuffer(at)) this.actual = { text: pdfTextString(at), depth: this.mcDepth, emitted: false };
          }
          break;
        }
        case "EMC":
          if (this.actual && this.actual.depth === this.mcDepth) {
            if (!this.actual.emitted) this.out.appendRaw(this.actual.text);
            this.actual = null;
          }
          if (this.mcDepth > 0) this.mcDepth--;
          break;
        case "Do": {
          const xname = operands[operands.length - 1];
          if (isName(xname)) this.doXObject(xname.name, resources, gs, formDepth, formChain);
          break;
        }
        case "ID": { // 인라인 이미지: 이진 자료를 EI까지 건너뛴다
          let p = lex.pos + 1;
          for (;;) {
            const idx = data.indexOf("EI", p, "latin1");
            if (idx < 0) { p = data.length; break; }
            const after = data[idx + 2];
            if (WS[data[idx - 1]] && (after === undefined || WS[after] || DELIM[after])) { p = idx + 2; break; }
            p = idx + 1;
          }
          lex.pos = p;
          break;
        }
        default:
          break;
      }
      operands = [];
    }
  }

  // Do: 폼 XObject면 그 안의 내용 스트림을 실행 (이미지는 무시)
  doXObject(xname, resources, gs, formDepth, formChain) {
    if (formDepth >= MAX_FORM_DEPTH) return;
    const doc = this.doc;
    const xobjs = doc.dget(resources, "XObject");
    const xobj = xobjs instanceof Dict ? doc.resolve(xobjs.get(xname)) : null;
    if (!(xobj instanceof Stream) || !isName(doc.dget(xobj, "Subtype"), "Form") || formChain.has(xobj)) return;
    this.doc.ctx.streamsTried++;
    let data;
    try { data = doc.decodeStream(xobj); } catch (e) {
      if (e instanceof TooComplexError) throw e;
      this.doc.ctx.streamsFailed++;
      return;
    }
    const m = toMatrix(doc.dget(xobj, "Matrix")) || IDENTITY;
    const res = doc.dget(xobj, "Resources");
    formChain.add(xobj);
    try {
      this.run(data, res instanceof Dict ? res : resources, { ...gs, ctm: mul(m, gs.ctm) }, formDepth + 1, formChain);
    } catch (e) {
      if (e instanceof TooComplexError || e instanceof StopError) throw e; // 폼 하나가 깨져도 쪽의 나머지는 계속
    } finally {
      formChain.delete(xobj);
    }
  }
}

// 한 쪽의 글 뽑기 (깨진 스트림은 건너뜀)
function pageText(doc, page) {
  const contents = doc.dget(page.dict, "Contents");
  const parts = Array.isArray(contents) ? contents.map((c) => doc.resolve(c)) : [contents];
  const buffers = [];
  for (const part of parts) {
    if (!(part instanceof Stream)) continue;
    doc.ctx.streamsTried++;
    try {
      buffers.push(doc.decodeStream(part), Buffer.from("\n"));
    } catch (e) {
      if (e instanceof TooComplexError) throw e;
      doc.ctx.streamsFailed++;
    }
  }
  const collector = new TextCollector(doc.ctx.budget);
  if (!buffers.length) return "";
  const interp = new PageInterpreter(doc, collector);
  const gs = { ctm: IDENTITY.slice(), font: null, fontSize: 0, tc: 0, tw: 0, th: 1, tl: 0 };
  try {
    interp.run(Buffer.concat(buffers), page.resources, gs, 0, new Set());
  } catch (e) {
    if (e instanceof TooComplexError) throw e; // 중간에 깨지면 거기까지 모은 글을 쓴다
    if (e instanceof StopError) doc.ctx.stopped = true; // 글이 충분히 모였으면 여기서 멈춘다
  }
  return collector.text();
}

// ───────────────────────── 정리 ─────────────────────────
const LIGATURES = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };
function cleanText(s) {
  return s
    .replace(/[ﬀ-ﬆ]/g, (c) => LIGATURES[c])
    .normalize("NFC")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "") // 짝 없는 대리쌍
    .replace(/[�-­​﻿]/g, "") // 매핑 못 한 글자·사용자 영역·소프트 하이픈
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, "") // 제어 문자
    .replace(/[   -   　]+/g, " ") // 연속 공백 → 1개
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n") // 빈 줄 여러 개 → 1개
    .trim();
}

// 코드 포인트 수 세기 / 앞에서 max개까지 자르기
function codePointLength(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0xdc00 || c > 0xdfff || i === 0 || s.charCodeAt(i - 1) < 0xd800 || s.charCodeAt(i - 1) > 0xdbff) n++;
  }
  return n;
}
function sliceCodePoints(s, max) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        if (n === max) return s.slice(0, i);
        n++; i++;
        continue;
      }
    }
    if (n === max) return s.slice(0, i);
    n++;
  }
  return s;
}

// ───────────────────────── 진입점 ─────────────────────────
function extractPdfText(buffer, { maxChars = 60000, timeLimitMs = 15000 } = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const deadline = performance.now() + timeLimitMs;
  const ctx = {
    inflated: 0,
    streamsTried: 0,
    streamsFailed: 0,
    missingFonts: 0,
    glyphs: 0, // 그린 글리프 수 (/ActualText 구간·공백 글리프 제외)
    unmapped: 0, // 그중 글자를 찾지 못한 수
    unmappedMissing: 0, // 그중 글꼴 객체 자체가 없어서(잘린 파일) 못 찾은 수
    // 모을 글자 상한: 정리(공백 합치기·NFC 등)로 줄어들 몫을 넉넉히 두고 maxChars의 4배 + 1000 (UTF-16 단위)
    budget: { left: maxChars * 4 + 1000 },
    stopped: false, // 상한에 닿아 남은 쪽·내용을 해석하지 않았는지
    check() { if (performance.now() > deadline) throw new TooComplexError("시간 초과"); },
  };
  try {
    if (buf.indexOf("%PDF-") < 0) throw new FormatError("PDF 머리글 없음");
    const doc = new PdfDocument(buf, ctx);

    // 1) xref → 실패하면 복구
    let ok = false;
    try {
      doc.loadXref();
      ok = !!doc.rootRef();
    } catch (e) {
      if (e instanceof TooComplexError) throw e;
    }
    if (!ok) doc.recover();
    if (doc.isEncrypted()) throw pdfError("ENCRYPTED");

    // 2) 페이지 트리 → 비었으면 복구해서 다시, 그래도 없으면 /Type /Page 를 훑는다
    let pages = doc.collectPages();
    if (!pages.length && !doc.recovered) {
      doc.recover();
      if (doc.isEncrypted()) throw pdfError("ENCRYPTED");
      pages = doc.collectPages();
    }
    if (!pages.length && doc.recovered) pages = doc.scanPages();
    if (!pages.length) throw new FormatError("페이지 없음");

    // 3) 쪽마다 글 뽑기 → 정리
    // maxChars를 넉넉히 넘게 모이면 남은 쪽은 해석하지 않는다(큰 문서·악성 문서에서 시간을 아낌)
    const texts = [];
    for (const page of pages) {
      ctx.check();
      let t = "";
      try { t = cleanText(pageText(doc, page)); } catch (e) { if (e instanceof TooComplexError) throw e; }
      texts.push(t);
      if (ctx.stopped) break;
    }
    // 읽지 않은 쪽은 글이 있다고 본다(화면의 "글자가 없는 쪽" 안내가 잘못 뜨지 않게)
    const pagesWithText = texts.filter((t) => t.length > 0).length + (pages.length - texts.length);
    const full = texts.filter((t) => t.length > 0).join("\n\n");

    const tooShort = full.replace(/\s/g, "").length < MIN_TEXT_CHARS;
    // 내용 스트림이 전부 풀리지 않았으면 손상
    if (tooShort && ctx.streamsTried > 0 && ctx.streamsFailed === ctx.streamsTried) throw pdfError("BAD_PDF");
    // 매핑 못 한 글리프가 절반 이상: 글꼴 객체가 사라진 탓(잘린 파일)이면 손상, 아니면 글꼴 정보(ToUnicode 등) 없음
    const ratio = ctx.glyphs ? ctx.unmapped / ctx.glyphs : 0;
    if (ratio >= MAX_UNMAPPED_RATIO) {
      if (ctx.unmappedMissing * 2 >= ctx.unmapped) throw pdfError("BAD_PDF");
      throw pdfError("NO_TEXT", "NO_TEXT_FONT", "FONT");
    }
    if (tooShort) {
      // 글꼴 객체가 사라졌으면(잘린 파일) 손상, 아니면 글자가 없는 PDF(스캔본 등)
      if (ctx.missingFonts > 0) throw pdfError("BAD_PDF");
      throw pdfError("NO_TEXT");
    }
    const totalChars = codePointLength(full);
    // 중간에 멈췄으면 뒷부분을 읽지 않았으므로 잘린 것으로 본다
    const truncated = totalChars > maxChars || ctx.stopped;
    const text = totalChars > maxChars ? sliceCodePoints(full, maxChars) : full;
    const result = { pages: pages.length, pagesWithText, text, chars: Math.min(totalChars, maxChars), totalChars, truncated };
    // 중간에 멈췄으면 totalChars는 "적어도 이만큼"(실제 전체 길이는 더 길다)
    if (ctx.stopped) result.totalCharsIsEstimate = true;
    // 일부 글자를 못 읽었으면 그 비율(0~1, 소수 둘째 자리). 0이면 넣지 않는다.
    const unmappedRatio = Math.round(ratio * 100) / 100;
    if (unmappedRatio > 0) result.unmappedRatio = unmappedRatio;
    return result;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof TooComplexError) throw pdfError("TOO_COMPLEX");
    throw pdfError("BAD_PDF"); // FormatError, 스택 넘침 등 그 밖의 모든 내부 예외
  }
}

module.exports = {
  extractPdfText,
  // 시험용 내부 함수
  _internal: { Lexer, parseValue, parseCMap, cmapLookup, cleanText, glyphToUnicode, unpredict, ascii85Decode, asciiHexDecode, lzwDecode, codePointLength, sliceCodePoints,
    parseTrueType, parseCffNames, korea1ToUnicode },
};
