// 작성: 2026-12-15 18:15 / 수정: 2026-12-15 19:07 (4-2 사전 검색 searchEntries 추가)
// 사투리 데이터 읽기·시작 검사·항목 조회 (PRD_step2 5장, backend.md 3.3)
// 데이터는 시작 때 한 번 읽고 얼려 둔다. verified를 바꾸면 서버를 다시 켜야 반영된다.
const fs = require("fs");

const TYPES = ["word", "ending", "interjection"];
const MATCHES = ["start", "end", "whole", "any"];
const ENTRY_KEYS = ["id", "dialect", "aliases", "standard", "type", "match", "reversible", "explanation", "examples", "verified", "note"];
const BAD_CHARS = /[~()（）[\]]/; // 치환에 쓰는 글자에 넣으면 안 되는 글자

// 데이터 파일 문제 (서버는 이 메시지를 출력하고 종료 코드 1로 끝낸다)
class DictionaryError extends Error {}

// 글자 수(코드 포인트 기준)가 min~max인 문자열인지
function isStr(v, min, max) {
  if (typeof v !== "string") return false;
  const n = [...v].length;
  return n >= min && n <= max;
}

// 문자열이면 NFC로 바꾸고, 아니면 그대로 둔다
function nfc(v) {
  return typeof v === "string" ? v.normalize("NFC") : v;
}

// 치환 키(dialect·standard·aliases) 검사
function checkKey(errs, where, field, v) {
  if (!isStr(v, 1, 20)) return errs.push(`${where} 항목의 ${field}가 비었거나 20자를 넘어요.`);
  if (v !== v.trim()) errs.push(`${where} 항목의 ${field} 앞뒤에 공백이 있어요.`);
  if (BAD_CHARS.test(v) || v.startsWith("-")) errs.push(`${where} 항목의 ${field}에 ~, 괄호, 앞쪽 - 같은 설명용 글자가 있어요.`);
}

// 사투리 항목 하나 검사 + 정리(NFC, aliases 기본값). 오류는 errs, 경고는 warns에 쌓는다
function checkEntry(raw, index, ids, errs, warns) {
  const where = typeof raw?.id === "string" ? raw.id : `entries[${index}]`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    errs.push(`${where} 항목이 객체가 아니에요.`);
    return null;
  }
  for (const k of Object.keys(raw)) if (!ENTRY_KEYS.includes(k)) warns.push(`${where} 항목에 모르는 필드 ${k}가 있어요(무시함).`);

  const e = {
    id: raw.id,
    dialect: nfc(raw.dialect),
    aliases: raw.aliases === undefined ? [] : Array.isArray(raw.aliases) ? raw.aliases.map(nfc) : raw.aliases,
    standard: nfc(raw.standard),
    type: raw.type,
    explanation: nfc(raw.explanation),
    examples: Array.isArray(raw.examples) ? raw.examples.map((x) => ({ dialect: nfc(x?.dialect), standard: nfc(x?.standard) })) : raw.examples,
    verified: raw.verified,
    note: nfc(raw.note),
  };
  if (raw.match !== undefined) e.match = raw.match;
  if (raw.reversible !== undefined) e.reversible = raw.reversible;

  if (typeof e.id !== "string" || !/^d\d{3}$/.test(e.id)) errs.push(`${where} 항목의 id는 d001 형식이어야 해요.`);
  else if (ids.has(e.id)) errs.push(`${where} 항목의 id가 다른 항목과 겹쳐요.`);
  ids.add(e.id);
  checkKey(errs, where, "dialect", e.dialect);
  checkKey(errs, where, "standard", e.standard);
  if (!Array.isArray(e.aliases)) errs.push(`${where} 항목의 aliases는 배열이어야 해요.`);
  else {
    e.aliases.forEach((a, i) => checkKey(errs, where, `aliases[${i}]`, a));
    if (new Set(e.aliases).size !== e.aliases.length) errs.push(`${where} 항목의 aliases에 같은 값이 두 번 있어요.`);
  }
  if (!TYPES.includes(e.type)) errs.push(`${where} 항목의 type은 word, ending, interjection 중 하나여야 해요.`);
  if (e.match !== undefined && !MATCHES.includes(e.match)) errs.push(`${where} 항목의 match는 start, end, whole, any 중 하나여야 해요.`);
  if (e.reversible !== undefined && typeof e.reversible !== "boolean") errs.push(`${where} 항목의 reversible은 true/false여야 해요.`);
  if (!isStr(e.explanation, 1, 200)) errs.push(`${where} 항목의 explanation이 비었거나 200자를 넘어요.`);
  if (!Array.isArray(e.examples) || e.examples.length < 1 || e.examples.length > 3) {
    errs.push(`${where} 항목의 examples는 1~3개여야 해요.`);
  } else {
    e.examples.forEach((x, i) => {
      if (!isStr(x.dialect, 1, 100) || !isStr(x.standard, 1, 100)) {
        errs.push(`${where} 항목의 examples[${i}]에 dialect·standard(1~100자)가 필요해요.`);
        return;
      }
      // 예문이 자기 표현을 담고 있는지 (경고만)
      const keys = [e.dialect, ...(Array.isArray(e.aliases) ? e.aliases : [])].filter((k) => typeof k === "string");
      if (!keys.some((k) => x.dialect.includes(k))) warns.push(`${where} 항목 examples[${i}].dialect에 사투리 표현이 없어요.`);
      if (typeof e.standard === "string" && !x.standard.includes(e.standard)) warns.push(`${where} 항목 examples[${i}].standard에 표준어 "${e.standard}"가 없어요.`);
    });
  }
  if (typeof e.verified !== "boolean") errs.push(`${where} 항목의 verified는 true/false여야 해요.`);
  if (typeof e.note !== "string" || [...e.note].length > 300) errs.push(`${where} 항목의 note는 300자 이하 문자열이어야 해요(없으면 빈 문자열).`);
  return e;
}

