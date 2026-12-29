#!/usr/bin/env python3
r"""
Local server for HSK 1 3.0 Flashcard App (v2 — FSRS + Split Read/Write SRS).
- Live-reads E:\HSK\HSK 1 3.0.md on every request
  Supports:
    - Hanzi
    - Hanzi：pinyin
    - Hanzi：nghĩa  (or Hanzi | nghĩa)
    - Hanzi：pinyin：nghĩa  (or Hanzi | pinyin | nghĩa)
- Pure-Python FSRS-4.5 scheduler with 04:00 study-day rollover (ideal for 2-3 sessions/week)
- Separate SRS tracks for Read (Hanzi -> Pinyin) and Write (Pinyin -> Hanzi)
- Seamless auto-migration from v1 progress.json (creates progress.v1.bak.json backup)
- Automatically generates readable Markdown report at E:\HSK\progress.md
"""

import argparse
import base64
import copy
import hashlib
import json
import math
import os
import random
import re
import socket
import threading
import webbrowser
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlparse
from urllib.request import Request, urlopen

BASE_DIR = Path(__file__).resolve().parent
WORDS_FILE = BASE_DIR / "HSK 1 3.0.md"
PROGRESS_JSON = BASE_DIR / "progress.json"
PROGRESS_V1_BAK = BASE_DIR / "progress.v1.bak.json"
PROGRESS_MD = BASE_DIR / "progress.md"
RADICALS_FILE = BASE_DIR / "data" / "radicals.json"
DICT_VI_FILE = BASE_DIR / "data" / "dict_vi.json"
GITHUB_SYNC_FILE = BASE_DIR / "github_sync.json"

STATE_LOCK = threading.Lock()
# In-memory snapshot of last review per (hanzi, skill) to support atomic rating overrides without double counting
LAST_SNAPSHOTS: dict[tuple[str, str], dict] = {}
_RADICAL_DB_CACHE: dict | None = None
_DICT_VI_CACHE: dict[str, str] | None = None


def load_dict_vi() -> dict[str, str]:
    global _DICT_VI_CACHE
    if _DICT_VI_CACHE is not None:
        return _DICT_VI_CACHE
    if not DICT_VI_FILE.exists():
        _DICT_VI_CACHE = {}
        return _DICT_VI_CACHE
    try:
        raw = json.loads(DICT_VI_FILE.read_text(encoding="utf-8"))
        _DICT_VI_CACHE = raw if isinstance(raw, dict) else {}
    except Exception:
        _DICT_VI_CACHE = {}
    return _DICT_VI_CACHE


def lookup_meaning_offline(hanzi: str) -> str:
    if not hanzi:
        return ""
    return str(load_dict_vi().get(hanzi.strip(), "")).strip()


def fetch_meaning_online(hanzi: str) -> str:
    """Fallback Vietnamese translation lookup for brand-new words not yet in dict_vi.json."""
    text = (hanzi or "").strip()
    if not text:
        return ""
    url = (
        "https://translate.googleapis.com/translate_a/single"
        f"?client=gtx&sl=zh-CN&tl=vi&dt=t&q={quote(text)}"
    )
    req = Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urlopen(req, timeout=3.0) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        if isinstance(payload, list) and payload and isinstance(payload[0], list):
            parts = [seg[0] for seg in payload[0] if isinstance(seg, list) and seg and seg[0]]
            translated = "".join(parts).strip()
            if translated and translated != text:
                return translated
    except Exception:
        pass
    return ""


def load_radical_db() -> dict:
    global _RADICAL_DB_CACHE
    if _RADICAL_DB_CACHE is not None:
        return _RADICAL_DB_CACHE
    if not RADICALS_FILE.exists():
        _RADICAL_DB_CACHE = {"radicals": {}, "chars": {}}
        return _RADICAL_DB_CACHE
    try:
        raw = json.loads(RADICALS_FILE.read_text(encoding="utf-8"))
        _RADICAL_DB_CACHE = {
            "radicals": raw.get("radicals", {}),
            "chars": raw.get("chars", {}),
        }
    except Exception:
        _RADICAL_DB_CACHE = {"radicals": {}, "chars": {}}
    return _RADICAL_DB_CACHE


SINGLE_STROKE_RADS = {"一", "丨", "丿", "丶", "乙", "乚", "亅"}


def extract_char_radicals(ch: str) -> list[dict]:
    """Return all composing radicals of a character (primary first, followed by secondary radicals)."""
    db = load_radical_db()
    rads = db["radicals"]
    chars_db = db["chars"]
    entry = chars_db.get(ch)
    if not entry:
        return []

    primary = entry[0]
    found: list[dict] = []
    seen_syms: set[str] = set()
    seen_names: set[str] = set()

    def add_rad(sym: str, is_primary: bool = False):
        if not sym or sym in seen_syms or sym not in rads:
            return
        info = rads[sym]
        name = info[0] if len(info) > 0 else ""
        meaning = info[1] if len(info) > 1 else ""
        # Deduplicate variant forms of the same radical (e.g. 老 + 耂)
        if not is_primary and name and name in seen_names:
            return
        seen_syms.add(sym)
        if name:
            seen_names.add(name)
        found.append(
            {
                "radical": sym,
                "name": name,
                "meaning": meaning,
                "isPrimary": is_primary,
            }
        )

    add_rad(primary, is_primary=True)

    # If the character itself is a primitive Kangxi radical whose direct parts are only single strokes
    # (e.g. 工 = 一 + 丨), keep it cleanly as that single radical.
    is_self_radical = ch in rads

    def walk(c: str, depth: int = 0, visited: set[str] | None = None):
        if depth > 2:
            return
        if visited is None:
            visited = set()
        if c in visited:
            return
        visited.add(c)

        e = chars_db.get(c)
        if not e or len(e) < 2 or not e[1]:
            if c in rads and (depth == 0 or c not in SINGLE_STROKE_RADS):
                add_rad(c, is_primary=False)
            return

        parts = [p.strip() for p in e[1].split("+") if p.strip()]
        for p in parts:
            if p in rads:
                # Skip noisy single-stroke primitives when decomposing deep sub-components or self-radicals
                if p in SINGLE_STROKE_RADS and (depth >= 1 or is_self_radical):
                    continue
                add_rad(p, is_primary=False)
            elif p in chars_db:
                before_len = len(found)
                walk(p, depth + 1, visited)
                if len(found) == before_len:
                    sub_rad = chars_db[p][0]
                    if sub_rad in rads and sub_rad not in SINGLE_STROKE_RADS:
                        add_rad(sub_rad, is_primary=False)

    walk(ch, 0)
    return found


def lookup_char_radical(ch: str) -> dict | None:
    db = load_radical_db()
    entry = db["chars"].get(ch)
    if not entry:
        return None
    rad = entry[0]
    parts = entry[1] if len(entry) > 1 else ""
    struct = entry[2] if len(entry) > 2 else ""
    rad_info = db["radicals"].get(rad, ["", ""])
    all_rads = extract_char_radicals(ch)
    return {
        "char": ch,
        "radical": rad,
        "radicalName": rad_info[0] if len(rad_info) > 0 else "",
        "radicalMeaning": rad_info[1] if len(rad_info) > 1 else "",
        "radicals": all_rads,
        "parts": parts,
        "structure": struct,
    }


def extract_hanzi_list(text: str) -> list[str]:
    return re.findall(r"[\u4e00-\u9fff]", text or "")


def get_word_char_radicals(hanzi: str) -> list[dict]:
    out = []
    for ch in extract_hanzi_list(hanzi):
        info = lookup_char_radical(ch)
        if info:
            out.append(info)
        else:
            out.append(
                {
                    "char": ch,
                    "radical": "",
                    "radicalName": "",
                    "radicalMeaning": "",
                    "radicals": [],
                    "parts": "",
                    "structure": "",
                }
            )
    return out


def default_radical_stat() -> dict:
    return {
        "attempts": 0,
        "clean": 0,
        "radicalMistakes": 0,
        "otherMistakes": 0,
        "hints": 0,
        "charsWritten": [],
        "lastSeenAt": None,
    }


