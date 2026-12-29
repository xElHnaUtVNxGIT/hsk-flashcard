/* ==========================================================================
   HSK 1 3.0 — Minimalist 2-Way Flashcard App (v2 — FSRS + Split Read/Write)
   1. Read  (Hanzi -> Type Pinyin): smart tone/sandhi check + response time grading
   2. Write (Pinyin + Meaning -> Mouse Write Hanzi): honest stroke/hint grading + active rewrite
   Live synced with E:\HSK\HSK 1 3.0.md & E:\HSK\progress.json / progress.md
   ========================================================================== */

(function () {
  'use strict';

  // ---- Pinyin Conversion & Smart Comparison Helpers ----
  const TONE_MAP = {
    a: ['ā', 'á', 'ǎ', 'à', 'a'],
    e: ['ē', 'é', 'ě', 'è', 'e'],
    i: ['ī', 'í', 'ǐ', 'ì', 'i'],
    o: ['ō', 'ó', 'ǒ', 'ò', 'o'],
    u: ['ū', 'ú', 'ǔ', 'ù', 'u'],
    ü: ['ǖ', 'ǘ', 'ǚ', 'ǜ', 'ü'],
    A: ['Ā', 'Á', 'Ǎ', 'À', 'A'],
    E: ['Ē', 'É', 'Ě', 'È', 'E'],
    I: ['Ī', 'Í', 'Ǐ', 'Ì', 'I'],
    O: ['Ō', 'Ó', 'Ǒ', 'Ò', 'O'],
    U: ['Ū', 'Ú', 'Ǔ', 'Ù', 'U'],
    Ü: ['Ǖ', 'Ǘ', 'Ǚ', 'Ǜ', 'Ü']
  };

  // Common HSK syllables frequently pronounced neutral (tone 5) in multisyllabic words
  const NEUTRAL_FRIENDLY_BASES = new Set([
    'men', 'me', 'zi', 'de', 'le', 'ne', 'ma', 'ba', 'bu', 'qi', 'xi', 'xie', 'shi', 'ge', 'hou', 'tian', 'bian', 'mian', 'shang', 'xia', 'li', 'you'
  ]);

  const CHAR_TO_TONE = {};
  const MARKED_TO_PLAIN = {};
  Object.keys(TONE_MAP).forEach((base) => {
    TONE_MAP[base].forEach((ch, idx) => {
      if (idx < 4) CHAR_TO_TONE[ch] = idx + 1;
      MARKED_TO_PLAIN[ch] = base === 'ü' ? 'v' : base === 'Ü' ? 'V' : base;
    });
  });

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function convertSyllable(raw) {
    const m = raw.match(/^([a-zA-ZüÜvV]+)([1-5])$/);
    if (!m) return raw;
    const body = m[1].replace(/v/g, 'ü').replace(/V/g, 'Ü');
    const tone = parseInt(m[2], 10);
    if (tone === 5) return body;

    const lower = body.toLowerCase();
    let idx = -1;
    if (lower.includes('a')) idx = lower.indexOf('a');
    else if (lower.includes('e')) idx = lower.indexOf('e');
    else if (lower.includes('ou')) idx = lower.indexOf('o');
    else {
      for (let i = lower.length - 1; i >= 0; i--) {
        if ('iouü'.includes(lower[i])) {
          idx = i;
          break;
        }
      }
    }
    if (idx === -1 || !TONE_MAP[body[idx]]) return body;
    return body.slice(0, idx) + TONE_MAP[body[idx]][tone - 1] + body.slice(idx + 1);
  }

  function numberedToMarked(input) {
    if (!input) return '';
    return String(input).replace(/([a-zA-ZüÜvV]+[1-5])/g, convertSyllable);
  }

  function stripTones(input) {
    if (!input) return '';
    let out = '';
    for (const ch of String(input)) {
      out += MARKED_TO_PLAIN[ch] || ch;
    }
    return out
      .toLowerCase()
      .replace(/[1-5]/g, '')
      .replace(/ü/g, 'u')
      .replace(/v/g, 'u')
      .replace(/[^a-z]/g, '');
  }

  function stripToneKeepV(input) {
    let out = '';
    for (const ch of String(input || '')) {
      out += MARKED_TO_PLAIN[ch] || ch;
    }
    return out
      .toLowerCase()
      .replace(/[1-5]/g, '')
      .replace(/ü/g, 'v')
      .replace(/[^a-z]/g, '');
  }

  function normalizeStrict(input) {
    if (!input) return '';
    return numberedToMarked(String(input).trim().toLowerCase())
      .replace(/v/g, 'ü')
      .replace(/[^a-zāáǎàēéěèīíǐìōóǒòūúǔùüǖǘǚǜ]/g, '');
  }

  function normalizeStrictLooseU(input) {
    return normalizeStrict(input)
      .replace(/ü/g, 'u')
      .replace(/ǖ/g, 'ū')
      .replace(/ǘ/g, 'ú')
      .replace(/ǚ/g, 'ǔ')
      .replace(/ǜ/g, 'ù');
  }

  function baseLooseU(base) {
    return String(base || '').replace(/v/g, 'u');
  }

  function detectTone(syllable) {
    for (const ch of syllable) {
      if (CHAR_TO_TONE[ch]) return CHAR_TO_TONE[ch];
    }
    const m = syllable.match(/([1-5])$/);
    return m ? parseInt(m[1], 10) : 5;
  }

  function parseSyllables(input) {
    // Splits space-separated or number-delimited pinyin into [{ base, tone }]
    const pre = String(input || '')
      .trim()
      .toLowerCase()
      .replace(/([a-züv]+[1-5])/g, '$1 ')
      .replace(/['’\-]/g, ' ');
    const marked = numberedToMarked(pre);
    return marked
      .split(/\s+/)
      .map((tok) => tok.replace(/[^a-zāáǎàēéěèīíǐìōóǒòūúǔùüǖǘǚǜ]/g, ''))
      .filter(Boolean)
      .map((tok) => ({ base: stripToneKeepV(tok), tone: detectTone(tok) }));
  }

  /**
   * Smart Pinyin comparison:
   * - Exact match always passes.
   * - Accepts 'u' in place of 'ü'/'v' (e.g. "nu3 peng2 you3" or "nǔ péng yǒu" for "nǚ péng yǒu").
   * - If strictTones is off, compares plain letters (ignoring tones).
   * - If strictTones is on, also allows valid Chinese tone sandhi (不 bù/bú, 一 yī/yí/yì)
   *   and neutral-tone variations on multisyllabic words (e.g. rèn shi vs rèn shí, xiè xie vs xiè xiè),
   *   while strictly catching real tone errors.
   */
  function comparePinyin(userInput, expectedPinyin, strictTones, hanzi = '') {
    if (!userInput || !expectedPinyin) {
      return { ok: false, exact: false, tolerant: false, uForUmlaut: false };
    }

    if (!strictTones) {
      const a = stripTones(userInput);
      const b = stripTones(expectedPinyin);
      return { ok: a.length > 0 && a === b, exact: a === b, tolerant: false, uForUmlaut: false };
    }

    if (normalizeStrict(userInput) === normalizeStrict(expectedPinyin)) {
      return { ok: true, exact: true, tolerant: false, uForUmlaut: false };
    }

    if (normalizeStrictLooseU(userInput) === normalizeStrictLooseU(expectedPinyin)) {
      return { ok: true, exact: false, tolerant: false, uForUmlaut: true };
    }

    // Check syllable-by-syllable tolerance for u/ü, sandhi & neutral tone
    const userSyls = parseSyllables(userInput);
    const expSyls = parseSyllables(expectedPinyin);
    const chars = extractHanziChars(hanzi);

    if (userSyls.length !== expSyls.length) {
      return { ok: false, exact: false, tolerant: false, uForUmlaut: false };
    }

    let usedSandhi = false;
    let usedUForUmlaut = false;

    for (let i = 0; i < expSyls.length; i++) {
      const u = userSyls[i];
      const e = expSyls[i];
      if (baseLooseU(u.base) !== baseLooseU(e.base)) {
        return { ok: false, exact: false, tolerant: false, uForUmlaut: false };
      }
      if (u.base !== e.base) {
        usedUForUmlaut = true;
      }
      if (u.tone === e.tone) continue;

      const ch = chars[i] || '';
      const isMulti = expSyls.length > 1;

      // Tone sandhi for 不 (bù <-> bú before 4th tone, or neutral in V-bu-V like 对不起)
      if (ch === '不' || (e.base === 'bu' && isMulti)) {
        if ([2, 4, 5].includes(u.tone) && [2, 4, 5].includes(e.tone)) {
          usedSandhi = true;
          continue;
        }
      }

      // Tone sandhi for 一 (yī <-> yí / yì)
      if (ch === '一' && isMulti) {
        if ([1, 2, 4].includes(u.tone) && [1, 2, 4].includes(e.tone)) {
          usedSandhi = true;
          continue;
        }
      }

      // Third-tone sandhi (e.g. nǐ hǎo typed as ní hǎo)
      if (i < expSyls.length - 1 && e.tone === 3 && expSyls[i + 1].tone === 3 && u.tone === 2) {
        usedSandhi = true;
        continue;
      }

      // Neutral tone variation on non-initial syllables of multisyllabic words (e.g. 认识 rèn shi / rèn shí, 谢谢 xiè xie / xiè xiè)
      if (isMulti && i > 0) {
        if (e.tone === 5 && u.tone >= 1 && u.tone <= 4 && NEUTRAL_FRIENDLY_BASES.has(e.base)) {
          usedSandhi = true;
          continue;
        }
        if (u.tone === 5 && NEUTRAL_FRIENDLY_BASES.has(e.base)) {
          usedSandhi = true;
          continue;
        }
        // Reduplicated syllable (e.g., 谢谢 xiè xiè -> xiè xie, 爸爸 bà ba)
        if (u.tone === 5 && e.base === expSyls[i - 1].base) {
          usedSandhi = true;
          continue;
        }
      }

      return { ok: false, exact: false, tolerant: false, uForUmlaut: false };
    }

    return { ok: true, exact: false, tolerant: usedSandhi, uForUmlaut: usedUForUmlaut };
  }

  function renderColoredPinyin(py) {
    if (!py) return '';
    const marked = numberedToMarked(py);
    return marked
      .split(/(\s+)/)
      .map((part) => {
        if (!part || /^\s+$/.test(part)) return part;
        const tone = detectTone(part);
        return `<span class="tone-${tone}">${esc(part)}</span>`;
      })
      .join('');
  }

  function extractHanziChars(text) {
    return String(text || '').match(/[\u4e00-\u9fff]/g) || [];
  }

  function resolvePinyinAuto(hanzi) {
    if (window.pinyinPro && typeof window.pinyinPro.pinyin === 'function') {
      try {
        return window.pinyinPro.pinyin(hanzi, { toneType: 'symbol', type: 'string' }).trim();
      } catch (err) {
        console.warn('pinyin-pro error:', err);
      }
    }
    return '';
  }

  // ---- TTS Helper ----
  function speak(text) {
    if (!text || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(String(text));
      utter.lang = 'zh-CN';
      const voices = window.speechSynthesis.getVoices() || [];
      const zh =
        voices.find((v) => /zh[-_]CN/i.test(v.lang) && /xiaoxiao|google|natural|tingting|yunxi/i.test(v.name)) ||
        voices.find((v) => /zh[-_]CN/i.test(v.lang)) ||
        voices.find((v) => /^zh/i.test(v.lang));
      if (zh) utter.voice = zh;
      utter.rate = 0.92;
      window.speechSynthesis.speak(utter);
    } catch (_) {}
  }

  // ---- Session Presets (Dual Cap + Soft Timer) ----
  const SESSION_PRESETS = {
    '15': { minutes: 15, maxNew: 3, maxReview: 15, label: '15 phút' },
    '30': { minutes: 30, maxNew: 6, maxReview: 30, label: '30 phút' },
    '45': { minutes: 45, maxNew: 9, maxReview: 45, label: '45 phút' },
    '0': { minutes: 0, maxNew: Infinity, maxReview: Infinity, label: 'Không giới hạn' }
  };

  const RATING_META = {
    1: { label: 'Quên', short: '1 · Quên', cls: 'bad' },
    2: { label: 'Khó', short: '2 · Khó', cls: 'warn' },
    3: { label: 'Tốt', short: '3 · Tốt', cls: 'ok' },
    4: { label: 'Dễ', short: '4 · Dễ', cls: 'info' }
  };

  // ---- App State ----
  const STATS_PAGE_SIZE = 50;
  const app = {
    words: [],
    decks: [],
    selectedDeck: localStorage.getItem('hsk_selected_deck') || '__ALL__',
    editorDeck: localStorage.getItem('hsk_editor_deck') || 'HSK 1 3.0.md',
    homophoneMap: new Map(),
    radicals: [],
    upcoming3Days: [],
    statsTab: 'words', // 'words' | 'radicals'
    statsQuery: '',
    statsPage: 1,
    syncTab: 'github', // 'github' | 'words'
    ghConfigured: false,
    ghAutoSync: true,
    syncTimerId: null,
    syncInFlight: false,
    syncPendingFlush: null,
    hasUnsyncedReport: false,
    lastSyncError: '',
    queue: [],
    index: 0,
    doneInSession: 0,
    rememberedInSession: 0,
    hardInSession: 0,
    forgotInSession: 0,
    deferredCount: 0,
    backlogThrottled: false,
    sessionNewCount: 0,
    sessionReviewCount: 0,
    practiceAllMode: false,
    presetKey: localStorage.getItem('hsk_session_preset') || '30',
    strictTone: localStorage.getItem('hsk_strict_tone') !== 'false',
    theme: localStorage.getItem('hsk_theme') || 'light',
    currentResolved: false,
    currentRating: null,
    currentRetryInserted: false,
    currentCardShownAt: 0,
    activeWriter: null,
    // Soft timer state
    elapsedSec: 0,
    timerId: null,
    softCapReached: false
  };

  function getPreset() {
    return SESSION_PRESETS[app.presetKey] || SESSION_PRESETS['30'];
  }

  function formatMMSS(totalSec) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateTimerUI() {
    const el = document.getElementById('sessionTimerPill');
    if (!el) return;
    const preset = getPreset();
    if (!preset.minutes) {
      el.textContent = `⏱ ${formatMMSS(app.elapsedSec)}`;
      el.classList.remove('soft-cap');
      return;
    }
    const target = `${String(preset.minutes).padStart(2, '0')}:00`;
    if (app.softCapReached) {
      el.textContent = `⏱ Hết ${preset.minutes}p · Ôn nốt từ quên`;
      el.classList.add('soft-cap');
    } else {
      el.textContent = `⏱ ${formatMMSS(app.elapsedSec)} / ${target}`;
      el.classList.remove('soft-cap');
    }
  }

  function stopSessionTimer() {
    if (app.timerId) {
      clearInterval(app.timerId);
      app.timerId = null;
    }
  }

  function enforceSoftTimeCap() {
    if (app.softCapReached) return;
    app.softCapReached = true;
    const beforeCurrent = app.queue.slice(0, app.index + 1);
    const afterCurrent = app.queue.slice(app.index + 1);
    const retriesOnly = afterCurrent.filter((item) => item.isRetry);
    const dropped = afterCurrent.length - retriesOnly.length;

    app.queue = beforeCurrent.concat(retriesOnly);
    app.deferredCount += dropped;
    updateTimerUI();

    const counter = document.getElementById('sessionCounter');
    if (counter && currentEntry()) {
      counter.textContent = `${app.index + 1} / ${app.queue.length}`;
    }

    toast(
      retriesOnly.length > 0
        ? `Đã hết ${getPreset().minutes} phút — ôn nốt ${retriesOnly.length} thẻ vừa quên rồi kết thúc!`
        : `Đã hết ${getPreset().minutes} phút — hoàn thành nốt thẻ này là xong buổi hôm nay!`
    );
  }

  function startSessionTimer() {
    stopSessionTimer();
    app.elapsedSec = 0;
    app.softCapReached = false;
    updateTimerUI();

    app.timerId = setInterval(() => {
      const statsOpen = !document.getElementById('statsModal').classList.contains('hidden');
      if (statsOpen || !currentEntry()) return;
      app.elapsedSec++;
      const preset = getPreset();
      if (preset.minutes > 0 && app.elapsedSec >= preset.minutes * 60 && !app.softCapReached) {
        enforceSoftTimeCap();
      } else {
        updateTimerUI();
      }
    }, 1000);
  }

  function shuffle(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function sharesHanziChar(hzA, hzB) {
    if (!hzA || !hzB) return false;
    const setA = new Set(extractHanziChars(hzA));
    for (const ch of extractHanziChars(hzB)) {
      if (setA.has(ch)) return true;
    }
    return false;
  }

  /**
   * Anti-priming pass: spaces out cards sharing any Hanzi character (e.g. 你, 好, 你好, 你们)
   * so they do not spoil each other back-to-back in the session queue.
   * Bounded lookahead window (60 items) keeps runtime O(N) even for 5,000+ words in Unlimited mode.
   */
  function spreadOverlappingItems(items) {
    const pool = items.slice();
    const out = [];
    const LOOKAHEAD = 60;
    while (pool.length > 0) {
      let pickIdx = 0;
      if (out.length > 0) {
        const prev1 = out[out.length - 1].word.hanzi;
        const prev2 = out.length > 1 ? out[out.length - 2].word.hanzi : '';
        const limit = Math.min(pool.length, LOOKAHEAD);
        let farIdx = -1;
        let nonAdjIdx = -1;
        for (let i = 0; i < limit; i++) {
          const hz = pool[i].word.hanzi;
          if (!sharesHanziChar(hz, prev1)) {
            if (nonAdjIdx === -1) nonAdjIdx = i;
            if (!sharesHanziChar(hz, prev2)) {
              farIdx = i;
              break;
            }
          }
        }
        if (farIdx !== -1) pickIdx = farIdx;
        else if (nonAdjIdx !== -1) pickIdx = nonAdjIdx;
      }
      out.push(pool.splice(pickIdx, 1)[0]);
    }
    return out;
  }

  function canTestWrite(word) {
    return extractHanziChars(word.hanzi).length > 0 && Boolean(word.pinyin);
  }

  function isWriteUnlocked(word) {
    if (!canTestWrite(word)) return false;
    const r = word.skills.read;
    const w = word.skills.write;
    // Progressive scaffolding: unlock Write only after Read has been recalled at least once (or Write already has history)
    return w.status !== 'new' || r.correct >= 1;
  }

  function countEligibleDueSkills(words) {
    let count = 0;
    for (const w of words) {
      const rDue = w.skills.read.isDue;
      const wDue = isWriteUnlocked(w) && w.skills.write.isDue;
      // Sibling burying: at most 1 skill per word per session
      if (rDue || wDue) count++;
    }
    return count;
  }

  /**
   * Smart Priority Queue (FSRS v2 + Split Skills + Sibling Burying + Backlog Throttle + Anti-Priming):
   * - Each word enters a session at most ONCE (sibling burying).
   * - New words start with READ first; WRITE unlocks in a later session after READ is recalled.
   * - Priority: Weak/Lapsed -> Lowest FSRS Retrievability (most likely to forget) -> New Read/Write.
   * - Automatically throttles new cards when review backlog or weak bucket is heavy.
   */
  function buildSessionQueue(words, practiceAll) {
    const preset = getPreset();

    if (practiceAll) {
      const limit = Number.isFinite(preset.maxReview) ? preset.maxReview + preset.maxNew : words.length;
      const candidates = words.map((word) => {
        // In free practice, prefer whichever skill has lower stability (weaker skill)
        const rStab = word.skills.read.stability || 0;
        const wStab = word.skills.write.stability || 0;
        let skill = 'read';
        if (canTestWrite(word)) {
          if (Math.abs(rStab - wStab) < 0.5) {
            skill = Math.random() < 0.5 ? 'read' : 'write';
          } else {
            skill = wStab < rStab ? 'write' : 'read';
          }
        }
        return {
          word,
          skill,
          cardType: skill === 'write' ? 'pinyin-to-hanzi' : 'hanzi-to-pinyin',
          isRetry: false,
          practiceOnly: true
        };
      });
      const chosen = spreadOverlappingItems(shuffle(candidates).slice(0, limit));
      return {
        items: chosen,
        deferredCount: Math.max(0, candidates.length - chosen.length),
        newCount: 0,
        reviewCount: chosen.length,
        backlogThrottled: false
      };
    }

    const weakBucket = [];
    const reviewBucket = [];
    const newWriteBucket = [];
    const newReadBucket = [];

    for (const word of words) {
      const r = word.skills.read;
      const w = word.skills.write;
      const rDue = r.isDue;
      const wDue = isWriteUnlocked(word) && w.isDue;

      if (!rDue && !wDue) continue;

      // Sibling burying: choose the single most urgent skill for this word today
      let chosenSkill = null;
      if (rDue && !wDue) {
        chosenSkill = 'read';
      } else if (!rDue && wDue) {
        chosenSkill = 'write';
      } else {
        // Both due: prioritize pendingRetry / weak > due review (lower R) > read before write
        const score = (sk, isWrite) => {
          if (sk.pendingRetry) return 1000 + sk.lapses;
          if (sk.status !== 'new' && sk.lapses > 0 && (sk.intervalDays <= 1 || sk.streak === 0)) {
            return 800 + sk.lapses * 10 + sk.overdueDays;
          }
          if (sk.status !== 'new') {
            return 500 + (1 - (sk.retrievability || 0)) * 200 + sk.overdueDays;
          }
          // Both new: read always precedes write
          return isWrite ? 10 : 20;
        };
        chosenSkill = score(w, true) > score(r, false) ? 'write' : 'read';
      }

      const sk = word.skills[chosenSkill];
      const item = {
        word,
        skill: chosenSkill,
        cardType: chosenSkill === 'write' ? 'pinyin-to-hanzi' : 'hanzi-to-pinyin',
        isRetry: false,
        practiceOnly: false,
        _sk: sk
      };

      if (sk.status === 'new') {
        if (chosenSkill === 'write') newWriteBucket.push(item);
        else newReadBucket.push(item);
      } else if (sk.pendingRetry || (sk.lapses > 0 && (sk.intervalDays <= 1 || sk.streak === 0))) {
        weakBucket.push(item);
      } else {
        reviewBucket.push(item);
      }
    }

    weakBucket.sort(
      (a, b) =>
        (Number(b._sk.pendingRetry) - Number(a._sk.pendingRetry)) ||
        (b._sk.lapses - a._sk.lapses) ||
        (b._sk.overdueDays - a._sk.overdueDays) ||
        (a.word.fileOrder - b.word.fileOrder)
    );

    // Sort normal due reviews by LOWEST FSRS Retrievability first (most at-risk memory!)
    reviewBucket.sort(
      (a, b) =>
        ((a._sk.retrievability || 0) - (b._sk.retrievability || 0)) ||
        (b._sk.overdueDays - a._sk.overdueDays) ||
        (a.word.fileOrder - b.word.fileOrder)
    );

    newReadBucket.sort((a, b) => a.word.fileOrder - b.word.fileOrder);
    newWriteBucket.sort((a, b) => a.word.fileOrder - b.word.fileOrder);

    // Interleave newly unlocked Write cards with new Read cards (prioritizing unlocked Write slightly so words progress evenly)
    const newCombined = [];
    let wi = 0;
    let ri = 0;
    while (wi < newWriteBucket.length || ri < newReadBucket.length) {
      if (wi < newWriteBucket.length) newCombined.push(newWriteBucket[wi++]);
      if (ri < newReadBucket.length) newCombined.push(newReadBucket[ri++]);
    }

    const reviewCandidates = weakBucket.concat(reviewBucket);
    const chosenReviews = Number.isFinite(preset.maxReview)
      ? reviewCandidates.slice(0, preset.maxReview)
      : reviewCandidates;

    // Automatic Backlog Throttling: protect learner from snowballing reviews
    let effectiveMaxNew = preset.maxNew;
    let backlogThrottled = false;
    if (Number.isFinite(preset.maxNew)) {
      if (reviewCandidates.length > preset.maxReview || weakBucket.length >= 10) {
        effectiveMaxNew = 0;
        backlogThrottled = newCombined.length > 0;
      } else if (reviewCandidates.length > Math.floor(preset.maxReview * 0.7) || weakBucket.length >= 6) {
        effectiveMaxNew = Math.max(1, Math.floor(preset.maxNew / 2));
        backlogThrottled = newCombined.length > effectiveMaxNew;
      }
    }

    const chosenNew = Number.isFinite(effectiveMaxNew)
      ? newCombined.slice(0, effectiveMaxNew)
      : newCombined;

    const totalEligible = reviewCandidates.length + newCombined.length;
    const rawBatch = shuffle(chosenReviews.concat(chosenNew));
    const spacedBatch = spreadOverlappingItems(rawBatch).map(({ _sk, ...rest }) => rest);

    return {
      items: spacedBatch,
      deferredCount: Math.max(0, totalEligible - spacedBatch.length),
      newCount: chosenNew.length,
      reviewCount: chosenReviews.length,
      backlogThrottled
    };
  }

  function toast(msg) {
    const host = document.getElementById('toastHost');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s';
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }

  function applyTheme(theme) {
    app.theme = theme;
    localStorage.setItem('hsk_theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    document.getElementById('themeBtn').textContent = theme === 'dark' ? '☀' : '☾';
  }

  // ---- Backend Adapter Calls (works on PC server.py AND Standalone iOS PWA) ----
  function setSyncButtonState(state, title) {
    const btn = document.getElementById('openSyncBtn');
    if (!btn) return;
    btn.classList.remove('synced', 'pending', 'error');
    if (state === 'syncing') {
      btn.textContent = '☁ Đang đồng bộ...';
    } else if (state === 'synced') {
      btn.classList.add('synced');
      btn.textContent = '☁ Đã đồng bộ';
    } else if (state === 'pending') {
      btn.classList.add('pending');
      btn.textContent = '☁ Chờ mạng';
    } else if (state === 'error') {
      btn.classList.add('error');
      btn.textContent = '☁ Lỗi đồng bộ';
    } else {
      btn.textContent = '☁ Đồng bộ';
    }
    if (title) btn.title = title;
  }

  function scheduleBackgroundSync(pushWords = false, { delayMs = 20000, includeReport = false } = {}) {
    if (!app.ghConfigured || !app.ghAutoSync) return;
    app.hasUnsyncedReport = true;
    if (app.syncTimerId) clearTimeout(app.syncTimerId);
    app.syncTimerId = setTimeout(() => {
      app.syncTimerId = null;
      runGitHubSync({ silent: true, pushWords, reloadAfter: false, includeReport });
    }, delayMs);
  }

  function flushBackgroundSync({ includeReport = true } = {}) {
    if (!app.ghConfigured || !app.ghAutoSync) return;
    if (!app.syncTimerId && !app.hasUnsyncedReport) return;
    if (app.syncTimerId) {
      clearTimeout(app.syncTimerId);
      app.syncTimerId = null;
    }
    runGitHubSync({ silent: true, pushWords: false, reloadAfter: false, includeReport });
  }

  async function runGitHubSync({ silent = false, pushWords = false, reloadAfter = true, includeReport = true } = {}) {
    if (app.syncInFlight) {
      app.syncPendingFlush = {
        silent: app.syncPendingFlush ? app.syncPendingFlush.silent && silent : silent,
        pushWords: Boolean((app.syncPendingFlush && app.syncPendingFlush.pushWords) || pushWords),
        reloadAfter: Boolean((app.syncPendingFlush && app.syncPendingFlush.reloadAfter) || reloadAfter),
        includeReport: Boolean((app.syncPendingFlush && app.syncPendingFlush.includeReport) || includeReport)
      };
      return null;
    }
    app.syncInFlight = true;
    setSyncButtonState('syncing', 'Đang đồng bộ 2 chiều với GitHub...');
    try {
      const res = await window.BackendAdapter.syncGitHub({ pushWords, includeReport });
      if (res && res.ok) {
        app.lastSyncError = '';
        if (includeReport) app.hasUnsyncedReport = false;
        const timeStr = res.lastSyncAt
          ? new Date(res.lastSyncAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
          : '';
        setSyncButtonState('synced', `Đã đồng bộ GitHub lúc ${timeStr}`);
        if (!silent) toast(`☁ Đã đồng bộ xong với GitHub (${timeStr})`);
        if (reloadAfter) {
          await loadFromServer(app.practiceAllMode, false, { skipAutoSync: true });
        }
        return res;
      }
      if (res && res.offline) {
        app.lastSyncError = res.message || 'Đang offline';
        setSyncButtonState('pending', res.message);
        if (!silent) toast(res.message);
        return res;
      }
      if (res && res.unconfigured) {
        app.lastSyncError = '';
        setSyncButtonState('idle', 'Bấm để cấu hình đồng bộ GitHub (PC ↔ iPhone)');
        if (!silent) toast(res.message);
        return res;
      }
      const errMsg = (res && (res.error || res.message)) || 'Không rõ lỗi';
      app.lastSyncError = errMsg;
      setSyncButtonState('error', errMsg);
      if (!silent) toast(`Lỗi đồng bộ: ${errMsg}`);
      return res;
    } catch (err) {
      app.lastSyncError = err.message || 'Lỗi kết nối GitHub';
      setSyncButtonState('error', app.lastSyncError);
      if (!silent) toast(`Lỗi đồng bộ GitHub: ${app.lastSyncError}`);
      return null;
    } finally {
      app.syncInFlight = false;
      if (app.syncPendingFlush) {
        const nextOpts = app.syncPendingFlush;
        app.syncPendingFlush = null;
        runGitHubSync(nextOpts);
      }
    }
  }

  async function fetchState() {
    return window.BackendAdapter.getState(app.selectedDeck);
  }

  function rebuildHomophoneIndex(words) {
    const map = new Map();
    for (const w of words) {
      if (!w.pinyin) continue;
      const key = normalizeStrict(w.pinyin);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(w);
    }
    app.homophoneMap = map;
  }

  function getDeckDisplayName(deckId) {
    if (!deckId || deckId === '__ALL__') {
      return app.decks.length > 1 ? `Tất cả (${app.decks.length} bộ)` : (app.decks[0] ? app.decks[0].label : 'HSK 1 3.0');
    }
    const found = app.decks.find((d) => d.id === deckId);
    return found ? found.label : window.BackendAdapter.deckLabel(deckId);
  }

  function renderDeckSelector() {
    const sel = document.getElementById('deckFilterSelect');
    const titleEl = document.getElementById('brandTitle');
    if (!sel) return;
    const decks = app.decks || [];
    const totalWords = decks.reduce((acc, d) => acc + (d.wordCount || 0), 0);

    // Ensure selectedDeck is still valid
    if (app.selectedDeck !== '__ALL__' && !decks.some((d) => d.id === app.selectedDeck)) {
      app.selectedDeck = '__ALL__';
      localStorage.setItem('hsk_selected_deck', app.selectedDeck);
    }

    const opts = [];
    if (decks.length > 1) {
      opts.push(`<option value="__ALL__">📚 Tất cả (${decks.length} bộ · ${totalWords} từ)</option>`);
    }
    for (const d of decks) {
      opts.push(`<option value="${esc(d.id)}">📚 ${esc(d.label)} (${d.wordCount})</option>`);
    }
    if (!opts.length) {
      opts.push('<option value="__ALL__">📚 HSK 1 3.0</option>');
    }
    sel.innerHTML = opts.join('');
    sel.value = decks.length === 1 ? decks[0].id : app.selectedDeck;

    if (titleEl) {
      titleEl.textContent = decks.length === 1 ? decks[0].label : (app.selectedDeck === '__ALL__' ? 'HSK 3.0' : getDeckDisplayName(app.selectedDeck));
    }
  }

  async function syncMissingPinyins(words) {
    const toCache = {};
    words.forEach((w) => {
      if (w.hasManualPinyin) {
        w.pinyin = numberedToMarked(w.pinyin);
        return;
      }
      if (!w.pinyin) {
        const auto = resolvePinyinAuto(w.hanzi);
        if (auto) {
          w.pinyin = auto;
          toCache[w.hanzi] = auto;
        }
      }
    });

    if (Object.keys(toCache).length > 0) {
      try {
        await window.BackendAdapter.cachePinyins(toCache);
      } catch (err) {
        console.warn('Could not cache pinyin:', err);
      }
    }
  }

  async function submitReview(
    hanzi,
    skill,
    rating,
    { isRetry = false, practiceOnly = false, override = false, charStats = null } = {}
  ) {
    try {
      const payload = { hanzi, skill, rating, isRetry, practiceOnly, override, deck: app.selectedDeck };
      if (charStats) payload.charStats = charStats;
      const data = await window.BackendAdapter.submitReview(payload);
      if (!data) return null;
      if (Array.isArray(data.radicals)) {
        app.radicals = data.radicals;
      }
      if (Array.isArray(data.upcoming3Days)) {
        app.upcoming3Days = data.upcoming3Days;
      }
      if (!practiceOnly && data.skills) {
        const w = app.words.find((x) => x.hanzi === hanzi);
        if (w) {
          w.status = data.wordStatus;
          w.isLeech = data.isLeech;
          w.attempts = data.attempts;
          w.correct = data.correct;
          w.forgot = data.forgot;
          w.lapses = data.lapses;
          w.skills = data.skills;
        }
        updateHeaderMeta();
        scheduleBackgroundSync(false);
      }
      return data;
    } catch (err) {
      toast('Lỗi lưu tiến độ.');
    }
    return null;
  }

  async function loadFromServer(practiceAll = false, showToast = false, opts = {}) {
    try {
      const data = await fetchState();
      app.decks = Array.isArray(data.decks) ? data.decks : [];
      if (data.activeDeck) {
        app.selectedDeck = data.activeDeck;
      }
      renderDeckSelector();
      app.words = data.words || [];
      app.radicals = data.radicals || [];
      app.upcoming3Days = data.upcoming3Days || [];
      await syncMissingPinyins(app.words);
      rebuildHomophoneIndex(app.words);

      app.practiceAllMode = practiceAll;
      const plan = buildSessionQueue(app.words, practiceAll);
      app.queue = plan.items;
      app.deferredCount = plan.deferredCount;
      app.backlogThrottled = plan.backlogThrottled;
      app.sessionNewCount = plan.newCount;
      app.sessionReviewCount = plan.reviewCount;
      app.index = 0;
      app.doneInSession = 0;
      app.rememberedInSession = 0;
      app.hardInSession = 0;
      app.forgotInSession = 0;

      if (app.queue.length > 0) {
        startSessionTimer();
      } else {
        stopSessionTimer();
        app.elapsedSec = 0;
        app.softCapReached = false;
        updateTimerUI();
      }

      updateHeaderMeta();
      renderCard();

      if (showToast) {
        toast(`Đã đồng bộ ${app.words.length} từ (${getDeckDisplayName(app.selectedDeck)})`);
      } else if (plan.backlogThrottled) {
        toast('Đang có nhiều thẻ đến hạn — tạm giảm từ mới để ưu tiên ôn tập.');
      }

      if (!opts.skipAutoSync && app.ghConfigured && app.ghAutoSync && showToast) {
        scheduleBackgroundSync(false);
      }
    } catch (err) {
      renderServerError();
    }
  }

  function updateHeaderMeta() {
    const total = app.words.length;
    const due = countEligibleDueSkills(app.words);
    const mastered = app.words.filter((w) => w.status === 'mastered').length;
    const modeNote = app.practiceAllMode
      ? ' · Luyện tự do (không đổi lịch SRS)'
      : app.deferredCount > 0
      ? ` · Để buổi sau: ${app.deferredCount}`
      : '';
    document.getElementById('headerMeta').textContent =
      `Đến hạn: ${due} · Đã nắm (Đọc+Viết): ${mastered}/${total}${modeNote}`;
  }

  function renderServerError() {
    document.getElementById('headerMeta').textContent = 'Chưa chạy local server';
    document.getElementById('cardStage').innerHTML = `
      <div class="center-state">
        <h2>Không kết nối được server cục bộ</h2>
        <p class="muted">Hãy chạy file <code>E:\\HSK\\start.bat</code> để app tự động đọc <code>HSK 1 3.0.md</code> và lưu thống kê vào <code>progress.json</code>.</p>
        <div class="action-row" style="margin-top:16px">
          <button type="button" class="btn primary" id="retryBtn">Thử kết nối lại</button>
        </div>
      </div>
    `;
    document.getElementById('retryBtn').addEventListener('click', () => loadFromServer(false));
  }

  function statusBadge(status) {
    if (status === 'mastered') return '<span class="pill mastered">Đã nắm vững</span>';
    if (status === 'learning') return '<span class="pill learning">Đang học</span>';
    return '<span class="pill new">Chưa học</span>';
  }

  function formatNextReview(sk) {
    if (!sk) return '—';
    if (sk.status === 'new') return 'Chưa học';
    if (sk.pendingRetry) return 'Ôn lại trong phiên';
    const iso = sk.nextReviewAt;
    if (!iso) return 'Đến hạn ngay';
    const dt = new Date(iso);
    const now = new Date();
    if (isNaN(dt.getTime()) || dt <= now) return 'Đến hạn ngay';
    const interval = sk.intervalDays || Math.max(1, Math.round((dt - now) / 86400000));
    const dateStr = dt.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
    if (interval === 1) return `Ngày mai (${dateStr})`;
    return `+${interval} ngày (${dateStr})`;
  }

  function cleanupWriter() {
    app.activeWriter = null;
  }

  function currentEntry() {
    if (app.index >= app.queue.length) return null;
    return app.queue[app.index];
  }

  function advanceNext() {
    app.index++;
    renderCard();
  }

  function requeueForgotten(entry) {
    if (app.queue.length >= 200) return false;
    // Avoid duplicating if already queued ahead for this exact word+skill
    const existsAhead = app.queue
      .slice(app.index + 1)
      .some((it) => it.word.hanzi === entry.word.hanzi && it.skill === entry.skill && it.isRetry);
    if (existsAhead) return false;

    const remainingAfter = app.queue.length - (app.index + 1);
    const insertAt = remainingAfter >= 3 ? app.index + 4 : app.queue.length;
    app.queue.splice(insertAt, 0, {
      word: entry.word,
      skill: entry.skill,
      cardType: entry.cardType,
      isRetry: true,
      practiceOnly: entry.practiceOnly
    });
    return true;
  }

  function removeQueuedRetry(entry) {
    for (let i = app.index + 1; i < app.queue.length; i++) {
      const it = app.queue[i];
      if (it.word.hanzi === entry.word.hanzi && it.skill === entry.skill && it.isRetry) {
        app.queue.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  function adjustSessionCounts(oldRating, newRating) {
    const dec = (r) => {
      if (r === 1) app.forgotInSession = Math.max(0, app.forgotInSession - 1);
      else if (r === 2) {
        app.rememberedInSession = Math.max(0, app.rememberedInSession - 1);
        app.hardInSession = Math.max(0, app.hardInSession - 1);
      } else if (r === 3 || r === 4) {
        app.rememberedInSession = Math.max(0, app.rememberedInSession - 1);
      }
    };
    const inc = (r) => {
      if (r === 1) app.forgotInSession++;
      else if (r === 2) {
        app.rememberedInSession++;
        app.hardInSession++;
      } else if (r === 3 || r === 4) {
        app.rememberedInSession++;
      }
    };
    if (oldRating) dec(oldRating);
    if (newRating) inc(newRating);
  }

  function renderCardHeaderBadges(entry) {
    const sk = entry.word.skills[entry.skill];
    const skillTag =
      entry.skill === 'write'
        ? '<span class="pill skill-write">Viết</span>'
        : '<span class="pill skill-read">Đọc</span>';
    const deckTag =
      app.decks.length > 1 && app.selectedDeck === '__ALL__' && entry.word.deck
        ? `<span class="pill">${esc(window.BackendAdapter.deckLabel(entry.word.deck))}</span>`
        : '';
    const retryTag = entry.isRetry ? '<span class="pill due">Ôn lại trong phiên</span>' : '';
    const practiceTag = entry.practiceOnly ? '<span class="pill">Luyện tự do</span>' : '';
    const leechTag = entry.word.isLeech
      ? '<span class="pill leech" title="Từ hay quên — nên ghi chú bộ thủ hoặc đặt câu">⚠ Hay quên</span>'
      : '';
    return `<div class="badge-group">${skillTag}${deckTag}${statusBadge(sk.status)}${retryTag}${practiceTag}${leechTag}</div>`;
  }

  function buildRatingAdjustBar(activeRating, practiceOnly) {
    if (practiceOnly) return '';
    const buttons = [1, 2, 3, 4]
      .map((r) => {
        const meta = RATING_META[r];
        const active = r === activeRating ? 'active' : '';
        return `<button type="button" class="rate-chip ${meta.cls} ${active}" data-rate="${r}" title="Đổi đánh giá sang ${meta.label} (phím ${r})">${meta.short}</button>`;
      })
      .join('');
    return `
      <div class="rating-bar" id="ratingAdjustBar">
        <span class="rating-label">Điều chỉnh FSRS:</span>
        <div class="rating-chips">${buttons}</div>
      </div>
    `;
  }

  function formatFsrsMeta(res, skillRecord, practiceOnly) {
    if (practiceOnly) {
      return 'Chế độ Luyện tự do — không thay đổi lịch FSRS.';
    }
    if (!skillRecord) return '';
    const nextText = formatNextReview(skillRecord);
    const stab = skillRecord.stability ? `S=${Number(skillRecord.stability).toFixed(1)}d` : '';
    const diff = skillRecord.difficulty ? `D=${Number(skillRecord.difficulty).toFixed(1)}` : '';
    const metaBits = [
      `Chuỗi: ${skillRecord.streak}`,
      `Lịch ôn: ${nextText}`,
      stab && diff ? `FSRS (${stab}, ${diff})` : ''
    ].filter(Boolean);
    return metaBits.join(' · ');
  }

  function findRelatedWordsByRadical(rad, excludeHanzi) {
    if (!rad) return [];
    const entry = app.radicals.find((r) => r.radical === rad);
    if (!entry || !Array.isArray(entry.wordsInDeck)) return [];
    return entry.wordsInDeck.filter((w) => w !== excludeHanzi).slice(0, 6);
  }

  function getCharRadicalList(info) {
    if (!info) return [];
    if (Array.isArray(info.radicals) && info.radicals.length) return info.radicals;
    if (info.radical) {
      return [
        {
          radical: info.radical,
          name: info.radicalName || '',
          meaning: info.radicalMeaning || '',
          isPrimary: true
        }
      ];
    }
    return [];
  }

  function buildRadicalBreakdownHtml(word, charStatsList = null) {
    const items = (word.charRadicals || []).filter((c) => getCharRadicalList(c).length > 0);
    if (!items.length) return '';

    const rows = items
      .map((info, idx) => {
        const radList = getCharRadicalList(info);
        const st = Array.isArray(charStatsList) ? charStatsList[idx] : null;

        let diagHtml = '';
        if (st && st.touched) {
          if (st.radicalMistakes > 0) {
            diagHtml = `<span class="rad-diag bad">Sai ${st.radicalMistakes} nét bộ chính</span>`;
          } else if (st.completed && st.otherMistakes > 0) {
            diagHtml = `<span class="rad-diag ok">Đúng bộ chính · sai ${st.otherMistakes} nét khác</span>`;
          } else if (st.completed) {
            diagHtml = `<span class="rad-diag ok">✓ Chuẩn nét</span>`;
          } else {
            diagHtml = `<span class="rad-diag warn">Chưa hoàn thành</span>`;
          }
        }

        const badgesHtml = radList
          .map((r) => {
            const cls = r.isPrimary ? 'rad-badge primary' : 'rad-badge secondary';
            const title = r.isPrimary
              ? 'Bộ thủ chính (tô màu đỏ trên khung chữ)'
              : 'Bộ thủ cấu thành phụ';
            const meaningText = r.meaning ? `<span class="rad-badge-meaning">· ${esc(r.meaning)}</span>` : '';
            return `
              <span class="${cls}" title="${title}">
                <span class="rad-sym">${esc(r.radical)}</span>
                <span>${esc(r.name || r.radical)}</span>
                ${meaningText}
              </span>
            `;
          })
          .join('');

        const partsHtml = info.parts
          ? `<span class="rad-parts">${esc(info.parts)}${info.structure ? ` · ${esc(info.structure)}` : ''}</span>`
          : '';

        const relatedBlocks = [];
        for (const r of radList) {
          const rel = findRelatedWordsByRadical(r.radical, word.hanzi);
          if (rel.length) {
            const symCls = r.isPrimary ? 'rad-accent' : 'rad-sec-accent';
            relatedBlocks.push(
              `<div class="rad-related">Cùng bộ <strong class="${symCls}">${esc(r.radical)}</strong>: ${rel.map((w) => `<span>${esc(w)}</span>`).join(' ')}</div>`
            );
          }
          if (relatedBlocks.length >= 2) break;
        }

        return `
          <div class="rad-row" data-rad-char-idx="${idx}">
            <div class="rad-row-top">
              <span class="rad-char">${esc(info.char)}</span>
              <div class="rad-badges-wrap">${badgesHtml}</div>
              ${diagHtml}
            </div>
            ${partsHtml ? `<div class="rad-row-mid">Cấu tạo: ${partsHtml}</div>` : ''}
            ${relatedBlocks.join('')}
          </div>
        `;
      })
      .join('');

    return `
      <div class="radical-card">
        <div class="radical-card-head">
          <span class="rad-legend-dot"></span>
          <span>Phân tích Bộ thủ (đỏ = bộ chính tô trên khung viết · xanh = bộ cấu thành khác)</span>
        </div>
        <div class="radical-list">${rows}</div>
      </div>
    `;
  }

  function buildCompactRadicalLine(word) {
    const items = (word.charRadicals || []).filter((c) => getCharRadicalList(c).length > 0);
    if (!items.length) return '';
    const bits = items.map((info) => {
      const radList = getCharRadicalList(info);
      const parts = radList.map((r) => {
        const cls = r.isPrimary ? 'rad-accent' : 'rad-sec-accent';
        return `<span class="${cls}">${esc(r.radical)}</span> (${esc(r.name || r.radical)})`;
      });
      return `<strong>${esc(info.char)}</strong>: ${parts.join(' + ')}`;
    });
    return `<div class="feedback-rad-line">Bộ thủ: ${bits.join(' · ')}</div>`;
  }

  // ---- Main Card Renderer ----
  function renderCard() {
    cleanupWriter();
    app.currentResolved = false;
    app.currentRating = null;
    app.currentRetryInserted = false;
    app.currentCardShownAt = performance.now();

    const entry = currentEntry();
    const pill = document.getElementById('sessionModePill');
    const counter = document.getElementById('sessionCounter');
    const bar = document.getElementById('sessionProgressFill');

    if (!app.words.length) {
      pill.textContent = 'Chưa có từ';
      counter.textContent = '0 / 0';
      bar.style.width = '0%';
      const isPwa = window.BackendAdapter.getMode() === 'pwa';
      document.getElementById('cardStage').innerHTML = isPwa
        ? `
        <div class="center-state">
          <h2>Kết nối kho dữ liệu riêng tư</h2>
          <p class="muted">App trên GitHub Pages chỉ chứa giao diện (không công khai từ vựng cá nhân). Hãy bấm <strong>☁ Đồng bộ GitHub</strong> để kéo bộ từ &amp; tiến độ FSRS từ Private Repo của bạn.</p>
          <div class="action-row" style="margin-top:16px">
            <button type="button" class="btn primary" id="emptyOpenSyncBtn">☁ Kết nối Private Repo</button>
            <button type="button" class="btn secondary" id="emptyEditWordsBtn">✎ Tự nhập từ ngay</button>
          </div>
        </div>
      `
        : `
        <div class="center-state">
          <h2>File HSK 1 3.0.md đang trống</h2>
          <p class="muted">Hãy thêm các từ tiếng Trung vào <code>E:\\HSK\\HSK 1 3.0.md</code> (hỗ trợ <code>Chữ Hán</code>, <code>Chữ Hán：pinyin</code> hoặc <code>Chữ Hán：pinyin：nghĩa</code>) rồi bấm Tải lại.</p>
          <div class="action-row" style="margin-top:14px">
            <button type="button" class="btn primary" id="emptyReloadBtn">↻ Tải lại .md</button>
          </div>
        </div>
      `;
      const reloadBtn = document.getElementById('emptyReloadBtn');
      if (reloadBtn) reloadBtn.addEventListener('click', () => loadFromServer(false, true));
      const openSyncBtn = document.getElementById('emptyOpenSyncBtn');
      if (openSyncBtn) {
        openSyncBtn.addEventListener('click', () => {
          app.syncTab = 'github';
          renderSyncModal();
          document.getElementById('syncModal').classList.remove('hidden');
        });
      }
      const editWordsBtn = document.getElementById('emptyEditWordsBtn');
      if (editWordsBtn) {
        editWordsBtn.addEventListener('click', () => {
          app.syncTab = 'words';
          renderSyncModal();
          document.getElementById('syncModal').classList.remove('hidden');
        });
      }
      return;
    }

    if (!entry) {
      stopSessionTimer();
      pill.textContent = 'Hoàn thành';
      counter.textContent = `${app.queue.length} / ${app.queue.length}`;
      bar.style.width = '100%';
      if (app.doneInSession > 0) {
        flushBackgroundSync({ includeReport: true });
      }
      renderDoneState();
      return;
    }

    const total = app.queue.length;
    counter.textContent = `${app.index + 1} / ${total}`;
    bar.style.width = `${Math.round((app.index / total) * 100)}%`;

    if (entry.cardType === 'hanzi-to-pinyin') {
      pill.textContent = entry.practiceOnly ? 'Luyện tự do · Đọc Pinyin' : 'Chữ Trung → Gõ Pinyin';
      renderHanziToPinyinCard(entry);
    } else {
      pill.textContent = entry.practiceOnly ? 'Luyện tự do · Viết Chữ' : 'Pinyin → Viết Chữ Trung';
      renderPinyinToHanziCard(entry);
    }
  }

  // ---- Shared Rating Override Binder ----
  function wireRatingAdjustBar(entry, onUpdated) {
    const bar = document.getElementById('ratingAdjustBar');
    if (!bar) return;
    bar.querySelectorAll('[data-rate]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const newRating = parseInt(btn.dataset.rate, 10);
        if (!newRating || newRating === app.currentRating) return;
        const oldRating = app.currentRating;
        app.currentRating = newRating;
        adjustSessionCounts(oldRating, newRating);

        if (newRating === 1 && oldRating !== 1) {
          requeueForgotten(entry);
          app.currentRetryInserted = true;
        } else if (newRating !== 1 && oldRating === 1) {
          removeQueuedRetry(entry);
          app.currentRetryInserted = false;
        }

        const res = await submitReview(entry.word.hanzi, entry.skill, newRating, {
          isRetry: entry.isRetry,
          practiceOnly: entry.practiceOnly,
          override: true
        });
        const counter = document.getElementById('sessionCounter');
        if (counter) counter.textContent = `${app.index + 1} / ${app.queue.length}`;
        onUpdated(newRating, res);
      });
    });
  }

  function getHomophones(word) {
    if (!word || !word.pinyin) return [];
    const targetExact = normalizeStrict(word.pinyin);
    if (!targetExact) return [];
    const bucket = app.homophoneMap.get(targetExact);
    if (!bucket || bucket.length <= 1) return [];
    return bucket.filter((w) => w.hanzi !== word.hanzi);
  }

  async function ensureWordMeaning(word) {
    if (!word) return '';
    if (word.meaning && word.meaning.trim()) return word.meaning.trim();
    try {
      const data = await window.BackendAdapter.lookupMeaning(word.hanzi);
      if (data && data.meaning) {
        word.meaning = data.meaning;
        return data.meaning;
      }
    } catch (err) {
      console.warn('Could not lookup meaning:', err);
    }
    return '';
  }

  function wireMeaningToggle(word, isHomophone) {
    const btn = document.getElementById('cardMeaningBtn');
    const box = document.getElementById('cardMeaningBox');
    if (!btn || !box) return;

    let visible = false;
    let loading = false;

    const idleLabel = isHomophone ? '👁 Đồng âm · Hiện nghĩa' : '👁 Hiện nghĩa';
    btn.textContent = idleLabel;

    async function toggle() {
      if (loading) return;
      visible = !visible;
      if (!visible) {
        box.classList.add('hidden');
        btn.classList.remove('active');
        btn.textContent = idleLabel;
        return;
      }

      btn.classList.add('active');
      btn.textContent = '👁 Ẩn nghĩa';
      box.classList.remove('hidden');

      if (word.meaning && word.meaning.trim()) {
        box.innerHTML = `<span class="meaning-label">Nghĩa:</span> <strong>${esc(word.meaning)}</strong>`;
        return;
      }

      loading = true;
      box.innerHTML = '<span class="muted">Đang tra nghĩa Tiếng Việt...</span>';
      const fetched = await ensureWordMeaning(word);
      loading = false;

      if (!visible) return;
      if (fetched) {
        box.innerHTML = `<span class="meaning-label">Nghĩa:</span> <strong>${esc(fetched)}</strong>`;
      } else {
        box.innerHTML =
          '<span class="muted">Chưa có nghĩa — bạn có thể thêm <code>' +
          esc(word.hanzi) +
          ' | nghĩa</code> vào HSK 1 3.0.md</span>';
      }
    }

    btn.addEventListener('click', toggle);
  }

  // ---- CARD TYPE 1: CHỮ TRUNG -> GÕ PINYIN (READ SKILL) ----
  function renderHanziToPinyinCard(entry) {
    const { word } = entry;
    const stage = document.getElementById('cardStage');

    stage.innerHTML = `
      <div class="card-head">
        ${renderCardHeaderBadges(entry)}
        <div class="card-head-actions">
          <button type="button" class="btn ghost sm meaning-toggle-btn" id="cardMeaningBtn" title="Bật/tắt nghĩa Tiếng Việt (phím M)">👁 Hiện nghĩa</button>
          <button type="button" class="icon-btn" id="cardSpeakBtn" title="Nghe phát âm (R)">🔊</button>
        </div>
      </div>

      <div class="prompt-center">
        <div class="hanzi-hero">${esc(word.hanzi)}</div>
        <div class="meaning-prompt hidden" id="cardMeaningBox"></div>
        <div class="prompt-sub">
          ${app.strictTone ? 'Gõ Pinyin có dấu hoặc số thanh điệu (VD: ni3 hao3 · chấp nhận u hoặc v cho ü)' : 'Gõ Pinyin (không bắt buộc thanh điệu)'}
        </div>
      </div>

      <form id="pinyinForm" class="typing-form">
        <input type="text" id="pinyinInput" class="pinyin-input" placeholder="Nhập Pinyin..." autocomplete="off" spellcheck="false" />
        <div class="live-preview" id="livePreview"></div>
        <div class="action-row" id="typingActions">
          <button type="submit" class="btn primary lg" id="checkPinyinBtn">Kiểm tra</button>
          <button type="button" class="btn danger lg" id="forgotPinyinBtn">Không nhớ</button>
        </div>
      </form>

      <div id="cardResult"></div>
    `;

    const input = document.getElementById('pinyinInput');
    const preview = document.getElementById('livePreview');
    const form = document.getElementById('pinyinForm');
    const forgotBtn = document.getElementById('forgotPinyinBtn');

    document.getElementById('cardSpeakBtn').addEventListener('click', () => speak(word.hanzi));
    wireMeaningToggle(word, false);

    input.focus();
    input.addEventListener('input', () => {
      preview.innerHTML = renderColoredPinyin(input.value);
    });

    function paintFeedback(rating, res, detailNote) {
      const skRec = res ? res.skillRecord : null;
      const metaLine = formatFsrsMeta(res, skRec, entry.practiceOnly);
      const meaningHtml = word.meaning ? `<div class="feedback-meaning">Nghĩa: <strong>${esc(word.meaning)}</strong></div>` : '';
      const boxCls = rating === 1 ? 'bad' : rating === 2 ? 'warn' : 'ok';

      let headline = '✓ Chính xác!';
      if (rating === 4) headline = '✓ Rất nhanh & chính xác! (Dễ)';
      else if (rating === 3) headline = '✓ Chính xác! (Tốt)';
      else if (rating === 2) headline = '✓ Đúng nhưng còn ngập ngừng (Khó)';
      else headline = detailNote || '✗ Chưa nhớ — sẽ ôn lại trong phiên này';

      const resEl = document.getElementById('cardResult');
      resEl.innerHTML = `
        <div class="feedback ${boxCls}">
          <div class="feedback-title">${esc(headline)}</div>
          ${detailNote && rating >= 2 ? `<div class="feedback-note">${esc(detailNote)}</div>` : ''}
          <div class="feedback-answer">${renderColoredPinyin(word.pinyin || '(Chưa có Pinyin — kiểm tra mạng)')}</div>
          ${meaningHtml}
          ${buildCompactRadicalLine(word)}
          <div class="feedback-sub">${esc(metaLine)}</div>
        </div>
        ${buildRatingAdjustBar(rating, entry.practiceOnly)}
        <div class="next-wrap">
          <button type="button" class="btn primary lg" id="nextCardBtn">Tiếp theo → (Enter)</button>
        </div>
      `;

      wireRatingAdjustBar(entry, (newR, newRes) => {
        paintFeedback(newR, newRes, newR === 1 ? 'Đã chuyển sang Không nhớ — sẽ ôn lại trong phiên này' : '');
      });

      const nextBtn = document.getElementById('nextCardBtn');
      nextBtn.addEventListener('click', advanceNext);
      nextBtn.focus();
    }

    async function resolve(rating, detailNote) {
      if (app.currentResolved) return;
      app.currentResolved = true;
      app.currentRating = rating;
      input.disabled = true;
      document.getElementById('typingActions').classList.add('hidden');

      speak(word.hanzi);
      app.doneInSession++;
      adjustSessionCounts(null, rating);

      if (rating === 1) {
        app.currentRetryInserted = requeueForgotten(entry);
      }

      const res = await submitReview(word.hanzi, entry.skill, rating, {
        isRetry: entry.isRetry,
        practiceOnly: entry.practiceOnly
      });

      const counter = document.getElementById('sessionCounter');
      if (counter) counter.textContent = `${app.index + 1} / ${app.queue.length}`;

      paintFeedback(rating, res, detailNote);
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (app.currentResolved) return;
      const val = input.value.trim();
      if (!val) return;
      if (!word.pinyin) {
        toast('Từ này chưa có Pinyin (đang offline). Hãy kết nối mạng 1 lần để tự tra.');
        return;
      }

      const elapsedSec = (performance.now() - app.currentCardShownAt) / 1000;
      const cmp = comparePinyin(val, word.pinyin, app.strictTone, word.hanzi);

      if (!cmp.ok) {
        resolve(1, `✗ Chưa đúng (bạn gõ: ${val}) — sẽ ôn lại trong phiên này`);
        return;
      }

      // Response-time aware FSRS grading: > 12s hesitation -> Hard (2), else Good (3)
      let rating = 3;
      const notes = [];
      if (cmp.uForUmlaut) notes.push('Chấp nhận gõ u thay cho ü (gõ chuẩn: v → ü)');
      if (cmp.tolerant) notes.push('Chấp nhận biến điệu / thanh nhẹ hợp lệ');
      if (elapsedSec > 12 && !entry.isRetry) {
        rating = 2;
        notes.push(`Phản hồi chậm (${Math.round(elapsedSec)}s) → xếp mức Khó`);
      }
      resolve(rating, notes.join(' · '));
    });

    forgotBtn.addEventListener('click', () => resolve(1, 'Đã đánh dấu Không nhớ — sẽ ôn lại trong phiên này'));
  }

  // ---- CARD TYPE 2: PINYIN -> VIẾT CHỮ TRUNG BẰNG CHUỘT (WRITE SKILL) ----
  function renderPinyinToHanziCard(entry) {
    const { word } = entry;
    const chars = extractHanziChars(word.hanzi);
    const stage = document.getElementById('cardStage');
    const homophones = getHomophones(word);
    const isHomophone = homophones.length > 0;

    stage.innerHTML = `
      <div class="card-head">
        ${renderCardHeaderBadges(entry)}
        <div class="card-head-actions">
          <button type="button" class="btn ghost sm meaning-toggle-btn ${isHomophone ? 'homophone-hint' : ''}" id="cardMeaningBtn" title="Bật/tắt nghĩa Tiếng Việt để phân biệt từ đồng âm (phím M)">👁 ${isHomophone ? 'Đồng âm · Hiện nghĩa' : 'Hiện nghĩa'}</button>
          <button type="button" class="icon-btn" id="cardSpeakBtn" title="Nghe phát âm (R)">🔊</button>
        </div>
      </div>

      <div class="prompt-center" style="margin-bottom: 14px;">
        <div class="pinyin-hero">${renderColoredPinyin(word.pinyin)}</div>
        <div class="meaning-prompt hidden" id="cardMeaningBox"></div>
        <div class="prompt-sub">Dùng chuột viết lại chữ Hán (${chars.length} chữ) trên khung 田字格${isHomophone ? ' · Có từ đồng âm, bấm Hiện nghĩa nếu cần phân biệt' : ''}</div>
      </div>

      <div class="writer-area">
        <div class="char-slots" id="charSlots">
          ${chars
            .map(
              (_, i) =>
                `<button type="button" class="char-slot ${i === 0 ? 'active' : ''}" data-slot="${i}" title="Chữ thứ ${i + 1}">?</button>`
            )
            .join('')}
        </div>

        <div class="tianzi-box" id="tianziBox"></div>
        <div class="writer-status" id="writerStatus">Viết nét đầu tiên (sai 2 lần sẽ tự nháy gợi ý nét)</div>

        <div class="action-row" id="writingActions">
          <button type="button" class="btn secondary hidden" id="fallbackClearBtn">✕ Xóa nét</button>
          <button type="button" class="btn primary hidden" id="fallbackDoneBtn">✓ Đã viết xong</button>
          <button type="button" class="btn danger" id="forgotWriteBtn">Không nhớ</button>
        </div>

        <div class="action-row hidden" id="revealAnimControls">
          <button type="button" class="btn secondary sm" id="replayStrokeBtn">▶ Xem lại thứ tự nét</button>
          <button type="button" class="btn secondary sm" id="tracePracticeBtn">✍ Viết lại 1 lần để nhớ</button>
        </div>
      </div>

      <div id="cardResult"></div>
    `;

    document.getElementById('cardSpeakBtn').addEventListener('click', () => speak(word.hanzi));
    wireMeaningToggle(word, isHomophone);
    // Auto-speak audio cue on writing card to strengthen Sound + Pinyin -> Character binding
    setTimeout(() => {
      if (currentEntry() === entry && !app.currentResolved) speak(word.hanzi);
    }, 180);

    const box = document.getElementById('tianziBox');
    const statusEl = document.getElementById('writerStatus');
    const slotBtns = Array.from(document.querySelectorAll('#charSlots .char-slot'));
    const forgotBtn = document.getElementById('forgotWriteBtn');
    const fallbackClearBtn = document.getElementById('fallbackClearBtn');
    const fallbackDoneBtn = document.getElementById('fallbackDoneBtn');
    const replayStrokeBtn = document.getElementById('replayStrokeBtn');
    const tracePracticeBtn = document.getElementById('tracePracticeBtn');

    let activeCharIdx = 0;
    let totalMistakes = 0;
    let totalStrokes = 0;
    let hintsTriggered = 0;
    let completedChars = new Set();
    let writerInstance = null;
    let isFallback = false;
    const charStatsList = chars.map((ch) => ({
      char: ch,
      completed: false,
      touched: false,
      radicalMistakes: 0,
      otherMistakes: 0,
      hints: 0
    }));

    function getColors() {
      const dark = app.theme === 'dark';
      return {
        stroke: dark ? '#f4f4f5' : '#18181b',
        outline: dark ? '#3f3f46' : '#d4d4d8',
        highlight: '#2563eb',
        drawing: dark ? '#60a5fa' : '#18181b',
        radical: dark ? '#fb7185' : '#e11d48'
      };
    }

    function updateSlots(revealedAll = false) {
      slotBtns.forEach((btn, i) => {
        btn.classList.toggle('active', i === activeCharIdx);
        if (completedChars.has(i)) {
          btn.textContent = chars[i];
          btn.classList.add('done');
          btn.classList.remove('revealed');
        } else if (revealedAll) {
          btn.textContent = chars[i];
          btn.classList.add('revealed');
        } else {
          btn.textContent = '?';
          btn.classList.remove('done', 'revealed');
        }
      });
    }

    function mountOfflineCanvas(ch, revealMode = false) {
      isFallback = true;
      writerInstance = null;
      box.innerHTML = '';

      if (revealMode) {
        const div = document.createElement('div');
        div.style.cssText =
          'position:absolute;inset:0;display:grid;place-items:center;font-family:var(--font-hanzi);font-size:170px;color:var(--text);';
        div.textContent = ch;
        box.appendChild(div);
        statusEl.textContent = 'Chế độ offline — hiển thị mặt chữ mẫu.';
        return;
      }

      fallbackClearBtn.classList.remove('hidden');
      fallbackDoneBtn.classList.remove('hidden');

      const size = box.clientWidth || 260;
      const canvas = document.createElement('canvas');
      const dpr = window.devicePixelRatio || 1;
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      canvas.style.cssText = `width:${size}px;height:${size}px;cursor:crosshair;display:block;`;
      box.appendChild(canvas);

      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 7;

      let drawing = false;
      const pos = (e) => {
        const r = canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      };
      canvas.addEventListener('pointerdown', (e) => {
        drawing = true;
        canvas.setPointerCapture(e.pointerId);
        const p = pos(e);
        ctx.strokeStyle = getColors().stroke;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!drawing) return;
        const p = pos(e);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      });
      canvas.addEventListener('pointerup', () => {
        drawing = false;
      });

      fallbackClearBtn.onclick = () => ctx.clearRect(0, 0, size, size);
      fallbackDoneBtn.onclick = () => {
        completedChars.add(activeCharIdx);
        charStatsList[activeCharIdx].completed = true;
        charStatsList[activeCharIdx].touched = true;
        updateSlots(false);
        if (activeCharIdx < chars.length - 1) {
          loadCharQuiz(activeCharIdx + 1);
        } else {
          finishWriting(true);
        }
      };

      statusEl.textContent = 'Đang ở bảng vẽ tự do (offline) — tự viết rồi bấm "Đã viết xong" hoặc "Không nhớ".';
    }

    function loadCharQuiz(idx) {
      activeCharIdx = idx;
      updateSlots(false);
      box.innerHTML = '';
      writerInstance = null;
      isFallback = false;
      fallbackClearBtn.classList.add('hidden');
      fallbackDoneBtn.classList.add('hidden');

      const ch = chars[idx];
      if (typeof window.HanziWriter === 'undefined') {
        mountOfflineCanvas(ch, false);
        return;
      }

      const size = box.clientWidth || 260;
      const colors = getColors();
      statusEl.textContent = `Đang chuẩn bị khung viết cho chữ thứ ${idx + 1}/${chars.length}...`;

      try {
        writerInstance = window.HanziWriter.create(box, ch, {
          width: size,
          height: size,
          padding: 14,
          showOutline: false,
          showCharacter: false,
          strokeColor: colors.stroke,
          outlineColor: colors.outline,
          highlightColor: colors.highlight,
          drawingColor: colors.drawing,
          drawingWidth: 18,
          onLoadCharDataSuccess: (charData) => {
            if (app.currentResolved) return;
            if (charData && Array.isArray(charData.strokes)) {
              totalStrokes += charData.strokes.length;
            }
            const radStrokeSet = new Set((charData && charData.radStrokes) || []);
            const hintedStrokes = new Set();
            charStatsList[idx].touched = true;
            statusEl.textContent = `Hãy viết chữ thứ ${idx + 1}/${chars.length} (sai 2 lần sẽ nháy gợi ý 1 nét)`;
            writerInstance.quiz({
              showHintAfterMisses: 2,
              highlightOnComplete: true,
              onMistake: (strokeData) => {
                totalMistakes++;
                if (strokeData && radStrokeSet.has(strokeData.strokeNum)) {
                  charStatsList[idx].radicalMistakes++;
                } else {
                  charStatsList[idx].otherMistakes++;
                }
                // Track unique strokes where hint was triggered (showHintAfterMisses === 2)
                if (strokeData && strokeData.mistakesOnStroke >= 2 && !hintedStrokes.has(strokeData.strokeNum)) {
                  hintedStrokes.add(strokeData.strokeNum);
                  hintsTriggered++;
                  charStatsList[idx].hints++;
                }
                statusEl.textContent = `Chưa đúng nét (gợi ý đã dùng: ${hintsTriggered}) — thử lại`;
              },
              onCorrectStroke: (data) => {
                statusEl.textContent = `Đúng nét! Còn ${data.strokesRemaining} nét.`;
              },
              onComplete: () => {
                completedChars.add(idx);
                charStatsList[idx].completed = true;
                updateSlots(false);
                if (idx < chars.length - 1) {
                  statusEl.textContent = `Xong chữ "${ch}"! Sang chữ tiếp theo...`;
                  setTimeout(() => {
                    if (!app.currentResolved) loadCharQuiz(idx + 1);
                  }, 480);
                } else {
                  finishWriting(true);
                }
              }
            });
          },
          onLoadCharDataError: () => {
            mountOfflineCanvas(ch, false);
          }
        });
        app.activeWriter = writerInstance;
      } catch (_) {
        mountOfflineCanvas(ch, false);
      }
    }

    function showRadicalHighlight(idx) {
      activeCharIdx = idx;
      updateSlots(true);
      box.innerHTML = '';
      writerInstance = null;

      const ch = chars[idx];
      if (typeof window.HanziWriter === 'undefined') {
        mountOfflineCanvas(ch, true);
        return;
      }

      const size = box.clientWidth || 260;
      const colors = getColors();
      const radMeta = (word.charRadicals || [])[idx];
      try {
        writerInstance = window.HanziWriter.create(box, ch, {
          width: size,
          height: size,
          padding: 14,
          showOutline: false,
          showCharacter: true,
          strokeColor: colors.stroke,
          radicalColor: colors.radical,
          onLoadCharDataSuccess: () => {
            const radList = getCharRadicalList(radMeta);
            if (radList.length > 1) {
              const primary = radList[0];
              const others = radList.slice(1).map((r) => `${r.radical} (${r.name})`).join(' + ');
              statusEl.textContent = `Chữ "${ch}" — bộ chính ${primary.radical} (${primary.name}, tô đỏ) + ${others}.`;
            } else if (radMeta && radMeta.radical) {
              statusEl.textContent = `Chữ "${ch}" — nét màu đỏ là bộ ${radMeta.radical} (${radMeta.radicalName}: ${radMeta.radicalMeaning}).`;
            } else {
              statusEl.textContent = `Chữ "${ch}" — bấm vào từng ô chữ phía trên để xem lại thứ tự nét.`;
            }
          },
          onLoadCharDataError: () => mountOfflineCanvas(ch, true)
        });
        app.activeWriter = writerInstance;
      } catch (_) {
        mountOfflineCanvas(ch, true);
      }
    }

    function showStrokeAnimation(idx) {
      activeCharIdx = idx;
      updateSlots(true);
      box.innerHTML = '';
      writerInstance = null;

      const ch = chars[idx];
      if (typeof window.HanziWriter === 'undefined') {
        mountOfflineCanvas(ch, true);
        return;
      }

      const size = box.clientWidth || 260;
      const colors = getColors();
      const radMeta = (word.charRadicals || [])[idx];
      try {
        writerInstance = window.HanziWriter.create(box, ch, {
          width: size,
          height: size,
          padding: 14,
          showOutline: true,
          showCharacter: false,
          strokeAnimationSpeed: 1.0,
          delayBetweenStrokes: 240,
          strokeColor: colors.stroke,
          outlineColor: colors.outline,
          radicalColor: colors.radical,
          onLoadCharDataSuccess: () => {
            statusEl.textContent = `Đang chiếu thứ tự nét chuẩn của chữ "${ch}" (màu đỏ = bộ thủ)...`;
            writerInstance.animateCharacter({
              onComplete: () => {
                if (radMeta && radMeta.radical) {
                  statusEl.textContent = `Chữ "${ch}" · Bộ ${radMeta.radical} (${radMeta.radicalName}) — bấm "Viết lại 1 lần" để nhớ tay.`;
                } else {
                  statusEl.textContent = `Chữ "${ch}" — bấm "Viết lại 1 lần" để ghi nhớ tay, hoặc chọn ô chữ phía trên.`;
                }
              }
            });
          },
          onLoadCharDataError: () => mountOfflineCanvas(ch, true)
        });
        app.activeWriter = writerInstance;
      } catch (_) {
        mountOfflineCanvas(ch, true);
      }
    }

    function startGuidedRewrite(idx) {
      activeCharIdx = idx;
      updateSlots(true);
      box.innerHTML = '';
      writerInstance = null;

      const ch = chars[idx];
      if (typeof window.HanziWriter === 'undefined') {
        mountOfflineCanvas(ch, true);
        return;
      }

      const size = box.clientWidth || 260;
      const colors = getColors();
      try {
        writerInstance = window.HanziWriter.create(box, ch, {
          width: size,
          height: size,
          padding: 14,
          showOutline: true,
          showCharacter: false,
          strokeColor: colors.stroke,
          outlineColor: colors.outline,
          radicalColor: colors.radical,
          highlightColor: colors.highlight,
          drawingColor: colors.drawing,
          drawingWidth: 18,
          onLoadCharDataSuccess: () => {
            statusEl.textContent = `✍ Tự viết lại chữ "${ch}" theo nét mờ để khắc sâu trí nhớ...`;
            writerInstance.quiz({
              showHintAfterMisses: 1,
              highlightOnComplete: true,
              onCorrectStroke: (data) => {
                statusEl.textContent = `Tốt lắm! Còn ${data.strokesRemaining} nét của chữ "${ch}".`;
              },
              onComplete: () => {
                if (idx < chars.length - 1) {
                  statusEl.textContent = `Đã viết lại xong "${ch}"! Chuyển sang chữ tiếp theo...`;
                  setTimeout(() => startGuidedRewrite(idx + 1), 450);
                } else {
                  statusEl.textContent = `✓ Đã luyện viết lại hoàn chỉnh "${word.hanzi}"! Bấm Tiếp theo để đi tiếp.`;
                  const nextBtn = document.getElementById('nextCardBtn');
                  if (nextBtn) nextBtn.focus();
                }
              }
            });
          },
          onLoadCharDataError: () => mountOfflineCanvas(ch, true)
        });
        app.activeWriter = writerInstance;
      } catch (_) {
        mountOfflineCanvas(ch, true);
      }
    }

    function computeHonestWriteGrade(completed) {
      if (!completed) {
        return { rating: 1, note: 'Đã đánh dấu Không nhớ — xem nét và thử viết lại 1 lần trước khi đi tiếp' };
      }
      if (isFallback) {
        return { rating: 3, note: 'Hoàn thành trên bảng vẽ tự do (offline)' };
      }
      // Honest stroke-based grading: eliminate "trace-the-hints" illusion of competence
      const heavyMistakeLimit = Math.max(4, Math.ceil((totalStrokes || chars.length * 6) * 0.45));
      if (hintsTriggered >= 2 || totalMistakes >= heavyMistakeLimit) {
        return {
          rating: 1,
          note: `Phải dùng gợi ý ${hintsTriggered} nét (${totalMistakes} lỗi) → tự động xếp Chưa thuộc để ôn lại trong phiên`
        };
      }
      if (hintsTriggered === 1 || totalMistakes >= 2) {
        return {
          rating: 2,
          note: `Hoàn thành nhưng còn ngập ngừng (${totalMistakes} lỗi · ${hintsTriggered} gợi ý) → xếp mức Khó`
        };
      }
      if (totalMistakes === 0) {
        return { rating: 3, note: 'Không sai nét nào, không cần gợi ý!' };
      }
      return { rating: 3, note: 'Sai nhẹ 1 nét, không cần gợi ý!' };
    }

    function paintWriteFeedback(rating, res, note) {
      const skRec = res ? res.skillRecord : null;
      const metaLine = formatFsrsMeta(res, skRec, entry.practiceOnly);
      const boxCls = rating === 1 ? 'bad' : rating === 2 ? 'warn' : 'ok';
      const meaningHtml = word.meaning ? `<div class="feedback-meaning">Nghĩa: <strong>${esc(word.meaning)}</strong></div>` : '';

      let headline = '✓ Hoàn thành viết chữ! (Tốt)';
      if (rating === 4) headline = '✓ Viết mượt & nhớ chắc! (Dễ)';
      else if (rating === 3) headline = '✓ Hoàn thành viết chữ! (Tốt)';
      else if (rating === 2) headline = '✓ Hoàn thành — còn ngập ngừng (Khó)';
      else headline = '✗ Chưa thuộc nét viết — sẽ ôn lại trong phiên này';

      const resEl = document.getElementById('cardResult');
      resEl.innerHTML = `
        <div class="feedback ${boxCls}">
          <div class="feedback-title">${esc(headline)}</div>
          ${note ? `<div class="feedback-note">${esc(note)}</div>` : ''}
          <div class="feedback-answer hanzi">${esc(word.hanzi)}</div>
          ${meaningHtml}
          <div class="feedback-sub">${esc(metaLine)}</div>
        </div>
        ${buildRadicalBreakdownHtml(word, charStatsList)}
        ${buildRatingAdjustBar(rating, entry.practiceOnly)}
        <div class="next-wrap">
          <button type="button" class="btn primary lg" id="nextCardBtn">Tiếp theo → (Enter)</button>
        </div>
      `;

      // Clicking any radical row highlights that character's radical strokes in the Tianzige box
      resEl.querySelectorAll('[data-rad-char-idx]').forEach((row) => {
        row.addEventListener('click', () => {
          const i = parseInt(row.dataset.radCharIdx, 10);
          if (!isNaN(i)) showRadicalHighlight(i);
        });
      });

      wireRatingAdjustBar(entry, (newR, newRes) => {
        paintWriteFeedback(
          newR,
          newRes,
          newR === 1 ? 'Đã chuyển sang Chưa thuộc — sẽ ôn lại trong phiên này' : ''
        );
      });

      const nextBtn = document.getElementById('nextCardBtn');
      nextBtn.addEventListener('click', advanceNext);
      nextBtn.focus();
    }

    async function finishWriting(completed) {
      if (app.currentResolved) return;
      app.currentResolved = true;
      document.getElementById('writingActions').classList.add('hidden');
      document.getElementById('revealAnimControls').classList.remove('hidden');

      if (!completed && charStatsList[activeCharIdx]) {
        charStatsList[activeCharIdx].touched = true;
      }

      const { rating, note } = computeHonestWriteGrade(completed);
      app.currentRating = rating;

      speak(word.hanzi);
      app.doneInSession++;
      adjustSessionCounts(null, rating);

      if (rating === 1) {
        app.currentRetryInserted = requeueForgotten(entry);
        showStrokeAnimation(completed ? 0 : activeCharIdx);
      } else {
        // Immediately reveal radical strokes highlighted in red on the finished character!
        showRadicalHighlight(chars.length - 1);
      }

      slotBtns.forEach((btn, i) => {
        btn.onclick = () => showStrokeAnimation(i);
      });
      replayStrokeBtn.onclick = () => showStrokeAnimation(activeCharIdx);
      tracePracticeBtn.onclick = () => startGuidedRewrite(0);

      const submittedCharStats = charStatsList
        .filter((s) => s.touched)
        .map(({ char, completed: comp, radicalMistakes, otherMistakes, hints }) => ({
          char,
          completed: comp,
          radicalMistakes,
          otherMistakes,
          hints
        }));

      const res = await submitReview(word.hanzi, entry.skill, rating, {
        isRetry: entry.isRetry,
        practiceOnly: entry.practiceOnly,
        charStats: submittedCharStats
      });

      const counter = document.getElementById('sessionCounter');
      if (counter) counter.textContent = `${app.index + 1} / ${app.queue.length}`;

      paintWriteFeedback(rating, res, note);
    }

    forgotBtn.addEventListener('click', () => finishWriting(false));
    loadCharQuiz(0);
  }

  // ---- Done / Completion Screen ----
  function renderDoneState() {
    const total = app.words.length;
    const mastered = app.words.filter((w) => w.status === 'mastered').length;
    const remainingDue = countEligibleDueSkills(app.words);
    const preset = getPreset();

    // Find earliest upcoming review across all read & write skills
    let earliest = null;
    for (const w of app.words) {
      for (const skName of ['read', 'write']) {
        const sk = w.skills[skName];
        if (!sk.isDue && sk.status !== 'new' && sk.nextReviewAt) {
          const dt = new Date(sk.nextReviewAt);
          if (!isNaN(dt.getTime()) && (!earliest || dt < earliest.dt)) {
            earliest = { hanzi: w.hanzi, skill: skName, sk, dt };
          }
        }
      }
    }

    let subtitleHtml = '';
    if (app.practiceAllMode) {
      subtitleHtml = `Bạn đã hoàn thành phiên <strong>Luyện tự do</strong> (${formatMMSS(app.elapsedSec)}). Lịch FSRS chính thức vẫn được giữ nguyên vẹn.`;
    } else if (remainingDue > 0 && app.doneInSession > 0) {
      subtitleHtml = `Bạn đã hoàn thành mục tiêu phiên <strong>${esc(preset.label)}</strong> (${formatMMSS(app.elapsedSec)}). Còn <strong>${remainingDue} thẻ đến hạn</strong> được giữ nguyên cho buổi sau (không bị phạt).`;
    } else if (earliest) {
      const skLabel = earliest.skill === 'write' ? 'Viết' : 'Đọc';
      subtitleHtml = `Thẻ sắp đến hạn tiếp theo: <strong>${esc(earliest.hanzi)}</strong> (${skLabel} · ${esc(formatNextReview(earliest.sk))})`;
    } else {
      subtitleHtml = 'Tất cả thẻ kỹ năng đã hoàn thành lượt ôn hôm nay.';
    }

    const capSize = Number.isFinite(preset.maxNew) ? preset.maxNew + preset.maxReview : total;

    document.getElementById('cardStage').innerHTML = `
      <div class="center-state">
        <div style="font-size:38px">🎉</div>
        <h2>${app.doneInSession > 0 ? 'Hoàn thành phiên học!' : 'Chưa có thẻ nào đến hạn ôn hôm nay'}</h2>
        <p class="muted sm-text">${subtitleHtml}</p>

        <div class="summary-grid">
          <div class="summary-box">
            <strong>${app.rememberedInSession}</strong>
            <span class="muted sm-text">Nhớ đúng${app.hardInSession ? ` (${app.hardInSession} khó)` : ''}</span>
          </div>
          <div class="summary-box">
            <strong>${app.forgotInSession}</strong>
            <span class="muted sm-text">Chưa thuộc</span>
          </div>
          <div class="summary-box">
            <strong>${mastered}/${total}</strong>
            <span class="muted sm-text">Nắm cả Đọc & Viết</span>
          </div>
        </div>

        ${app.upcoming3Days.length ? `<div class="done-forecast">${buildUpcomingForecastHtml(app.upcoming3Days)}</div>` : ''}

        <div class="action-row">
          ${
            remainingDue > 0
              ? `<button type="button" class="btn primary lg" id="continueDueBtn">Học thêm 1 phiên (${Math.min(remainingDue, capSize)} thẻ)</button>`
              : `<button type="button" class="btn primary lg" id="practiceAllBtn">Luyện tự do (${Math.min(total, capSize)} thẻ · không đổi SRS)</button>`
          }
          <button type="button" class="btn secondary lg" id="doneReloadBtn">↻ Tải lại HSK 1 3.0.md</button>
        </div>
      </div>
    `;

    const contBtn = document.getElementById('continueDueBtn');
    if (contBtn) contBtn.addEventListener('click', () => loadFromServer(false));
    const pracBtn = document.getElementById('practiceAllBtn');
    if (pracBtn) pracBtn.addEventListener('click', () => loadFromServer(true));
    document.getElementById('doneReloadBtn').addEventListener('click', () => loadFromServer(false, true));
  }

  // ---- Stats Modal ----
  function buildUpcomingForecastHtml(daysList) {
    if (!Array.isArray(daysList) || !daysList.length) return '';
    const totalUpcoming = daysList.reduce((acc, d) => acc + (d.wordCount || 0), 0);
    const cards = daysList
      .map((d) => {
        const count = d.wordCount || 0;
        const loadCls = count === 0 ? 'empty' : count <= 10 ? 'light' : count <= 25 ? 'medium' : 'heavy';
        const subText =
          count > 0
            ? `${d.readCount} Đọc · ${d.writeCount} Viết${d.estMinutes ? ` · ~${d.estMinutes}p` : ''}`
            : 'Chưa có từ đến hạn';
        const tooltip =
          d.words && d.words.length
            ? `Từ đến hạn ${d.label} (${d.dateShort}): ${d.words.join(', ')}`
            : `Chưa có từ đến hạn ${d.label} (${d.dateShort})`;
        return `
          <div class="forecast-card" title="${esc(tooltip)}">
            <div class="forecast-top">
              <span class="forecast-label">${esc(d.label)}</span>
              <span class="forecast-date">${esc(d.weekday)} · ${esc(d.dateShort)}</span>
            </div>
            <div class="forecast-count ${loadCls}">${count} từ</div>
            <div class="forecast-sub">${esc(subText)}</div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="forecast-head">
        <span>Dự báo từ đến hạn 3 ngày kế tiếp</span>
        <span class="muted">Tổng ${totalUpcoming} lượt ngày · rê chuột xem danh sách từ</span>
      </div>
      <div class="forecast-grid">${cards}</div>
    `;
  }

  function formatSkillCell(sk) {
    const due = formatNextReview(sk);
    const stab = sk.stability > 0 ? ` · S=${Number(sk.stability).toFixed(1)}` : '';
    const dotCls = sk.status === 'mastered' ? 'ok' : sk.status === 'learning' ? 'warn' : 'info';
    return `<span class="skill-stat"><span class="dot ${dotCls}"></span>${esc(due)}<span class="muted">${esc(stab)}</span></span>`;
  }

  function renderStatsModal() {
    const wordsTabBtn = document.getElementById('statsTabWords');
    const radsTabBtn = document.getElementById('statsTabRadicals');
    const wordsPane = document.getElementById('statsWordsPane');
    const radsPane = document.getElementById('statsRadicalsPane');
    const forecastBox = document.getElementById('statsForecast');

    const isRadTab = app.statsTab === 'radicals';
    if (wordsTabBtn) wordsTabBtn.classList.toggle('active', !isRadTab);
    if (radsTabBtn) radsTabBtn.classList.toggle('active', isRadTab);
    if (wordsPane) wordsPane.classList.toggle('hidden', isRadTab);
    if (radsPane) radsPane.classList.toggle('hidden', !isRadTab);
    if (forecastBox) forecastBox.classList.toggle('hidden', isRadTab);

    if (isRadTab) {
      renderRadicalsStatsTab();
      return;
    }

    const total = app.words.length;
    const mastered = app.words.filter((w) => w.status === 'mastered').length;
    const learning = app.words.filter((w) => w.status === 'learning').length;
    const due = countEligibleDueSkills(app.words);
    const leeches = app.words.filter((w) => w.isLeech).length;
    const titleEl = document.getElementById('statsModalTitle');
    if (titleEl) {
      titleEl.textContent = `Thống kê FSRS v2 — ${getDeckDisplayName(app.selectedDeck)}`;
    }

    document.getElementById('statsSummary').innerHTML = `
      <div class="summary-box"><strong>${total}</strong><span class="muted sm-text">Tổng từ (.md)</span></div>
      <div class="summary-box"><strong style="color:var(--ok)">${mastered}</strong><span class="muted sm-text">Nắm Đọc+Viết</span></div>
      <div class="summary-box"><strong style="color:var(--warn)">${learning}</strong><span class="muted sm-text">Đang học</span></div>
      <div class="summary-box"><strong style="color:var(--bad)">${due}</strong><span class="muted sm-text">Đến hạn${leeches ? ` · ⚠${leeches}` : ''}</span></div>
    `;

    if (forecastBox) {
      forecastBox.innerHTML = buildUpcomingForecastHtml(app.upcoming3Days);
    }

    const q = (app.statsQuery || '').trim().toLowerCase();
    const filtered = q
      ? app.words.filter((w) => {
          const hz = (w.hanzi || '').toLowerCase();
          const py = (w.pinyin || '').toLowerCase();
          const pyPlain = stripTones(w.pinyin || '');
          const mn = (w.meaning || '').toLowerCase();
          const dk = (w.deck || '').toLowerCase();
          return hz.includes(q) || py.includes(q) || pyPlain.includes(q) || mn.includes(q) || dk.includes(q);
        })
      : app.words;

    const totalPages = Math.max(1, Math.ceil(filtered.length / STATS_PAGE_SIZE));
    app.statsPage = Math.max(1, Math.min(app.statsPage, totalPages));
    const startIdx = (app.statsPage - 1) * STATS_PAGE_SIZE;
    const pageRows = filtered.slice(startIdx, startIdx + STATS_PAGE_SIZE);

    const pager = document.getElementById('statsPagination');
    const pageInfo = document.getElementById('statsPageInfo');
    const prevBtn = document.getElementById('statsPrevPageBtn');
    const nextBtn = document.getElementById('statsNextPageBtn');
    if (pager && pageInfo && prevBtn && nextBtn) {
      pager.classList.toggle('hidden', filtered.length <= STATS_PAGE_SIZE);
      pageInfo.textContent = `Trang ${app.statsPage}/${totalPages} (${filtered.length} từ)`;
      prevBtn.disabled = app.statsPage <= 1;
      nextBtn.disabled = app.statsPage >= totalPages;
    }

    const showDeckChip = app.decks.length > 1 && app.selectedDeck === '__ALL__';
    const tbody = document.getElementById('statsTableBody');
    if (!pageRows.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">Không tìm thấy từ phù hợp.</td></tr>';
      return;
    }
    tbody.innerHTML = pageRows
      .map((w) => {
        const pct = w.attempts ? `${Math.round((w.correct / w.attempts) * 100)}%` : '—';
        const leechIcon = w.isLeech
          ? ' <span class="leech-mark" title="Từ hay quên (Leech) — nên học tách bộ thủ / đặt câu">⚠</span>'
          : '';
        const deckChip = showDeckChip && w.deck
          ? `<span class="deck-chip">${esc(window.BackendAdapter.deckLabel(w.deck))}</span>`
          : '';
        return `
          <tr class="${w.isLeech ? 'row-leech' : ''}">
            <td class="td-hanzi">${esc(w.hanzi)}${leechIcon}${deckChip}</td>
            <td>
              <div>${renderColoredPinyin(w.pinyin || '—')}</div>
              ${w.meaning ? `<div class="muted sm-text">${esc(w.meaning)}</div>` : ''}
            </td>
            <td class="sm-text">${formatSkillCell(w.skills.read)}</td>
            <td class="sm-text">${formatSkillCell(w.skills.write)}</td>
            <td class="td-mono">${w.correct}/${w.attempts} (${pct})</td>
            <td><button type="button" class="btn ghost sm" data-reset-hz="${esc(w.hanzi)}" title="Đưa cả Đọc & Viết về chưa học">Reset</button></td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-reset-hz]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const hz = btn.dataset.resetHz;
        await window.BackendAdapter.resetWord(hz, 'all');
        toast(`Đã reset tiến độ Đọc & Viết cho "${hz}".`);
        scheduleBackgroundSync(false, { delayMs: 1200, includeReport: true });
        await loadFromServer(app.practiceAllMode);
        renderStatsModal();
      });
    });
  }

  function renderRadicalsStatsTab() {
    const list = app.radicals || [];
    const totalRads = list.length;
    const practiced = list.filter((r) => r.attempts > 0).length;
    const strong = list.filter((r) => r.attempts > 0 && !r.isWeak && r.accuracy >= 80).length;
    const weak = list.filter((r) => r.isWeak).length;

    document.getElementById('statsSummary').innerHTML = `
      <div class="summary-box"><strong>${totalRads}</strong><span class="muted sm-text">Bộ thủ trong .md</span></div>
      <div class="summary-box"><strong style="color:var(--info)">${practiced}</strong><span class="muted sm-text">Đã luyện viết</span></div>
      <div class="summary-box"><strong style="color:var(--ok)">${strong}</strong><span class="muted sm-text">Viết vững (≥80%)</span></div>
      <div class="summary-box"><strong style="color:var(--bad)">${weak}</strong><span class="muted sm-text">Cần luyện thêm</span></div>
    `;

    const tbody = document.getElementById('radicalsTableBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">Chưa có dữ liệu bộ thủ.</td></tr>';
      return;
    }

    tbody.innerHTML = list
      .map((r) => {
        const writtenSet = new Set(r.writtenChars || []);
        const charsHtml = (r.charsInDeck || [])
          .map((ch) => `<span class="rad-chip-char ${writtenSet.has(ch) ? 'done' : ''}">${esc(ch)}</span>`)
          .join('');
        const accHtml = r.attempts > 0 ? `${r.clean}/${r.attempts} (${r.accuracy}%)` : '—';
        const errHtml =
          r.attempts > 0
            ? `<span class="${r.radicalMistakes > 0 ? 'rad-err-hot' : ''}">${r.radicalMistakes}</span> <span class="muted">/ ${r.otherMistakes} khác</span>`
            : '—';
        let statusPill = '<span class="pill new">Chưa viết</span>';
        if (r.isWeak) statusPill = '<span class="pill due">⚠ Cần luyện</span>';
        else if (r.attempts > 0 && r.accuracy >= 80) statusPill = '<span class="pill mastered">Vững</span>';
        else if (r.attempts > 0) statusPill = '<span class="pill learning">Đang luyện</span>';

        return `
          <tr class="${r.isWeak ? 'row-leech' : ''}">
            <td class="td-radical">${esc(r.radical)}</td>
            <td>
              <div style="font-weight:600">${esc(r.name)}</div>
              <div class="muted sm-text">${esc(r.meaning)}</div>
            </td>
            <td><div class="rad-char-list">${charsHtml}</div></td>
            <td class="td-mono">${accHtml}</td>
            <td class="td-mono sm-text">${errHtml}</td>
            <td>${statusPill}</td>
          </tr>
        `;
      })
      .join('');
  }

  // ---- Sync & Words Editor Modal ----
  async function renderSyncModal() {
    const isPwa = window.BackendAdapter.getMode() === 'pwa';
    const sub = document.getElementById('syncModeSubtitle');
    if (sub) {
      sub.textContent = isPwa
        ? 'Chế độ Độc lập (iPhone PWA v2.2 · đa bộ từ, lưu cục bộ & offline)'
        : 'Chế độ PC Local (server.py v2.2 · đa bộ từ, tự cập nhật progress.json & progress.md)';
    }

    const ghTabBtn = document.getElementById('syncTabGitHub');
    const wordsTabBtn = document.getElementById('syncTabWords');
    const ghPane = document.getElementById('syncPaneGitHub');
    const wordsPane = document.getElementById('syncPaneWords');

    const isWords = app.syncTab === 'words';
    ghTabBtn.classList.toggle('active', !isWords);
    wordsTabBtn.classList.toggle('active', isWords);
    ghPane.classList.toggle('hidden', isWords);
    wordsPane.classList.toggle('hidden', !isWords);

    if (isWords) {
      try {
        const decks = await window.BackendAdapter.getDecks();
        app.decks = decks;
        const deckSel = document.getElementById('editorDeckSelect');
        const delBtn = document.getElementById('deleteDeckBtn');
        const fnameEl = document.getElementById('editorDeckFilename');
        const saveBtn = document.getElementById('saveWordsMdBtn');

        if (!decks.some((d) => d.id === app.editorDeck)) {
          app.editorDeck =
            app.selectedDeck && app.selectedDeck !== '__ALL__' && decks.some((d) => d.id === app.selectedDeck)
              ? app.selectedDeck
              : (decks[0] ? decks[0].id : window.BackendAdapter.DEFAULT_DECK);
        }
        localStorage.setItem('hsk_editor_deck', app.editorDeck);

        if (deckSel) {
          deckSel.innerHTML = decks
            .map((d) => `<option value="${esc(d.id)}">${esc(d.label)} (${d.wordCount} từ)</option>`)
            .join('');
          deckSel.value = app.editorDeck;
        }
        if (delBtn) delBtn.classList.toggle('hidden', decks.length <= 1);
        if (fnameEl) fnameEl.textContent = app.editorDeck;
        if (saveBtn) saveBtn.textContent = `Lưu ${app.editorDeck}`;

        const editor = document.getElementById('wordsMdEditor');
        editor.value = await window.BackendAdapter.getWordsMarkdown(app.editorDeck);
      } catch (err) {
        toast(`Lỗi tải danh sách bộ từ: ${err.message}`);
      }
      return;
    }

    const cfg = await window.BackendAdapter.getGitHubConfig();
    app.ghConfigured = Boolean(cfg.repo && cfg.hasToken);
    app.ghAutoSync = cfg.autoSync !== false;

    document.getElementById('ghRepoInput').value = cfg.repo || '';
    document.getElementById('ghBranchInput').value = cfg.branch || 'main';
    document.getElementById('ghTokenInput').value = '';
    document.getElementById('ghAutoSyncCheck').checked = app.ghAutoSync;

    const hint = document.getElementById('ghTokenHint');
    if (cfg.hasToken) {
      hint.textContent = `(đã lưu: ${cfg.tokenMasked} — để trống nếu giữ nguyên)`;
    } else {
      hint.textContent = '(quyền Contents: Read & Write cho riêng repo này)';
    }

    const box = document.getElementById('syncStatusBox');
    box.classList.remove('ok', 'warn', 'bad');
    if (app.lastSyncError) {
      box.classList.add('bad');
      box.textContent = `✗ Lỗi đồng bộ gần nhất: ${app.lastSyncError}`;
    } else if (!app.ghConfigured) {
      box.textContent = 'Chưa cấu hình GitHub. Nhập tên repo và Fine-Grained Token để bật đồng bộ 2 chiều PC ↔ iPhone.';
    } else if (cfg.dirty) {
      box.classList.add('warn');
      box.textContent = 'Có dữ liệu mới chưa đẩy lên GitHub — bấm "Đồng bộ ngay" khi có mạng.';
    } else if (cfg.lastSyncAt) {
      box.classList.add('ok');
      const t = new Date(cfg.lastSyncAt).toLocaleString('vi-VN');
      box.textContent = `✓ Đã kết nối ${cfg.repo} (${cfg.branch}) · Đồng bộ gần nhất: ${t}`;
    } else {
      box.textContent = `Đã lưu cấu hình ${cfg.repo} (${cfg.branch}) · Bấm "Đồng bộ ngay" để đồng bộ lần đầu.`;
    }
  }

  // ---- Wire Global Controls ----
  async function init() {
    applyTheme(app.theme);

    // Detect PC server.py vs Standalone iOS PWA mode
    const detectedMode = await window.BackendAdapter.detectMode();

    // Register Service Worker for offline iOS PWA (skip on localhost dev server so edits apply instantly)
    if (
      'serviceWorker' in navigator &&
      (detectedMode === 'pwa' || (location.protocol === 'https:' && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost'))
    ) {
      let swReloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (swReloading) return;
        swReloading = true;
        window.location.reload();
      });
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
        reg.update().catch(() => {});
      }).catch(() => {});
    }

    const deckFilterSelect = document.getElementById('deckFilterSelect');
    if (deckFilterSelect) {
      deckFilterSelect.addEventListener('change', () => {
        app.selectedDeck = deckFilterSelect.value || '__ALL__';
        localStorage.setItem('hsk_selected_deck', app.selectedDeck);
        app.statsPage = 1;
        toast(`Đã chuyển bộ từ sang: ${getDeckDisplayName(app.selectedDeck)}`);
        loadFromServer(false);
      });
    }

    const statsSearchInput = document.getElementById('statsSearchInput');
    if (statsSearchInput) {
      statsSearchInput.addEventListener('input', () => {
        app.statsQuery = statsSearchInput.value;
        app.statsPage = 1;
        renderStatsModal();
      });
    }
    const statsPrevBtn = document.getElementById('statsPrevPageBtn');
    const statsNextBtn = document.getElementById('statsNextPageBtn');
    if (statsPrevBtn) {
      statsPrevBtn.addEventListener('click', () => {
        if (app.statsPage > 1) {
          app.statsPage--;
          renderStatsModal();
        }
      });
    }
    if (statsNextBtn) {
      statsNextBtn.addEventListener('click', () => {
        app.statsPage++;
        renderStatsModal();
      });
    }

    const presetSelect = document.getElementById('sessionPresetSelect');
    if (SESSION_PRESETS[app.presetKey]) {
      presetSelect.value = app.presetKey;
    } else {
      app.presetKey = '30';
      presetSelect.value = '30';
    }
    presetSelect.addEventListener('change', () => {
      app.presetKey = presetSelect.value;
      localStorage.setItem('hsk_session_preset', app.presetKey);
      toast(`Đã đổi giới hạn phiên sang: ${getPreset().label}`);
      loadFromServer(false);
    });

    const strictToggle = document.getElementById('strictToneToggle');
    strictToggle.checked = app.strictTone;
    strictToggle.addEventListener('change', () => {
      app.strictTone = strictToggle.checked;
      localStorage.setItem('hsk_strict_tone', String(app.strictTone));
      toast(app.strictTone ? 'Bật kiểm tra thanh điệu' : 'Tắt kiểm tra thanh điệu (chấp nhận không dấu)');
      const entry = currentEntry();
      if (entry && entry.cardType === 'hanzi-to-pinyin' && !app.currentResolved) {
        const sub = document.querySelector('.prompt-sub');
        if (sub) {
          sub.textContent = app.strictTone
            ? 'Gõ Pinyin có dấu hoặc số thanh điệu (VD: ni3 hao3 · chấp nhận u hoặc v cho ü)'
            : 'Gõ Pinyin (không bắt buộc thanh điệu)';
        }
      }
    });

    document.getElementById('themeBtn').addEventListener('click', () => {
      applyTheme(app.theme === 'dark' ? 'light' : 'dark');
    });

    document.getElementById('reloadMdBtn').addEventListener('click', async () => {
      if (app.ghConfigured && app.ghAutoSync) {
        await runGitHubSync({ silent: false, pushWords: false, reloadAfter: true });
      } else {
        await loadFromServer(false, true);
      }
    });

    // Stats modal
    const statsModal = document.getElementById('statsModal');
    document.getElementById('openStatsBtn').addEventListener('click', () => {
      renderStatsModal();
      statsModal.classList.remove('hidden');
    });
    document.getElementById('statsTabWords').addEventListener('click', () => {
      app.statsTab = 'words';
      renderStatsModal();
    });
    document.getElementById('statsTabRadicals').addEventListener('click', () => {
      app.statsTab = 'radicals';
      renderStatsModal();
    });
    document.getElementById('closeStatsBtn').addEventListener('click', () => {
      statsModal.classList.add('hidden');
    });
    statsModal.addEventListener('click', (e) => {
      if (e.target === statsModal) statsModal.classList.add('hidden');
    });

    // Sync & Words modal
    const syncModal = document.getElementById('syncModal');
    document.getElementById('openSyncBtn').addEventListener('click', () => {
      renderSyncModal();
      syncModal.classList.remove('hidden');
    });
    document.getElementById('closeSyncBtn').addEventListener('click', () => {
      syncModal.classList.add('hidden');
    });
    syncModal.addEventListener('click', (e) => {
      if (e.target === syncModal) syncModal.classList.add('hidden');
    });
    document.getElementById('syncTabGitHub').addEventListener('click', () => {
      app.syncTab = 'github';
      renderSyncModal();
    });
    document.getElementById('syncTabWords').addEventListener('click', () => {
      app.syncTab = 'words';
      renderSyncModal();
    });

    document.getElementById('ghConfigForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const repo = document.getElementById('ghRepoInput').value.trim();
      const branch = document.getElementById('ghBranchInput').value.trim() || 'main';
      const token = document.getElementById('ghTokenInput').value.trim();
      const autoSync = document.getElementById('ghAutoSyncCheck').checked;
      const saved = await window.BackendAdapter.saveGitHubConfig({ repo, branch, token, autoSync });
      app.ghConfigured = Boolean(saved.repo && saved.hasToken);
      app.ghAutoSync = saved.autoSync !== false;
      toast('Đã lưu cấu hình đồng bộ GitHub.');
      renderSyncModal();
    });

    document.getElementById('syncNowBtn').addEventListener('click', async () => {
      const repo = document.getElementById('ghRepoInput').value.trim();
      const branch = document.getElementById('ghBranchInput').value.trim() || 'main';
      const token = document.getElementById('ghTokenInput').value.trim();
      const autoSync = document.getElementById('ghAutoSyncCheck').checked;
      if (repo) {
        const saved = await window.BackendAdapter.saveGitHubConfig({ repo, branch, token, autoSync });
        app.ghConfigured = Boolean(saved.repo && saved.hasToken);
        app.ghAutoSync = saved.autoSync !== false;
      }
      await runGitHubSync({ silent: false, pushWords: false, reloadAfter: true });
      renderSyncModal();
    });

    const editorDeckSelect = document.getElementById('editorDeckSelect');
    if (editorDeckSelect) {
      editorDeckSelect.addEventListener('change', async () => {
        app.editorDeck = editorDeckSelect.value;
        localStorage.setItem('hsk_editor_deck', app.editorDeck);
        await renderSyncModal();
      });
    }

    const toggleNewDeckBtn = document.getElementById('toggleNewDeckBtn');
    const newDeckBar = document.getElementById('newDeckBar');
    const newDeckNameInput = document.getElementById('newDeckNameInput');
    const createDeckConfirmBtn = document.getElementById('createDeckConfirmBtn');
    if (toggleNewDeckBtn && newDeckBar) {
      toggleNewDeckBtn.addEventListener('click', () => {
        newDeckBar.classList.toggle('hidden');
        if (!newDeckBar.classList.contains('hidden') && newDeckNameInput) {
          newDeckNameInput.value = '';
          newDeckNameInput.focus();
        }
      });
    }

    async function handleCreateDeck(e) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      const rawName = (newDeckNameInput ? newDeckNameInput.value : '').trim();
      if (!rawName) {
        toast('Hãy nhập tên bộ từ (VD: HSK 2 3.0)');
        return;
      }
      try {
        const res = await window.BackendAdapter.createDeck(rawName, '');
        app.editorDeck = res.deck;
        localStorage.setItem('hsk_editor_deck', app.editorDeck);
        if (newDeckBar) newDeckBar.classList.add('hidden');
        toast(`Đã tạo bộ từ mới: ${res.deck}`);
        await loadFromServer(false, false, { skipAutoSync: true });
        await renderSyncModal();
        if (app.ghConfigured && app.ghAutoSync) {
          scheduleBackgroundSync(true, { delayMs: 600, includeReport: true });
        }
        const editor = document.getElementById('wordsMdEditor');
        if (editor) editor.focus();
      } catch (err) {
        toast(`Lỗi tạo bộ từ: ${err.message}`);
      }
    }
    if (newDeckBar) newDeckBar.addEventListener('submit', handleCreateDeck);

    const deleteDeckBtn = document.getElementById('deleteDeckBtn');
    if (deleteDeckBtn) {
      deleteDeckBtn.addEventListener('click', async () => {
        const target = app.editorDeck;
        if (!target) return;
        if (!window.confirm(`Xóa bộ từ "${target}"? (Tiến độ FSRS của các từ vẫn được giữ trong progress.json)`)) {
          return;
        }
        try {
          await window.BackendAdapter.deleteDeck(target);
          if (app.selectedDeck === target) {
            app.selectedDeck = '__ALL__';
            localStorage.setItem('hsk_selected_deck', '__ALL__');
          }
          app.editorDeck = '';
          toast(`Đã xóa bộ từ ${target}.`);
          await loadFromServer(false, false, { skipAutoSync: true });
          await renderSyncModal();
          if (app.ghConfigured && app.ghAutoSync) {
            await runGitHubSync({ silent: false, pushWords: true, reloadAfter: false, includeReport: true });
          }
        } catch (err) {
          toast(`Lỗi xóa bộ từ: ${err.message}`);
        }
      });
    }

    document.getElementById('saveWordsMdBtn').addEventListener('click', async () => {
      const content = document.getElementById('wordsMdEditor').value;
      const targetDeck = app.editorDeck || window.BackendAdapter.DEFAULT_DECK;
      try {
        await window.BackendAdapter.saveWordsMarkdown(content, targetDeck);
        toast(`Đã lưu bộ từ ${targetDeck}.`);
        await loadFromServer(false, false, { skipAutoSync: true });
        if (app.ghConfigured && app.ghAutoSync) {
          await runGitHubSync({ silent: false, pushWords: true, reloadAfter: false, includeReport: true });
        }
        syncModal.classList.add('hidden');
      } catch (err) {
        toast(`Lỗi lưu bộ từ: ${err.message}`);
      }
    });

    document.getElementById('exportJsonBtn').addEventListener('click', async () => {
      try {
        let jsonText = '';
        if (window.BackendAdapter.getMode() === 'pwa') {
          jsonText = window.BackendAdapter.exportLocalProgressText();
        } else {
          const res = await fetch('/api/export-progress', { cache: 'no-store' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          jsonText = await res.text();
        }
        const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `progress-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('Đã xuất file progress.json');
      } catch (err) {
        toast(`Lỗi xuất JSON: ${err.message}`);
      }
    });

    const importFileInput = document.getElementById('importJsonFile');
    document.getElementById('importJsonBtn').addEventListener('click', () => importFileInput.click());
    importFileInput.addEventListener('change', async () => {
      const file = importFileInput.files && importFileInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        if (window.BackendAdapter.getMode() === 'pwa') {
          await window.BackendAdapter.importLocalProgressText(text);
        } else {
          const res = await fetch('/api/import-progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: JSON.parse(text) })
          });
          if (!res.ok) throw new Error('File không hợp lệ');
        }
        toast('Đã nhập và gộp tiến độ FSRS thành công!');
        await loadFromServer(false, false, { skipAutoSync: true });
        scheduleBackgroundSync(false, { delayMs: 1200, includeReport: true });
      } catch (err) {
        toast(`Lỗi nhập JSON: ${err.message}`);
      } finally {
        importFileInput.value = '';
      }
    });

    // Auto-push offline reviews when iPhone regains network or app goes to background
    window.addEventListener('online', () => {
      if (app.ghConfigured && app.ghAutoSync) {
        runGitHubSync({ silent: true, pushWords: false, reloadAfter: false, includeReport: true });
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushBackgroundSync({ includeReport: true });
      }
    });

    // Global keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (!syncModal.classList.contains('hidden')) {
        if (e.key === 'Escape') syncModal.classList.add('hidden');
        return;
      }
      if (!statsModal.classList.contains('hidden')) {
        if (e.key === 'Escape') statsModal.classList.add('hidden');
        return;
      }

      const entry = currentEntry();
      if (!entry) return;

      const isInput = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');

      if (!isInput && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        speak(entry.word.hanzi);
        return;
      }

      if (!isInput && e.key.toLowerCase() === 'm') {
        const meaningBtn = document.getElementById('cardMeaningBtn');
        if (meaningBtn) {
          e.preventDefault();
          meaningBtn.click();
        }
        return;
      }

      if (app.currentResolved) {
        if (['1', '2', '3', '4'].includes(e.key) && !entry.practiceOnly) {
          const btn = document.querySelector(`#ratingAdjustBar [data-rate="${e.key}"]`);
          if (btn) {
            e.preventDefault();
            btn.click();
            return;
          }
        }
        if (e.key === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          advanceNext();
        }
      }
    });

    // Check GitHub sync config first; if configured + autoSync, pull latest from GitHub before starting session!
    try {
      const ghCfg = await window.BackendAdapter.getGitHubConfig();
      app.ghConfigured = Boolean(ghCfg.repo && ghCfg.hasToken);
      app.ghAutoSync = ghCfg.autoSync !== false;
      if (app.ghConfigured) {
        if (app.ghAutoSync && navigator.onLine !== false) {
          await runGitHubSync({ silent: true, pushWords: false, reloadAfter: false, includeReport: false });
        } else if (ghCfg.dirty) {
          setSyncButtonState('pending', 'Có dữ liệu chờ đồng bộ');
        }
      }
    } catch (_) {}

    await loadFromServer(false, false, { skipAutoSync: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
