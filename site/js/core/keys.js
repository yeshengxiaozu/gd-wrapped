// Strict key, scalar, metadata, and UTC+8 time helpers for GD Wrapped.

export const UTC8_OFFSET_SEC = 8 * 3600;
export const DAY_SEC = 86_400;

export const GD_UPDATE_DATES = Object.freeze([
  Object.freeze({ date: '2026-01-19', version: '2.208' }),
  Object.freeze({ date: '2026-10-15', version: '2.209' }),
]);

export const DEMON_DIFF_NAMES = Object.freeze({
  3: 'Easy',
  4: 'Medium',
  0: 'Hard',
  5: 'Insane',
  6: 'Extreme',
});

export const DEMON_DIFF_ORDER = Object.freeze([
  'Easy',
  'Medium',
  'Hard',
  'Insane',
  'Extreme',
  'Unknown',
]);

export const TABLE_KIND = Object.freeze({
  GLM_01: 'official',
  GLM_03: 'normal',
  GLM_10: 'timely',
  GLM_16: 'gauntlet',
});

export const WIN_PREFIXES = new Set([
  'n',
  'c',
  'demon',
  'star',
  'd',
  'ddemon',
  'dstar',
  'g',
  'gdemon',
  'gstar',
]);

const ASCII_UINT_RE = /^[0-9]{1,15}$/;
const ASCII_INT_RE = /^-?[0-9]{1,15}$/;

export function parseStrictUint(raw, max = Number.MAX_SAFE_INTEGER) {
  if (typeof raw !== 'string' || !ASCII_UINT_RE.test(raw)) return null;
  const val = Number(raw);
  if (!Number.isSafeInteger(val) || val < 0 || val > max) return null;
  return val;
}

export function parseStrictPosInt(raw, max = 2_147_483_647) {
  const val = parseStrictUint(raw, max);
  return val !== null && val > 0 ? val : null;
}

export function parseStrictSignedInt(raw) {
  if (typeof raw !== 'string' || !ASCII_INT_RE.test(raw)) return null;
  const val = Number(raw);
  if (!Number.isSafeInteger(val)) return null;
  return val;
}

/**
 * Parse a BetterInfo timestamp value (accepts integer/string/JSON integer).
 * Distinguishes:
 *   - { status: 'ok', ts } for positive safe integer seconds
 *   - { status: 'minus_one' } for -1 sentinel ("possibly beaten earlier")
 *   - { status: 'zero' } for 0
 *   - { status: 'invalid' } for anything else (negative != -1, decimal, NaN, garbage)
 */
export function classifyTimestamp(raw, kind = 'string') {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isSafeInteger(raw)) return { status: 'invalid' };
    if (raw === -1) return { status: 'minus_one' };
    if (raw === 0) return { status: 'zero' };
    if (raw < 0) return { status: 'invalid' };
    return { status: 'ok', ts: raw };
  }
  if (typeof raw !== 'string') return { status: 'invalid' };
  if (kind === 'real') return { status: 'invalid' };
  const val = parseStrictSignedInt(raw);
  if (val === null) return { status: 'invalid' };
  if (val === -1) return { status: 'minus_one' };
  if (val === 0) return { status: 'zero' };
  if (val < 0) return { status: 'invalid' };
  return { status: 'ok', ts: val };
}

/**
 * Sanitize level name for pure-text display. Falls back to null when empty/missing.
 */
export function sanitizeLevelName(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff]/g, '\ufffd').trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Classify timely slot ID per handoff spec:
 *   1..99999 -> daily, 100000..199999 -> weekly, >=200000 -> event
 */
export function classifyTimelySlot(slot) {
  if (!Number.isSafeInteger(slot) || slot <= 0) return null;
  if (slot >= 200_000) return 'event';
  if (slot >= 100_000) return 'weekly';
  return 'daily';
}

/**
 * Canonical full source key: (levelID, levelType, dailyID, gauntlet).
 * Matches BetterInfo's lowercase boolean format: `${levelID}_${levelType}_${dailyID}_${gauntlet}`.
 */