def build_radical_summary(active_words: list[dict], data: dict) -> list[dict]:
    db = load_radical_db()
    rad_stats = data.get("radicalStats", {})
    if not isinstance(rad_stats, dict):
        rad_stats = {}

    deck_map: dict[str, dict] = {}
    for w in active_words:
        hz = w["hanzi"]
        for ch in extract_hanzi_list(hz):
            info = lookup_char_radical(ch)
            if not info:
                continue
            rad_entries = info.get("radicals") or (
                [{"radical": info["radical"], "name": info["radicalName"], "meaning": info["radicalMeaning"]}]
                if info.get("radical")
                else []
            )
            for re_item in rad_entries:
                rad = re_item.get("radical", "")
                if not rad:
                    continue
                slot = deck_map.setdefault(
                    rad,
                    {
                        "radical": rad,
                        "name": re_item.get("name", ""),
                        "meaning": re_item.get("meaning", ""),
                        "charsInDeck": [],
                        "wordsInDeck": [],
                    },
                )
                if ch not in slot["charsInDeck"]:
                    slot["charsInDeck"].append(ch)
                if hz not in slot["wordsInDeck"]:
                    slot["wordsInDeck"].append(hz)

    summary = []
    for rad, slot in deck_map.items():
        st = rad_stats.get(rad) or default_radical_stat()
        attempts = int(st.get("attempts", 0) or 0)
        clean = int(st.get("clean", 0) or 0)
        rad_err = int(st.get("radicalMistakes", 0) or 0)
        other_err = int(st.get("otherMistakes", 0) or 0)
        hints = int(st.get("hints", 0) or 0)
        chars_written = [c for c in (st.get("charsWritten") or []) if c in slot["charsInDeck"]]
        accuracy = round((clean / attempts) * 100) if attempts > 0 else None
        is_weak = attempts >= 2 and ((clean / attempts) < 0.65 or rad_err >= 3)

        summary.append(
            {
                "radical": rad,
                "name": slot["name"],
                "meaning": slot["meaning"],
                "totalCharsInDeck": len(slot["charsInDeck"]),
                "charsInDeck": slot["charsInDeck"],
                "wordsInDeck": slot["wordsInDeck"],
                "writtenChars": chars_written,
                "attempts": attempts,
                "clean": clean,
                "radicalMistakes": rad_err,
                "otherMistakes": other_err,
                "hints": hints,
                "accuracy": accuracy,
                "isWeak": is_weak,
                "lastSeenAt": st.get("lastSeenAt"),
            }
        )

    # Sort: weak radicals first, then practiced radicals by attempts DESC, then deck frequency DESC
    summary.sort(
        key=lambda x: (
            not x["isWeak"],
            x["attempts"] == 0,
            -x["totalCharsInDeck"],
            -x["attempts"],
            x["radical"],
        )
    )
    return summary

# ---- FSRS-4.5 Constants (tuned for Chinese HSK 2-3 sessions/week, zero external deps) ----
# Calibrated so Good on-time progresses ~2d -> ~6-7d -> ~15-19d (mastered) -> ~38d -> ~85d
FSRS_W = (
    0.4872,   # w0: initial stability for Again
    1.2500,   # w1: initial stability for Hard (~1d)
    2.1000,   # w2: initial stability for Good (~2d)
    5.5000,   # w3: initial stability for Easy (~5-6d)
    5.1618,   # w4: initial difficulty base
    1.2298,   # w5: initial difficulty grade slope
    0.8975,   # w6: difficulty update slope
    0.0500,   # w7: mean reversion weight (prevents Ease Hell)
    1.1800,   # w8: recall stability factor (calibrated for Hanzi retention curve)
    0.1367,   # w9: stability decay exponent
    1.0461,   # w10: retrievability gain factor (automatic late-review bonus)
    2.1072,   # w11: lapse stability base
    0.0793,   # w12: lapse difficulty exponent
    0.3246,   # w13: lapse stability exponent (retains relearning savings)
    1.5870,   # w14: lapse retrievability exponent
    0.3500,   # w15: hard penalty
    1.8500,   # w16: easy bonus
)
FSRS_DECAY = -0.5
FSRS_FACTOR = 19.0 / 81.0
DEFAULT_RETENTION = 0.90
MAX_INTERVAL_DAYS = 180
ROLLOVER_HOUR = 4  # Study day rolls over at 04:00 local time
LEECH_LAPSES_THRESHOLD = 5

PINYIN_RE = re.compile(r"^[a-zA-ZüÜvVāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ1-5\s'’\-/·.,]+$")
VIET_SPECIFIC_RE = re.compile(
    r"[ăâđêôơưĂÂĐÊÔƠƯằắẳẵặầấẩẫậềếểễệồốổỗộờớởỡợừứửữựàảãạèẻẽẹìỉĩịòỏõọùủũụỳýỷỹỵ]"
)


def now_local() -> datetime:
    return datetime.now().astimezone()


def iso_now() -> str:
    return now_local().isoformat(timespec="seconds")


def parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts)
        if dt.tzinfo is None:
            dt = dt.astimezone()
        return dt
    except ValueError:
        return None


def study_day_of(dt: datetime) -> date:
    """Return logical study date using 04:00 AM rollover."""
    return (dt - timedelta(hours=ROLLOVER_HOUR)).date()


def rollover_datetime(target_day: date, tzinfo) -> datetime:
    return datetime(target_day.year, target_day.month, target_day.day, ROLLOVER_HOUR, 0, 0, tzinfo=tzinfo)


def next_review_at_for_days(current_dt: datetime, interval_days: int) -> datetime:
    if interval_days <= 0:
        return current_dt
    target_day = study_day_of(current_dt) + timedelta(days=interval_days)
    return rollover_datetime(target_day, current_dt.tzinfo)


def looks_like_pinyin(text: str) -> bool:
    s = text.strip()
    if not s:
        return False
    if VIET_SPECIFIC_RE.search(s):
        return False
    return bool(PINYIN_RE.match(s))


def parse_words_markdown() -> list[dict]:
    """
    Read HSK 1 3.0.md live.
    Supports:
      - Hanzi
      - Hanzi：pinyin
      - Hanzi：nghĩa  (auto-detected if not pinyin)
      - Hanzi：pinyin：nghĩa
      - Pipe syntax: Hanzi | nghĩa  or  Hanzi | pinyin | nghĩa
    """
    if not WORDS_FILE.exists():
        return []

    text = WORDS_FILE.read_text(encoding="utf-8-sig")
    words = []
    seen = set()

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        # Skip markdown headings, comments, tables header/divider & horizontal rules
        if re.match(r"^#{1,6}\s", line) or re.match(r"^[-*_]{3,}$", line):
            continue
        if line.startswith(">") or line.startswith("<!--"):
            continue
        # Strip optional bullet or numbered list prefix
        line = re.sub(r"^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)", "", line).strip()
        line = line.replace("**", "").strip()
        if not line:
            continue

        hanzi = line
        manual_pinyin = ""
        meaning = ""

        if "|" in line:
            parts = [p.strip() for p in line.split("|") if p.strip() != ""]
            if parts:
                hanzi = parts[0]
                if len(parts) == 2:
                    if looks_like_pinyin(parts[1]):
                        manual_pinyin = parts[1]
                    else:
                        meaning = parts[1]
                elif len(parts) >= 3:
                    manual_pinyin = parts[1]
                    meaning = " | ".join(parts[2:])
        elif re.search(r"[:：]", line):
            parts = [p.strip() for p in re.split(r"[:：]", line, maxsplit=2)]
            hanzi = parts[0]
            if len(parts) == 2 and parts[1]:
                if looks_like_pinyin(parts[1]):
                    manual_pinyin = parts[1]
                else:
                    meaning = parts[1]
            elif len(parts) >= 3:
                manual_pinyin = parts[1]
                meaning = parts[2]

        if not hanzi or hanzi in seen:
            continue
        seen.add(hanzi)
        words.append({"hanzi": hanzi, "manualPinyin": manual_pinyin, "meaning": meaning})

    return words


# ---- FSRS Math Helpers ----

def clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def fsrs_retrievability(elapsed_days: float, stability: float) -> float:
    if stability <= 0:
        return 0.0
    if elapsed_days <= 0:
        return 1.0
    return (1.0 + FSRS_FACTOR * elapsed_days / stability) ** FSRS_DECAY


def fsrs_interval(stability: float, retention: float = DEFAULT_RETENTION) -> int:
    if stability <= 0:
        return 1
    raw = (stability / FSRS_FACTOR) * (retention ** (1.0 / FSRS_DECAY) - 1.0)
    return int(clamp(round(raw), 1, MAX_INTERVAL_DAYS))


def fsrs_init_stability(rating: int) -> float:
    return FSRS_W[clamp_int(rating, 1, 4) - 1]


def fsrs_init_difficulty(rating: int) -> float:
    return clamp(FSRS_W[4] - (rating - 3) * FSRS_W[5], 1.0, 10.0)


def fsrs_next_difficulty(d: float, rating: int) -> float:
    d0_good = FSRS_W[4]
    next_d = d - FSRS_W[6] * (rating - 3)
    reverted = FSRS_W[7] * d0_good + (1.0 - FSRS_W[7]) * next_d
    return clamp(reverted, 1.0, 10.0)


