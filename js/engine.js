/* ==========================================================================
   HSK 1 3.0 — Dual-Mode Backend Adapter & Pure-JS FSRS v2 Engine
   - Automatically detects PC local server (server.py) vs Standalone iOS PWA
   - In Standalone PWA mode: runs identical FSRS-4.5 v2, split Read/Write SRS,
     multi-radical analysis, offline Vietnamese dictionary, 3-day forecast,
     progress.md generator, and conflict-free 2-way GitHub sync!
   ========================================================================== */

(function (global) {
  'use strict';

  const LS_WORDS_MD = 'hsk_pwa_words_md_v2';
  const LS_PROGRESS = 'hsk_pwa_progress_v2';
  const LS_GH_CONFIG = 'hsk_pwa_gh_config_v1';
  const LS_SYNC_META = 'hsk_pwa_sync_meta_v1';

  const WORDS_FILENAME = 'HSK 1 3.0.md';
  const PROGRESS_JSON_NAME = 'progress.json';
  const PROGRESS_MD_NAME = 'progress.md';

  // ---- Exact FSRS-4.5 Constants (1:1 match with server.py) ----
  const FSRS_W = [
    0.4872, 1.2500, 2.1000, 5.5000,
    5.1618, 1.2298, 0.8975, 0.0500,
    1.1800, 0.1367, 1.0461,
    2.1072, 0.0793, 0.3246, 1.5870,
    0.3500, 1.8500
  ];
  const FSRS_DECAY = -0.5;
  const FSRS_FACTOR = 19.0 / 81.0;
  const DEFAULT_RETENTION = 0.90;
  const MAX_INTERVAL_DAYS = 180;
  const ROLLOVER_HOUR = 4;
  const LEECH_LAPSES_THRESHOLD = 5;

  const SINGLE_STROKE_RADS = new Set(['一', '丨', '丿', '丶', '乙', '乚', '亅']);
  const WEEKDAY_VI = ['Chủ Nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
  const PINYIN_RE = /^[a-zA-ZüÜvVāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ1-5\s'’\-/·.,]+$/;
  const VIET_SPECIFIC_RE = /[ăâđêôơưĂÂĐÊÔƠƯằắẳẵặầấẩẫậềếểễệồốổỗộờớởỡợừứửữựàảãạèẻẽẹìỉĩịòỏõọùủũụỳýỷỹỵ]/;

  let mode = 'pc'; // 'pc' | 'pwa'
  let radicalDb = { radicals: {}, chars: {} };
  let dictVi = {};
  let assetsLoaded = false;
  const lastSnapshots = new Map();

  // ---- Date & Formatting Helpers (04:00 study-day rollover) ----
  function clamp(val, lo, hi) {
    return Math.max(lo, Math.min(hi, val));
  }

  function clampInt(val, lo, hi) {
    return Math.max(lo, Math.min(hi, Math.trunc(Number(val) || 0)));
  }

  function roundN(val, digits = 3) {
    const f = Math.pow(10, digits);
    return Math.round(val * f) / f;
  }

  function formatLocalIso(dt = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const offsetMin = -dt.getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const absOff = Math.abs(offsetMin);
    const oh = pad(Math.floor(absOff / 60));
    const om = pad(absOff % 60);
    return (
      `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}` +
      `T${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}${sign}${oh}:${om}`
    );
  }

  function formatLocalDateTime(dt = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return (
      `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ` +
      `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
    );
  }

  function parseIso(ts) {
    if (!ts) return null;
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function studyDayDate(dt = new Date()) {
    const shifted = new Date(dt.getTime() - ROLLOVER_HOUR * 3600 * 1000);
    return new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate());
  }

  function formatDateYMD(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function formatDateDM(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
  }

  function diffDays(dayA, dayB) {
    const utcA = Date.UTC(dayA.getFullYear(), dayA.getMonth(), dayA.getDate());
    const utcB = Date.UTC(dayB.getFullYear(), dayB.getMonth(), dayB.getDate());
    return Math.round((utcA - utcB) / 86400000);
  }

  function nextReviewAtForDays(currentDt, intervalDays) {
    if (intervalDays <= 0) return currentDt;
    const baseDay = studyDayDate(currentDt);
    return new Date(
      baseDay.getFullYear(),
      baseDay.getMonth(),
      baseDay.getDate() + intervalDays,
      ROLLOVER_HOUR,
      0,
      0
    );
  }

  function extractHanziList(text) {
    return String(text || '').match(/[\u4e00-\u9fff]/g) || [];
  }

  function hasHanziChars(text) {
    return /[\u4e00-\u9fff]/.test(text || '');
  }

  function looksLikePinyin(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    if (VIET_SPECIFIC_RE.test(s)) return false;
    return PINYIN_RE.test(s);
  }

  function parseWordsMarkdown(text) {
    if (!text) return [];
    const cleaned = String(text).replace(/^\uFEFF/, '');
    const words = [];
    const seen = new Set();

    for (const rawLine of cleaned.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line) continue;
      if (/^#{1,6}\s/.test(line) || /^[-*_]{3,}$/.test(line)) continue;
      if (line.startsWith('>') || line.startsWith('<!--')) continue;
      line = line.replace(/^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim();
      line = line.replace(/\*\*/g, '').trim();
      if (!line) continue;

      let hanzi = line;
      let manualPinyin = '';
      let meaning = '';

      if (line.includes('|')) {
        const parts = line.split('|').map((p) => p.trim()).filter((p) => p !== '');
        if (parts.length) {
          hanzi = parts[0];
          if (parts.length === 2) {
            if (looksLikePinyin(parts[1])) manualPinyin = parts[1];
            else meaning = parts[1];
          } else if (parts.length >= 3) {
            manualPinyin = parts[1];
            meaning = parts.slice(2).join(' | ');
          }
        }
      } else if (/[:：]/.test(line)) {
        const parts = line.split(/[:：]/).map((p) => p.trim());
        hanzi = parts[0] || '';
        if (parts.length === 2 && parts[1]) {
          if (looksLikePinyin(parts[1])) manualPinyin = parts[1];
          else meaning = parts[1];
        } else if (parts.length >= 3) {
          manualPinyin = parts[1] || '';
          meaning = parts.slice(2).join(': ').trim();
        }
      }

      if (!hanzi || seen.has(hanzi)) continue;
      seen.add(hanzi);
      words.push({ hanzi, manualPinyin, meaning });
    }
    return words;
  }

  // ---- UTF-8 Safe Base64 (for GitHub Contents API) ----
  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  // ---- Static Dictionaries Loader (for Standalone PWA) ----
  async function ensureStaticAssets() {
    if (assetsLoaded) return;
    assetsLoaded = true;
    try {
      const [radRes, dictRes] = await Promise.all([
        fetch('./data/radicals.json').catch(() => null),
        fetch('./data/dict_vi.json').catch(() => null)
      ]);
      if (radRes && radRes.ok) {
        const raw = await radRes.json();
        radicalDb = { radicals: raw.radicals || {}, chars: raw.chars || {} };
      }
      if (dictRes && dictRes.ok) {
        const raw = await dictRes.json();
        if (raw && typeof raw === 'object') dictVi = raw;
      }
    } catch (err) {
      console.warn('Could not load static dictionaries:', err);
    }
  }

  // ---- Multi-Radical Extraction (1:1 match with server.py) ----
  function extractCharRadicals(ch) {
    const rads = radicalDb.radicals || {};
    const charsDb = radicalDb.chars || {};
    const entry = charsDb[ch];
    if (!entry) return [];

    const primary = entry[0];
    const found = [];
    const seenSyms = new Set();
    const seenNames = new Set();

    function addRad(sym, isPrimary) {
      if (!sym || seenSyms.has(sym) || !rads[sym]) return;
      const info = rads[sym];
      const name = info[0] || '';
      const meaning = info[1] || '';
      if (!isPrimary && name && seenNames.has(name)) return;
      seenSyms.add(sym);
      if (name) seenNames.add(name);
      found.push({ radical: sym, name, meaning, isPrimary });
    }

    addRad(primary, true);
    const isSelfRadical = Boolean(rads[ch]);

    function walk(c, depth, visited) {
      if (depth > 2 || visited.has(c)) return;
      visited.add(c);
      const e = charsDb[c];
      if (!e || e.length < 2 || !e[1]) {
        if (rads[c] && (depth === 0 || !SINGLE_STROKE_RADS.has(c))) {
          addRad(c, false);
        }
        return;
      }
      const parts = String(e[1]).split('+').map((p) => p.trim()).filter(Boolean);
      for (const p of parts) {
        if (rads[p]) {
          if (SINGLE_STROKE_RADS.has(p) && (depth >= 1 || isSelfRadical)) continue;
          addRad(p, false);
        } else if (charsDb[p]) {
          const beforeLen = found.length;
          walk(p, depth + 1, visited);
          if (found.length === beforeLen) {
            const subRad = charsDb[p][0];
            if (rads[subRad] && !SINGLE_STROKE_RADS.has(subRad)) {
              addRad(subRad, false);
            }
          }
        }
      }
    }

    walk(ch, 0, new Set());
    return found;
  }

  function lookupCharRadical(ch) {
    const entry = (radicalDb.chars || {})[ch];
    if (!entry) return null;
    const rad = entry[0] || '';
    const parts = entry[1] || '';
    const structure = entry[2] || '';
    const radInfo = (radicalDb.radicals || {})[rad] || ['', ''];
    return {
      char: ch,
      radical: rad,
      radicalName: radInfo[0] || '',
      radicalMeaning: radInfo[1] || '',
      radicals: extractCharRadicals(ch),
      parts,
      structure
    };
  }

  function getWordCharRadicals(hanzi) {
    return extractHanziList(hanzi).map((ch) => {
      return (
        lookupCharRadical(ch) || {
          char: ch,
          radical: '',
          radicalName: '',
          radicalMeaning: '',
          radicals: [],
          parts: '',
          structure: ''
        }
      );
    });
  }

  function defaultRadicalStat() {
    return {
      attempts: 0,
      clean: 0,
      radicalMistakes: 0,
      otherMistakes: 0,
      hints: 0,
      charsWritten: [],
      lastSeenAt: null
    };
  }

  function buildRadicalSummary(activeWords, data) {
    const radStats = (data && data.radicalStats) || {};
    const deckMap = new Map();

    for (const w of activeWords) {
      const hz = w.hanzi;
      for (const ch of extractHanziList(hz)) {
        const info = lookupCharRadical(ch);
        if (!info) continue;
        const radEntries =
          info.radicals && info.radicals.length
            ? info.radicals
            : info.radical
            ? [{ radical: info.radical, name: info.radicalName, meaning: info.radicalMeaning }]
            : [];
        for (const reItem of radEntries) {
          const rad = reItem.radical;
          if (!rad) continue;
          if (!deckMap.has(rad)) {
            deckMap.set(rad, {
              radical: rad,
              name: reItem.name || '',
              meaning: reItem.meaning || '',
              charsInDeck: [],
              wordsInDeck: []
            });
          }
          const slot = deckMap.get(rad);
          if (!slot.charsInDeck.includes(ch)) slot.charsInDeck.push(ch);
          if (!slot.wordsInDeck.includes(hz)) slot.wordsInDeck.push(hz);
        }
      }
    }

    const summary = [];
    for (const [rad, slot] of deckMap.entries()) {
      const st = radStats[rad] || defaultRadicalStat();
      const attempts = Number(st.attempts) || 0;
      const clean = Number(st.clean) || 0;
      const radErr = Number(st.radicalMistakes) || 0;
      const otherErr = Number(st.otherMistakes) || 0;
      const hints = Number(st.hints) || 0;
      const writtenChars = (st.charsWritten || []).filter((c) => slot.charsInDeck.includes(c));
      const accuracy = attempts > 0 ? Math.round((clean / attempts) * 100) : null;
      const isWeak = attempts >= 2 && (clean / attempts < 0.65 || radErr >= 3);

      summary.push({
        radical: rad,
        name: slot.name,
        meaning: slot.meaning,
        totalCharsInDeck: slot.charsInDeck.length,
        charsInDeck: slot.charsInDeck,
        wordsInDeck: slot.wordsInDeck,
        writtenChars,
        attempts,
        clean,
        radicalMistakes: radErr,
        otherMistakes: otherErr,
        hints,
        accuracy,
        isWeak,
        lastSeenAt: st.lastSeenAt || null
      });
    }

    summary.sort((a, b) => {
      if (a.isWeak !== b.isWeak) return a.isWeak ? -1 : 1;
      if ((a.attempts === 0) !== (b.attempts === 0)) return a.attempts === 0 ? 1 : -1;
      if (b.totalCharsInDeck !== a.totalCharsInDeck) return b.totalCharsInDeck - a.totalCharsInDeck;
      if (b.attempts !== a.attempts) return b.attempts - a.attempts;
      return a.radical.localeCompare(b.radical);
    });
    return summary;
  }

  // ---- FSRS-4.5 Math (1:1 match with server.py) ----
  function fsrsRetrievability(elapsedDays, stability) {
    if (stability <= 0) return 0;
    if (elapsedDays <= 0) return 1;
    return Math.pow(1 + (FSRS_FACTOR * elapsedDays) / stability, FSRS_DECAY);
  }

  function fsrsInterval(stability, retention = DEFAULT_RETENTION) {
    if (stability <= 0) return 1;
    const raw = (stability / FSRS_FACTOR) * (Math.pow(retention, 1 / FSRS_DECAY) - 1);
    return Math.round(clamp(raw, 1, MAX_INTERVAL_DAYS));
  }

  function fsrsInitStability(rating) {
    return FSRS_W[clampInt(rating, 1, 4) - 1];
  }

  function fsrsInitDifficulty(rating) {
    return clamp(FSRS_W[4] - (rating - 3) * FSRS_W[5], 1.0, 10.0);
  }

  function fsrsNextDifficulty(d, rating) {
    const d0Good = FSRS_W[4];
    const nextD = d - FSRS_W[6] * (rating - 3);
    return clamp(FSRS_W[7] * d0Good + (1.0 - FSRS_W[7]) * nextD, 1.0, 10.0);
  }

  function fsrsNextRecallStability(d, s, r, rating) {
    const hardPenalty = rating === 2 ? FSRS_W[15] : 1.0;
    const easyBonus = rating === 4 ? FSRS_W[16] : 1.0;
    const gain =
      Math.exp(FSRS_W[8]) *
      (11.0 - d) *
      Math.pow(Math.max(0.1, s), -FSRS_W[9]) *
      (Math.exp(FSRS_W[10] * (1.0 - r)) - 1.0) *
      hardPenalty *
      easyBonus;
    return clamp(s * (1.0 + gain), 0.1, MAX_INTERVAL_DAYS * 2);
  }

  function fsrsNextLapseStability(d, s, r) {
    const newS =
      FSRS_W[11] *
      Math.pow(d, -FSRS_W[12]) *
      (Math.pow(Math.max(0.1, s) + 1.0, FSRS_W[13]) - 1.0) *
      Math.exp(FSRS_W[14] * (1.0 - r));
    return clamp(newS, 0.5, Math.max(0.5, s));
  }

  function applyFuzz(intervalDays, minDays = 1) {
    if (intervalDays < 7) return Math.max(minDays, intervalDays);
    const fuzzed = Math.round(intervalDays * (0.9 + Math.random() * 0.2));
    return Math.round(clamp(fuzzed, Math.max(minDays, 7), MAX_INTERVAL_DAYS));
  }

  // ---- Local Storage Data Model ----
  function defaultSkill() {
    return {
      status: 'new',
      stability: 0.0,
      difficulty: 5.0,
      reps: 0,
      streak: 0,
      lapses: 0,
      attempts: 0,
      correct: 0,
      forgot: 0,
      intervalDays: 0,
      nextReviewAt: formatLocalIso(),
      lastReviewedAt: null,
      lastRating: null,
      lastLapseDay: null,
      pendingRetry: false
    };
  }

  function defaultRecord(hanzi, pinyin = '', meaning = '') {
    return {
      hanzi,
      pinyin,
      meaning,
      skills: {
        read: defaultSkill(),
        write: defaultSkill()
      }
    };
  }

  function normalizeSkill(raw) {
    const base = defaultSkill();
    if (raw && typeof raw === 'object') {
      Object.keys(base).forEach((k) => {
        if (k in raw) base[k] = raw[k];
      });
    }
    return base;
  }

  function normalizeProgressData(raw) {
    const base = {
      version: 2,
      sourceFile: WORDS_FILENAME,
      updatedAt: formatLocalIso(),
      settings: { desiredRetention: DEFAULT_RETENTION, rolloverHour: ROLLOVER_HOUR },
      records: {},
      radicalStats: {}
    };
    if (!raw || typeof raw !== 'object') return base;
    base.updatedAt = raw.updatedAt || base.updatedAt;
    if (raw.settings && typeof raw.settings === 'object') {
      base.settings = Object.assign(base.settings, raw.settings);
    }
    if (raw.radicalStats && typeof raw.radicalStats === 'object') {
      base.radicalStats = raw.radicalStats;
    }
    if (raw.records && typeof raw.records === 'object') {
      for (const [hz, rec] of Object.entries(raw.records)) {
        if (!rec || typeof rec !== 'object') continue;
        base.records[hz] = {
          hanzi: hz,
          pinyin: rec.pinyin || '',
          meaning: rec.meaning || '',
          skills: {
            read: normalizeSkill(rec.skills && rec.skills.read),
            write: normalizeSkill(rec.skills && rec.skills.write)
          }
        };
      }
    }
    return base;
  }

  function loadLocalProgress() {
    try {
      const raw = localStorage.getItem(LS_PROGRESS);
      if (raw) return normalizeProgressData(JSON.parse(raw));
    } catch (_) {}
    return normalizeProgressData(null);
  }

  function saveLocalProgress(data, markDirty = true) {
    data.version = 2;
    data.sourceFile = WORDS_FILENAME;
    data.updatedAt = formatLocalIso();
    localStorage.setItem(LS_PROGRESS, JSON.stringify(data));
    if (markDirty) {
      const meta = loadSyncMeta();
      meta.dirty = true;
      saveSyncMeta(meta);
    }
  }

  function loadLocalWordsMd() {
    return localStorage.getItem(LS_WORDS_MD) || '';
  }

  function saveLocalWordsMd(text, markDirty = true) {
    localStorage.setItem(LS_WORDS_MD, String(text || ''));
    if (markDirty) {
      const meta = loadSyncMeta();
      meta.wordsDirty = true;
      saveSyncMeta(meta);
    }
  }

  function loadSyncMeta() {
    try {
      return JSON.parse(localStorage.getItem(LS_SYNC_META) || '{}') || {};
    } catch (_) {
      return {};
    }
  }

  function saveSyncMeta(meta) {
    localStorage.setItem(LS_SYNC_META, JSON.stringify(meta || {}));
  }

  function loadGitHubConfigLocal() {
    try {
      const c = JSON.parse(localStorage.getItem(LS_GH_CONFIG) || '{}') || {};
      return {
        repo: c.repo || '',
        branch: c.branch || 'main',
        token: c.token || '',
        autoSync: c.autoSync !== false
      };
    } catch (_) {
      return { repo: '', branch: 'main', token: '', autoSync: true };
    }
  }

  function saveGitHubConfigLocal(cfg) {
    const clean = {
      repo: String(cfg.repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, ''),
      branch: String(cfg.branch || 'main').trim() || 'main',
      token: String(cfg.token || '').trim(),
      autoSync: cfg.autoSync !== false
    };
    localStorage.setItem(LS_GH_CONFIG, JSON.stringify(clean));
    return clean;
  }

  // ---- Conflict-Free Per-Skill Progress Merge ----
  function pickNewerSkill(skA, skB) {
    const a = normalizeSkill(skA);
    const b = normalizeSkill(skB);
    const tA = a.lastReviewedAt ? Date.parse(a.lastReviewedAt) : 0;
    const tB = b.lastReviewedAt ? Date.parse(b.lastReviewedAt) : 0;
    if (tA !== tB) return tA > tB ? a : b;
    if ((a.attempts || 0) !== (b.attempts || 0)) return (a.attempts || 0) > (b.attempts || 0) ? a : b;
    return a.status !== 'new' ? a : b;
  }

  function mergeProgressData(localRaw, remoteRaw) {
    const local = normalizeProgressData(localRaw);
    const remote = normalizeProgressData(remoteRaw);
    const merged = normalizeProgressData(remote);

    const allKeys = new Set([...Object.keys(remote.records), ...Object.keys(local.records)]);
    merged.records = {};

    for (const hz of allKeys) {
      const l = local.records[hz];
      const r = remote.records[hz];
      if (l && !r) {
        merged.records[hz] = JSON.parse(JSON.stringify(l));
      } else if (!l && r) {
        merged.records[hz] = JSON.parse(JSON.stringify(r));
      } else {
        merged.records[hz] = {
          hanzi: hz,
          pinyin: l.pinyin || r.pinyin || '',
          meaning: l.meaning || r.meaning || '',
          skills: {
            read: pickNewerSkill(l.skills.read, r.skills.read),
            write: pickNewerSkill(l.skills.write, r.skills.write)
          }
        };
      }
    }

    // Merge radicalStats
    const allRads = new Set([
      ...Object.keys(remote.radicalStats || {}),
      ...Object.keys(local.radicalStats || {})
    ]);
    merged.radicalStats = {};
    for (const rad of allRads) {
      const l = (local.radicalStats || {})[rad];
      const r = (remote.radicalStats || {})[rad];
      if (l && !r) {
        merged.radicalStats[rad] = JSON.parse(JSON.stringify(l));
      } else if (!l && r) {
        merged.radicalStats[rad] = JSON.parse(JSON.stringify(r));
      } else {
        const tL = l.lastSeenAt ? Date.parse(l.lastSeenAt) : 0;
        const tR = r.lastSeenAt ? Date.parse(r.lastSeenAt) : 0;
        const primary = tL > tR || (tL === tR && (l.attempts || 0) >= (r.attempts || 0)) ? l : r;
        const unionChars = Array.from(new Set([...(l.charsWritten || []), ...(r.charsWritten || [])]));
        merged.radicalStats[rad] = {
          ...defaultRadicalStat(),
          ...primary,
          charsWritten: unionChars
        };
      }
    }

    merged.updatedAt = formatLocalIso();
    return merged;
  }

  // ---- Enrich, Forecast, and Progress.md Generation ----
  function computeWordStatus(rec) {
    const rSt = rec.skills.read.status;
    const wSt = rec.skills.write.status;
    if (!hasHanziChars(rec.hanzi)) return rSt;
    if (rSt === 'mastered' && wSt === 'mastered') return 'mastered';
    if (rSt === 'new' && wSt === 'new') return 'new';
    return 'learning';
  }

  function enrichSkill(sk, currentDt) {
    const status = sk.status || 'new';
    const dueDt = parseIso(sk.nextReviewAt);
    const lastDt = parseIso(sk.lastReviewedAt);
    const stability = Number(sk.stability) || 0;
    const intervalDays = Number(sk.intervalDays) || 0;

    const isDue = status === 'new' || Boolean(sk.pendingRetry) || !dueDt || dueDt <= currentDt;
    const overdueDays =
      isDue && status !== 'new' && dueDt
        ? Math.max(0, (currentDt.getTime() - dueDt.getTime()) / 86400000)
        : 0;
    const elapsedDays = lastDt ? Math.max(0, (currentDt.getTime() - lastDt.getTime()) / 86400000) : 0;
    const retrievability =
      status !== 'new' && stability > 0 ? roundN(fsrsRetrievability(elapsedDays, stability), 4) : 0;
    const overdueRatio =
      isDue && status !== 'new' ? roundN(overdueDays / Math.max(1, intervalDays), 3) : 0;

    return {
      ...sk,
      isDue,
      overdueDays: roundN(overdueDays, 2),
      overdueRatio,
      retrievability
    };
  }

  function buildUpcomingForecast(activeWords, data, currentDt, days = 3) {
    const records = data.records || {};
    const today = studyDayDate(currentDt);
    const labels = { 1: 'Ngày mai', 2: 'Ngày kia', 3: 'Sau 3 ngày' };

    const buckets = {};
    for (let offset = 1; offset <= days; offset++) {
      const target = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
      buckets[offset] = {
        offset,
        label: labels[offset] || `+${offset} ngày`,
        date: formatDateYMD(target),
        dateShort: formatDateDM(target),
        weekday: WEEKDAY_VI[target.getDay()],
        wordCount: 0,
        readCount: 0,
        writeCount: 0,
        estMinutes: 0,
        words: [],
        _seen: new Set()
      };
    }

    for (const w of activeWords) {
      const hz = w.hanzi;
      const rec = records[hz];
      if (!rec || !rec.skills) continue;
      for (const skName of ['read', 'write']) {
        if (skName === 'write' && !hasHanziChars(hz)) continue;
        const sk = rec.skills[skName];
        if (!sk || sk.status === 'new' || sk.pendingRetry) continue;
        const dueDt = parseIso(sk.nextReviewAt);
        if (!dueDt) continue;
        const diff = diffDays(studyDayDate(dueDt), today);
        if (diff >= 1 && diff <= days) {
          const b = buckets[diff];
          if (skName === 'read') b.readCount++;
          else b.writeCount++;
          if (!b._seen.has(hz)) {
            b._seen.add(hz);
            b.words.push(hz);
          }
        }
      }
    }

    const out = [];
    for (let offset = 1; offset <= days; offset++) {
      const b = buckets[offset];
      b.wordCount = b.words.length;
      const totalSec = b.readCount * 15 + b.writeCount * 35;
      b.estMinutes = totalSec > 0 ? Math.ceil(totalSec / 60) : 0;
      delete b._seen;
      out.push(b);
    }
    return out;
  }

  function statusLabel(st) {
    return st === 'mastered' ? 'Đã nắm vững' : st === 'learning' ? 'Đang học' : 'Chưa học';
  }

  function formatSkillDueMd(sk, currentDt) {
    if (sk.status === 'new') return 'Chưa học';
    if (sk.pendingRetry) return 'Ôn ngay';
    const dueDt = parseIso(sk.nextReviewAt);
    if (!dueDt || dueDt <= currentDt) return 'Đến hạn';
    const diff = diffDays(studyDayDate(dueDt), studyDayDate(currentDt));
    if (diff <= 0) {
      const hours = Math.max(1, Math.round((dueDt - currentDt) / 3600000));
      return `~${hours}g`;
    }
    if (diff === 1) return 'Ngày mai';
    return `+${diff}d (${formatDateDM(dueDt)})`;
  }

  function generateProgressMarkdown(data, activeWords, currentDt = new Date()) {
    const records = data.records || {};
    const total = activeWords.length;
    let mastered = 0;
    let learning = 0;
    let newCount = 0;
    let dueSkills = 0;
    let leechCount = 0;

    const rows = activeWords.map((w, i) => {
      const hz = w.hanzi;
      const rec = records[hz] || defaultRecord(hz, w.manualPinyin, w.meaning);
      const rSk = enrichSkill(rec.skills.read, currentDt);
      const wSk = enrichSkill(rec.skills.write, currentDt);
      const wordSt = computeWordStatus(rec);

      if (wordSt === 'mastered') mastered++;
      else if (wordSt === 'learning') learning++;
      else newCount++;

      if (rSk.isDue) dueSkills++;
      if (hasHanziChars(hz) && wSk.isDue && (rSk.correct > 0 || wSk.status !== 'new')) dueSkills++;

      const totalLapses = rSk.lapses + wSk.lapses;
      const isLeech = totalLapses >= LEECH_LAPSES_THRESHOLD || rSk.lapses >= 4 || wSk.lapses >= 4;
      if (isLeech) leechCount++;

      const pinyin = w.manualPinyin || rec.pinyin || '—';
      const meaning = w.meaning || rec.meaning || '—';

      let rCell =
        rSk.status === 'new'
          ? 'Chưa học'
          : `${statusLabel(rSk.status)} · ${formatSkillDueMd(rSk, currentDt)}`;
      if (rSk.stability > 0) rCell += ` (S=${Number(rSk.stability).toFixed(1)})`;

      let wCell =
        wSk.status === 'new'
          ? 'Chưa học'
          : `${statusLabel(wSk.status)} · ${formatSkillDueMd(wSk, currentDt)}`;
      if (wSk.stability > 0) wCell += ` (S=${Number(wSk.stability).toFixed(1)})`;

      const attempts = rSk.attempts + wSk.attempts;
      const correct = rSk.correct + wSk.correct;
      const pct = attempts ? `${Math.round((correct / attempts) * 100)}%` : '—';
      const stDisplay = `${statusLabel(wordSt)}${isLeech ? ' ⚠' : ''}`;

      return `| ${i + 1} | ${hz} | ${pinyin} | ${meaning} | ${stDisplay} | ${rCell} | ${wCell} | ${correct}/${attempts} (${pct}) | ${totalLapses} |`;
    });

    const upcoming3 = buildUpcomingForecast(activeWords, data, currentDt, 3);
    const forecastParts = upcoming3.map(
      (d) => `${d.label} (${d.dateShort}): **${d.wordCount} từ** (${d.readCount} Đọc · ${d.writeCount} Viết)`
    );

    const radSummary = buildRadicalSummary(activeWords, data).filter((r) => r.attempts > 0);
    const radMd = [];
    if (radSummary.length) {
      radMd.push(
        '',
        '## Theo dõi Bộ thủ khi viết chữ',
        '',
        '| Bộ thủ | Tên Hán–Việt | Nghĩa | Chữ đã viết / Danh sách | Viết sạch | Sai nét bộ thủ | Trạng thái |',
        '|---|---|---|---|---:|---:|---|'
      );
      for (const r of radSummary) {
        const acc = `${r.clean}/${r.attempts} (${r.accuracy}%)`;
        const flag = r.isWeak ? '⚠ Cần luyện' : 'Ổn định';
        const charsStr = `${r.writtenChars.length}/${r.totalCharsInDeck} (${r.charsInDeck.join(', ')})`;
        radMd.push(`| ${r.radical} | ${r.name} | ${r.meaning} | ${charsStr} | ${acc} | ${r.radicalMistakes} | ${flag} |`);
      }
    }

    return [
      '# Thống kê học từ vựng — HSK 1 3.0 (FSRS v2)',
      '',
      `- **Cập nhật lần cuối**: \`${formatLocalDateTime(currentDt)}\``,
      `- **File nguồn**: \`${WORDS_FILENAME}\` (hỗ trợ \`Chữ Hán\`, \`Chữ Hán：pinyin\`, \`Chữ Hán：pinyin：nghĩa\` hoặc \`Chữ Hán | nghĩa\`)`,
      `- **Tổng số từ**: **${total}** | **Đã nắm vững (cả Đọc & Viết)**: **${mastered}** | **Đang học**: **${learning}** | **Chưa học**: **${newCount}** | **Thẻ kỹ năng đến hạn**: **${dueSkills}** | **Từ hay quên (⚠)**: **${leechCount}**`,
      `- **Dự báo 3 ngày tới**: ${forecastParts.join(' | ')}`,
      '',
      '> Tự động đồng bộ song song với `progress.json` sau mỗi lượt ôn. Lịch ôn chốt theo đầu ngày học (`04:00` sáng).',
      '',
      '| # | Chữ Hán | Pinyin | Nghĩa | Trạng thái | Đọc (Chữ→Pinyin) | Viết (Pinyin→Chữ) | Đúng / Tổng | Lần quên |',
      '|---:|---|---|---|---|---|---|---|---:|',
      ...rows,
      ...radMd,
      ''
    ].join('\n');
  }

  // ---- Pure-JS FSRS Review & Radical Update ----
  function applyFsrsToSkill(sk, rating, currentDt, retention, isRetry) {
    rating = clampInt(rating, 1, 4);
    const todayStr = formatDateYMD(studyDayDate(currentDt));
    const lastDt = parseIso(sk.lastReviewedAt);
    const dueDt = parseIso(sk.nextReviewAt);

    const elapsedDays = lastDt ? Math.max(0, (currentDt - lastDt) / 86400000) : 0;
    const wasNew = (sk.status || 'new') === 'new';
    const wasDue = wasNew || Boolean(sk.pendingRetry) || !dueDt || dueDt <= currentDt;

    sk.attempts = (Number(sk.attempts) || 0) + 1;
    sk.lastReviewedAt = formatLocalIso(currentDt);
    sk.lastRating = rating;

    if (rating === 1) {
      sk.forgot = (Number(sk.forgot) || 0) + 1;
      sk.streak = 0;
      sk.pendingRetry = true;
      sk.status = 'learning';

      if (sk.lastLapseDay !== todayStr) {
        sk.lastLapseDay = todayStr;
        if (wasNew) {
          sk.stability = roundN(fsrsInitStability(1), 3);
          sk.difficulty = roundN(fsrsInitDifficulty(1), 3);
        } else {
          sk.lapses = (Number(sk.lapses) || 0) + 1;
          const oldS = Number(sk.stability) || 1.0;
          const oldD = Number(sk.difficulty) || 5.0;
          const r = fsrsRetrievability(elapsedDays, oldS);
          sk.stability = roundN(fsrsNextLapseStability(oldD, oldS, r), 3);
          sk.difficulty = roundN(fsrsNextDifficulty(oldD, 1), 3);
        }
      }
      sk.intervalDays = 0;
      sk.nextReviewAt = formatLocalIso(currentDt);
      return sk;
    }

    sk.correct = (Number(sk.correct) || 0) + 1;

    if (isRetry || sk.pendingRetry) {
      sk.pendingRetry = false;
      sk.reps = Math.max(1, Number(sk.reps) || 0);
      sk.streak = 1;
      const postLapseS = Number(sk.stability) || 0.8;
      let interval = 1;
      if (rating === 2) interval = 1;
      else if (postLapseS >= 3.0 && rating >= 3) interval = Math.min(3, Math.max(1, Math.round(postLapseS * 0.6)));
      sk.intervalDays = interval;
      sk.status = 'learning';
      sk.nextReviewAt = formatLocalIso(nextReviewAtForDays(currentDt, interval));
      return sk;
    }

    if (!wasDue && elapsedDays < 0.5) return sk;

    sk.pendingRetry = false;
    sk.reps = (Number(sk.reps) || 0) + 1;
    sk.streak = (Number(sk.streak) || 0) + 1;

    let newS;
    let newD;
    let interval;

    if (wasNew) {
      newS = fsrsInitStability(rating);
      newD = fsrsInitDifficulty(rating);
      const baseInterval = fsrsInterval(newS, retention);
      if (rating === 2) interval = Math.max(1, Math.min(2, baseInterval));
      else if (rating === 3) interval = Math.max(2, Math.min(3, baseInterval));
      else interval = Math.max(5, Math.min(8, baseInterval));
    } else {
      const oldS = Math.max(0.5, Number(sk.stability) || 1.5);
      const oldD = clamp(Number(sk.difficulty) || 5.0, 1.0, 10.0);
      const oldInterval = Number(sk.intervalDays) || 1;
      const r = fsrsRetrievability(elapsedDays, oldS);
      newD = fsrsNextDifficulty(oldD, rating);
      newS = fsrsNextRecallStability(oldD, oldS, r, rating);
      const rawInterval = fsrsInterval(newS, retention);

      if (rating === 2) {
        const minNext = Math.max(1, oldInterval);
        interval = Math.round(clamp(rawInterval, minNext, Math.max(minNext + 2, Math.round(oldInterval * 1.35))));
      } else if (rating === 3) {
        const minNext = wasDue ? oldInterval + 1 : oldInterval;
        interval = applyFuzz(Math.max(minNext, rawInterval), minNext);
      } else {
        const minNext = wasDue ? Math.max(oldInterval + 2, Math.round(oldInterval * 1.5)) : oldInterval + 1;
        interval = applyFuzz(Math.max(minNext, rawInterval), minNext);
      }
    }

    sk.stability = roundN(newS, 3);
    sk.difficulty = roundN(newD, 3);
    sk.intervalDays = interval;
    sk.status = sk.streak >= 3 && newS >= 9.0 && interval >= 9 ? 'mastered' : 'learning';
    sk.nextReviewAt = formatLocalIso(nextReviewAtForDays(currentDt, interval));
    return sk;
  }

  function recordRadicalStatsLocal(data, charStats, currentDt) {
    if (!Array.isArray(charStats) || !charStats.length) return;
    if (!data.radicalStats) data.radicalStats = {};
    const nowStr = formatLocalIso(currentDt);

    for (const item of charStats) {
      if (!item || !item.char) continue;
      const info = lookupCharRadical(item.char);
      if (!info) continue;
      const radEntries =
        info.radicals && info.radicals.length
          ? info.radicals
          : info.radical
          ? [{ radical: info.radical, isPrimary: true }]
          : [];
      const completed = Boolean(item.completed);
      const radErr = Math.max(0, Number(item.radicalMistakes) || 0);
      const otherErr = Math.max(0, Number(item.otherMistakes) || 0);
      const hints = Math.max(0, Number(item.hints) || 0);

      for (const reItem of radEntries) {
        const rad = reItem.radical;
        if (!rad) continue;
        if (!data.radicalStats[rad]) data.radicalStats[rad] = defaultRadicalStat();
        const st = data.radicalStats[rad];
        st.attempts = (Number(st.attempts) || 0) + 1;
        if (reItem.isPrimary) {
          if (completed && radErr === 0 && hints === 0) st.clean = (Number(st.clean) || 0) + 1;
          st.radicalMistakes = (Number(st.radicalMistakes) || 0) + radErr;
          st.otherMistakes = (Number(st.otherMistakes) || 0) + otherErr;
        } else {
          if (completed && otherErr === 0 && hints === 0) st.clean = (Number(st.clean) || 0) + 1;
          st.otherMistakes = (Number(st.otherMistakes) || 0) + otherErr;
        }
        st.hints = (Number(st.hints) || 0) + hints;
        st.lastSeenAt = nowStr;
        if (!Array.isArray(st.charsWritten)) st.charsWritten = [];
        if (completed && !st.charsWritten.includes(item.char)) st.charsWritten.push(item.char);
      }
    }
  }

  // ---- Seed Standalone PWA from hosted files on first boot ----
  async function bootstrapPwaData() {
    await ensureStaticAssets();
    if (!loadLocalWordsMd()) {
      try {
        const res = await fetch(`./${encodeURIComponent(WORDS_FILENAME)}`, { cache: 'no-store' });
        if (res.ok) {
          const text = await res.text();
          if (text.trim()) saveLocalWordsMd(text, false);
        }
      } catch (_) {}
    }
    if (!localStorage.getItem(LS_PROGRESS)) {
      try {
        const res = await fetch(`./${PROGRESS_JSON_NAME}`, { cache: 'no-store' });
        if (res.ok) {
          const json = await res.json();
          if (json && json.records) saveLocalProgress(normalizeProgressData(json), false);
        }
      } catch (_) {}
    }
  }

  async function pwaGetState() {
    await bootstrapPwaData();
    const activeWords = parseWordsMarkdown(loadLocalWordsMd());
    const data = loadLocalProgress();
    const currentDt = new Date();
    let changed = false;

    const merged = activeWords.map((w, idx) => {
      const hz = w.hanzi;
      let rec = data.records[hz];
      if (!rec) {
        rec = defaultRecord(hz, w.manualPinyin, w.meaning || dictVi[hz] || '');
        data.records[hz] = rec;
        changed = true;
      } else {
        if (w.manualPinyin && rec.pinyin !== w.manualPinyin) {
          rec.pinyin = w.manualPinyin;
          changed = true;
        }
        if (w.meaning) {
          if (rec.meaning !== w.meaning) {
            rec.meaning = w.meaning;
            changed = true;
          }
        } else if (!rec.meaning && dictVi[hz]) {
          rec.meaning = dictVi[hz];
          changed = true;
        }
      }

      const rSk = enrichSkill(rec.skills.read, currentDt);
      const wSk = enrichSkill(rec.skills.write, currentDt);
      const wordStatus = computeWordStatus(rec);
      const totalLapses = rSk.lapses + wSk.lapses;
      const isLeech = totalLapses >= LEECH_LAPSES_THRESHOLD || rSk.lapses >= 4 || wSk.lapses >= 4;

      return {
        hanzi: hz,
        fileOrder: idx + 1,
        pinyin: w.manualPinyin || rec.pinyin || '',
        hasManualPinyin: Boolean(w.manualPinyin),
        meaning: w.meaning || rec.meaning || '',
        status: wordStatus,
        isLeech,
        attempts: rSk.attempts + wSk.attempts,
        correct: rSk.correct + wSk.correct,
        forgot: rSk.forgot + wSk.forgot,
        lapses: totalLapses,
        charRadicals: getWordCharRadicals(hz),
        skills: { read: rSk, write: wSk }
      };
    });

    if (changed) saveLocalProgress(data, false);

    return {
      version: 2,
      mode: 'pwa',
      sourceFile: WORDS_FILENAME,
      serverTime: formatLocalIso(currentDt),
      studyDay: formatDateYMD(studyDayDate(currentDt)),
      settings: data.settings,
      words: merged,
      radicals: buildRadicalSummary(activeWords, data),
      upcoming3Days: buildUpcomingForecast(activeWords, data, currentDt, 3)
    };
  }

  async function pwaSubmitReview(payload) {
    await ensureStaticAssets();
    const hanzi = String(payload.hanzi || '').trim();
    let skill = payload.skill || 'read';
    if (skill !== 'read' && skill !== 'write') {
      skill = skill === 'pinyin-to-hanzi' ? 'write' : 'read';
    }
    const rating = clampInt(payload.rating ?? 3, 1, 4);
    let isRetry = Boolean(payload.isRetry);
    const practiceOnly = Boolean(payload.practiceOnly);
    const override = Boolean(payload.override);
    const charStats = Array.isArray(payload.charStats) ? payload.charStats : null;

    const activeWords = parseWordsMarkdown(loadLocalWordsMd());
    const data = loadLocalProgress();
    if (!data.records[hanzi]) data.records[hanzi] = defaultRecord(hanzi, '', dictVi[hanzi] || '');
    const rec = data.records[hanzi];
    const currentDt = new Date();
    const retention = Number(data.settings && data.settings.desiredRetention) || DEFAULT_RETENTION;
    const key = `${hanzi}::${skill}`;

    if (practiceOnly) {
      const rSk = enrichSkill(rec.skills.read, currentDt);
      const wSk = enrichSkill(rec.skills.write, currentDt);
      return {
        ok: true,
        hanzi,
        skill,
        practiceOnly: true,
        wordStatus: computeWordStatus(rec),
        skillRecord: enrichSkill(rec.skills[skill], currentDt),
        skills: { read: rSk, write: wSk },
        radicals: buildRadicalSummary(activeWords, data),
        upcoming3Days: buildUpcomingForecast(activeWords, data, currentDt, 3)
      };
    }

    if (override && lastSnapshots.has(key)) {
      const snap = lastSnapshots.get(key);
      rec.skills[skill] = JSON.parse(JSON.stringify(snap.before));
      isRetry = snap.isRetry;
    } else {
      lastSnapshots.set(key, {
        before: JSON.parse(JSON.stringify(rec.skills[skill])),
        isRetry
      });
      if (skill === 'write' && charStats) {
        recordRadicalStatsLocal(data, charStats, currentDt);
      }
    }

    applyFsrsToSkill(rec.skills[skill], rating, currentDt, retention, isRetry);
    saveLocalProgress(data, true);

    const rSk = enrichSkill(rec.skills.read, currentDt);
    const wSk = enrichSkill(rec.skills.write, currentDt);
    const totalLapses = rSk.lapses + wSk.lapses;
    const isLeech = totalLapses >= LEECH_LAPSES_THRESHOLD || rSk.lapses >= 4 || wSk.lapses >= 4;

    return {
      ok: true,
      hanzi,
      skill,
      practiceOnly: false,
      wordStatus: computeWordStatus(rec),
      isLeech,
      attempts: rSk.attempts + wSk.attempts,
      correct: rSk.correct + wSk.correct,
      forgot: rSk.forgot + wSk.forgot,
      lapses: totalLapses,
      skillRecord: enrichSkill(rec.skills[skill], currentDt),
      skills: { read: rSk, write: wSk },
      radicals: buildRadicalSummary(activeWords, data),
      upcoming3Days: buildUpcomingForecast(activeWords, data, currentDt, 3)
    };
  }

  async function pwaCachePinyins(pinyins) {
    const data = loadLocalProgress();
    let updated = 0;
    for (const [hz, py] of Object.entries(pinyins || {})) {
      if (!hz || !py) continue;
      if (!data.records[hz]) data.records[hz] = defaultRecord(hz, py, dictVi[hz] || '');
      else if (!data.records[hz].pinyin) data.records[hz].pinyin = py;
      else continue;
      updated++;
    }
    if (updated) saveLocalProgress(data, false);
    return { ok: true, updated };
  }

  async function pwaLookupMeaning(hanzi, customMeaning) {
    await ensureStaticAssets();
    const hz = String(hanzi || '').trim();
    if (!hz) return { ok: true, hanzi: '', meaning: '', source: 'none' };
    const data = loadLocalProgress();
    if (!data.records[hz]) data.records[hz] = defaultRecord(hz);

    if (typeof customMeaning === 'string') {
      data.records[hz].meaning = customMeaning.trim();
      saveLocalProgress(data, true);
      return { ok: true, hanzi: hz, meaning: data.records[hz].meaning, source: 'custom' };
    }

    if (data.records[hz].meaning) {
      return { ok: true, hanzi: hz, meaning: data.records[hz].meaning, source: 'cache' };
    }
    if (dictVi[hz]) {
      data.records[hz].meaning = dictVi[hz];
      saveLocalProgress(data, false);
      return { ok: true, hanzi: hz, meaning: dictVi[hz], source: 'dict' };
    }

    // Online fallback via Google Translate
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=zh-CN&tl=vi&dt=t&q=${encodeURIComponent(hz)}`;
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        const translated = Array.isArray(json && json[0])
          ? json[0].map((seg) => (Array.isArray(seg) ? seg[0] || '' : '')).join('').trim()
          : '';
        if (translated && translated !== hz) {
          data.records[hz].meaning = translated;
          saveLocalProgress(data, true);
          return { ok: true, hanzi: hz, meaning: translated, source: 'online' };
        }
      }
    } catch (_) {}

    return { ok: true, hanzi: hz, meaning: '', source: 'none' };
  }

  async function pwaResetWord(hanzi, skill = 'all') {
    const data = loadLocalProgress();
    const old = data.records[hanzi] || defaultRecord(hanzi);
    if (skill === 'read' || skill === 'write') {
      old.skills[skill] = defaultSkill();
      data.records[hanzi] = old;
    } else {
      data.records[hanzi] = defaultRecord(hanzi, old.pinyin, old.meaning);
    }
    saveLocalProgress(data, true);
    return { ok: true, record: data.records[hanzi] };
  }

  // ---- GitHub Contents REST API (for iPhone PWA 2-way Sync) ----
  function stableCoreSignature(d) {
    if (!d || typeof d !== 'object') return '';
    const sortObj = (obj) => {
      if (Array.isArray(obj)) return obj.map(sortObj);
      if (obj && typeof obj === 'object') {
        const out = {};
        Object.keys(obj)
          .sort()
          .forEach((k) => {
            out[k] = sortObj(obj[k]);
          });
        return out;
      }
      return obj;
    };
    return JSON.stringify(sortObj({ records: d.records || {}, radicalStats: d.radicalStats || {} }));
  }

  async function ghFetchFile(cfg, path) {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    // NOTE: Do NOT pass `cache: 'no-store'` here! WebKit/iOS Safari turns it into a
    // `Cache-Control` header which GitHub's CORS Access-Control-Allow-Headers rejects!
    // Use a timestamp query parameter instead to bypass cache cleanly on all browsers.
    const url = `https://api.github.com/repos/${cfg.repo}/contents/${encodedPath}?ref=${encodeURIComponent(cfg.branch)}&_t=${Date.now()}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: 'application/vnd.github+json'
      }
    });
    if (res.status === 404) return { exists: false, sha: null, content: '' };
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`GitHub ${res.status}: ${errText.slice(0, 160)}`);
    }
    const data = await res.json();
    return {
      exists: true,
      sha: data.sha,
      content: base64ToUtf8(data.content || '')
    };
  }

  async function ghPutFile(cfg, path, content, message, sha = null) {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const url = `https://api.github.com/repos/${cfg.repo}/contents/${encodedPath}`;
    const body = {
      message,
      content: utf8ToBase64(content),
      branch: cfg.branch
    };
    if (sha) body.sha = sha;
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`GitHub PUT ${path} (${res.status}): ${errText.slice(0, 140)}`);
    }
    return res.json();
  }

  async function pwaSyncWithGitHub({ pushWords = false } = {}) {
    const cfg = loadGitHubConfigLocal();
    if (!cfg.repo || !cfg.token) {
      return { ok: false, unconfigured: true, message: 'Chưa cấu hình GitHub Repo / Token' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, offline: true, message: 'Đang offline — dữ liệu đã lưu tạm trên máy' };
    }

    await ensureStaticAssets();
    const meta = loadSyncMeta();

    // 1. Sync HSK 1 3.0.md
    const remoteWords = await ghFetchFile(cfg, WORDS_FILENAME);
    let wordsText = loadLocalWordsMd();

    if ((pushWords || meta.wordsDirty) && wordsText.trim()) {
      if (!remoteWords.exists || remoteWords.content.trim() !== wordsText.trim()) {
        await ghPutFile(cfg, WORDS_FILENAME, wordsText, 'sync(ios): update HSK 1 3.0.md', remoteWords.sha);
      }
      meta.wordsDirty = false;
    } else if (remoteWords.exists && remoteWords.content.trim()) {
      wordsText = remoteWords.content;
      saveLocalWordsMd(wordsText, false);
    }

    const activeWords = parseWordsMarkdown(wordsText);

    // 2. Sync progress.json with per-skill conflict-free merge
    const remoteProgFile = await ghFetchFile(cfg, PROGRESS_JSON_NAME);
    const localProg = loadLocalProgress();
    let remoteProg = null;
    if (remoteProgFile.exists && remoteProgFile.content.trim()) {
      try {
        remoteProg = normalizeProgressData(JSON.parse(remoteProgFile.content));
      } catch (_) {}
    }

    const merged = remoteProg ? mergeProgressData(localProg, remoteProg) : localProg;
    // Fill offline dict meanings for any word missing meaning
    for (const w of activeWords) {
      if (!merged.records[w.hanzi]) {
        merged.records[w.hanzi] = defaultRecord(w.hanzi, w.manualPinyin, w.meaning || dictVi[w.hanzi] || '');
      } else if (!merged.records[w.hanzi].meaning && (w.meaning || dictVi[w.hanzi])) {
        merged.records[w.hanzi].meaning = w.meaning || dictVi[w.hanzi];
      }
    }

    saveLocalProgress(merged, false);

    // Check if we should push progress.json & progress.md back to GitHub
    const needsPush =
      !remoteProg || meta.dirty || stableCoreSignature(merged) !== stableCoreSignature(remoteProg);

    if (needsPush) {
      const jsonStr = JSON.stringify(merged, null, 2);
      await ghPutFile(
        cfg,
        PROGRESS_JSON_NAME,
        jsonStr,
        'sync(ios): update FSRS progress.json',
        remoteProgFile.sha
      );

      // Regenerate & push progress.md so GitHub & PC stay in perfect sync
      const remoteMdFile = await ghFetchFile(cfg, PROGRESS_MD_NAME);
      const mdStr = generateProgressMarkdown(merged, activeWords, new Date());
      await ghPutFile(
        cfg,
        PROGRESS_MD_NAME,
        mdStr,
        'sync(ios): update progress.md report',
        remoteMdFile.sha
      );
    }

    meta.dirty = false;
    meta.lastSyncAt = formatLocalIso();
    saveSyncMeta(meta);

    return {
      ok: true,
      pushed: needsPush,
      wordsCount: activeWords.length,
      lastSyncAt: meta.lastSyncAt
    };
  }

  // ---- Unified Public Adapter (PC server.py <-> Standalone iOS PWA) ----
  async function detectMode() {
    // Allow explicit override via ?mode=pwa for testing
    const qs = new URLSearchParams(global.location.search);
    if (qs.get('mode') === 'pwa') {
      mode = 'pwa';
      return mode;
    }

    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1400);
      const res = await fetch('/api/state', { cache: 'no-store', signal: controller.signal });
      clearTimeout(t);
      if (res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          mode = 'pc';
          return mode;
        }
      }
    } catch (_) {}

    mode = 'pwa';
    return mode;
  }

  async function apiJson(url, opts) {
    const res = await fetch(url, opts);
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${txt}`);
    }
    return res.json();
  }

  const BackendAdapter = {
    detectMode,
    getMode: () => mode,

    async getState() {
      if (mode === 'pc') {
        return apiJson('/api/state', { cache: 'no-store' });
      }
      return pwaGetState();
    },

    async submitReview(payload) {
      if (mode === 'pc') {
        return apiJson('/api/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }
      return pwaSubmitReview(payload);
    },

    async cachePinyins(pinyins) {
      if (mode === 'pc') {
        return apiJson('/api/cache-pinyin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pinyins })
        });
      }
      return pwaCachePinyins(pinyins);
    },

    async lookupMeaning(hanzi, customMeaning) {
      if (mode === 'pc') {
        const body = customMeaning !== undefined ? { hanzi, meaning: customMeaning } : { hanzi };
        return apiJson('/api/lookup-meaning', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
      }
      return pwaLookupMeaning(hanzi, customMeaning);
    },

    async resetWord(hanzi, skill = 'all') {
      if (mode === 'pc') {
        return apiJson('/api/reset-word', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hanzi, skill })
        });
      }
      return pwaResetWord(hanzi, skill);
    },

    async getWordsMarkdown() {
      if (mode === 'pc') {
        const data = await apiJson('/api/words-md', { cache: 'no-store' });
        return data.content || '';
      }
      await bootstrapPwaData();
      return loadLocalWordsMd();
    },

    async saveWordsMarkdown(content) {
      if (mode === 'pc') {
        return apiJson('/api/words-md', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content })
        });
      }
      saveLocalWordsMd(content, true);
      return { ok: true };
    },

    async getGitHubConfig() {
      if (mode === 'pc') {
        return apiJson('/api/github-config', { cache: 'no-store' });
      }
      const cfg = loadGitHubConfigLocal();
      const meta = loadSyncMeta();
      return {
        repo: cfg.repo,
        branch: cfg.branch,
        hasToken: Boolean(cfg.token),
        tokenMasked: cfg.token ? `${cfg.token.slice(0, 8)}...${cfg.token.slice(-4)}` : '',
        autoSync: cfg.autoSync,
        lastSyncAt: meta.lastSyncAt || null,
        dirty: Boolean(meta.dirty || meta.wordsDirty)
      };
    },

    async saveGitHubConfig(cfg) {
      if (mode === 'pc') {
        return apiJson('/api/github-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cfg)
        });
      }
      // Keep existing token if user left token blank when editing repo/branch
      const prev = loadGitHubConfigLocal();
      const merged = {
        repo: cfg.repo,
        branch: cfg.branch,
        token: cfg.token ? cfg.token : prev.token,
        autoSync: cfg.autoSync
      };
      const saved = saveGitHubConfigLocal(merged);
      return { ok: true, repo: saved.repo, branch: saved.branch, hasToken: Boolean(saved.token), autoSync: saved.autoSync };
    },

    async syncGitHub(opts = {}) {
      if (mode === 'pc') {
        return apiJson('/api/github-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts)
        });
      }
      return pwaSyncWithGitHub(opts);
    },

    exportLocalProgressText() {
      return JSON.stringify(loadLocalProgress(), null, 2);
    },

    async importLocalProgressText(rawText) {
      const parsed = JSON.parse(rawText);
      const merged = mergeProgressData(loadLocalProgress(), parsed);
      saveLocalProgress(merged, true);
      return { ok: true, count: Object.keys(merged.records).length };
    }
  };

  global.BackendAdapter = BackendAdapter;
})(window);