// 결과 한마디 검사 (0~10점을 빈틈·겹침 없이 덮어야 함)
function checkResultMessages(list, errs) {
  if (!Array.isArray(list) || list.length < 4) {
    errs.push("resultMessages는 4개 이상이어야 해요.");
    return [];
  }
  const cover = Array(11).fill(0);
  const ids = new Set();
  const out = list.map((r, i) => {
    const where = typeof r?.id === "string" ? r.id : `resultMessages[${i}]`;
    const m = { id: r?.id, minScore: r?.minScore, maxScore: r?.maxScore, text: nfc(r?.text), standard: nfc(r?.standard), verified: r?.verified, note: nfc(r?.note) };
    if (typeof m.id !== "string" || !/^r\d{2}$/.test(m.id)) errs.push(`${where}의 id는 r01 형식이어야 해요.`);
    else if (ids.has(m.id)) errs.push(`${where}의 id가 겹쳐요.`);
    ids.add(m.id);
    if (!Number.isInteger(m.minScore) || !Number.isInteger(m.maxScore) || m.minScore < 0 || m.maxScore > 10 || m.minScore > m.maxScore) {
      errs.push(`${where}의 점수 구간(minScore~maxScore)이 0~10 정수가 아니에요.`);
    } else {
      for (let s = m.minScore; s <= m.maxScore; s++) cover[s]++;
    }
    if (!isStr(m.text, 1, 60)) errs.push(`${where}의 text가 비었거나 60자를 넘어요.`);
    if (!isStr(m.standard, 1, 60)) errs.push(`${where}의 standard가 비었거나 60자를 넘어요.`);
    if (typeof m.verified !== "boolean") errs.push(`${where}의 verified는 true/false여야 해요.`);
    if (typeof m.note !== "string" || [...m.note].length > 300) errs.push(`${where}의 note는 300자 이하 문자열이어야 해요.`);
    return m;
  });
  cover.forEach((c, s) => {
    if (c === 0) errs.push(`resultMessages가 ${s}점을 덮지 않아요(빈틈).`);
    if (c > 1) errs.push(`resultMessages의 ${s}점 구간이 겹쳐요.`);
  });
  return out;
}

