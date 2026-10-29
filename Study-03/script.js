// 수정: 2026-10-29 10:02 (고정 문제 문구 변경 반영) / 수정: 2026-10-29 10:08 (게임 모드·점수 시스템·힌트·일시정지·타이머·결과 분석 추가)

// 카테고리 목록 (index.html의 카테고리 버튼, questions.js의 category 값과 맞춰야 함)
const CATEGORIES = ["한국사", "세계지리", "과학", "예술과 문화"];

// 게임 모드 설정 (timeLimit: 문제당 제한 시간(초), null이면 제한 없음)
const gameModes = {
    full: { name: "전체 도전", questions: 40, timeLimit: null },
    category: { name: "카테고리별 도전", questions: 10, timeLimit: null },
    speed: { name: "스피드 퀴즈", questions: 20, timeLimit: 15 }
};

// 게임당 힌트 횟수, 답을 고른 뒤 피드백 모달이 뜨기까지의 시간(ms)
const MAX_HINTS = 3;
const FEEDBACK_DELAY = 1000;

// 점수 계산
class ScoreManager {
    // 한 문제에서 얻는 점수를 항목별로 계산 (consecutiveCorrect는 이번 문제를 포함한 연속 정답 수)
    getBreakdown(isCorrect, timeSpent, consecutiveCorrect, hintUsed) {
        if (!isCorrect) {
            return { base: 0, time: 0, noHint: 0, combo: 0, total: 0 };
        }
        const base = 10; // 기본 점수
        const time = timeSpent < 10 ? 3 : 0; // 시간 보너스 (10초 안에 정답)
        const noHint = hintUsed ? 0 : 2; // 노힌트 보너스
        const combo = this.getConsecutiveBonus(consecutiveCorrect);
        return { base, time, noHint, combo, total: base + time + noHint + combo };
    }

    calculateScore(isCorrect, timeSpent, consecutiveCorrect, hintUsed) {
        return this.getBreakdown(isCorrect, timeSpent, consecutiveCorrect, hintUsed).total;
    }

    // 연속 정답 보너스: 3연속 +2, 5연속 +5, 10연속 +10
    getConsecutiveBonus(consecutiveCorrect) {
        if (consecutiveCorrect >= 10) return 10;
        if (consecutiveCorrect >= 5) return 5;
        if (consecutiveCorrect >= 3) return 2;
        return 0;
    }
}

const scoreManager = new ScoreManager();

// 카테고리별 정답 집계 초기값
function createCategoryStats() {
    return Object.fromEntries(CATEGORIES.map(c => [c, { correct: 0, total: 0 }]));
}

// 게임 상태 관리
let activeQuestions = [];
let gameState = createGameState("category", null);

function createGameState(mode, category) {
    return {
        mode: mode,
        selectedCategory: category,
        currentQuestionIndex: 0,
        score: 0,
        correctAnswers: 0,
        answers: [],
        categoryStats: createCategoryStats(),
        streak: 0,
        longestStreak: 0,
        hintsLeft: MAX_HINTS,
        hintUsedThisQuestion: false,
        isAnswered: false,
        isPaused: false,
        feedbackTimeoutId: null,
        result: null
    };
}

// DOM 요소들
const startScreen = document.getElementById('startScreen');
const quizScreen = document.getElementById('quizScreen');
const resultScreen = document.getElementById('resultScreen');
const categoryButtons = document.querySelectorAll('.category-chip[data-category]');
const modeButtons = document.querySelectorAll('.mode-card[data-mode]');
const nextBtn = document.getElementById('nextBtn');
const restartBtn = document.getElementById('restartBtn');
const feedbackModal = document.getElementById('feedbackModal');
const hintBtn = document.getElementById('hintBtn');
const pauseBtn = document.getElementById('pauseBtn');
const pauseOverlay = document.getElementById('pauseOverlay');
const resumeBtn = document.getElementById('resumeBtn');
const quitBtn = document.getElementById('quitBtn');

// 배열을 섞은 새 배열 반환 (Fisher-Yates)
function shuffle(array) {
    const result = [...array];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
}

