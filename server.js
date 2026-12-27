const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const ADMIN_EMAIL = 'malekmohamedhefny343@gmail.com';
const TIMEZONE = 'Africa/Cairo';

const DATA_DIR = path.join(__dirname, 'data');
const QUESTIONS_FILE = path.join(DATA_DIR, 'questions.json');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const SESSION_COOKIE = 'mishkat_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const VALID_CATEGORIES = new Set(['prophets', 'seerah', 'quran_history']);
const VALID_DIFFICULTIES = new Set(['medium', 'hard', 'very_hard']);

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Failed to read ${filePath}:`, err.message);
    return fallback;
  }
}

function saveJson(filePath, data) {
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

let questions = loadJson(QUESTIONS_FILE, []);
let db = loadJson(DB_FILE, {
  users: [],
  sessions: {},
  results: [],
  settings: {
    dailyQuestionCount: 9,
    dailyVersion: 1,
    dailyVersionDate: ''
  }
});

if (!db.users) db.users = [];
if (!db.sessions) db.sessions = {};
if (!db.results) db.results = [];
if (!db.settings) {
  db.settings = { dailyQuestionCount: 9, dailyVersion: 1, dailyVersionDate: '' };
}

function persistDb() {
  saveJson(DB_FILE, db);
}

function persistQuestions() {
  saveJson(QUESTIONS_FILE, questions);
}

// --- Date & Daily Seed Helpers (Africa/Cairo) ---

function getCairoDateKey(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return fmt.format(date); // YYYY-MM-DD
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
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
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
  const remainingMs = 86400000 - elapsedMs;
  return now.getTime() + remainingMs;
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

function getEffectiveDailyVersion() {
  const today = getCairoDateKey();
  if (db.settings.dailyVersionDate !== today) {
    db.settings.dailyVersionDate = today;
    db.settings.dailyVersion = 1;
    persistDb();
  }
  return db.settings.dailyVersion || 1;
}

// --- Password & Session Helpers ---

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`
  );
}

function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const sess = db.sessions[token];
  if (!sess) return null;
  if (Date.now() > sess.expiresAt) {
    delete db.sessions[token];
    persistDb();
    return null;
  }
  const user = db.users.find((u) => u.id === sess.userId);
  if (!user) return null;
  return { user, token };
}

function sanitizeUser(user) {
  const email = user.email.toLowerCase();
  const userResults = db.results.filter((r) => r.userId === user.id);
  const totalChallenges = userResults.length;
  const totalQuestions = userResults.reduce((sum, r) => sum + (r.total || 0), 0);
  const totalCorrect = userResults.reduce((sum, r) => sum + (r.score || 0), 0);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isAdmin: email === ADMIN_EMAIL,
    createdAt: user.createdAt,
    stats: {
      totalChallenges,
      totalQuestions,
      totalCorrect,
      accuracy: totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : 0
    }
  };
}

function requireAdmin(req, res) {
  const auth = getSessionUser(req);
  if (!auth) {
    sendJson(res, 401, { error: 'يرجى تسجيل الدخول أولًا للوصول إلى لوحة التحكم.' });
    return null;
  }
  if (auth.user.email.toLowerCase() !== ADMIN_EMAIL) {
    sendJson(res, 403, { error: 'غير مصرح لك بالوصول إلى لوحة التحكم.' });
    return null;
  }
  return auth.user;
}

// --- Real-Time Online Presence (SSE) ---

// Map of clientId -> Set of active SSE response objects
const sseClients = new Map();

function getOnlineCount() {
  return sseClients.size;
}

function buildPresencePayload() {
  return {
    onlineCount: getOnlineCount(),
    todayKey: getCairoDateKey(),
    displayDate: getCairoDisplayDate(),
    dailyVersion: getEffectiveDailyVersion(),
    nextRefreshAt: getNextCairoMidnightUtc()
  };
}

function broadcastPresence(event = 'presence') {
  const payload = `event: ${event}\ndata: ${JSON.stringify(buildPresencePayload())}\n\n`;
  for (const [, resSet] of sseClients) {
    for (const res of resSet) {
      try {
        res.write(payload);
      } catch {
        // Ignore broken pipes; cleanup happens on close
      }
    }
  }
}