export function makeSourceKey(levelID, levelType, dailyID, gauntlet) {
  return `${levelID}_${levelType}_${dailyID}_${gauntlet ? 'true' : 'false'}`;
}

/**
 * Canonical original level key (dedup space): official | online separated.
 */
export function makeOriginalKey(space, levelID) {
  return `${space}:${levelID}`;
}

/**
 * Deterministic tie-break priority for source rows when timestamps tie.
 */
export function sourcePriority(src) {
  if (src.levelType === 1) return 0; // official
  if (src.gauntlet) return 3;        // gauntlet
  if (src.dailyID > 0) return 2;     // timely (daily/weekly/event)
  return 1;                          // normal online
}

export function compareSourceKeys(a, b) {
  const pa = sourcePriority(a);
  const pb = sourcePriority(b);
  if (pa !== pb) return pa - pb;
  if (a.dailyID !== b.dailyID) return a.dailyID - b.dailyID;
  if (a.levelID !== b.levelID) return a.levelID - b.levelID;
  return a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0;
}

/**
 * Parse a BetterInfo key strictly: `${levelID}_${levelType}_${dailyID}_${true|false}`.
 * Excludes Editor (type 2), unknown types, non-lowercase booleans, and invalid combos.
 */
export function parseBetterInfoKey(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid_key' };
  const parts = raw.split('_');
  if (parts.length !== 4) return { ok: false, reason: 'invalid_key' };
  const levelID = parseStrictPosInt(parts[0]);
  const levelType = parseStrictPosInt(parts[1], 99);
  const dailyID = parseStrictUint(parts[2], 2_147_483_647);
  const gauntletStr = parts[3];
  if (levelID === null || levelType === null || dailyID === null) {
    return { ok: false, reason: 'invalid_key' };
  }
  if (gauntletStr !== 'true' && gauntletStr !== 'false') {
    return { ok: false, reason: 'invalid_key' };
  }
  const gauntlet = gauntletStr === 'true';
  if (levelType === 2) {
    return { ok: false, reason: 'editor_excluded' };
  }
  if (levelType !== 1 && levelType !== 3) {
    return { ok: false, reason: 'unknown_source' };
  }
  if (levelType === 1) {
    if (dailyID !== 0 || gauntlet) return { ok: false, reason: 'invalid_key' };
    return {
      ok: true,
      levelID,
      levelType: 1,
      dailyID: 0,
      gauntlet: false,
      space: 'official',
      origin: 'official',
      sourceKey: makeSourceKey(levelID, 1, 0, false),
      originalKey: makeOriginalKey('official', levelID),
    };
  }
  // levelType === 3 (online)
  if (gauntlet && dailyID !== 0) {
    return { ok: false, reason: 'invalid_key' };
  }
  let origin = 'normal';
  if (gauntlet) {
    origin = 'gauntlet';
  } else if (dailyID > 0) {
    origin = classifyTimelySlot(dailyID);
    if (!origin) return { ok: false, reason: 'invalid_key' };
  }
  return {
    ok: true,
    levelID,
    levelType: 3,
    dailyID,
    gauntlet,
    space: 'online',
    origin,
    sourceKey: makeSourceKey(levelID, 3, dailyID, gauntlet),
    originalKey: makeOriginalKey('online', levelID),
  };
}

/**
 * Resolve GS_completed mark keys to check for a given source row.
 */
export function completionMarksForSource(src) {
  if (src.origin === 'official') return [`n_${src.levelID}`];
  if (src.origin === 'gauntlet') return [`g_${src.levelID}`, `gdemon_${src.levelID}`, `gstar_${src.levelID}`];
  if (src.dailyID > 0) return [`d_${src.dailyID}`, `ddemon_${src.dailyID}`, `dstar_${src.dailyID}`];
  return [`c_${src.levelID}`, `demon_${src.levelID}`, `star_${src.levelID}`];
}