// 모드에 맞게 문제 추출 (랜덤)
function pickQuestions(mode, category) {
    const count = gameModes[mode].questions;

    // 전체 도전: 카테고리마다 같은 수만큼 뽑아 섞음
    if (mode === "full") {
        const perCategory = Math.floor(count / CATEGORIES.length);
        const picked = CATEGORIES.flatMap(c =>
            shuffle(quizQuestions.filter(q => q.category === c)).slice(0, perCategory)
        );
        return shuffle(picked);
    }

    // 스피드 퀴즈: 전체 문제에서 무작위로 뽑음
    if (mode === "speed") {
        return shuffle(quizQuestions).slice(0, count);
    }

    // 카테고리별 도전
    const pool = quizQuestions.filter(q => q.category === category);
    const picked = shuffle(pool).slice(0, count);

    // 세계지리는 "세계에서 가장 긴 강은? (통설 기준)" 문제를 항상 첫 문제로 고정
    if (category === "세계지리") {
        const pinned = pool.find(q => q.question === "세계에서 가장 긴 강은? (통설 기준)");
        if (pinned) {
            const rest = picked.filter(q => q.id !== pinned.id);
            return [pinned, ...rest].slice(0, count);
        }
    }

    return picked;
}

// 문제별 타이머 (일시정지한 시간은 빼고 잼)
const questionTimer = {
    startedAt: 0,
    elapsedBeforePause: 0,
    running: false,
    intervalId: null,

    start() {
        this.stop();
        this.elapsedBeforePause = 0;
        this.resume();
    },
    resume() {
        if (this.running) return;
        this.startedAt = performance.now();
        this.running = true;
        this.intervalId = setInterval(onTimerTick, 100);
    },
    // 멈추고 지금까지 잰 시간을 보존 (일시정지·답변 완료 모두 이것을 씀)
    stop() {
        if (!this.running) return;
        this.elapsedBeforePause = this.elapsed();
        this.running = false;
        clearInterval(this.intervalId);
        this.intervalId = null;
    },
    // 경과 시간(초)
    elapsed() {
        if (!this.running) return this.elapsedBeforePause;
        return this.elapsedBeforePause + (performance.now() - this.startedAt) / 1000;
    }
};

// 타이머 갱신 및 시간 초과 처리
function onTimerTick() {
    updateTimerDisplay();
    const limit = gameModes[gameState.mode].timeLimit;
    if (limit !== null && questionTimer.elapsed() >= limit) {
        handleAnswer(null);
    }
}

// 타이머 표시 (제한 시간이 있으면 남은 시간, 없으면 경과 시간)
function updateTimerDisplay() {
    const timerInfo = document.getElementById('timerInfo');
    const limit = gameModes[gameState.mode].timeLimit;
    const elapsed = questionTimer.elapsed();

    if (limit !== null) {
        const remaining = Math.max(0, Math.ceil(limit - elapsed));
        timerInfo.textContent = `⏱ 남은 ${remaining}초`;
        timerInfo.classList.toggle('timer-low', remaining <= 5);
    } else {
        timerInfo.textContent = `⏱ ${Math.floor(elapsed)}초`;
        timerInfo.classList.remove('timer-low');
    }
}

// 게임 초기화
function initGame(mode, category = null) {
    activeQuestions = pickQuestions(mode, category);
    gameState = createGameState(mode, category);

    // 화면 전환
    startScreen.classList.remove('active');
    quizScreen.classList.add('active');
    resultScreen.classList.remove('active');
    feedbackModal.classList.remove('show');
    pauseOverlay.classList.remove('show');

    // 첫 문제 로드
    loadQuestion();
}