// Periodic keepalive ping so proxies/browsers keep SSE connections warm
setInterval(() => {
  for (const [, resSet] of sseClients) {
    for (const res of resSet) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        // Ignored
      }
    }
  }
}, 25000);

// --- HTTP Helpers ---

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function stripAnswer(q) {
  return {
    id: q.id,
    category: q.category,
    difficulty: q.difficulty,
    question: q.question,
    options: q.options
  };
}

function pickProgressiveQuestions(pool, desiredCount, seedPrefix) {
  const perTier = Math.max(1, Math.floor(desiredCount / 3));
  const medium = seededShuffle(pool.filter((q) => q.difficulty === 'medium'), `${seedPrefix}:medium`);
  const hard = seededShuffle(pool.filter((q) => q.difficulty === 'hard'), `${seedPrefix}:hard`);
  const veryHard = seededShuffle(pool.filter((q) => q.difficulty === 'very_hard'), `${seedPrefix}:very_hard`);

  const picked = [
    ...medium.slice(0, perTier),
    ...hard.slice(0, perTier),
    ...veryHard.slice(0, desiredCount - perTier * 2)
  ];

  // If any tier had fewer items than needed, fill from remaining shuffled pool
  if (picked.length < desiredCount) {
    const pickedIds = new Set(picked.map((q) => q.id));
    const extras = seededShuffle(pool.filter((q) => !pickedIds.has(q.id)), `${seedPrefix}:extra`);
    for (const q of extras) {
      if (picked.length >= desiredCount) break;
      picked.push(q);
    }
  }

  // Keep progressive difficulty order: medium -> hard -> very_hard
  const order = { medium: 0, hard: 1, very_hard: 2 };
  picked.sort((a, b) => (order[a.difficulty] ?? 0) - (order[b.difficulty] ?? 0));
  return picked;
}

function buildDailyBalancedQuestions(desiredCount, seedPrefix) {
  const categories = ['prophets', 'seerah', 'quran_history'];
  const tiers = ['medium', 'hard', 'very_hard'];
  const perTier = Math.max(1, Math.floor(desiredCount / 3));

  const picked = [];
  const usedIds = new Set();

  for (const tier of tiers) {
    const tierPicked = [];
    const shuffledCats = seededShuffle(categories, `${seedPrefix}:cats:${tier}`);
    // Pick round-robin across all 3 categories for balanced variety
    let round = 0;
    while (tierPicked.length < perTier && round < 5) {
      for (const cat of shuffledCats) {
        if (tierPicked.length >= perTier) break;
        const candidates = seededShuffle(
          questions.filter((q) => q.category === cat && q.difficulty === tier && !usedIds.has(q.id)),
          `${seedPrefix}:${tier}:${cat}`
        );
        if (candidates[0]) {
          tierPicked.push(candidates[0]);
          usedIds.add(candidates[0].id);
        }
      }
      round++;
    }
    picked.push(...tierPicked);
  }

  if (picked.length < desiredCount) {
    const extras = seededShuffle(
      questions.filter((q) => !usedIds.has(q.id)),
      `${seedPrefix}:fill`
    );
    for (const q of extras) {
      if (picked.length >= desiredCount) break;
      picked.push(q);
    }
  }

  const order = { medium: 0, hard: 1, very_hard: 2 };
  picked.sort((a, b) => (order[a.difficulty] ?? 0) - (order[b.difficulty] ?? 0));
  return picked;
}