def fsrs_next_recall_stability(d: float, s: float, r: float, rating: int) -> float:
    hard_penalty = FSRS_W[15] if rating == 2 else 1.0
    easy_bonus = FSRS_W[16] if rating == 4 else 1.0
    gain = (
        math.exp(FSRS_W[8])
        * (11.0 - d)
        * (max(0.1, s) ** (-FSRS_W[9]))
        * (math.exp(FSRS_W[10] * (1.0 - r)) - 1.0)
        * hard_penalty
        * easy_bonus
    )
    return clamp(s * (1.0 + gain), 0.1, float(MAX_INTERVAL_DAYS * 2))


def fsrs_next_lapse_stability(d: float, s: float, r: float) -> float:
    new_s = (
        FSRS_W[11]
        * (d ** (-FSRS_W[12]))
        * (((max(0.1, s) + 1.0) ** FSRS_W[13]) - 1.0)
        * math.exp(FSRS_W[14] * (1.0 - r))
    )
    return clamp(new_s, 0.5, max(0.5, s))


def clamp_int(v: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, int(v)))


def apply_fuzz(interval_days: int, min_days: int = 1) -> int:
    if interval_days < 7:
        return max(min_days, interval_days)
    fuzzed = int(round(interval_days * random.uniform(0.90, 1.10)))
    return int(clamp(fuzzed, max(min_days, 7), MAX_INTERVAL_DAYS))


# ---- Data Model & v1 -> v2 Migration ----

def default_skill() -> dict:
    return {
        "status": "new",  # new | learning | mastered
        "stability": 0.0,
        "difficulty": 5.0,
        "reps": 0,
        "streak": 0,
        "lapses": 0,
        "attempts": 0,
        "correct": 0,
        "forgot": 0,
        "intervalDays": 0,
        "nextReviewAt": iso_now(),
        "lastReviewedAt": None,
        "lastRating": None,
        "lastLapseDay": None,
        "pendingRetry": False,
    }


def default_record(hanzi: str, pinyin: str = "", meaning: str = "") -> dict:
    return {
        "hanzi": hanzi,
        "pinyin": pinyin,
        "meaning": meaning,
        "skills": {
            "read": default_skill(),
            "write": default_skill(),
        },
    }


def normalize_skill(raw: dict | None) -> dict:
    base = default_skill()
    if isinstance(raw, dict):
        base.update({k: v for k, v in raw.items() if k in base})
    return base


def migrate_v1_record(hanzi: str, old: dict) -> dict:
    """Convert v1 unified SM-2 record into v2 split read/write FSRS record."""
    rec = default_record(hanzi, old.get("pinyin", ""), old.get("meaning", ""))
    last_card_type = old.get("lastCardType")
    target_skill = "write" if last_card_type == "pinyin-to-hanzi" else "read"

    sk = rec["skills"][target_skill]
    old_status = old.get("status", "new")
    reps = int(old.get("reps", 0) or 0)
    streak = int(old.get("streak", 0) or 0)
    attempts = int(old.get("attempts", 0) or 0)
    correct = int(old.get("correct", 0) or 0)
    forgot = int(old.get("forgot", 0) or 0)
    interval_days = int(old.get("intervalDays", 0) or 0)
    ease = float(old.get("ease", 2.5) or 2.5)

    if old_status != "new" or attempts > 0:
        # Map ease [1.3..3.0] gently to FSRS difficulty [3.5..7.5] (curing early v1 Ease Hell!)
        diff = clamp(5.0 + (2.5 - ease) * 2.2, 3.0, 7.8)
        stab = max(1.2, float(interval_days)) if reps > 0 else 0.8
        sk["status"] = "mastered" if (streak >= 3 and stab >= 9.0) else "learning"
        sk["stability"] = round(stab, 3)
        sk["difficulty"] = round(diff, 3)
        sk["reps"] = reps
        sk["streak"] = streak
        # Count at most 1 lapse from v1 day-1 retries to avoid penalizing historical Ease Hell
        sk["lapses"] = min(forgot, max(1, reps)) if forgot > 0 else 0
        sk["attempts"] = attempts
        sk["correct"] = correct
        sk["forgot"] = forgot
        sk["intervalDays"] = interval_days
        sk["lastReviewedAt"] = old.get("lastReviewedAt")
        sk["lastRating"] = 3 if streak > 0 else 1

        # Snap existing nextReviewAt to 04:00 rollover of its scheduled study day
        due_dt = parse_iso(old.get("nextReviewAt"))
        if due_dt is not None and interval_days > 0:
            last_dt = parse_iso(old.get("lastReviewedAt")) or now_local()
            snapped = next_review_at_for_days(last_dt, interval_days)
            sk["nextReviewAt"] = snapped.isoformat(timespec="seconds")
        else:
            sk["nextReviewAt"] = old.get("nextReviewAt") or iso_now()

    return rec


def load_progress() -> dict:
    if not PROGRESS_JSON.exists():
        return {
            "version": 2,
            "sourceFile": WORDS_FILE.name,
            "updatedAt": iso_now(),
            "settings": {"desiredRetention": DEFAULT_RETENTION, "rolloverHour": ROLLOVER_HOUR},
            "records": {},
            "radicalStats": {},
        }
    try:
        data = json.loads(PROGRESS_JSON.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("records"), dict):
            raise ValueError("Invalid progress.json structure")
    except Exception:
        return {
            "version": 2,
            "sourceFile": WORDS_FILE.name,
            "updatedAt": iso_now(),
            "settings": {"desiredRetention": DEFAULT_RETENTION, "rolloverHour": ROLLOVER_HOUR},
            "records": {},
            "radicalStats": {},
        }

    # Check if migration from v1 is needed
    needs_migration = data.get("version", 1) < 2 or any(
        isinstance(r, dict) and "skills" not in r for r in data.get("records", {}).values()
    )
    if needs_migration:
        if not PROGRESS_V1_BAK.exists():
            try:
                PROGRESS_V1_BAK.write_text(
                    json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8"
                )
            except Exception:
                pass
        new_records = {}
        for hz, rec in data.get("records", {}).items():
            if isinstance(rec, dict) and "skills" in rec:
                rec["skills"] = {
                    "read": normalize_skill(rec["skills"].get("read")),
                    "write": normalize_skill(rec["skills"].get("write")),
                }
                new_records[hz] = rec
            elif isinstance(rec, dict):
                new_records[hz] = migrate_v1_record(hz, rec)
        data = {
            "version": 2,
            "sourceFile": WORDS_FILE.name,
            "updatedAt": iso_now(),
            "settings": {"desiredRetention": DEFAULT_RETENTION, "rolloverHour": ROLLOVER_HOUR},
            "records": new_records,
            "radicalStats": data.get("radicalStats", {}) if isinstance(data.get("radicalStats"), dict) else {},
            "_migrated": True,
        }
    else:
        data.setdefault("settings", {"desiredRetention": DEFAULT_RETENTION, "rolloverHour": ROLLOVER_HOUR})
        if not isinstance(data.get("radicalStats"), dict):
            data["radicalStats"] = {}
        for hz, rec in list(data["records"].items()):
            if not isinstance(rec, dict):
                data["records"][hz] = default_record(hz)
                continue
            rec.setdefault("meaning", "")
            skills = rec.setdefault("skills", {})
            skills["read"] = normalize_skill(skills.get("read"))
            skills["write"] = normalize_skill(skills.get("write"))

    return data


def has_hanzi_chars(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text or ""))


def compute_word_status(rec: dict) -> str:
    r_st = rec["skills"]["read"]["status"]
    w_st = rec["skills"]["write"]["status"]
    if not has_hanzi_chars(rec.get("hanzi", "")):
        return r_st
    if r_st == "mastered" and w_st == "mastered":
        return "mastered"
    if r_st == "new" and w_st == "new":
        return "new"
    return "learning"


def enrich_skill(sk: dict, current_dt: datetime) -> dict:
    status = sk.get("status", "new")
    due_dt = parse_iso(sk.get("nextReviewAt"))
    last_dt = parse_iso(sk.get("lastReviewedAt"))
    stability = float(sk.get("stability", 0.0) or 0.0)
    interval_days = int(sk.get("intervalDays", 0) or 0)

    is_due = (
        status == "new"
        or bool(sk.get("pendingRetry"))
        or due_dt is None
        or due_dt <= current_dt
    )

    overdue_days = 0.0
    if is_due and status != "new" and due_dt is not None:
        overdue_days = max(0.0, (current_dt - due_dt).total_seconds() / 86400.0)

    elapsed_days = (
        max(0.0, (current_dt - last_dt).total_seconds() / 86400.0) if last_dt else 0.0
    )
    retrievability = (
        round(fsrs_retrievability(elapsed_days, stability), 4)
        if status != "new" and stability > 0
        else 0.0
    )
    overdue_ratio = (
        round(overdue_days / max(1.0, float(interval_days)), 3)
        if is_due and status != "new"
        else 0.0
    )

    out = dict(sk)
    out.update(
        {
            "isDue": is_due,
            "overdueDays": round(overdue_days, 2),
            "overdueRatio": overdue_ratio,
            "retrievability": retrievability,
        }
    )
    return out