// 문제 로드 및 표시
function loadQuestion() {
    const question = activeQuestions[gameState.currentQuestionIndex];

    // 상태 초기화 (이전 문제의 피드백 모달 예약이 남아 있으면 취소)
    clearTimeout(gameState.feedbackTimeoutId);
    gameState.isAnswered = false;
    gameState.hintUsedThisQuestion = false;

    // 진행률·점수·콤보 업데이트
    updateProgress();

    // 카테고리 배지 업데이트
    document.getElementById('categoryBadge').textContent = question.category;

    // 문제 텍스트 표시
    document.getElementById('questionText').textContent = question.question;

    // 선택지 생성
    const optionsContainer = document.getElementById('optionsContainer');
    optionsContainer.innerHTML = '';

    question.options.forEach((option, index) => {
        const button = document.createElement('button');
        button.className = 'option-btn';
        button.textContent = option;
        button.onclick = () => handleAnswer(index);
        optionsContainer.appendChild(button);
    });

    updateToolButtons();

    // 타이머 시작
    questionTimer.start();
    updateTimerDisplay();
}

// 답변 처리 (selectedIndex가 null이면 시간 초과)
function handleAnswer(selectedIndex) {
    if (gameState.isAnswered || gameState.isPaused) return;

    questionTimer.stop();
    gameState.isAnswered = true;

    const question = activeQuestions[gameState.currentQuestionIndex];
    const limit = gameModes[gameState.mode].timeLimit;
    const timedOut = selectedIndex === null;
    const isCorrect = !timedOut && selectedIndex === question.correctAnswer;

    // 응답 시간 (제한 시간을 넘긴 만큼은 세지 않음)
    let timeSpent = questionTimer.elapsed();
    if (limit !== null) timeSpent = Math.min(timeSpent, limit);

    // 연속 정답 콤보
    gameState.streak = isCorrect ? gameState.streak + 1 : 0;
    gameState.longestStreak = Math.max(gameState.longestStreak, gameState.streak);

    // 점수 계산
    const breakdown = scoreManager.getBreakdown(
        isCorrect, timeSpent, gameState.streak, gameState.hintUsedThisQuestion
    );
    gameState.score += breakdown.total;

    // 카테고리별 집계
    gameState.categoryStats[question.category].total++;
    if (isCorrect) {
        gameState.correctAnswers++;
        gameState.categoryStats[question.category].correct++;
    }

    // 답변 저장
    gameState.answers.push({
        questionId: question.id,
        category: question.category,
        selected: selectedIndex,
        correct: question.correctAnswer,
        isCorrect: isCorrect,
        timedOut: timedOut,
        timeSpent: timeSpent,
        hintUsed: gameState.hintUsedThisQuestion,
        points: breakdown.total
    });

    // UI 피드백
    updateProgress();
    updateTimerDisplay();
    updateToolButtons();
    showAnswerFeedback(selectedIndex, question.correctAnswer, isCorrect);

    // 피드백 모달 표시
    gameState.feedbackTimeoutId = setTimeout(() => {
        showFeedback(isCorrect, timedOut, breakdown, question.explanation);
    }, FEEDBACK_DELAY);
}

// 답변 피드백 UI
function showAnswerFeedback(selectedIndex, correctIndex, isCorrect) {
    const buttons = document.querySelectorAll('.option-btn');

    // 모든 버튼 비활성화
    buttons.forEach(btn => btn.classList.add('disabled'));

    // 선택한 답변 표시 (시간 초과면 정답만 표시)
    if (isCorrect) {
        buttons[selectedIndex].classList.add('correct');
    } else {
        if (selectedIndex !== null) buttons[selectedIndex].classList.add('incorrect');
        buttons[correctIndex].classList.add('correct');
    }
}

// 피드백 모달 표시
function showFeedback(isCorrect, timedOut, breakdown, explanation) {
    const feedbackIcon = document.getElementById('feedbackIcon');
    const feedbackTitle = document.getElementById('feedbackTitle');
    const feedbackScore = document.getElementById('feedbackScore');
    const feedbackExplanation = document.getElementById('feedbackExplanation');

    feedbackIcon.className = `feedback-icon ${isCorrect ? 'correct' : 'incorrect'}`;
    if (isCorrect) {
        feedbackTitle.textContent = '정답입니다!';
    } else {
        feedbackTitle.textContent = timedOut ? '시간 초과!' : '틀렸습니다';
    }

    // 점수 내역 (0점인 항목은 생략)
    const parts = [];
    if (breakdown.base) parts.push(`기본 ${breakdown.base}`);
    if (breakdown.time) parts.push(`시간 +${breakdown.time}`);
    if (breakdown.noHint) parts.push(`노힌트 +${breakdown.noHint}`);
    if (breakdown.combo) parts.push(`${gameState.streak}연속 +${breakdown.combo}`);
    feedbackScore.textContent = parts.length
        ? `+${breakdown.total}점 (${parts.join(' · ')})`
        : '+0점';

    feedbackExplanation.textContent = explanation;

    // 마지막 문제면 버튼 문구 변경
    const isLast = gameState.currentQuestionIndex === activeQuestions.length - 1;
    nextBtn.textContent = isLast ? '결과 보기' : '다음 문제';

    feedbackModal.classList.add('show');
}