/**
 * Map k23 strictly per handoff spec:
 *   5 -> 'plat', explicit 0..4 -> 'classic', missing/invalid -> 'unknown'.
 */
export function classifyMode(rawK23) {
  if (rawK23 === undefined || rawK23 === null) return 'unknown';
  const v = parseStrictUint(rawK23, 255);
  if (v === null) return 'unknown';
  if (v === 5) return 'plat';
  if (v >= 0 && v <= 4) return 'classic';
  return 'unknown';
}

/**
 * Map k25 (isDemon), k26 (stars/moons), k76 (demonDifficulty).
 * Sample counts Demon when k25=1 && k26=10.
 * If Demon and k76 omitted -> default 0 (Hard). Unknown codes -> 'Unknown'.
 */
export function classifyDemonAndReward(rawK25, rawK26, rawK76) {
  const k25 = rawK25 === undefined || rawK25 === null ? null : parseStrictUint(rawK25, 1);
  const k26 = rawK26 === undefined || rawK26 === null ? null : parseStrictUint(rawK26, 255);
  const isDemon = k25 === 1 && k26 === 10;
  let demonDiff = null;
  if (isDemon) {
    if (rawK76 === undefined || rawK76 === null) {
      demonDiff = 'Hard'; // GD omits k76 when m_demonDifficulty == 0
    } else {
      const code = parseStrictUint(rawK76, 255);
      demonDiff = code !== null && Object.prototype.hasOwnProperty.call(DEMON_DIFF_NAMES, code)
        ? DEMON_DIFF_NAMES[code]
        : 'Unknown';
    }
  }
  return {
    isDemon,
    starsOrMoons: k26,
    demonDiff,
  };
}

/**
 * Parse k88 (GD native New Best delta string). Never used for yearly split or timestamps.
 */
export function parseK88Summary(rawK88) {
  if (typeof rawK88 !== 'string' || rawK88.length === 0) return null;
  const trimmed = rawK88.endsWith(',') ? rawK88.slice(0, -1) : rawK88;
  if (!trimmed) return null;
  const parts = trimmed.split(',');
  let sum = 0;
  const steps = [];
  for (const tok of parts) {
    const v = parseStrictUint(tok, 100);
    if (v === null) return null;
    sum += v;
    if (sum > 100) return null;
    steps.push(sum);
  }
  return { count: steps.length, max: sum };
}

// --- UTC+8 calendar helpers ---

export function toUtc8Parts(unixSec) {
  const d = new Date((unixSec + UTC8_OFFSET_SEC) * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1, // 1..12
    day: d.getUTCDate(),        // 1..31
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay(),     // 0=Sun..6=Sat
  };
}

export function formatUtc8Date(unixSec) {
  const p = toUtc8Parts(unixSec);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function formatUtc8DateTime(unixSec) {
  const p = toUtc8Parts(unixSec);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
}

export function formatUtc8DateTimeInput(unixSec) {
  return formatUtc8DateTime(unixSec).replace(' ', 'T');
}

export function utc8YearStartSec(year) {
  return Math.floor(Date.UTC(year, 0, 1, 0, 0, 0) / 1000) - UTC8_OFFSET_SEC;
}

export function utc8YearEndInclusiveSec(year) {
  return utc8YearStartSec(year + 1) - 1;
}

/**
 * Parse a `YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss` (or space-separated) string as UTC+8 Unix seconds.
 */
export function parseUtc8DateTimeInput(str) {
  if (typeof str !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(str.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = m[6] !== undefined ? Number(m[6]) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const check = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return Math.floor(check.getTime() / 1000) - UTC8_OFFSET_SEC;
}

/**
 * Compute default cutoff capped at YYYY-12-31 23:59:59 UTC+8 of the current UTC+8 year.
 */
export function defaultCutoffSec(nowSec = Math.floor(Date.now() / 1000)) {
  const { year } = toUtc8Parts(nowSec);
  return Math.min(nowSec, utc8YearEndInclusiveSec(year));
}