def format_skill_due(sk: dict, current_dt: datetime) -> str:
    st = sk.get("status", "new")
    if st == "new":
        return "Chưa học"
    if sk.get("pendingRetry"):
        return "Ôn ngay"
    due_dt = parse_iso(sk.get("nextReviewAt"))
    if not due_dt or due_dt <= current_dt:
        return "Đến hạn"
    cur_day = study_day_of(current_dt)
    due_day = study_day_of(due_dt)
    diff_days = (due_day - cur_day).days
    if diff_days <= 0:
        hours = max(1, int(round((due_dt - current_dt).total_seconds() / 3600.0)))
        return f"~{hours}g"
    if diff_days == 1:
        return "Ngày mai"
    return f"+{diff_days}d ({due_dt.strftime('%d/%m')})"


WEEKDAY_VI = ("Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ Nhật")


def build_upcoming_forecast(
    active_words: list[dict], data: dict, current_dt: datetime, days: int = 3
) -> list[dict]:
    """Count unique words & read/write skills coming due on each of the next N study days."""
    records = data.get("records", {})
    today = study_day_of(current_dt)
    labels = {1: "Ngày mai", 2: "Ngày kia", 3: "Sau 3 ngày"}

    buckets = {}
    for offset in range(1, days + 1):
        target_day = today + timedelta(days=offset)
        buckets[offset] = {
            "offset": offset,
            "label": labels.get(offset, f"+{offset} ngày"),
            "date": target_day.isoformat(),
            "dateShort": target_day.strftime("%d/%m"),
            "weekday": WEEKDAY_VI[target_day.weekday()],
            "wordCount": 0,
            "readCount": 0,
            "writeCount": 0,
            "estMinutes": 0,
            "words": [],
            "_seen": set(),
        }

    for w in active_words:
        hz = w["hanzi"]
        rec = records.get(hz)
        if not isinstance(rec, dict) or not isinstance(rec.get("skills"), dict):
            continue

        for sk_name in ("read", "write"):
            if sk_name == "write" and not has_hanzi_chars(hz):
                continue
            sk = rec["skills"].get(sk_name)
            if not isinstance(sk, dict):
                continue
            if sk.get("status", "new") == "new" or sk.get("pendingRetry"):
                continue
            due_dt = parse_iso(sk.get("nextReviewAt"))
            if not due_dt:
                continue
            diff = (study_day_of(due_dt) - today).days
            if 1 <= diff <= days:
                b = buckets[diff]
                if sk_name == "read":
                    b["readCount"] += 1
                else:
                    b["writeCount"] += 1
                if hz not in b["_seen"]:
                    b["_seen"].add(hz)
                    b["words"].append(hz)

    result = []
    for offset in range(1, days + 1):
        b = buckets[offset]
        b["wordCount"] = len(b["words"])
        # Estimate ~15s per Read card, ~35s per Write card
        total_sec = b["readCount"] * 15 + b["writeCount"] * 35
        b["estMinutes"] = math.ceil(total_sec / 60) if total_sec > 0 else 0
        b.pop("_seen", None)
        result.append(b)
    return result


def status_label(status: str) -> str:
    return {
        "mastered": "Đã nắm vững",
        "learning": "Đang học",
        "new": "Chưa học",
    }.get(status, "Chưa học")


def save_progress(data: dict, active_words: list[dict]) -> None:
    data.pop("_migrated", None)
    data["version"] = 2
    data["updatedAt"] = iso_now()
    data["sourceFile"] = WORDS_FILE.name

    tmp_json = PROGRESS_JSON.with_suffix(".json.tmp")
    tmp_json.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_json, PROGRESS_JSON)

    # Generate human-readable E:\HSK\progress.md
    current_dt = now_local()
    records = data.get("records", {})
    total = len(active_words)
    mastered = 0
    learning = 0
    new_count = 0
    due_skills = 0
    leech_count = 0

    rows = []
    for idx, w in enumerate(active_words, start=1):
        hz = w["hanzi"]
        rec = records.get(hz) or default_record(hz, w.get("manualPinyin", ""), w.get("meaning", ""))
        r_sk = enrich_skill(rec["skills"]["read"], current_dt)
        w_sk = enrich_skill(rec["skills"]["write"], current_dt)

        word_st = compute_word_status(rec)
        if word_st == "mastered":
            mastered += 1
        elif word_st == "learning":
            learning += 1
        else:
            new_count += 1

        if r_sk["isDue"]:
            due_skills += 1
        if has_hanzi_chars(hz) and w_sk["isDue"] and (r_sk["correct"] > 0 or w_sk["status"] != "new"):
            due_skills += 1

        total_lapses = r_sk["lapses"] + w_sk["lapses"]
        is_leech = total_lapses >= LEECH_LAPSES_THRESHOLD or r_sk["lapses"] >= 4 or w_sk["lapses"] >= 4
        if is_leech:
            leech_count += 1

        pinyin = w.get("manualPinyin") or rec.get("pinyin") or "—"
        meaning = w.get("meaning") or rec.get("meaning") or "—"

        r_cell = (
            "Chưa học"
            if r_sk["status"] == "new"
            else f"{status_label(r_sk['status'])} · {format_skill_due(r_sk, current_dt)}"
        )
        if r_sk["stability"] > 0:
            r_cell += f" (S={r_sk['stability']:.1f})"

        w_cell = (
            "Chưa học"
            if w_sk["status"] == "new"
            else f"{status_label(w_sk['status'])} · {format_skill_due(w_sk, current_dt)}"
        )
        if w_sk["stability"] > 0:
            w_cell += f" (S={w_sk['stability']:.1f})"

        attempts = r_sk["attempts"] + w_sk["attempts"]
        correct = r_sk["correct"] + w_sk["correct"]
        pct = f"{round(correct / attempts * 100)}%" if attempts else "—"
        st_display = f"{status_label(word_st)}{' ⚠' if is_leech else ''}"

        rows.append(
            f"| {idx} | {hz} | {pinyin} | {meaning} | {st_display} | {r_cell} | {w_cell} | {correct}/{attempts} ({pct}) | {total_lapses} |"
        )

    rad_summary = build_radical_summary(active_words, data)
    practiced_rads = [r for r in rad_summary if r["attempts"] > 0]
    rad_md_lines = []
    if practiced_rads:
        rad_md_lines.extend(
            [
                "",
                "## Theo dõi Bộ thủ khi viết chữ",
                "",
                "| Bộ thủ | Tên Hán–Việt | Nghĩa | Chữ đã viết / Danh sách | Viết sạch | Sai nét bộ thủ | Trạng thái |",
                "|---|---|---|---|---:|---:|---|",
            ]
        )
        for r in practiced_rads:
            acc = f"{r['clean']}/{r['attempts']} ({r['accuracy']}%)"
            flag = "⚠ Cần luyện" if r["isWeak"] else "Ổn định"
            chars_str = f"{len(r['writtenChars'])}/{r['totalCharsInDeck']} ({', '.join(r['charsInDeck'])})"
            rad_md_lines.append(
                f"| {r['radical']} | {r['name']} | {r['meaning']} | {chars_str} | {acc} | {r['radicalMistakes']} | {flag} |"
            )

    upcoming_3 = build_upcoming_forecast(active_words, data, current_dt, days=3)
    forecast_parts = [
        f"{d['label']} ({d['dateShort']}): **{d['wordCount']} từ** ({d['readCount']} Đọc · {d['writeCount']} Viết)"
        for d in upcoming_3
    ]

    md_lines = [
        "# Thống kê học từ vựng — HSK 1 3.0 (FSRS v2)",
        "",
        f"- **Cập nhật lần cuối**: `{current_dt.strftime('%Y-%m-%d %H:%M:%S')}`",
        f"- **File nguồn**: `{WORDS_FILE.name}` (hỗ trợ `Chữ Hán`, `Chữ Hán：pinyin`, `Chữ Hán：pinyin：nghĩa` hoặc `Chữ Hán | nghĩa`)",
        f"- **Tổng số từ**: **{total}** | **Đã nắm vững (cả Đọc & Viết)**: **{mastered}** | **Đang học**: **{learning}** | **Chưa học**: **{new_count}** | **Thẻ kỹ năng đến hạn**: **{due_skills}** | **Từ hay quên (⚠)**: **{leech_count}**",
        f"- **Dự báo 3 ngày tới**: {' | '.join(forecast_parts)}",
        "",
        "> Tự động đồng bộ song song với `progress.json` sau mỗi lượt ôn. Lịch ôn chốt theo đầu ngày học (`04:00` sáng).",
        "",
        "| # | Chữ Hán | Pinyin | Nghĩa | Trạng thái | Đọc (Chữ→Pinyin) | Viết (Pinyin→Chữ) | Đúng / Tổng | Lần quên |",
        "|---:|---|---|---|---|---|---|---|---:|",
        *rows,
        *rad_md_lines,
        "",
    ]
    tmp_md = PROGRESS_MD.with_suffix(".md.tmp")
    tmp_md.write_text("\n".join(md_lines), encoding="utf-8")
    os.replace(tmp_md, PROGRESS_MD)