// 치환 키가 여러 항목에서 겹치는지 (경고만, 겹침 처리 규칙은 translate.js)
function checkOverlaps(entries, warns) {
  const d = new Map();
  const s = new Map();
  for (const e of entries) {
    for (const k of [e.dialect, ...e.aliases]) {
      if (d.has(k) && d.get(k) !== e.id) warns.push(`사투리 "${k}"가 ${d.get(k)}, ${e.id}에 함께 있어요.`);
      d.set(k, e.id);
    }
    if (e.reversible !== false) {
      if (s.has(e.standard)) warns.push(`표준어 "${e.standard}"가 ${s.get(e.standard)}, ${e.id}에 함께 있어요(표준어→사투리는 verified 우선, 그다음 앞 id).`);
      else s.set(e.standard, e.id);
    }
  }
}

// 깊게 얼리기 (요청 처리 중 데이터가 바뀌지 않게)
function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// 데이터 파일 읽기 + 검사. 문제가 있으면 DictionaryError(어느 항목 어느 필드인지)
function loadDictionary(filePath) {
  const fail = (detail) => new DictionaryError(`사투리 데이터 파일을 읽지 못했어요: ${filePath} — ${detail}`);
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw fail(err.code === "ENOENT" ? "파일이 없어요." : `파일을 열 수 없어요(${err.code || "알 수 없는 오류"}).`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw fail(`JSON 형식이 깨졌어요(${err.message}).`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail("맨 바깥이 객체가 아니에요.");

  const errs = [];
  const warns = [];
  if (raw.version !== 1) errs.push("version은 1이어야 해요.");
  if (!Array.isArray(raw.entries) || raw.entries.length === 0) throw fail("entries 배열이 없거나 비었어요.");
  const ids = new Set();
  const entries = raw.entries.map((r, i) => checkEntry(r, i, ids, errs, warns));
  const resultMessages = checkResultMessages(raw.resultMessages, errs);
  if (errs.length) throw fail(errs.join("\n  - "));
  checkOverlaps(entries, warns);

  return deepFreeze({ version: 1, entries, resultMessages, warnings: warns });
}

// 전체 항목 (데이터 순서, 얼린 배열) — 사전 검색·퀴즈에서도 쓴다
function getEntries(dict) {
  return dict.entries;
}

// id로 항목 하나 찾기 (없으면 null)
function getEntry(dict, id) {
  return byIdCache(dict).get(id) || null;
}

// 얼린 객체에 속성을 못 붙이므로 WeakMap으로 id 색인을 둔다
const indexCache = new WeakMap();
function byIdCache(dict) {
  let m = indexCache.get(dict);
  if (!m) {
    m = new Map(dict.entries.map((e) => [e.id, e]));
    indexCache.set(dict, m);
  }
  return m;
}

// verified:true 항목 수
function countVerified(dict) {
  return dict.entries.filter((e) => e.verified === true).length;
}

// 검색 비교용 정리: NFC + 모든 공백 제거 (띄어쓰기 차이 흡수, backend.md 2.3)
function compact(v) {
  return typeof v === "string" ? v.normalize("NFC").replace(/\s+/gu, "") : "";
}

// 항목별 검색 대상 문자열(dialect·aliases·standard) 색인. 얼린 항목이라 WeakMap에 둔다
const searchCache = new WeakMap();
function searchKeys(entry) {
  let keys = searchCache.get(entry);
  if (!keys) {
    keys = [entry.dialect, ...entry.aliases, entry.standard].map(compact).filter(Boolean);
    searchCache.set(entry, keys);
  }
  return keys;
}

// 사전 검색: q를 NFC·앞뒤 공백 정리 후 maxChars(코드 포인트) 초과면 { error: "QUERY_TOO_LONG" }.
// 비었으면 전체, 아니면 dialect·aliases·standard 부분 일치(공백 무시). 결과는 데이터 순서 그대로
function searchEntries(entries, q, { maxChars = 30 } = {}) {
  const query = typeof q === "string" ? q.normalize("NFC").trim() : "";
  if ([...query].length > maxChars) return { error: "QUERY_TOO_LONG" };
  const needle = compact(query);
  const items = needle ? entries.filter((e) => searchKeys(e).some((k) => k.includes(needle))) : entries.slice();
  return { items, count: items.length, total: entries.length };
}

module.exports = { loadDictionary, DictionaryError, getEntries, getEntry, countVerified, searchEntries };