// 다음 문제로 이동
function nextQuestion() {
    if (!feedbackModal.classList.contains('show')) return;

    feedbackModal.classList.remove('show');
    gameState.currentQuestionIndex++;

    if (gameState.currentQuestionIndex < activeQuestions.length) {
        loadQuestion();
    } else {
        endGame();
    }
}

// 힌트: 오답 2개 제거 (게임당 MAX_HINTS회, 문제당 1회)
function useHint() {
    if (gameState.isAnswered || gameState.isPaused) return;
    if (gameState.hintsLeft <= 0 || gameState.hintUsedThisQuestion) return;

    const question = activeQuestions[gameState.currentQuestionIndex];
    const buttons = document.querySelectorAll('.option-btn');
    const wrongIndexes = question.options
        .map((_, i) => i)
        .filter(i => i !== question.correctAnswer);

    shuffle(wrongIndexes).slice(0, 2).forEach(i => {
        buttons[i].classList.add('removed');
        buttons[i].disabled = true;
    });

    gameState.hintsLeft--;
    gameState.hintUsedThisQuestion = true;
    updateToolButtons();
}

// 일시정지
function pauseGame() {
    if (!quizScreen.classList.contains('active')) return;
    if (gameState.isAnswered || gameState.isPaused) return;

    questionTimer.stop();
    gameState.isPaused = true;
    pauseOverlay.classList.add('show');
    updateToolButtons();
}

// 일시정지 해제
function resumeGame() {
    if (!gameState.isPaused) return;

    gameState.isPaused = false;
    pauseOverlay.classList.remove('show');
    questionTimer.resume();
    updateToolButtons();
}

// 게임 중단하고 시작 화면으로
function quitGame() {
    questionTimer.stop();
    clearTimeout(gameState.feedbackTimeoutId);
    gameState.isPaused = false;
    pauseOverlay.classList.remove('show');
    feedbackModal.classList.remove('show');
    quizScreen.classList.remove('active');
    startScreen.classList.add('active');
}

// 힌트·일시정지 버튼 상태
function updateToolButtons() {
    document.getElementById('hintCount').textContent = gameState.hintsLeft;
    hintBtn.disabled = gameState.isAnswered || gameState.isPaused
        || gameState.hintsLeft <= 0 || gameState.hintUsedThisQuestion;
    pauseBtn.disabled = gameState.isAnswered || gameState.isPaused;
}

// 게임 종료
function endGame() {
    questionTimer.stop();

    // 화면 전환
    quizScreen.classList.remove('active');
    resultScreen.classList.add('active');

    // 결과 표시
    gameState.result = buildResultData();
    displayResults(gameState.result);
}

// 결과 데이터 계산
function buildResultData() {
    const totalQuestions = activeQuestions.length;
    const totalTime = gameState.answers.reduce((sum, a) => sum + a.timeSpent, 0);

    // 출제된 카테고리만 포함
    const categoryStats = {};
    for (const [category, stats] of Object.entries(gameState.categoryStats)) {
        if (stats.total > 0) categoryStats[category] = { ...stats };
    }

    return {
        totalScore: gameState.score,
        correctAnswers: gameState.correctAnswers,
        totalQuestions: totalQuestions,
        accuracy: totalQuestions ? Math.round((gameState.correctAnswers / totalQuestions) * 100) : 0,
        categoryStats: categoryStats,
        averageResponseTime: totalQuestions ? Math.round((totalTime / totalQuestions) * 10) / 10 : 0,
        longestStreak: gameState.longestStreak
    };
}

