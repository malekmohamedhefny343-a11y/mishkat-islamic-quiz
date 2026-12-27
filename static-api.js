(() => {
  'use strict';

  const ADMIN_EMAIL = 'malekmohamedhefny343@gmail.com';
  const TIMEZONE = 'Africa/Cairo';
  const KEYS = {
    questions: 'mishkat_static_questions_v1',
    db: 'mishkat_static_db_v1',
    session: 'mishkat_static_session_v1'
  };

  const VALID_CATEGORIES = new Set(['prophets', 'seerah', 'quran_history']);
  const VALID_DIFFICULTIES = new Set(['medium', 'hard', 'very_hard']);

  function loadQuestions() {
    try {
      const saved = localStorage.getItem(KEYS.questions);
      if (saved) return JSON.parse(saved);
    } catch { /* ignore */ }
    return Array.isArray(window.MISHKAT_QUESTIONS) ? [...window.MISHKAT_QUESTIONS] : [];
  }

  function saveQuestions(qs) {
    localStorage.setItem(KEYS.questions, JSON.stringify(qs));
  }

  function loadDb() {
    try {
      const saved = localStorage.getItem(KEYS.db);
      if (saved) return JSON.parse(saved);
    } catch { /* ignore */ }
    return {
      users: [],
      results: [],
      settings: { dailyQuestionCount: 9, dailyVersion: 1, dailyVersionDate: '' }
    };
  }

  function saveDb(db) {
    localStorage.setItem(KEYS.db, JSON.stringify(db));
  }

  function getCairoDateKey(date = new Date()) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date);
  }

  function getCairoDisplayDate(date = new Date()) {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: TIMEZONE,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(date);
  }

  function getNextCairoMidnightUtc(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).formatToParts(now);
    const map = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = Number(p.value);
    }
    const hour = map.hour === 24 ? 0 : map.hour;
    const elapsedMs = ((hour * 60 + map.minute) * 60 + map.second) * 1000 + now.getMilliseconds();
    return now.getTime() + (86400000 - elapsedMs);
  }

  function hashSeed(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seededShuffle(list, seedStr) {
    const arr = [...list];
    const rand = mulberry32(hashSeed(seedStr));
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function getEffectiveDailyVersion(db) {
    const today = getCairoDateKey();
    if (db.settings.dailyVersionDate !== today) {
      db.settings.dailyVersionDate = today;
      db.settings.dailyVersion = 1;
      saveDb(db);
    }
    return db.settings.dailyVersion || 1;
  }

  function makeErr(msg, status = 400) {
    const err = new Error(msg);
    err.status = status;
    return err;
  }

  function getSessionUser(db) {
    const userId = localStorage.getItem(KEYS.session);
    if (!userId) return null;
    return db.users.find((u) => u.id === userId) || null;
  }

  function sanitizeUser(user, db) {
    const userResults = db.results.filter((r) => r.userId === user.id);
    const totalChallenges = userResults.length;
    const totalQuestions = userResults.reduce((s, r) => s + (r.total || 0), 0);
    const totalCorrect = userResults.reduce((s, r) => s + (r.score || 0), 0);
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      isAdmin: user.email.toLowerCase() === ADMIN_EMAIL,
      createdAt: user.createdAt,
      stats: {
        totalChallenges,
        totalQuestions,
        totalCorrect,
        accuracy: totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : 0
      }
    };
  }

  function simpleHash(pw) {
    // Lightweight client-side hash for static GitHub Pages mode
    let h1 = 0xdeadbeef ^ pw.length;
    let h2 = 0x41c6ce57 ^ pw.length;
    for (let i = 0; i < pw.length; i++) {
      const ch = pw.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    return `${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`;
  }

  function pickProgressive(pool, desiredCount, seedPrefix) {
    const perTier = Math.max(1, Math.floor(desiredCount / 3));
    const med = seededShuffle(pool.filter((q) => q.difficulty === 'medium'), `${seedPrefix}:m`);
    const hard = seededShuffle(pool.filter((q) => q.difficulty === 'hard'), `${seedPrefix}:h`);
    const vh = seededShuffle(pool.filter((q) => q.difficulty === 'very_hard'), `${seedPrefix}:v`);
    const picked = [...med.slice(0, perTier), ...hard.slice(0, perTier), ...vh.slice(0, desiredCount - perTier * 2)];
    if (picked.length < desiredCount) {
      const ids = new Set(picked.map((q) => q.id));
      for (const q of seededShuffle(pool.filter((x) => !ids.has(x.id)), `${seedPrefix}:e`)) {
        if (picked.length >= desiredCount) break;
        picked.push(q);
      }
    }
    const order = { medium: 0, hard: 1, very_hard: 2 };
    picked.sort((a, b) => (order[a.difficulty] ?? 0) - (order[b.difficulty] ?? 0));
    return picked;
  }

  function buildDailyBalanced(questions, desiredCount, seedPrefix) {
    const cats = ['prophets', 'seerah', 'quran_history'];
    const tiers = ['medium', 'hard', 'very_hard'];
    const perTier = Math.max(1, Math.floor(desiredCount / 3));
    const picked = [];
    const used = new Set();

    for (const tier of tiers) {
      const tierPicked = [];
      const shuffledCats = seededShuffle(cats, `${seedPrefix}:cats:${tier}`);
      let round = 0;
      while (tierPicked.length < perTier && round < 5) {
        for (const cat of shuffledCats) {
          if (tierPicked.length >= perTier) break;
          const candidates = seededShuffle(
            questions.filter((q) => q.category === cat && q.difficulty === tier && !used.has(q.id)),
            `${seedPrefix}:${tier}:${cat}`
          );
          if (candidates[0]) {
            tierPicked.push(candidates[0]);
            used.add(candidates[0].id);
          }
        }
        round++;
      }
      picked.push(...tierPicked);
    }

    if (picked.length < desiredCount) {
      for (const q of seededShuffle(questions.filter((x) => !used.has(x.id)), `${seedPrefix}:fill`)) {
        if (picked.length >= desiredCount) break;
        picked.push(q);
      }
    }
    const order = { medium: 0, hard: 1, very_hard: 2 };
    picked.sort((a, b) => (order[a.difficulty] ?? 0) - (order[b.difficulty] ?? 0));
    return picked;
  }

  function validateQuestion(body) {
    const category = String(body.category || '').trim();
    const difficulty = String(body.difficulty || '').trim();
    const question = String(body.question || '').trim();
    const explanation = String(body.explanation || '').trim();
    const reference = String(body.reference || '').trim();
    const options = Array.isArray(body.options) ? body.options.map((o) => String(o || '').trim()) : [];
    const correctIndex = Number(body.correctIndex);

    if (!VALID_CATEGORIES.has(category)) throw makeErr('يرجى اختيار قسم صحيح.', 400);
    if (!VALID_DIFFICULTIES.has(difficulty)) throw makeErr('يرجى اختيار مستوى صعوبة صحيح.', 400);
    if (question.length < 8) throw makeErr('نص السؤال قصير جدًا.', 400);
    if (options.length !== 4 || options.some((o) => !o)) throw makeErr('يجب إدخال 4 اختيارات كاملة.', 400);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
      throw makeErr('يجب تحديد الإجابة الصحيحة (1 إلى 4).', 400);
    }
    if (explanation.length < 8) throw makeErr('يرجى كتابة شرح مختصر ومفيد للإجابة.', 400);
    return { category, difficulty, question, options, correctIndex, explanation, reference };
  }

  function presencePayload(db) {
    return {
      onlineCount: 1,
      todayKey: getCairoDateKey(),
      displayDate: getCairoDisplayDate(),
      dailyVersion: getEffectiveDailyVersion(db),
      nextRefreshAt: getNextCairoMidnightUtc()
    };
  }

  window.MISHKAT_STATIC_API = {
    connectPresence(applyPresence) {
      const db = loadDb();
      applyPresence(presencePayload(db));
    },

    async call(rawUrl, options = {}) {
      const method = (options.method || 'GET').toUpperCase();
      const url = new URL(rawUrl, window.location.origin);
      const pathname = url.pathname;
      const body = options.body ? JSON.parse(options.body) : {};
      const db = loadDb();
      let questions = loadQuestions();

      if (method === 'GET' && pathname === '/api/presence') {
        return presencePayload(db);
      }

      if (method === 'GET' && pathname === '/api/stats/public') {
        const categoryCounts = { prophets: 0, seerah: 0, quran_history: 0 };
        for (const q of questions) {
          if (categoryCounts[q.category] !== undefined) categoryCounts[q.category]++;
        }
        return {
          ...presencePayload(db),
          dailyQuestionCount: db.settings.dailyQuestionCount || 9,
          totalQuestions: questions.length,
          totalChallenges: db.results.length,
          categoryCounts
        };
      }

      if (method === 'GET' && pathname === '/api/quiz') {
        const mode = url.searchParams.get('mode') || 'daily';
        const category = url.searchParams.get('category') || 'all';
        const difficulty = url.searchParams.get('difficulty') || 'progressive';
        const count = Number(url.searchParams.get('count') || db.settings.dailyQuestionCount || 9);
        const todayKey = getCairoDateKey();
        const version = getEffectiveDailyVersion(db);
        const seed = `${todayKey}:v${version}:${mode}:${category}:${difficulty}`;

        let selected = [];
        if (mode === 'daily') {
          selected = buildDailyBalanced(questions, count, seed);
        } else {
          const pool = category !== 'all' && VALID_CATEGORIES.has(category)
            ? questions.filter((q) => q.category === category)
            : questions;
          if (difficulty === 'progressive') {
            selected = pickProgressive(pool, Math.min(count, pool.length), seed);
          } else {
            selected = seededShuffle(pool.filter((q) => q.difficulty === difficulty), seed).slice(0, count);
          }
        }
        return {
          mode,
          category,
          difficulty,
          todayKey,
          displayDate: getCairoDisplayDate(),
          dailyVersion: version,
          nextRefreshAt: getNextCairoMidnightUtc(),
          questions: selected.map(({ id, category: c, difficulty: d, question, options }) => ({
            id, category: c, difficulty: d, question, options
          }))
        };
      }

      if (method === 'POST' && pathname === '/api/quiz/check') {
        const q = questions.find((item) => item.id === body.questionId);
        if (!q) throw makeErr('السؤال غير موجود.', 404);
        const chosenIndex = Number(body.chosenIndex);
        return {
          questionId: q.id,
          isCorrect: chosenIndex === q.correctIndex,
          correctIndex: q.correctIndex,
          explanation: q.explanation,
          reference: q.reference || ''
        };
      }

      if (method === 'POST' && pathname === '/api/results') {
        const user = getSessionUser(db);
        const score = Math.max(0, Number(body.score) || 0);
        const total = Math.max(1, Number(body.total) || 1);
        const entry = {
          id: `res-${Date.now()}`,
          userId: user ? user.id : null,
          playerName: user ? user.name : 'زائر',
          category: String(body.category || 'daily'),
          difficulty: String(body.difficulty || 'progressive'),
          score: Math.min(score, total),
          total,
          accuracy: Math.round((Math.min(score, total) / total) * 100),
          dateKey: getCairoDateKey(),
          createdAt: new Date().toISOString()
        };
        db.results.unshift(entry);
        saveDb(db);
        return { saved: true, result: entry };
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = getSessionUser(db);
        return { user: user ? sanitizeUser(user, db) : null };
      }

      if (method === 'POST' && pathname === '/api/auth/register') {
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (name.length < 2) throw makeErr('يرجى إدخال الاسم (حرفان على الأقل).', 400);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw makeErr('يرجى إدخال بريد إلكتروني صحيح.', 400);
        if (password.length < 6) throw makeErr('كلمة المرور يجب أن تكون 6 أحرف على الأقل.', 400);
        if (db.users.some((u) => u.email.toLowerCase() === email)) {
          throw makeErr('هذا البريد مسجل بالفعل. يرجى تسجيل الدخول.', 409);
        }
        const user = {
          id: `u-${Date.now()}`,
          name,
          email,
          passwordHash: simpleHash(password),
          createdAt: new Date().toISOString()
        };
        db.users.push(user);
        saveDb(db);
        localStorage.setItem(KEYS.session, user.id);
        return { user: sanitizeUser(user, db) };
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const user = db.users.find((u) => u.email.toLowerCase() === email);
        if (!user || user.passwordHash !== simpleHash(password)) {
          throw makeErr('البريد الإلكتروني أو كلمة المرور غير صحيحة.', 401);
        }
        localStorage.setItem(KEYS.session, user.id);
        return { user: sanitizeUser(user, db) };
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        localStorage.removeItem(KEYS.session);
        return { ok: true };
      }

      if (pathname.startsWith('/api/admin/')) {
        const user = getSessionUser(db);
        if (!user) throw makeErr('يرجى تسجيل الدخول أولًا.', 401);
        if (user.email.toLowerCase() !== ADMIN_EMAIL) throw makeErr('غير مصرح لك بالوصول إلى لوحة التحكم.', 403);

        if (method === 'GET' && pathname === '/api/admin/overview') {
          const categoryCounts = { prophets: 0, seerah: 0, quran_history: 0 };
          const difficultyCounts = { medium: 0, hard: 0, very_hard: 0 };
          for (const q of questions) {
            if (categoryCounts[q.category] !== undefined) categoryCounts[q.category]++;
            if (difficultyCounts[q.difficulty] !== undefined) difficultyCounts[q.difficulty]++;
          }
          return {
            ...presencePayload(db),
            adminEmail: ADMIN_EMAIL,
            totalQuestions: questions.length,
            totalUsers: db.users.length,
            totalChallenges: db.results.length,
            dailyQuestionCount: db.settings.dailyQuestionCount || 9,
            categoryCounts,
            difficultyCounts,
            recentResults: db.results.slice(0, 15),
            users: db.users.map((u) => sanitizeUser(u, db))
          };
        }

        if (method === 'POST' && pathname === '/api/admin/daily/refresh') {
          const today = getCairoDateKey();
          if (db.settings.dailyVersionDate !== today) {
            db.settings.dailyVersionDate = today;
            db.settings.dailyVersion = 2;
          } else {
            db.settings.dailyVersion = (db.settings.dailyVersion || 1) + 1;
          }
          saveDb(db);
          return {
            ok: true,
            message: 'تم تجديد أسئلة اليوم بنجاح.',
            ...presencePayload(db)
          };
        }

        if (method === 'POST' && pathname === '/api/admin/daily/settings') {
          const count = Number(body.dailyQuestionCount);
          if (![6, 9, 12].includes(count)) throw makeErr('يرجى اختيار عدد صالح.', 400);
          db.settings.dailyQuestionCount = count;
          saveDb(db);
          return { ok: true, dailyQuestionCount: count };
        }

        if (method === 'GET' && pathname === '/api/admin/questions') {
          const cat = url.searchParams.get('category') || 'all';
          const diff = url.searchParams.get('difficulty') || 'all';
          const qText = (url.searchParams.get('q') || '').trim().toLowerCase();
          let filtered = questions;
          if (cat !== 'all') filtered = filtered.filter((i) => i.category === cat);
          if (diff !== 'all') filtered = filtered.filter((i) => i.difficulty === diff);
          if (qText) {
            filtered = filtered.filter(
              (i) => i.question.toLowerCase().includes(qText) || i.explanation.toLowerCase().includes(qText)
            );
          }
          return { questions: filtered };
        }

        if (method === 'POST' && pathname === '/api/admin/questions') {
          const data = validateQuestion(body);
          const newQ = { id: `custom-${Date.now()}`, ...data };
          questions.unshift(newQ);
          saveQuestions(questions);
          return { question: newQ };
        }

        const qMatch = pathname.match(/^\/api\/admin\/questions\/([^/]+)$/);
        if (qMatch) {
          const qId = decodeURIComponent(qMatch[1]);
          const idx = questions.findIndex((i) => i.id === qId);
          if (idx === -1) throw makeErr('السؤال غير موجود.', 404);
          if (method === 'PUT') {
            questions[idx] = { ...questions[idx], ...validateQuestion(body) };
            saveQuestions(questions);
            return { question: questions[idx] };
          }
          if (method === 'DELETE') {
            questions.splice(idx, 1);
            saveQuestions(questions);
            return { ok: true };
          }
        }
      }

      throw makeErr('المسار غير موجود.', 404);
    }
  };
})();
