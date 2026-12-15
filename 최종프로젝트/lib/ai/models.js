// 작성: 2026-12-15 18:12
// AI 번역에 쓰는 모델 이름·파라미터 상수. 모델을 바꿀 곳은 이 파일 한 곳뿐이다(PRD_step2 7.6, 결정 D7).

// 기본 모델: 추론 모델이라 생각에 토큰을 쓰므로 max_tokens를 넉넉히 둔다(2단계 시험 출력 463~563토큰)
const PRIMARY_MODEL = Object.freeze({
  model: "meta/muse-ember-1.1:free",
  temperature: 0.2, // 근거 기반 변환이라 낮게
  max_tokens: 3000,
  reasoning: Object.freeze({ effort: "low" }),
});

// 대체 모델(1회): 생각을 켜면 빈 응답이 나므로 반드시 끈다(2단계 시험 3)
const FALLBACK_MODEL = Object.freeze({
  model: "nvidia/nemotron-3.5-lightning:free",
  temperature: 0.2,
  max_tokens: 800,
  reasoning: Object.freeze({ enabled: false }),
});

// 시간 상한(밀리초): 기본 1회 12초, 대체는 남은 시간 6초 이상일 때만, 전체 20초(PRD_step2 7.5)
const TIMEOUTS = Object.freeze({
  primaryMs: 12000,
  fallbackMinMs: 6000,
  totalMs: 20000,
});

module.exports = { PRIMARY_MODEL, FALLBACK_MODEL, TIMEOUTS };
