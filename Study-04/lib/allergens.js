// 작성: 2026-12-15 01:46
// 3단계: 알레르기 항목과 관련 단어, 재료명 비교 (서버와 화면이 같은 규칙을 쓰도록 /api/allergens로도 내보냄)

// 고를 수 있는 알레르기 항목 (PRD_step3 F3-5)
const ALLERGEN_OPTIONS = [
  "달걀", "우유", "땅콩", "견과류", "밀", "대두", "메밀", "갑각류",
  "조개류", "생선", "복숭아", "토마토", "돼지고기", "쇠고기", "닭고기",
];

// 항목별 관련 단어. 재료명에 이 단어가 들어 있으면 알레르기 재료로 본다.
// 한 글자 단어("게", "굴", "햄", "콩", "밀")는 재료명과 완전히 같을 때만 걸린다(sameIngredient 규칙).
const ALLERGEN_KEYWORDS = {
  달걀: ["달걀", "계란", "메추리알", "마요네즈"],
  우유: ["우유", "치즈", "버터", "생크림", "요거트", "요구르트", "연유", "분유"],
  땅콩: ["땅콩", "피넛"],
  견과류: ["견과", "호두", "아몬드", "잣", "캐슈", "피스타치오", "헤이즐넛", "마카다미아", "피칸"],
  밀: ["밀", "밀가루", "부침가루", "튀김가루", "빵", "국수", "파스타", "라면", "우동", "수제비", "만두피", "스파게티"],
  대두: ["대두", "콩", "두부", "된장", "간장", "두유", "유부", "청국장", "콩나물"],
  메밀: ["메밀"],
  갑각류: ["갑각류", "새우", "게", "꽃게", "대게", "킹크랩", "크랩", "게살", "게맛살", "랍스터", "가재"],
  조개류: ["조개", "바지락", "홍합", "굴", "굴소스", "전복", "가리비", "대합", "꼬막", "모시조개"],
  생선: ["생선", "고등어", "연어", "참치", "멸치", "꽁치", "삼치", "갈치", "명태", "동태", "황태", "대구", "광어", "액젓", "어묵"],
  복숭아: ["복숭아", "황도", "백도"],
  토마토: ["토마토", "케첩", "케찹"],
  돼지고기: ["돼지고기", "돼지", "삼겹살", "목살", "베이컨", "햄", "스팸", "소시지", "앞다리살"],
  쇠고기: ["쇠고기", "소고기", "한우", "차돌박이", "우삼겹", "양지", "사태", "불고기"],
  닭고기: ["닭고기", "닭가슴살", "닭다리", "닭봉", "닭날개", "치킨", "닭"],
};

// 공백을 없앤 비교용 이름
const squash = (s) => String(s).replace(/\s+/g, "");

// 두 재료명이 같은 것인지: 공백 제거 후 같거나, 2글자 이상인 쪽이 다른 쪽에 포함되면 같다고 본다.
function sameIngredient(a, b) {
  const x = squash(a);
  const y = squash(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 2 && long.includes(short);
}

// 알레르기 항목 → 관련 단어 (직접 입력한 항목은 그 단어 자체)
function keywordsFor(allergy) {
  return ALLERGEN_KEYWORDS[allergy] || [allergy];
}

// 재료명이 걸리는 알레르기 항목과 단어. 없으면 null. 예: { allergy: "갑각류", keyword: "새우" }
function matchAllergen(name, allergies) {
  for (const allergy of allergies) {
    const keyword = keywordsFor(allergy).find((k) => sameIngredient(k, name));
    if (keyword) return { allergy, keyword };
  }
  return null;
}

module.exports = { ALLERGEN_OPTIONS, ALLERGEN_KEYWORDS, sameIngredient, squash, keywordsFor, matchAllergen };