// 결과 표시
function displayResults(result) {
    // 모드 이름
    const modeName = gameModes[gameState.mode].name;
    document.getElementById('resultMode').textContent = gameState.selectedCategory
        ? `${modeName} · ${gameState.selectedCategory}`
        : modeName;

    document.getElementById('finalScore').textContent = result.totalScore;
    document.getElementById('correctCount').textContent =
        `${result.correctAnswers} / ${result.totalQuestions}`;
    document.getElementById('accuracyRate').textContent = `${result.accuracy}%`;
    document.getElementById('avgResponseTime').textContent = `${result.averageResponseTime.toFixed(1)}초`;
    document.getElementById('longestStreak').textContent = `${result.longestStreak}연속`;

    // 카테고리별 결과
    const categoryResults = document.getElementById('categoryResults');
    categoryResults.innerHTML = '';

    for (const [category, stats] of Object.entries(result.categoryStats)) {
        const percent = Math.round((stats.correct / stats.total) * 100);

        const categoryDiv = document.createElement('div');
        categoryDiv.className = 'category-result';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'category-name';
        nameSpan.textContent = category;

        const scoreSpan = document.createElement('span');
        scoreSpan.className = 'category-score';
        scoreSpan.textContent = `${stats.correct} / ${stats.total} (${percent}%)`;

        // 정답률 막대
        const bar = document.createElement('div');
        bar.className = 'category-bar';
        const barFill = document.createElement('div');
        barFill.className = 'category-bar-fill';
        barFill.style.width = `${percent}%`;
        bar.appendChild(barFill);

        categoryDiv.appendChild(nameSpan);
        categoryDiv.appendChild(scoreSpan);
        categoryDiv.appendChild(bar);
        categoryResults.appendChild(categoryDiv);
    }
}

// 진행률·점수·콤보 업데이트
function updateProgress() {
    const current = gameState.currentQuestionIndex + 1;
    const total = activeQuestions.length;

    document.getElementById('currentQuestion').textContent = current;
    document.getElementById('totalQuestions').textContent = total;
    document.getElementById('currentScore').textContent = gameState.score;
    document.getElementById('comboInfo').textContent = `🔥 ${gameState.streak}연속`;

    // 진행률 바 업데이트
    const progressPercent = (current / total) * 100;
    document.getElementById('progressFill').style.width = `${progressPercent}%`;
}

// 게임 재시작
function restartGame() {
    resultScreen.classList.remove('active');
    startScreen.classList.add('active');
}

// 이벤트 리스너
modeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        initGame(btn.dataset.mode);
    });
});

categoryButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        initGame("category", btn.dataset.category);
    });
});

nextBtn.addEventListener('click', nextQuestion);
restartBtn.addEventListener('click', restartGame);
hintBtn.addEventListener('click', useHint);
pauseBtn.addEventListener('click', pauseGame);
resumeBtn.addEventListener('click', resumeGame);
quitBtn.addEventListener('click', quitGame);

// 키보드 단축키 지원
document.addEventListener('keydown', (e) => {
    if (!quizScreen.classList.contains('active')) return;
    const key = e.key.toLowerCase();

    // 일시정지 중에는 P/Esc로 재개만 가능
    if (gameState.isPaused) {
        if (key === 'p' || key === 'escape') resumeGame();
        return;
    }

    if (!gameState.isAnswered) {
        // 1-4 숫자키로 답변 선택 (힌트로 지운 선택지는 제외)
        if (key >= '1' && key <= '4') {
            const index = parseInt(key) - 1;
            const buttons = document.querySelectorAll('.option-btn');
            if (buttons[index] && !buttons[index].disabled) {
                handleAnswer(index);
            }
        } else if (key === 'h') {
            useHint();
        } else if (key === 'p' || key === 'escape') {
            pauseGame();
        }
    } else if (feedbackModal.classList.contains('show') && key === 'enter') {
        // Enter 키로 다음 문제 (버튼에 포커스가 있으면 클릭과 겹치지 않게 기본 동작 막음)
        e.preventDefault();
        nextQuestion();
    }
});