def build_state_payload() -> dict:
    with STATE_LOCK:
        active_words = parse_words_markdown()
        data = load_progress()
        records = data.setdefault("records", {})
        current_dt = now_local()
        changed = bool(data.pop("_migrated", False)) or not PROGRESS_JSON.exists() or not PROGRESS_MD.exists()

        merged = []
        for idx, w in enumerate(active_words, start=1):
            hz = w["hanzi"]
            manual_py = w["manualPinyin"]
            manual_meaning = w["meaning"]
            rec = records.get(hz)
            if not rec:
                resolved_meaning = manual_meaning or lookup_meaning_offline(hz)
                rec = default_record(hz, manual_py, resolved_meaning)
                records[hz] = rec
                changed = True
            else:
                if manual_py and rec.get("pinyin") != manual_py:
                    rec["pinyin"] = manual_py
                    changed = True
                if manual_meaning:
                    if rec.get("meaning") != manual_meaning:
                        rec["meaning"] = manual_meaning
                        changed = True
                elif not rec.get("meaning"):
                    auto_m = lookup_meaning_offline(hz)
                    if auto_m:
                        rec["meaning"] = auto_m
                        changed = True

            r_sk = enrich_skill(rec["skills"]["read"], current_dt)
            w_sk = enrich_skill(rec["skills"]["write"], current_dt)
            word_status = compute_word_status(rec)
            total_lapses = r_sk["lapses"] + w_sk["lapses"]
            is_leech = total_lapses >= LEECH_LAPSES_THRESHOLD or r_sk["lapses"] >= 4 or w_sk["lapses"] >= 4
            attempts = r_sk["attempts"] + w_sk["attempts"]
            correct = r_sk["correct"] + w_sk["correct"]
            forgot = r_sk["forgot"] + w_sk["forgot"]

            merged.append(
                {
                    "hanzi": hz,
                    "fileOrder": idx,
                    "pinyin": manual_py or rec.get("pinyin", ""),
                    "hasManualPinyin": bool(manual_py),
                    "meaning": manual_meaning or rec.get("meaning", ""),
                    "status": word_status,
                    "isLeech": is_leech,
                    "attempts": attempts,
                    "correct": correct,
                    "forgot": forgot,
                    "lapses": total_lapses,
                    "charRadicals": get_word_char_radicals(hz),
                    "skills": {
                        "read": r_sk,
                        "write": w_sk,
                    },
                }
            )

        if changed:
            save_progress(data, active_words)

        return {
            "version": 2,
            "sourceFile": str(WORDS_FILE),
            "progressJson": str(PROGRESS_JSON),
            "progressMd": str(PROGRESS_MD),
            "serverTime": iso_now(),
            "studyDay": study_day_of(current_dt).isoformat(),
            "settings": data.get("settings", {"desiredRetention": DEFAULT_RETENTION, "rolloverHour": ROLLOVER_HOUR}),
            "words": merged,
            "radicals": build_radical_summary(active_words, data),
            "upcoming3Days": build_upcoming_forecast(active_words, data, current_dt, days=3),
        }


def _apply_fsrs_to_skill(
    sk: dict,
    rating: int,
    current_dt: datetime,
    retention: float,
    is_retry: bool,
) -> dict:
    """Apply FSRS-4.5 update cleanly to a single skill dict."""
    rating = clamp_int(rating, 1, 4)
    today_str = study_day_of(current_dt).isoformat()
    last_dt = parse_iso(sk.get("lastReviewedAt"))
    due_dt = parse_iso(sk.get("nextReviewAt"))

    elapsed_days = (
        max(0.0, (current_dt - last_dt).total_seconds() / 86400.0) if last_dt else 0.0
    )
    was_new = sk.get("status", "new") == "new"
    was_due = was_new or bool(sk.get("pendingRetry")) or due_dt is None or due_dt <= current_dt

    sk["attempts"] = int(sk.get("attempts", 0)) + 1
    sk["lastReviewedAt"] = current_dt.isoformat(timespec="seconds")
    sk["lastRating"] = rating

    # Case 1: Forgot (Again = 1)
    if rating == 1:
        sk["forgot"] = int(sk.get("forgot", 0)) + 1
        sk["streak"] = 0
        sk["pendingRetry"] = True
        sk["status"] = "learning"

        # Prevent same-day double penalty (no Ease Hell from intra-session retries!)
        already_lapsed_today = sk.get("lastLapseDay") == today_str
        if not already_lapsed_today:
            sk["lastLapseDay"] = today_str
            if was_new:
                sk["stability"] = round(fsrs_init_stability(1), 3)
                sk["difficulty"] = round(fsrs_init_difficulty(1), 3)
            else:
                sk["lapses"] = int(sk.get("lapses", 0)) + 1
                old_s = float(sk.get("stability", 1.0) or 1.0)
                old_d = float(sk.get("difficulty", 5.0) or 5.0)
                r = fsrs_retrievability(elapsed_days, old_s)
                sk["stability"] = round(fsrs_next_lapse_stability(old_d, old_s, r), 3)
                sk["difficulty"] = round(fsrs_next_difficulty(old_d, 1), 3)

        sk["intervalDays"] = 0
        sk["nextReviewAt"] = current_dt.isoformat(timespec="seconds")
        return sk

    # Case 2: Remembered (Hard=2, Good=3, Easy=4)
    sk["correct"] = int(sk.get("correct", 0)) + 1

    # Subcase 2a: Same-session retry graduation (working memory, NOT long-term recall)
    if is_retry or sk.get("pendingRetry"):
        sk["pendingRetry"] = False
        sk["reps"] = max(1, int(sk.get("reps", 0)))
        sk["streak"] = 1
        post_lapse_s = float(sk.get("stability", 0.8) or 0.8)
        # Graduate gently: 1 day for new/weak cards; up to 3 days if previously strong card retained high post-lapse S
        if rating == 2:
            interval = 1
        elif post_lapse_s >= 3.0 and rating >= 3:
            interval = min(3, max(1, int(round(post_lapse_s * 0.6))))
        else:
            interval = 1
        sk["intervalDays"] = interval
        sk["status"] = "learning"
        sk["nextReviewAt"] = next_review_at_for_days(current_dt, interval).isoformat(timespec="seconds")
        return sk

    # Subcase 2b: Early review protection (reviewed way before due date -> do not inflate streak/interval)
    if not was_due and elapsed_days < 0.5:
        return sk

    sk["pendingRetry"] = False
    sk["reps"] = int(sk.get("reps", 0)) + 1
    sk["streak"] = int(sk.get("streak", 0)) + 1

    if was_new:
        new_s = fsrs_init_stability(rating)
        new_d = fsrs_init_difficulty(rating)
        # Tune first-step intervals for 2-3 sessions/week: Hard=1d, Good=2-3d, Easy=6-7d
        base_interval = fsrs_interval(new_s, retention)
        if rating == 2:
            interval = max(1, min(2, base_interval))
        elif rating == 3:
            interval = max(2, min(3, base_interval))
        else:
            interval = max(5, min(8, base_interval))
    else:
        old_s = max(0.5, float(sk.get("stability", 1.5) or 1.5))
        old_d = clamp(float(sk.get("difficulty", 5.0) or 5.0), 1.0, 10.0)
        old_interval = int(sk.get("intervalDays", 1) or 1)

        r = fsrs_retrievability(elapsed_days, old_s)
        new_d = fsrs_next_difficulty(old_d, rating)
        new_s = fsrs_next_recall_stability(old_d, old_s, r, rating)

        raw_interval = fsrs_interval(new_s, retention)
        if rating == 2:
            # Hard: modest growth, never jumps huge
            min_next = max(1, old_interval)
            interval = int(clamp(raw_interval, min_next, max(min_next + 2, int(round(old_interval * 1.35)))))
        elif rating == 3:
            min_next = old_interval + 1 if was_due else old_interval
            interval = apply_fuzz(max(min_next, raw_interval), min_days=min_next)
        else:
            min_next = max(old_interval + 2, int(round(old_interval * 1.5))) if was_due else old_interval + 1
            interval = apply_fuzz(max(min_next, raw_interval), min_days=min_next)

    sk["stability"] = round(new_s, 3)
    sk["difficulty"] = round(new_d, 3)
    sk["intervalDays"] = interval
    sk["status"] = "mastered" if (sk["streak"] >= 3 and new_s >= 9.0 and interval >= 9) else "learning"
    sk["nextReviewAt"] = next_review_at_for_days(current_dt, interval).isoformat(timespec="seconds")
    return sk


