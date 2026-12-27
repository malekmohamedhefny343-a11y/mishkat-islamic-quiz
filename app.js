(() => {
  'use strict';

  const CATEGORY_LABELS = {
    daily: 'تحدي اليوم',
    all: 'جميع الأقسام',
    prophets: 'قصص الأنبياء عليهم السلام',
    seerah: 'السيرة النبوية والغزوات',
    quran_history: 'معلومات قرآنية وتاريخية'
  };

  const DIFFICULTY_LABELS = {
    progressive: 'متدرج الصعوبة',
    medium: 'متوسط',
    hard: 'صعب',
    very_hard: 'صعب جدًا'
  };

  const ARABIC_KEYS = ['أ', 'ب', 'ج', 'د'];

  const state = {
    user: null,
    selectedDifficulty: 'progressive',
    nextRefreshAt: null,
    todayKey: '',
    displayDate: '',
    onlineCount: 1,
    quiz: {
      mode: 'daily',
      category: 'all',
      difficulty: 'progressive',
      questions: [],
      index: 0,
      score: 0,
      streak: 0,
      answered: false,
      history: []
    },
    adminQuestions: [],
    authMode: 'login'
  };

  // --- DOM Helpers ---
  const $ = (id) => document.getElementById(id);

  const views = {
    home: $('viewHome'),
    quiz: $('viewQuiz'),
    result: $('viewResult'),
    admin: $('viewAdmin')
  };

  function showView(name) {
    Object.entries(views).forEach(([k, el]) => {
      el.classList.toggle('hidden', k !== name);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  async function api(url, options = {}) {
    if (window.MISHKAT_STATIC_API) return window.MISHKAT_STATIC_API.call(url, options);
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const opts = {
      credentials: 'same-origin',
      ...options,
      headers
    };
    const res = await fetch(url, opts);
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!res.ok) {
      const err = new Error(data.error || 'حدث خطأ غير متوقع.');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // --- Live Presence (SSE) ---
  function getClientId() {
    let id = sessionStorage.getItem('mishkat_client_id');
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      sessionStorage.setItem('mishkat_client_id', id);
    }
    return id;
  }

  function applyPresence(data) {
    if (!data) return;
    if (typeof data.onlineCount === 'number') {
      state.onlineCount = Math.max(1, data.onlineCount);
      $('onlineCountText').textContent = String(state.onlineCount);
      const admOnline = $('admOnlineCount');
      if (admOnline) admOnline.textContent = String(state.onlineCount);
    }
    if (data.todayKey) state.todayKey = data.todayKey;
    if (data.displayDate) {
      state.displayDate = data.displayDate;
      $('dailyDateText').textContent = data.displayDate;
      const admToday = $('admTodayDate');
      if (admToday) admToday.textContent = data.displayDate;
    }
    if (data.nextRefreshAt) {
      state.nextRefreshAt = data.nextRefreshAt;
    }
    if (data.dailyVersion && $('admDailyVersion')) {
      $('admDailyVersion').textContent = `v${data.dailyVersion}`;
    }
  }

  function connectPresence() {
    if (window.MISHKAT_STATIC_API) { window.MISHKAT_STATIC_API.connectPresence(applyPresence); return; }
    const clientId = getClientId();
    const es = new EventSource(`/api/presence/stream?clientId=${encodeURIComponent(clientId)}`);

    es.addEventListener('presence', (evt) => {
      try {
        applyPresence(JSON.parse(evt.data));
      } catch { /* ignore */ }
    });

    es.addEventListener('daily_refresh', (evt) => {
      try {
        applyPresence(JSON.parse(evt.data));
        showToast('تم تحديث أسئلة اليوم للتو!');
      } catch { /* ignore */ }
    });

    es.onerror = () => {
      // Browser auto-reconnects SSE; also fetch fallback count silently
      api('/api/presence').then(applyPresence).catch(() => {});
    };
  }

  // --- Daily Countdown Timer ---
  function startCountdownLoop() {
    function tick() {
      if (!state.nextRefreshAt) return;
      const diff = Math.max(0, state.nextRefreshAt - Date.now());
      const totalSec = Math.floor(diff / 1000);
      const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
      const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
      const s = String(totalSec % 60).padStart(2, '0');
      $('dailyCountdown').textContent = `${h}:${m}:${s}`;
      if (diff === 0) {
        loadPublicStats();
      }
    }
    tick();
    setInterval(tick, 1000);
  }

  // --- Public Stats ---
  async function loadPublicStats() {
    try {
      const data = await api('/api/stats/public');
      applyPresence(data);
      $('statTotalQuestions').textContent = String(data.totalQuestions || 0);
      $('statDailyCount').textContent = String(data.dailyQuestionCount || 9);
      if (data.categoryCounts) {
        $('countProphets').textContent = `${data.categoryCounts.prophets || 0} سؤالًا`;
        $('countSeerah').textContent = `${data.categoryCounts.seerah || 0} سؤالًا`;
        $('countQuranHistory').textContent = `${data.categoryCounts.quran_history || 0} سؤالًا`;
      }
    } catch { /* ignore */ }
  }

  // --- Auth UI ---
  function updateAuthUI() {
    const user = state.user;
    if (user) {
      $('btnOpenAuth').classList.add('hidden');
      $('userChip').classList.remove('hidden');
      $('userNameText').textContent = user.name;
      $('userAvatar').textContent = (user.name || 'م').trim().charAt(0);
      // Strictly show admin button ONLY for admin account verified by server
      $('btnAdminNav').classList.toggle('hidden', !user.isAdmin);
    } else {
      $('btnOpenAuth').classList.remove('hidden');
      $('userChip').classList.add('hidden');
      $('btnAdminNav').classList.add('hidden');
    }
  }

  async function checkSession() {
    try {
      const data = await api('/api/auth/me');
      state.user = data.user || null;
      updateAuthUI();
    } catch {
      state.user = null;
      updateAuthUI();
    }
  }

  function openAuthModal(mode = 'login') {
    state.authMode = mode;
    setAuthMode(mode);
    $('authError').classList.add('hidden');
    $('authModal').classList.remove('hidden');
  }

  function closeAuthModal() {
    $('authModal').classList.add('hidden');
  }

  function setAuthMode(mode) {
    state.authMode = mode;
    document.querySelectorAll('.auth-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.authMode === mode);
    });
    const isReg = mode === 'register';
    $('authNameGroup').classList.toggle('hidden', !isReg);
    $('authSubmitBtn').textContent = isReg ? 'إنشاء حساب' : 'دخول';
    $('authError').classList.add('hidden');
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    const name = $('authName').value.trim();
    const errEl = $('authError');
    errEl.classList.add('hidden');

    const btn = $('authSubmitBtn');
    btn.disabled = true;
    try {
      const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload = state.authMode === 'register' ? { name, email, password } : { email, password };
      const data = await api(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      state.user = data.user;
      updateAuthUI();
      closeAuthModal();
      $('authPassword').value = '';
      showToast(state.user.isAdmin ? 'مرحبًا بك! تم تفعيل صلاحيات لوحة التحكم.' : `أهلًا بك يا ${state.user.name}`);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch { /* ignore */ }
    state.user = null;
    updateAuthUI();
    if (!views.admin.classList.contains('hidden')) {
      showView('home');
    }
    showToast('تم تسجيل الخروج بنجاح.');
  }

  // --- Quiz Engine ---
  async function startQuiz({ mode = 'daily', category = 'all', difficulty = 'progressive' } = {}) {
    try {
      const params = new URLSearchParams({ mode, category, difficulty });
      const data = await api(`/api/quiz?${params.toString()}`);
      if (!data.questions || data.questions.length === 0) {
        showToast('لا توجد أسئلة متاحة في هذا الاختيار حاليًا.');
        return;
      }
      state.quiz = {
        mode,
        category,
        difficulty,
        questions: data.questions,
        index: 0,
        score: 0,
        streak: 0,
        answered: false,
        history: [],
        displayDate: data.displayDate
      };
      showView('quiz');
      renderCurrentQuestion();
    } catch (err) {
      showToast(err.message || 'تعذر تحميل الأسئلة.');
    }
  }

  function renderCurrentQuestion() {
    const qState = state.quiz;
    const total = qState.questions.length;
    const q = qState.questions[qState.index];
    qState.answered = false;

    const pct = Math.round((qState.index / total) * 100);
    $('quizProgressFill').style.width = `${pct}%`;
    $('questionCounterText').textContent = `السؤال ${qState.index + 1} من ${total}`;
    $('streakText').textContent = qState.streak >= 2 ? `سلسلة صحيحة: ${qState.streak}` : '';
    $('quizScoreText').textContent = String(qState.score);

    $('quizCategoryBadge').textContent = CATEGORY_LABELS[q.category] || 'عام';
    const diffBadge = $('quizDifficultyBadge');
    diffBadge.textContent = DIFFICULTY_LABELS[q.difficulty] || q.difficulty;
    diffBadge.className = `badge badge-${q.difficulty}`;

    $('questionText').textContent = q.question;

    const listEl = $('optionsList');
    listEl.innerHTML = '';
    q.options.forEach((optText, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'option-btn';
      btn.dataset.index = String(idx);
      btn.innerHTML = `<span class="option-key">${ARABIC_KEYS[idx]}</span><span>${escapeHtml(optText)}</span>`;
      btn.addEventListener('click', () => handleSelectOption(idx));
      listEl.appendChild(btn);
    });

    $('explanationBox').classList.add('hidden');
    $('explanationBox').classList.remove('is-wrong');
    $('quizFooter').classList.add('hidden');
    $('btnNextQuestion').textContent = qState.index + 1 < total ? 'السؤال التالي ←' : 'عرض النتيجة النهائية ←';
  }

  async function handleSelectOption(chosenIndex) {
    const qState = state.quiz;
    if (qState.answered) return;
    qState.answered = true;

    const q = qState.questions[qState.index];
    const buttons = Array.from($('optionsList').querySelectorAll('.option-btn'));
    buttons.forEach((b) => (b.disabled = true));

    try {
      const result = await api('/api/quiz/check', {
        method: 'POST',
        body: JSON.stringify({ questionId: q.id, chosenIndex })
      });

      if (result.isCorrect) {
        qState.score++;
        qState.streak++;
      } else {
        qState.streak = 0;
      }

      qState.history.push({
        question: q.question,
        category: q.category,
        difficulty: q.difficulty,
        options: q.options,
        chosenIndex,
        correctIndex: result.correctIndex,
        isCorrect: result.isCorrect,
        explanation: result.explanation,
        reference: result.reference
      });

      buttons.forEach((b, idx) => {
        if (idx === result.correctIndex) {
          b.classList.add('is-correct');
        } else if (idx === chosenIndex && !result.isCorrect) {
          b.classList.add('is-wrong');
        } else {
          b.classList.add('is-dimmed');
        }
      });

      $('quizScoreText').textContent = String(qState.score);
      $('streakText').textContent = qState.streak >= 2 ? `سلسلة صحيحة: ${qState.streak}` : '';

      const expBox = $('explanationBox');
      expBox.classList.toggle('is-wrong', !result.isCorrect);
      $('explanationStatus').textContent = result.isCorrect
        ? 'إجابة صحيحة — أحسنت!'
        : `إجابة غير صحيحة — الصواب: ${q.options[result.correctIndex]}`;
      $('explanationBody').textContent = result.explanation;
      $('explanationRef').textContent = result.reference ? `المرجع: ${result.reference}` : '';
      expBox.classList.remove('hidden');

      $('quizFooter').classList.remove('hidden');
      $('quizProgressFill').style.width = `${Math.round(((qState.index + 1) / qState.questions.length) * 100)}%`;
    } catch (err) {
      qState.answered = false;
      buttons.forEach((b) => (b.disabled = false));
      showToast(err.message || 'تعذر التحقق من الإجابة.');
    }
  }

  function handleNextQuestion() {
    const qState = state.quiz;
    if (qState.index + 1 < qState.questions.length) {
      qState.index++;
      renderCurrentQuestion();
    } else {
      finishQuiz();
    }
  }

  function getRankInfo(pct) {
    if (pct === 100) {
      return {
        title: 'مُتبحّر ما شاء الله!',
        msg: 'نتيجة كاملة مذهلة! أثبتّ تمكّنك في أصعب الأسئلة الإسلامية. شارك النتيجة وتحدَّ أصدقاءك.'
      };
    }
    if (pct >= 80) {
      return {
        title: 'متميز في العلم والمعرفة',
        msg: 'أداء رائع جدًا ومعلومات متينة عبر المستويات المتدرجة. استمر في التحدي اليومي!'
      };
    }
    if (pct >= 55) {
      return {
        title: 'حصيلة طيبة ومتقدمة',
        msg: 'أحسنت! لديك قاعدة جيدة، ومراجعة الشروحات المختصرة ستثبّت المعلومات الدقيقة لديك.'
      };
    }
    return {
      title: 'بداية موفقة للتعلّم',
      msg: 'كل تحدٍ هو فرصة لاكتساب معلومة جديدة! راجع الإجابات والشروحات وحاول مجددًا.'
    };
  }

  function buildShareText() {
    const qState = state.quiz;
    const total = qState.questions.length;
    const pct = Math.round((qState.score / total) * 100);
    const label = qState.mode === 'daily'
      ? `تحدي اليوم (${qState.displayDate || state.displayDate})`
      : `${CATEGORY_LABELS[qState.category] || 'تحدي إسلامي'} (${DIFFICULTY_LABELS[qState.difficulty] || ''})`;
    const boxes = qState.history.map((h) => (h.isCorrect ? '🟩' : '🟥')).join('');
    return `نتيجتي في منصة مِشكاة للتحديات الإسلامية:\n${label}\nالنتيجة: ${qState.score}/${total} (${pct}%)\n${boxes}\n\nهل تستطيع تحقيق نتيجة أفضل؟ جرّب التحدي الآن!`;
  }

  function finishQuiz() {
    const qState = state.quiz;
    const total = qState.questions.length;
    const score = qState.score;
    const pct = Math.round((score / total) * 100);
    const rank = getRankInfo(pct);

    $('scoreRing').style.setProperty('--pct', `${pct}%`);
    $('resultScoreText').textContent = `${score}/${total}`;
    $('resultPctText').textContent = `${pct}%`;
    $('resultRankText').textContent = rank.title;
    $('resultMessageText').textContent = rank.msg;

    // Breakdown by difficulty
    const tiers = ['medium', 'hard', 'very_hard'];
    const breakdownEl = $('resultBreakdown');
    breakdownEl.innerHTML = '';
    tiers.forEach((tier) => {
      const items = qState.history.filter((h) => h.difficulty === tier);
      if (items.length === 0) return;
      const right = items.filter((h) => h.isCorrect).length;
      const div = document.createElement('div');
      div.className = 'breakdown-item';
      div.innerHTML = `
        <div class="breakdown-label">${DIFFICULTY_LABELS[tier]}</div>
        <div class="breakdown-val">${right} / ${items.length}</div>
      `;
      breakdownEl.appendChild(div);
    });

    // Build review list
    const reviewEl = $('reviewList');
    reviewEl.classList.add('hidden');
    $('btnToggleReview').textContent = 'عرض مراجعة الإجابات';
    reviewEl.innerHTML = qState.history.map((h, i) => `
      <div class="review-item ${h.isCorrect ? 'correct' : 'wrong'}">
        <div class="review-q">${i + 1}. ${escapeHtml(h.question)}</div>
        <div class="review-ans">
          إجابتك: <strong>${escapeHtml(h.options[h.chosenIndex] || '-')}</strong>
          ${!h.isCorrect ? ` · الصواب: <strong>${escapeHtml(h.options[h.correctIndex])}</strong>` : ' ✓'}
        </div>
        <div class="review-exp">${escapeHtml(h.explanation)} ${h.reference ? `(${escapeHtml(h.reference)})` : ''}</div>
      </div>
    `).join('');

    // Save result silently to server
    api('/api/results', {
      method: 'POST',
      body: JSON.stringify({
        score,
        total,
        category: qState.mode === 'daily' ? 'daily' : qState.category,
        difficulty: qState.difficulty
      })
    }).catch(() => {});

    showView('result');
  }

  async function copyShareResult() {
    const text = buildShareText();
    try {
      await navigator.clipboard.writeText(text);
      showToast('تم نسخ النتيجة! شاركها مع أصدقائك الآن.');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('تم نسخ النتيجة!');
    }
  }

  function shareWhatsapp() {
    const text = buildShareText();
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  }

  async function nativeShare() {
    const text = buildShareText();
    if (navigator.share) {
      try {
        await navigator.share({ title: 'نتيجتي في مِشكاة', text });
      } catch { /* cancelled */ }
    } else {
      copyShareResult();
    }
  }

  // --- Admin Dashboard ---
  async function openAdminDashboard() {
    if (!state.user || !state.user.isAdmin) {
      showToast('لوحة التحكم متاحة فقط لحساب الإدارة.');
      return;
    }
    showView('admin');
    await Promise.all([loadAdminOverview(), loadAdminQuestions()]);
  }

  async function loadAdminOverview() {
    try {
      const data = await api('/api/admin/overview');
      applyPresence(data);
      $('adminEmailDisplay').textContent = data.adminEmail;
      $('admOnlineCount').textContent = String(data.onlineCount || 0);
      $('admTotalQuestions').textContent = String(data.totalQuestions || 0);
      $('admTotalChallenges').textContent = String(data.totalChallenges || 0);
      $('admTotalUsers').textContent = String(data.totalUsers || 0);
      $('admTodayDate').textContent = data.displayDate || data.todayKey;
      $('admDailyVersion').textContent = `v${data.dailyVersion || 1}`;
      $('admDailyCountSelect').value = String(data.dailyQuestionCount || 9);

      $('admResultsBody').innerHTML = (data.recentResults || []).length
        ? data.recentResults.map((r) => `
            <tr>
              <td>${escapeHtml(r.playerName)}</td>
              <td>${escapeHtml(CATEGORY_LABELS[r.category] || r.category)}</td>
              <td><strong>${r.score}/${r.total}</strong> (${r.accuracy}%)</td>
            </tr>
          `).join('')
        : '<tr><td colspan="3" style="text-align:center;color:var(--ink-muted)">لا توجد نتائج مسجلة بعد</td></tr>';

      $('admUsersBody').innerHTML = (data.users || []).length
        ? data.users.map((u) => `
            <tr>
              <td>${escapeHtml(u.name)}${u.isAdmin ? ' <span class="badge badge-medium">إدارة</span>' : ''}</td>
              <td dir="ltr" style="text-align:right">${escapeHtml(u.email)}</td>
              <td>${u.stats?.totalChallenges || 0}</td>
            </tr>
          `).join('')
        : '<tr><td colspan="3" style="text-align:center;color:var(--ink-muted)">لا يوجد أعضاء بعد</td></tr>';
    } catch (err) {
      showToast(err.message || 'تعذر تحميل لوحة التحكم.');
      if (err.status === 401 || err.status === 403) showView('home');
    }
  }

  async function loadAdminQuestions() {
    try {
      const params = new URLSearchParams({
        category: $('admFilterCat').value,
        difficulty: $('admFilterDiff').value,
        q: $('admSearchInput').value.trim()
      });
      const data = await api(`/api/admin/questions?${params.toString()}`);
      state.adminQuestions = data.questions || [];
      $('admFilteredCount').textContent = `${state.adminQuestions.length} سؤال`;

      const tbody = $('admQuestionsBody');
      if (state.adminQuestions.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--ink-muted)">لا توجد أسئلة مطابقة للبحث</td></tr>';
        return;
      }

      tbody.innerHTML = state.adminQuestions.map((q) => `
        <tr>
          <td style="max-width:420px">${escapeHtml(q.question)}</td>
          <td>${escapeHtml(CATEGORY_LABELS[q.category] || q.category)}</td>
          <td><span class="badge badge-${q.difficulty}">${escapeHtml(DIFFICULTY_LABELS[q.difficulty] || q.difficulty)}</span></td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-edit-id="${escapeHtml(q.id)}">تعديل</button>
              <button type="button" class="btn btn-danger btn-sm" data-del-id="${escapeHtml(q.id)}">حذف</button>
            </div>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('[data-edit-id]').forEach((btn) => {
        btn.addEventListener('click', () => openQuestionModal(btn.dataset.editId));
      });
      tbody.querySelectorAll('[data-del-id]').forEach((btn) => {
        btn.addEventListener('click', () => deleteQuestion(btn.dataset.delId));
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  function openQuestionModal(editId = '') {
    $('qFormError').classList.add('hidden');
    if (editId) {
      const q = state.adminQuestions.find((item) => item.id === editId);
      if (!q) return;
      $('qModalTitle').textContent = 'تعديل السؤال';
      $('qEditId').value = q.id;
      $('qCategory').value = q.category;
      $('qDifficulty').value = q.difficulty;
      $('qText').value = q.question;
      $('qOpt0').value = q.options[0] || '';
      $('qOpt1').value = q.options[1] || '';
      $('qOpt2').value = q.options[2] || '';
      $('qOpt3').value = q.options[3] || '';
      $('qCorrectIndex').value = String(q.correctIndex);
      $('qReference').value = q.reference || '';
      $('qExplanation').value = q.explanation;
    } else {
      $('qModalTitle').textContent = 'إضافة سؤال جديد';
      $('questionForm').reset();
      $('qEditId').value = '';
    }
    $('questionModal').classList.remove('hidden');
  }

  function closeQuestionModal() {
    $('questionModal').classList.add('hidden');
  }

  async function saveQuestion(e) {
    e.preventDefault();
    const errEl = $('qFormError');
    errEl.classList.add('hidden');

    const editId = $('qEditId').value;
    const payload = {
      category: $('qCategory').value,
      difficulty: $('qDifficulty').value,
      question: $('qText').value.trim(),
      options: [
        $('qOpt0').value.trim(),
        $('qOpt1').value.trim(),
        $('qOpt2').value.trim(),
        $('qOpt3').value.trim()
      ],
      correctIndex: Number($('qCorrectIndex').value),
      reference: $('qReference').value.trim(),
      explanation: $('qExplanation').value.trim()
    };

    try {
      if (editId) {
        await api(`/api/admin/questions/${encodeURIComponent(editId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        showToast('تم تعديل السؤال بنجاح.');
      } else {
        await api('/api/admin/questions', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        showToast('تمت إضافة السؤال بنجاح.');
      }
      closeQuestionModal();
      await Promise.all([loadAdminOverview(), loadAdminQuestions(), loadPublicStats()]);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  }

  async function deleteQuestion(id) {
    if (!confirm('هل أنت متأكد من حذف هذا السؤال؟')) return;
    try {
      await api(`/api/admin/questions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('تم حذف السؤال.');
      await Promise.all([loadAdminOverview(), loadAdminQuestions(), loadPublicStats()]);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function forceDailyRefresh() {
    try {
      const data = await api('/api/admin/daily/refresh', { method: 'POST' });
      applyPresence(data);
      $('admDailyVersion').textContent = `v${data.dailyVersion}`;
      showToast(data.message || 'تم تجديد أسئلة اليوم بنجاح.');
    } catch (err) {
      showToast(err.message);
    }
  }

  async function updateDailyCount() {
    const count = Number($('admDailyCountSelect').value);
    try {
      await api('/api/admin/daily/settings', {
        method: 'POST',
        body: JSON.stringify({ dailyQuestionCount: count })
      });
      $('statDailyCount').textContent = String(count);
      showToast('تم تحديث عدد أسئلة تحدي اليوم.');
    } catch (err) {
      showToast(err.message);
    }
  }

  // --- Wire Events ---
  function init() {
    // Brand & Nav
    $('btnHomeBrand').addEventListener('click', () => showView('home'));
    $('btnExitQuiz').addEventListener('click', () => showView('home'));
    $('btnBackHomeFromResult').addEventListener('click', () => showView('home'));
    $('btnBackHomeFromAdmin').addEventListener('click', () => showView('home'));
    $('btnAdminNav').addEventListener('click', openAdminDashboard);

    // Start daily challenge
    $('btnStartDaily').addEventListener('click', () => {
      startQuiz({ mode: 'daily', category: 'all', difficulty: 'progressive' });
    });

    // Difficulty selector
    document.querySelectorAll('.diff-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.diff-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.selectedDifficulty = btn.dataset.difficulty;
      });
    });

    // Category cards
    document.querySelectorAll('.category-card').forEach((card) => {
      card.addEventListener('click', () => {
        startQuiz({
          mode: 'category',
          category: card.dataset.cat,
          difficulty: state.selectedDifficulty
        });
      });
    });

    // Quiz next & results
    $('btnNextQuestion').addEventListener('click', handleNextQuestion);
    $('btnCopyResult').addEventListener('click', copyShareResult);
    $('btnShareWhatsapp').addEventListener('click', shareWhatsapp);
    $('btnNativeShare').addEventListener('click', nativeShare);
    $('btnRetryQuiz').addEventListener('click', () => {
      startQuiz({
        mode: state.quiz.mode,
        category: state.quiz.category,
        difficulty: state.quiz.difficulty
      });
    });
    $('btnToggleReview').addEventListener('click', () => {
      const hidden = $('reviewList').classList.toggle('hidden');
      $('btnToggleReview').textContent = hidden ? 'عرض مراجعة الإجابات' : 'إخفاء مراجعة الإجابات';
    });

    // Auth modal
    $('btnOpenAuth').addEventListener('click', () => openAuthModal('login'));
    $('btnCloseAuth').addEventListener('click', closeAuthModal);
    $('authModal').addEventListener('click', (e) => {
      if (e.target === $('authModal')) closeAuthModal();
    });
    document.querySelectorAll('.auth-tab').forEach((btn) => {
      btn.addEventListener('click', () => setAuthMode(btn.dataset.authMode));
    });
    $('authForm').addEventListener('submit', handleAuthSubmit);
    $('btnLogout').addEventListener('click', handleLogout);

    // Admin controls
    $('btnOpenAddQuestion').addEventListener('click', () => openQuestionModal(''));
    $('btnCloseQModal').addEventListener('click', closeQuestionModal);
    $('btnCancelQModal').addEventListener('click', closeQuestionModal);
    $('questionModal').addEventListener('click', (e) => {
      if (e.target === $('questionModal')) closeQuestionModal();
    });
    $('questionForm').addEventListener('submit', saveQuestion);
    $('btnForceDailyRefresh').addEventListener('click', forceDailyRefresh);
    $('admDailyCountSelect').addEventListener('change', updateDailyCount);
    $('admFilterCat').addEventListener('change', loadAdminQuestions);
    $('admFilterDiff').addEventListener('change', loadAdminQuestions);

    let searchTimer = null;
    $('admSearchInput').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadAdminQuestions, 200);
    });

    // Keyboard shortcuts for quiz (1-4 & Enter)
    document.addEventListener('keydown', (e) => {
      if (views.quiz.classList.contains('hidden')) return;
      if (!$('authModal').classList.contains('hidden')) return;
      if (!state.quiz.answered && ['1', '2', '3', '4'].includes(e.key)) {
        handleSelectOption(Number(e.key) - 1);
      } else if (state.quiz.answered && e.key === 'Enter') {
        handleNextQuestion();
      }
    });

    // Boot
    checkSession();
    loadPublicStats();
    connectPresence();
    startCountdownLoop();
  }

  init();
})();