function validateQuestionPayload(body) {
  const category = String(body.category || '').trim();
  const difficulty = String(body.difficulty || '').trim();
  const question = String(body.question || '').trim();
  const explanation = String(body.explanation || '').trim();
  const reference = String(body.reference || '').trim();
  const options = Array.isArray(body.options) ? body.options.map((o) => String(o || '').trim()) : [];
  const correctIndex = Number(body.correctIndex);

  if (!VALID_CATEGORIES.has(category)) return { error: 'يرجى اختيار قسم صحيح.' };
  if (!VALID_DIFFICULTIES.has(difficulty)) return { error: 'يرجى اختيار مستوى صعوبة صحيح.' };
  if (question.length < 8) return { error: 'نص السؤال قصير جدًا.' };
  if (options.length !== 4 || options.some((o) => !o)) return { error: 'يجب إدخال 4 اختيارات كاملة.' };
  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
    return { error: 'يجب تحديد الإجابة الصحيحة (1 إلى 4).' };
  }
  if (explanation.length < 8) return { error: 'يرجى كتابة شرح مختصر ومفيد للإجابة.' };

  return {
    data: { category, difficulty, question, options, correctIndex, explanation, reference }
  };
}

// --- Static Serving ---

function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.normalize(path.join(PUBLIC_DIR, filePath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    const html = fs.readFileSync(indexPath);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
}

// --- Request Router ---

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method;

  try {
    // 1. Live Presence SSE
    if (method === 'GET' && pathname === '/api/presence/stream') {
      const clientId = (url.searchParams.get('clientId') || crypto.randomUUID()).slice(0, 80);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });

      if (!sseClients.has(clientId)) {
        sseClients.set(clientId, new Set());
      }
      sseClients.get(clientId).add(res);
      broadcastPresence('presence');

      req.on('close', () => {
        const set = sseClients.get(clientId);
        if (set) {
          set.delete(res);
          if (set.size === 0) {
            sseClients.delete(clientId);
          }
        }
        broadcastPresence('presence');
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/presence') {
      return sendJson(res, 200, buildPresencePayload());
    }

    // 2. Public Stats
    if (method === 'GET' && pathname === '/api/stats/public') {
      const categoryCounts = { prophets: 0, seerah: 0, quran_history: 0 };
      for (const q of questions) {
        if (categoryCounts[q.category] !== undefined) categoryCounts[q.category]++;
      }
      return sendJson(res, 200, {
        ...buildPresencePayload(),
        dailyQuestionCount: db.settings.dailyQuestionCount || 9,
        totalQuestions: questions.length,
        totalChallenges: db.results.length,
        categoryCounts
      });
    }

    // 3. Quiz Fetching (Daily Refreshed & Progressive)
    if (method === 'GET' && pathname === '/api/quiz') {
      const mode = url.searchParams.get('mode') || 'daily';
      const category = url.searchParams.get('category') || 'all';
      const difficulty = url.searchParams.get('difficulty') || 'progressive';
      const requestedCount = Number(url.searchParams.get('count') || db.settings.dailyQuestionCount || 9);
      const count = Math.min(15, Math.max(3, Number.isFinite(requestedCount) ? requestedCount : 9));

      const todayKey = getCairoDateKey();
      const version = getEffectiveDailyVersion();
      const seedPrefix = `${todayKey}:v${version}:${mode}:${category}:${difficulty}`;

      let selected = [];
      if (mode === 'daily') {
        selected = buildDailyBalancedQuestions(count, seedPrefix);
      } else {
        let pool = category !== 'all' && VALID_CATEGORIES.has(category)
          ? questions.filter((q) => q.category === category)
          : questions;

        if (difficulty === 'progressive') {
          selected = pickProgressiveQuestions(pool, Math.min(count, pool.length), seedPrefix);
        } else if (VALID_DIFFICULTIES.has(difficulty)) {
          const diffPool = pool.filter((q) => q.difficulty === difficulty);
          selected = seededShuffle(diffPool, seedPrefix).slice(0, Math.min(count, diffPool.length));
        } else {
          selected = pickProgressiveQuestions(pool, Math.min(count, pool.length), seedPrefix);
        }
      }

      return sendJson(res, 200, {
        mode,
        category,
        difficulty,
        todayKey,
        displayDate: getCairoDisplayDate(),
        dailyVersion: version,
        nextRefreshAt: getNextCairoMidnightUtc(),
        questions: selected.map(stripAnswer)
      });
    }

    // 4. Instant Answer Verification + Explanation
    if (method === 'POST' && pathname === '/api/quiz/check') {
      const body = await readBody(req);
      const q = questions.find((item) => item.id === body.questionId);
      if (!q) {
        return sendJson(res, 404, { error: 'السؤال غير موجود.' });
      }
      const chosenIndex = Number(body.chosenIndex);
      const isCorrect = Number.isInteger(chosenIndex) && chosenIndex === q.correctIndex;
      return sendJson(res, 200, {
        questionId: q.id,
        isCorrect,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        reference: q.reference || ''
      });
    }

    // 5. Save Challenge Result
    if (method === 'POST' && pathname === '/api/results') {
      const body = await readBody(req);
      const auth = getSessionUser(req);
      const score = Math.max(0, Number(body.score) || 0);
      const total = Math.max(1, Number(body.total) || 1);
      const entry = {
        id: crypto.randomUUID(),
        userId: auth ? auth.user.id : null,
        playerName: auth ? auth.user.name : (String(body.playerName || 'زائر').trim().slice(0, 40) || 'زائر'),
        category: String(body.category || 'daily'),
        difficulty: String(body.difficulty || 'progressive'),
        score: Math.min(score, total),
        total,
        accuracy: Math.round((Math.min(score, total) / total) * 100),
        dateKey: getCairoDateKey(),
        createdAt: new Date().toISOString()
      };
      db.results.unshift(entry);
      if (db.results.length > 500) db.results = db.results.slice(0, 500);
      persistDb();
      return sendJson(res, 201, { saved: true, result: entry });
    }

    // 6. Auth Endpoints
    if (method === 'GET' && pathname === '/api/auth/me') {
      const auth = getSessionUser(req);
      if (!auth) return sendJson(res, 200, { user: null });
      return sendJson(res, 200, { user: sanitizeUser(auth.user) });
    }

    if (method === 'POST' && pathname === '/api/auth/register') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 50);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (name.length < 2) {
        return sendJson(res, 400, { error: 'يرجى إدخال الاسم (حرفان على الأقل).' });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: 'يرجى إدخال بريد إلكتروني صحيح.' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' });
      }
      if (db.users.some((u) => u.email.toLowerCase() === email)) {
        return sendJson(res, 409, { error: 'هذا البريد الإلكتروني مسجل بالفعل. يرجى تسجيل الدخول.' });
      }

      const user = {
        id: crypto.randomUUID(),
        name,
        email,
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString()
      };
      db.users.push(user);

      const token = crypto.randomBytes(32).toString('hex');
      db.sessions[token] = { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS };
      persistDb();

      setSessionCookie(res, token);
      return sendJson(res, 201, { user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      const user = db.users.find((u) => u.email.toLowerCase() === email);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return sendJson(res, 401, { error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' });
      }

      const token = crypto.randomBytes(32).toString('hex');
      db.sessions[token] = { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS };
      persistDb();

      setSessionCookie(res, token);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const auth = getSessionUser(req);
      if (auth) {
        delete db.sessions[auth.token];
        persistDb();
      }
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    // 7. Admin Dashboard Endpoints (Strictly ADMIN_EMAIL only!)
    if (pathname.startsWith('/api/admin/')) {
      const admin = requireAdmin(req, res);
      if (!admin) return;

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const categoryCounts = { prophets: 0, seerah: 0, quran_history: 0 };
        const difficultyCounts = { medium: 0, hard: 0, very_hard: 0 };
        for (const q of questions) {
          if (categoryCounts[q.category] !== undefined) categoryCounts[q.category]++;
          if (difficultyCounts[q.difficulty] !== undefined) difficultyCounts[q.difficulty]++;
        }
        return sendJson(res, 200, {
          ...buildPresencePayload(),
          adminEmail: ADMIN_EMAIL,
          totalQuestions: questions.length,
          totalUsers: db.users.length,
          totalChallenges: db.results.length,
          dailyQuestionCount: db.settings.dailyQuestionCount || 9,
          categoryCounts,
          difficultyCounts,
          recentResults: db.results.slice(0, 15),
          users: db.users.map((u) => sanitizeUser(u))
        });
      }

      if (method === 'POST' && pathname === '/api/admin/daily/refresh') {
        const today = getCairoDateKey();
        if (db.settings.dailyVersionDate !== today) {
          db.settings.dailyVersionDate = today;
          db.settings.dailyVersion = 2;
        } else {
          db.settings.dailyVersion = (db.settings.dailyVersion || 1) + 1;
        }
        persistDb();
        broadcastPresence('daily_refresh');
        return sendJson(res, 200, {
          ok: true,
          message: 'تم تجديد أسئلة اليوم لجميع الزوار بنجاح.',
          ...buildPresencePayload()
        });
      }

      if (method === 'POST' && pathname === '/api/admin/daily/settings') {
        const body = await readBody(req);
        const count = Number(body.dailyQuestionCount);
        if (![6, 9, 12].includes(count)) {
          return sendJson(res, 400, { error: 'يرجى اختيار عدد أسئلة صالح (6 أو 9 أو 12).' });
        }
        db.settings.dailyQuestionCount = count;
        persistDb();
        return sendJson(res, 200, { ok: true, dailyQuestionCount: count });
      }

      if (method === 'GET' && pathname === '/api/admin/questions') {
        const category = url.searchParams.get('category') || 'all';
        const difficulty = url.searchParams.get('difficulty') || 'all';
        const qText = (url.searchParams.get('q') || '').trim().toLowerCase();

        let filtered = questions;
        if (category !== 'all') filtered = filtered.filter((item) => item.category === category);
        if (difficulty !== 'all') filtered = filtered.filter((item) => item.difficulty === difficulty);
        if (qText) {
          filtered = filtered.filter(
            (item) =>
              item.question.toLowerCase().includes(qText) ||
              item.explanation.toLowerCase().includes(qText) ||
              (item.reference || '').toLowerCase().includes(qText)
          );
        }
        return sendJson(res, 200, { questions: filtered });
      }

      if (method === 'POST' && pathname === '/api/admin/questions') {
        const body = await readBody(req);
        const validated = validateQuestionPayload(body);
        if (validated.error) return sendJson(res, 400, { error: validated.error });
        const newQ = {
          id: `custom-${crypto.randomBytes(4).toString('hex')}`,
          ...validated.data
        };
        questions.unshift(newQ);
        persistQuestions();
        return sendJson(res, 201, { question: newQ });
      }

      const qMatch = pathname.match(/^\/api\/admin\/questions\/([^/]+)$/);
      if (qMatch) {
        const qId = decodeURIComponent(qMatch[1]);
        const idx = questions.findIndex((item) => item.id === qId);
        if (idx === -1) return sendJson(res, 404, { error: 'السؤال غير موجود.' });

        if (method === 'PUT') {
          const body = await readBody(req);
          const validated = validateQuestionPayload(body);
          if (validated.error) return sendJson(res, 400, { error: validated.error });
          questions[idx] = { ...questions[idx], ...validated.data };
          persistQuestions();
          return sendJson(res, 200, { question: questions[idx] });
        }

        if (method === 'DELETE') {
          questions.splice(idx, 1);
          persistQuestions();
          return sendJson(res, 200, { ok: true });
        }
      }

      return sendJson(res, 404, { error: 'المسار غير موجود.' });
    }

    // 8. Static Assets
    if (method === 'GET' || method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (err) {
    if (err.message === 'INVALID_JSON') {
      return sendJson(res, 400, { error: 'صيغة البيانات غير صالحة.' });
    }
    if (err.message === 'PAYLOAD_TOO_LARGE') {
      return sendJson(res, 413, { error: 'حجم الطلب كبير جدًا.' });
    }
    console.error('Server error:', err);
    sendJson(res, 500, { error: 'حدث خطأ داخلي في الخادم.' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mishkat server running at http://localhost:${PORT}`);
  console.log(`Admin dashboard restricted exclusively to: ${ADMIN_EMAIL}`);
  console.log(`Loaded ${questions.length} questions.`);
});