def _record_radical_stats(data: dict, char_stats: list[dict] | None, current_dt: datetime) -> None:
    if not isinstance(char_stats, list) or not char_stats:
        return
    rad_stats = data.setdefault("radicalStats", {})
    now_str = current_dt.isoformat(timespec="seconds")

    for item in char_stats:
        if not isinstance(item, dict):
            continue
        ch = str(item.get("char", "")).strip()
        if not ch:
            continue
        info = lookup_char_radical(ch)
        if not info:
            continue
        rad_entries = info.get("radicals") or (
            [{"radical": info["radical"], "isPrimary": True}] if info.get("radical") else []
        )
        completed = bool(item.get("completed", False))
        rad_err = max(0, int(item.get("radicalMistakes", 0) or 0))
        other_err = max(0, int(item.get("otherMistakes", 0) or 0))
        hints = max(0, int(item.get("hints", 0) or 0))

        for re_item in rad_entries:
            rad = re_item.get("radical", "")
            if not rad:
                continue
            is_primary = bool(re_item.get("isPrimary", False))
            st = rad_stats.get(rad)
            if not isinstance(st, dict):
                st = default_radical_stat()
                rad_stats[rad] = st

            st["attempts"] = int(st.get("attempts", 0) or 0) + 1
            if is_primary:
                if completed and rad_err == 0 and hints == 0:
                    st["clean"] = int(st.get("clean", 0) or 0) + 1
                st["radicalMistakes"] = int(st.get("radicalMistakes", 0) or 0) + rad_err
                st["otherMistakes"] = int(st.get("otherMistakes", 0) or 0) + other_err
            else:
                if completed and other_err == 0 and hints == 0:
                    st["clean"] = int(st.get("clean", 0) or 0) + 1
                st["otherMistakes"] = int(st.get("otherMistakes", 0) or 0) + other_err
            st["hints"] = int(st.get("hints", 0) or 0) + hints
            st["lastSeenAt"] = now_str

            chars_written = st.setdefault("charsWritten", [])
            if completed and ch not in chars_written:
                chars_written.append(ch)


def apply_review(
    hanzi: str,
    skill: str,
    rating: int,
    is_retry: bool = False,
    practice_only: bool = False,
    override: bool = False,
    char_stats: list[dict] | None = None,
) -> dict:
    if skill not in ("read", "write"):
        skill = "write" if skill == "pinyin-to-hanzi" else "read"

    with STATE_LOCK:
        active_words = parse_words_markdown()
        data = load_progress()
        records = data.setdefault("records", {})
        rec = records.get(hanzi) or default_record(hanzi)
        records[hanzi] = rec
        current_dt = now_local()
        retention = float(data.get("settings", {}).get("desiredRetention", DEFAULT_RETENTION))

        key = (hanzi, skill)

        if practice_only:
            # Free practice mode: NEVER mutates SRS schedule, stability, difficulty, or mastery
            r_sk = enrich_skill(rec["skills"]["read"], current_dt)
            w_sk = enrich_skill(rec["skills"]["write"], current_dt)
            return {
                "hanzi": hanzi,
                "skill": skill,
                "practiceOnly": True,
                "wordStatus": compute_word_status(rec),
                "skillRecord": enrich_skill(rec["skills"][skill], current_dt),
                "skills": {"read": r_sk, "write": w_sk},
                "radicals": build_radical_summary(active_words, data),
            }

        if override and key in LAST_SNAPSHOTS:
            # Atomic rollback to state right before the just-submitted review
            snap = LAST_SNAPSHOTS[key]
            rec["skills"][skill] = copy.deepcopy(snap["before"])
            is_retry = snap["isRetry"]
        else:
            LAST_SNAPSHOTS[key] = {
                "before": copy.deepcopy(rec["skills"][skill]),
                "isRetry": bool(is_retry),
            }
            if skill == "write" and char_stats:
                _record_radical_stats(data, char_stats, current_dt)

        _apply_fsrs_to_skill(rec["skills"][skill], rating, current_dt, retention, is_retry)
        save_progress(data, active_words)

        r_sk = enrich_skill(rec["skills"]["read"], current_dt)
        w_sk = enrich_skill(rec["skills"]["write"], current_dt)
        total_lapses = r_sk["lapses"] + w_sk["lapses"]
        is_leech = total_lapses >= LEECH_LAPSES_THRESHOLD or r_sk["lapses"] >= 4 or w_sk["lapses"] >= 4

        return {
            "hanzi": hanzi,
            "skill": skill,
            "practiceOnly": False,
            "wordStatus": compute_word_status(rec),
            "isLeech": is_leech,
            "attempts": r_sk["attempts"] + w_sk["attempts"],
            "correct": r_sk["correct"] + w_sk["correct"],
            "forgot": r_sk["forgot"] + w_sk["forgot"],
            "lapses": total_lapses,
            "skillRecord": enrich_skill(rec["skills"][skill], current_dt),
            "skills": {"read": r_sk, "write": w_sk},
            "radicals": build_radical_summary(active_words, data),
            "upcoming3Days": build_upcoming_forecast(active_words, data, current_dt, days=3),
        }


def lookup_or_save_meaning(hanzi: str, custom_meaning: str | None = None) -> tuple[str, str]:
    """Return (meaning, source) for a word, using offline dict -> cache -> online fallback."""
    hz = (hanzi or "").strip()
    if not hz:
        return "", "none"

    if custom_meaning is not None:
        cleaned = custom_meaning.strip()
        with STATE_LOCK:
            active_words = parse_words_markdown()
            data = load_progress()
            records = data.setdefault("records", {})
            rec = records.get(hz) or default_record(hz)
            records[hz] = rec
            rec["meaning"] = cleaned
            save_progress(data, active_words)
        return cleaned, "custom"

    with STATE_LOCK:
        data = load_progress()
        rec = data.get("records", {}).get(hz)
        existing = (rec.get("meaning") or "").strip() if isinstance(rec, dict) else ""
        if existing:
            return existing, "cache"

    offline = lookup_meaning_offline(hz)
    if offline:
        with STATE_LOCK:
            active_words = parse_words_markdown()
            data = load_progress()
            records = data.setdefault("records", {})
            rec = records.get(hz) or default_record(hz)
            records[hz] = rec
            if not rec.get("meaning"):
                rec["meaning"] = offline
                save_progress(data, active_words)
        return offline, "dict"

    # Online fallback (executed outside STATE_LOCK to avoid blocking)
    online = fetch_meaning_online(hz)
    if online:
        with STATE_LOCK:
            active_words = parse_words_markdown()
            data = load_progress()
            records = data.setdefault("records", {})
            rec = records.get(hz) or default_record(hz)
            records[hz] = rec
            if not rec.get("meaning"):
                rec["meaning"] = online
                save_progress(data, active_words)
        return online, "online"

    return "", "none"


def cache_pinyins(mapping: dict[str, str]) -> int:
    if not isinstance(mapping, dict) or not mapping:
        return 0
    with STATE_LOCK:
        active_words = parse_words_markdown()
        manual_map = {w["hanzi"]: w["manualPinyin"] for w in active_words}
        data = load_progress()
        records = data.setdefault("records", {})
        updated = 0

        for hz, py in mapping.items():
            if not isinstance(hz, str) or not isinstance(py, str) or not py.strip():
                continue
            if manual_map.get(hz):
                continue
            rec = records.get(hz) or default_record(hz)
            records[hz] = rec
            if rec.get("pinyin") != py.strip():
                rec["pinyin"] = py.strip()
                updated += 1

        if updated:
            save_progress(data, active_words)
        return updated


def reset_word_progress(hanzi: str, skill: str = "all") -> dict:
    with STATE_LOCK:
        active_words = parse_words_markdown()
        data = load_progress()
        records = data.setdefault("records", {})
        old = records.get(hanzi) or default_record(hanzi)
        if skill in ("read", "write"):
            old["skills"][skill] = default_skill()
            records[hanzi] = old
            LAST_SNAPSHOTS.pop((hanzi, skill), None)
        else:
            records[hanzi] = default_record(hanzi, old.get("pinyin", ""), old.get("meaning", ""))
            LAST_SNAPSHOTS.pop((hanzi, "read"), None)
            LAST_SNAPSHOTS.pop((hanzi, "write"), None)
        save_progress(data, active_words)
        return records[hanzi]


# ---- GitHub 2-Way Conflict-Free Sync (PC <-> GitHub <-> iPhone PWA) ----

def _text_hash(text: str) -> str:
    return hashlib.sha256((text or "").strip().encode("utf-8")).hexdigest()[:16]


def load_github_config() -> dict:
    default_cfg = {
        "repo": "",
        "branch": "main",
        "token": "",
        "autoSync": True,
        "lastSyncAt": None,
        "lastWordsHash": None,
    }
    if not GITHUB_SYNC_FILE.exists():
        return default_cfg
    try:
        raw = json.loads(GITHUB_SYNC_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            default_cfg.update(raw)
    except Exception:
        pass
    return default_cfg


def save_github_config(patch: dict) -> dict:
    cfg = load_github_config()
    if "repo" in patch:
        repo = str(patch.get("repo", "")).strip()
        repo = re.sub(r"^https?://github\.com/", "", repo, flags=re.IGNORECASE)
        repo = re.sub(r"\.git$", "", repo, flags=re.IGNORECASE).strip("/")
        cfg["repo"] = repo
    if "branch" in patch:
        cfg["branch"] = str(patch.get("branch", "main")).strip() or "main"
    if "token" in patch:
        tok = str(patch.get("token", "")).strip()
        if tok:
            cfg["token"] = tok
    if "autoSync" in patch:
        cfg["autoSync"] = bool(patch.get("autoSync"))
    if "lastSyncAt" in patch:
        cfg["lastSyncAt"] = patch["lastSyncAt"]
    if "lastWordsHash" in patch:
        cfg["lastWordsHash"] = patch["lastWordsHash"]

    tmp = GITHUB_SYNC_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, GITHUB_SYNC_FILE)
    return cfg


def public_github_config(cfg: dict) -> dict:
    tok = cfg.get("token", "")
    masked = f"{tok[:8]}...{tok[-4:]}" if len(tok) > 12 else ("***" if tok else "")
    return {
        "repo": cfg.get("repo", ""),
        "branch": cfg.get("branch", "main"),
        "hasToken": bool(tok),
        "tokenMasked": masked,
        "autoSync": bool(cfg.get("autoSync", True)),
        "lastSyncAt": cfg.get("lastSyncAt"),
    }


def _pick_newer_skill(sk_a: dict | None, sk_b: dict | None) -> dict:
    a = normalize_skill(sk_a)
    b = normalize_skill(sk_b)
    dt_a = parse_iso(a.get("lastReviewedAt"))
    dt_b = parse_iso(b.get("lastReviewedAt"))
    t_a = dt_a.timestamp() if dt_a else 0.0
    t_b = dt_b.timestamp() if dt_b else 0.0
    if t_a != t_b:
        return a if t_a > t_b else b
    att_a = int(a.get("attempts", 0) or 0)
    att_b = int(b.get("attempts", 0) or 0)
    if att_a != att_b:
        return a if att_a > att_b else b
    return a if a.get("status") != "new" else b


def merge_progress_data(local_data: dict, remote_data: dict) -> dict:
    """Conflict-free per-skill merge between local progress.json and remote progress.json."""
    merged = {
        "version": 2,
        "sourceFile": WORDS_FILE.name,
        "updatedAt": iso_now(),
        "settings": local_data.get("settings") or remote_data.get("settings") or {
            "desiredRetention": DEFAULT_RETENTION,
            "rolloverHour": ROLLOVER_HOUR,
        },
        "records": {},
        "radicalStats": {},
    }

    l_recs = local_data.get("records", {}) if isinstance(local_data, dict) else {}
    r_recs = remote_data.get("records", {}) if isinstance(remote_data, dict) else {}
    all_keys = set(l_recs.keys()) | set(r_recs.keys())

    for hz in all_keys:
        l = l_recs.get(hz)
        r = r_recs.get(hz)
        if l and not r:
            merged["records"][hz] = copy.deepcopy(l)
        elif r and not l:
            merged["records"][hz] = copy.deepcopy(r)
        else:
            l_sk = l.get("skills", {}) if isinstance(l, dict) else {}
            r_sk = r.get("skills", {}) if isinstance(r, dict) else {}
            merged["records"][hz] = {
                "hanzi": hz,
                "pinyin": (l.get("pinyin") or r.get("pinyin") or ""),
                "meaning": (l.get("meaning") or r.get("meaning") or ""),
                "skills": {
                    "read": _pick_newer_skill(l_sk.get("read"), r_sk.get("read")),
                    "write": _pick_newer_skill(l_sk.get("write"), r_sk.get("write")),
                },
            }

    l_rads = local_data.get("radicalStats", {}) if isinstance(local_data, dict) else {}
    r_rads = remote_data.get("radicalStats", {}) if isinstance(remote_data, dict) else {}
    for rad in set(l_rads.keys()) | set(r_rads.keys()):
        l = l_rads.get(rad)
        r = r_rads.get(rad)
        if l and not r:
            merged["radicalStats"][rad] = copy.deepcopy(l)
        elif r and not l:
            merged["radicalStats"][rad] = copy.deepcopy(r)
        else:
            dt_l = parse_iso(l.get("lastSeenAt"))
            dt_r = parse_iso(r.get("lastSeenAt"))
            t_l = dt_l.timestamp() if dt_l else 0.0
            t_r = dt_r.timestamp() if dt_r else 0.0
            primary = l if (t_l > t_r or (t_l == t_r and (l.get("attempts", 0) or 0) >= (r.get("attempts", 0) or 0))) else r
            union_chars = list(dict.fromkeys((l.get("charsWritten") or []) + (r.get("charsWritten") or [])))
            merged["radicalStats"][rad] = {**default_radical_stat(), **primary, "charsWritten": union_chars}

    return merged


def _gh_api_get_file(cfg: dict, path: str) -> dict:
    encoded = "/".join(quote(seg, safe="") for seg in path.split("/"))
    url = f"https://api.github.com/repos/{cfg['repo']}/contents/{encoded}?ref={quote(cfg['branch'], safe='')}"
    req = Request(
        url,
        headers={
            "Authorization": f"Bearer {cfg['token']}",
            "Accept": "application/vnd.github+json",
            "User-Agent": "HSK-Flashcard-Sync",
        },
    )
    try:
        with urlopen(req, timeout=10.0) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        content = base64.b64decode(payload.get("content", "")).decode("utf-8")
        return {"exists": True, "sha": payload.get("sha"), "content": content}
    except HTTPError as err:
        if err.code == 404:
            return {"exists": False, "sha": None, "content": ""}
        body = err.read().decode("utf-8", errors="ignore")[:180]
        raise RuntimeError(f"GitHub GET {path} ({err.code}): {body}") from err


def _gh_api_put_file(cfg: dict, path: str, content: str, message: str, sha: str | None = None) -> dict:
    encoded = "/".join(quote(seg, safe="") for seg in path.split("/"))
    url = f"https://api.github.com/repos/{cfg['repo']}/contents/{encoded}"
    body_obj = {
        "message": message,
        "content": base64.b64encode(content.encode("utf-8")).decode("ascii"),
        "branch": cfg["branch"],
    }
    if sha:
        body_obj["sha"] = sha
    req = Request(
        url,
        data=json.dumps(body_obj).encode("utf-8"),
        method="PUT",
        headers={
            "Authorization": f"Bearer {cfg['token']}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "HSK-Flashcard-Sync",
        },
    )
    try:
        with urlopen(req, timeout=12.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except HTTPError as err:
        body = err.read().decode("utf-8", errors="ignore")[:180]
        raise RuntimeError(f"GitHub PUT {path} ({err.code}): {body}") from err


def sync_with_github(push_words: bool = False) -> dict:
    cfg = load_github_config()
    if not cfg.get("repo") or not cfg.get("token"):
        return {"ok": False, "unconfigured": True, "message": "Chưa cấu hình GitHub Repo / Token"}

    # 1. Sync HSK 1 3.0.md
    remote_words = _gh_api_get_file(cfg, WORDS_FILE.name)
    local_words_text = WORDS_FILE.read_text(encoding="utf-8-sig") if WORDS_FILE.exists() else ""
    local_hash = _text_hash(local_words_text)
    last_hash = cfg.get("lastWordsHash")

    words_pushed = False
    words_pulled = False
    if last_hash is None and not push_words and remote_words["exists"] and remote_words["content"].strip():
        # First-time PC sync: merge union of local & remote lines so words added on iPhone are never overwritten
        if remote_words["content"].strip() != local_words_text.strip():
            local_lines = [l.rstrip() for l in local_words_text.splitlines() if l.strip()]
            seen_hz = {re.split(r"[:：|]", l, maxsplit=1)[0].strip() for l in local_lines}
            added_from_remote = []
            for rl in remote_words["content"].splitlines():
                rs = rl.strip()
                if not rs:
                    continue
                rhz = re.split(r"[:：|]", rs, maxsplit=1)[0].strip()
                if rhz and rhz not in seen_hz:
                    seen_hz.add(rhz)
                    added_from_remote.append(rs)
            if added_from_remote:
                merged_text = "\n".join(local_lines + added_from_remote) + "\n"
                tmp_w = WORDS_FILE.with_suffix(".md.tmp")
                tmp_w.write_text(merged_text, encoding="utf-8")
                os.replace(tmp_w, WORDS_FILE)
                local_words_text = merged_text
                local_hash = _text_hash(local_words_text)
                words_pulled = True
            if local_words_text.strip() != remote_words["content"].strip():
                _gh_api_put_file(cfg, WORDS_FILE.name, local_words_text, "sync(pc): merge HSK 1 3.0.md", remote_words["sha"])
                words_pushed = True
    else:
        local_words_changed = bool(local_words_text.strip()) and (push_words or local_hash != last_hash)
        if local_words_changed and (not remote_words["exists"] or remote_words["content"].strip() != local_words_text.strip()):
            _gh_api_put_file(cfg, WORDS_FILE.name, local_words_text, "sync(pc): update HSK 1 3.0.md", remote_words["sha"])
            words_pushed = True
        elif remote_words["exists"] and remote_words["content"].strip() and remote_words["content"].strip() != local_words_text.strip():
            tmp_w = WORDS_FILE.with_suffix(".md.tmp")
            tmp_w.write_text(remote_words["content"], encoding="utf-8")
            os.replace(tmp_w, WORDS_FILE)
            local_words_text = remote_words["content"]
            local_hash = _text_hash(local_words_text)
            words_pulled = True

    # 2. Fetch remote progress.json & merge conflict-free with local E:\HSK\progress.json
    remote_prog_file = _gh_api_get_file(cfg, PROGRESS_JSON.name)
    remote_prog = None
    if remote_prog_file["exists"] and remote_prog_file["content"].strip():
        try:
            remote_prog = json.loads(remote_prog_file["content"])
        except Exception:
            remote_prog = None

    with STATE_LOCK:
        active_words = parse_words_markdown()
        local_prog = load_progress()
        merged = merge_progress_data(local_prog, remote_prog) if isinstance(remote_prog, dict) else local_prog
        save_progress(merged, active_words)
        merged_json_text = PROGRESS_JSON.read_text(encoding="utf-8")
        merged_md_text = PROGRESS_MD.read_text(encoding="utf-8")

    def _core_sig(d: dict | None) -> str:
        if not isinstance(d, dict):
            return ""
        return json.dumps(
            {"records": d.get("records", {}), "radicalStats": d.get("radicalStats", {})},
            sort_keys=True,
            ensure_ascii=False,
        )

    pushed_progress = False
    if _core_sig(merged) != _core_sig(remote_prog):
        _gh_api_put_file(cfg, PROGRESS_JSON.name, merged_json_text, "sync(pc): update FSRS progress.json", remote_prog_file["sha"])
        remote_md_file = _gh_api_get_file(cfg, PROGRESS_MD.name)
        _gh_api_put_file(cfg, PROGRESS_MD.name, merged_md_text, "sync(pc): update progress.md report", remote_md_file["sha"])
        pushed_progress = True

    now_str = iso_now()
    save_github_config({"lastSyncAt": now_str, "lastWordsHash": local_hash})

    return {
        "ok": True,
        "wordsPushed": words_pushed,
        "wordsPulled": words_pulled,
        "progressPushed": pushed_progress,
        "lastSyncAt": now_str,
    }


class FlashcardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def log_message(self, format, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, payload: dict, status: int = 200):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            try:
                self.send_json(build_state_payload())
            except Exception as exc:
                self.send_json({"error": str(exc)}, status=500)
            return
        if parsed.path == "/api/words-md":
            content = WORDS_FILE.read_text(encoding="utf-8-sig") if WORDS_FILE.exists() else ""
            self.send_json({"ok": True, "content": content})
            return
        if parsed.path == "/api/github-config":
            self.send_json(public_github_config(load_github_config()))
            return
        super().do_GET()

    def do_POST(self):
        origin = (self.headers.get("Origin") or "").strip()
        if origin and not re.match(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$", origin, re.IGNORECASE):
            self.send_json({"error": "Cross-origin POST blocked"}, status=HTTPStatus.FORBIDDEN)
            return

        parsed = urlparse(self.path)
        try:
            body = self.read_json_body()
        except Exception:
            self.send_json({"error": "Invalid JSON body"}, status=HTTPStatus.BAD_REQUEST)
            return

        if parsed.path == "/api/review":
            hanzi = str(body.get("hanzi", "")).strip()
            skill = str(body.get("skill") or body.get("cardType") or "read").strip()
            # Backward-compatible: accept either rating (1-4) or remembered (bool)
            if "rating" in body and body["rating"] is not None:
                rating = clamp_int(body["rating"], 1, 4)
            else:
                rating = 3 if bool(body.get("remembered", False)) else 1
            is_retry = bool(body.get("isRetry", False))
            practice_only = bool(body.get("practiceOnly", False))
            override = bool(body.get("override", False))
            char_stats = body.get("charStats") if isinstance(body.get("charStats"), list) else None

            if not hanzi:
                self.send_json({"error": "Missing hanzi"}, status=HTTPStatus.BAD_REQUEST)
                return
            result = apply_review(
                hanzi=hanzi,
                skill=skill,
                rating=rating,
                is_retry=is_retry,
                practice_only=practice_only,
                override=override,
                char_stats=char_stats,
            )
            self.send_json({"ok": True, **result})
            return

        if parsed.path == "/api/cache-pinyin":
            mapping = body.get("pinyins", {})
            count = cache_pinyins(mapping)
            self.send_json({"ok": True, "updated": count})
            return

        if parsed.path == "/api/lookup-meaning":
            hanzi = str(body.get("hanzi", "")).strip()
            if not hanzi:
                self.send_json({"error": "Missing hanzi"}, status=HTTPStatus.BAD_REQUEST)
                return
            custom = body.get("meaning") if "meaning" in body else None
            meaning, source = lookup_or_save_meaning(hanzi, custom)
            self.send_json({"ok": True, "hanzi": hanzi, "meaning": meaning, "source": source})
            return

        if parsed.path == "/api/reset-word":
            hanzi = str(body.get("hanzi", "")).strip()
            skill = str(body.get("skill", "all")).strip()
            if not hanzi:
                self.send_json({"error": "Missing hanzi"}, status=HTTPStatus.BAD_REQUEST)
                return
            rec = reset_word_progress(hanzi, skill)
            self.send_json({"ok": True, "record": rec})
            return

        if parsed.path == "/api/words-md":
            content = str(body.get("content", ""))
            with STATE_LOCK:
                tmp_w = WORDS_FILE.with_suffix(".md.tmp")
                tmp_w.write_text(content, encoding="utf-8")
                os.replace(tmp_w, WORDS_FILE)
                active_words = parse_words_markdown()
                data = load_progress()
                save_progress(data, active_words)
            self.send_json({"ok": True, "count": len(active_words)})
            return

        if parsed.path == "/api/github-config":
            saved = save_github_config(body)
            self.send_json({"ok": True, **public_github_config(saved)})
            return

        if parsed.path == "/api/github-sync":
            try:
                res = sync_with_github(push_words=bool(body.get("pushWords", False)))
                self.send_json(res)
            except Exception as exc:
                self.send_json({"ok": False, "error": str(exc)}, status=500)
            return

        if parsed.path == "/api/import-progress":
            incoming = body.get("data")
            if not isinstance(incoming, dict) or not isinstance(incoming.get("records"), dict):
                self.send_json({"error": "Invalid progress.json format"}, status=HTTPStatus.BAD_REQUEST)
                return
            with STATE_LOCK:
                active_words = parse_words_markdown()
                merged = merge_progress_data(load_progress(), incoming)
                save_progress(merged, active_words)
            self.send_json({"ok": True, "count": len(merged.get("records", {}))})
            return

        self.send_json({"error": "Not found"}, status=HTTPStatus.NOT_FOUND)


def find_free_port(preferred: int) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex(("127.0.0.1", preferred)) != 0:
            return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main():
    parser = argparse.ArgumentParser(description="HSK 1 3.0 Flashcard Local Server (FSRS v2)")
    parser.add_argument("--port", type=int, default=8765, help="Port to bind (default: 8765)")
    parser.add_argument("--open", action="store_true", help="Open browser automatically")
    args = parser.parse_args()

    port = find_free_port(args.port)
    server = ThreadingHTTPServer(("127.0.0.1", port), FlashcardHandler)
    url = f"http://127.0.0.1:{port}/"
    print(f"[HSK Flashcard FSRS v2] Dang chay tai: {url}")
    print(f"[HSK Flashcard FSRS v2] File tu vung : {WORDS_FILE}")
    print(f"[HSK Flashcard FSRS v2] File thong ke: {PROGRESS_JSON} & {PROGRESS_MD}")
    print("[HSK Flashcard FSRS v2] Nhan Ctrl+C de dung server.")

    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[HSK Flashcard FSRS v2] Da dung server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
