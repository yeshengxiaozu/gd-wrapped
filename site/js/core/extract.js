// Content-based extractor for GD CCGameManager*, BetterInfo CCBetterInfoStats*,
// and BetterInfo stats_diffs.json. Discards credentials (GJA_*) and raw buffers immediately.

import {
  LIMITS,
  createBoundedGunzipStream,
  createXorBase64GzipStream,
  decodeK146Text,
  sniffContainerFormat,
} from '../decode/bytes.js';
import { BETTERINFO_DICT_NAMES, parseStatsDiffsJson } from '../decode/json-diff.js';
import { parsePlistByteStream } from '../parse/xml-plist.js';
import {
  TABLE_KIND,
  WIN_PREFIXES,
  classifyDemonAndReward,
  classifyMode,
  classifyTimelySlot,
  completionMarksForSource,
  makeOriginalKey,
  makeSourceKey,
  parseK88Summary,
  parseStrictPosInt,
  parseStrictUint,
  sanitizeLevelName,
} from './keys.js';
import { lookupLevelName } from './level-names.js';
import { parseK146Sessions } from './sessions.js';

const GD_TABLES = new Set(Object.keys(TABLE_KIND));
const BETTERINFO_SECTIONS = new Set(BETTERINFO_DICT_NAMES);
const GD_ALL_SECTIONS = new Set([...GD_TABLES, 'GS_completed', 'GS_value']);

const LEVEL_FIELD_CAPS = Object.freeze({
  k1: 32,
  k2: LIMITS.MAX_NAME_CHARS,
  k18: 32,
  k19: 16,
  k20: 16,
  k23: 16,
  k25: 16,
  k26: 16,
  k74: 32,
  k76: 16,
  k88: LIMITS.MAX_K88_CHARS,
  k133: 16,
  k136: LIMITS.MAX_K136_CHARS,
  k138: 32,
  k139: 32,
  k142: 32,
  k145: 32,
  k146: LIMITS.MAX_K146_ENCODED_CHARS,
});

function makeByteStream(bytes) {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (sent) {
        controller.close();
        return;
      }
      sent = true;
      controller.enqueue(bytes);
    },
  });
}

function buildSourceRow(tableName, rawEntryKey, rawFields, flags, wins, audit) {
  const kind = TABLE_KIND[tableName];
  const rawK1 = rawFields.k1;
  const levelID = rawK1 !== undefined
    ? parseStrictPosInt(rawK1)
    : kind !== 'timely'
      ? parseStrictPosInt(rawEntryKey)
      : null;

  if (levelID === null) {
    audit.skippedRows.invalid_level_id++;
    return null;
  }

  let space = 'online';
  let levelType = 3;
  let dailyID = 0;
  let gauntlet = false;
  let origin = kind;

  if (kind === 'official') {
    space = 'official';
    levelType = 1;
    origin = 'official';
  } else if (kind === 'timely') {
    const slotFromK74 = rawFields.k74 !== undefined ? parseStrictPosInt(rawFields.k74) : null;
    const slotFromKey = parseStrictPosInt(rawEntryKey);
    const slot = slotFromK74 !== null ? slotFromK74 : slotFromKey;
    if (slot === null) {
      audit.skippedRows.invalid_timely_slot++;
      return null;
    }
    const cls = classifyTimelySlot(slot);
    if (!cls) {
      audit.skippedRows.invalid_timely_slot++;
      return null;
    }
    dailyID = slot;
    origin = cls;
  } else if (kind === 'gauntlet') {
    gauntlet = true;
    origin = 'gauntlet';
  }

  const normalPct = rawFields.k19 !== undefined ? parseStrictUint(rawFields.k19, 100) : null;
  const practicePct = rawFields.k20 !== undefined ? parseStrictUint(rawFields.k20, 100) : null;
  const attempts = rawFields.k18 !== undefined ? parseStrictUint(rawFields.k18, 2_147_483_647) : null;
  const mode = classifyMode(rawFields.k23);
  const { isDemon, starsOrMoons, demonDiff } = classifyDemonAndReward(rawFields.k25, rawFields.k26, rawFields.k76);
  const pb = rawFields.k88 !== undefined && !flags.k88Truncated ? parseK88Summary(rawFields.k88) : null;

  const sourceKey = makeSourceKey(levelID, levelType, dailyID, gauntlet);
  const originalKey = makeOriginalKey(space, levelID);
  const marks = completionMarksForSource({ levelID, origin, dailyID });
  const hasWinMark = marks.some((m) => wins.has(m));
  const hasK19_100 = normalPct === 100;

  let completionState = 'incomplete';
  if (hasK19_100 && hasWinMark) {
    completionState = 'completed';
  } else if (hasK19_100 && !hasWinMark) {
    completionState = 'conflict_k19_only';
  } else if (!hasK19_100 && hasWinMark) {
    completionState = 'conflict_mark_only';
  }

  return {
    sourceKey,
    originalKey,
    space,
    levelID,
    levelType,
    dailyID,
    gauntlet,
    origin,
    name: sanitizeLevelName(rawFields.k2),
    attempts,
    normalPct,
    practicePct,
    mode,
    isDemon,
    starsOrMoons,
    demonDiff,
    pb,
    hasK19_100,
    hasWinMark,
    completed: completionState === 'completed',
    completionState,
    rawK133: rawFields.k133 ?? null,
    rawK136: flags.k136Truncated ? null : (rawFields.k136 ?? null),
    k136Truncated: Boolean(flags.k136Truncated),
    rawK138: rawFields.k138 ?? null,
    rawK139: rawFields.k139 ?? null,
    rawK142: rawFields.k142 ?? null,
    rawK145: rawFields.k145 ?? null,
    rawK146Encoded: rawFields.k146 ?? null,
    k146Truncated: Boolean(flags.k146Truncated),
    k146Error: null,
    parsedK146: null,
  };
}

/**
 * Decode a single user-selected file by content (never trusting extension/name).
 * Throws descriptive machine codes when a file is unreadable/invalid.
 * Never retains raw bytes or account credentials (`GJA_*`).
 */
export async function decodeSaveFile(bytes, meta = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new Error('FILE_EMPTY');
  }
  if (bytes.byteLength > LIMITS.MAX_FILE_BYTES) {
    throw new Error('FILE_TOO_LARGE');
  }

  const container = sniffContainerFormat(bytes);
  if (container === 'empty') throw new Error('FILE_EMPTY');
  if (container === 'unknown') throw new Error('UNRECOGNIZED_FORMAT');

  const fileInfo = {
    name: typeof meta.name === 'string' ? meta.name : 'unknown',
    size: bytes.byteLength,
    lastModifiedSec: Number.isFinite(meta.lastModified) && meta.lastModified > 0
      ? Math.floor(meta.lastModified / 1000)
      : null,
    container,
  };

  if (container === 'json') {
    const parsed = parseStatsDiffsJson(bytes);
    return {
      kind: 'stats-diffs-json',
      fileInfo,
      dicts: parsed.dicts,
      recognizedDictCount: parsed.recognizedDictCount,
      unknownKeyCount: parsed.unknownKeyCount,
      isEmpty: parsed.isEmpty,
      warnings: [],
    };
  }

  // XML plist path (either XOR+B64URL+gzip GD DAT, or plain XML plist)
  const xmlStream = container === 'gd-dat'
    ? createBoundedGunzipStream(createXorBase64GzipStream(bytes), LIMITS.MAX_XML_BYTES)
    : makeByteStream(bytes);

  const seenSections = new Set();
  const warnings = new Set();
  let binaryVersion = null;
  let hasAnyLevelTable = false;
  let hasCompletedTable = false;
  let hasBetterInfoDict = false;

  // Main save temporary collectors
  const wins = new Set();
  const pendingRows = [];
  let currentTable = null;
  let currentFields = null;
  let currentFlags = null;

  // BetterInfo collectors
  const biDicts = {
    normalCompletions: [],
    practiceCompletions: [],
    firstPlayed: [],
    lastPlayed: [],
  };

  let malformedEntries = 0;

  const hooks = {
    shouldCaptureSection(name) {
      if (GD_ALL_SECTIONS.has(name) || BETTERINFO_SECTIONS.has(name)) {
        seenSections.add(name);
        return true;
      }
      return false;
    },
    getDocFieldCap(name) {
      // Strictly ignore GJA_* credentials and player identifiers!
      if (name === 'binaryVersion') return 16;
      return 0;
    },
    onDocScalar(name, value) {
      if (name === 'binaryVersion') {
        binaryVersion = parseStrictUint(value, 100_000);
      }
    },
    onSectionStart(name) {
      if (GD_TABLES.has(name)) {
        hasAnyLevelTable = true;
        currentTable = name;
      } else if (name === 'GS_completed') {
        hasCompletedTable = true;
      } else if (BETTERINFO_SECTIONS.has(name)) {
        hasBetterInfoDict = true;
      }
    },
    onSectionEnd(name) {
      if (GD_TABLES.has(name)) currentTable = null;
    },
    onSectionScalar(name, key, value, kind) {
      if (name === 'GS_completed') {
        if (value === '1') {
          const sep = key.indexOf('_');
          if (sep > 0) {
            const pref = key.slice(0, sep);
            const rest = key.slice(sep + 1);
            if (WIN_PREFIXES.has(pref) && parseStrictPosInt(rest) !== null) {
              wins.add(key);
            }
          }
        }
        return;
      }
      if (BETTERINFO_SECTIONS.has(name)) {
        biDicts[name].push([key, value, kind]);
      }
    },
    onTableEntryStart(section) {
      if (!GD_TABLES.has(section)) return;
      currentFields = Object.create(null);
      currentFlags = Object.create(null);
    },
    getFieldCap(section, _entryKey, fieldKey) {
      if (!GD_TABLES.has(section)) return 0;
      return Object.prototype.hasOwnProperty.call(LEVEL_FIELD_CAPS, fieldKey)
        ? LEVEL_FIELD_CAPS[fieldKey]
        : 0;
    },
    onTableField(section, _entryKey, fieldKey, value, kind, truncated) {
      if (!currentFields || !GD_TABLES.has(section)) return;
      if (truncated) {
        if (fieldKey === 'k146') currentFlags.k146Truncated = true;
        else if (fieldKey === 'k136') currentFlags.k136Truncated = true;
        else if (fieldKey === 'k88') currentFlags.k88Truncated = true;
        else if (fieldKey === 'k2') currentFields.k2 = value; // Truncated name still safe as display text
        else warnings.add(`FIELD_TRUNCATED_${fieldKey}`);
        return;
      }
      if (fieldKey === 'k2') {
        if (kind === 'string') currentFields.k2 = value;
        return;
      }
      currentFields[fieldKey] = value;
    },
    onTableEntryEnd(section, entryKey, malformed) {
      if (!GD_TABLES.has(section)) return;
      const fields = currentFields;
      const flags = currentFlags;
      currentFields = null;
      currentFlags = null;
      if (malformed || !fields) {
        malformedEntries++;
        return;
      }
      pendingRows.push({ table: section, rawEntryKey: entryKey, fields, flags });
    },
    onWarning(code) {
      warnings.add(code);
    },
  };

  await parsePlistByteStream(xmlStream, hooks);

  // Identify document type strictly by recognized XML structure
  if (hasAnyLevelTable && !hasBetterInfoDict) {
    if (!hasCompletedTable) {
      throw new Error('MISSING_GS_COMPLETED');
    }
    const audit = {
      totalTableRows: pendingRows.length,
      malformedEntries,
      skippedRows: {
        invalid_level_id: 0,
        invalid_timely_slot: 0,
        duplicate_source: 0,
      },
      k146DecodeFailures: 0,
    };

    const sources = new Map();
    const cachedNames = new Map();

    for (let i = 0; i < pendingRows.length; i++) {
      const item = pendingRows[i];
      // Clear reference early so GC can reclaim raw field strings
      pendingRows[i] = null;
      const row = buildSourceRow(item.table, item.rawEntryKey, item.fields, item.flags, wins, audit);
      if (!row) {
        // Cached row with name may still label same online ID (never progress/time!)
        if (item.table !== 'GLM_01' && item.fields.k2) {
          const id = item.fields.k1 !== undefined
            ? parseStrictPosInt(item.fields.k1)
            : (item.table !== 'GLM_10' ? parseStrictPosInt(item.rawEntryKey) : null);
          const clean = sanitizeLevelName(item.fields.k2);
          if (id !== null && clean) {
            const origKey = makeOriginalKey('online', id);
            if (!cachedNames.has(origKey)) cachedNames.set(origKey, clean);
          }
        }
        continue;
      }
      if (row.space === 'online' && row.name && !cachedNames.has(row.originalKey)) {
        cachedNames.set(row.originalKey, row.name);
      }
      if (sources.has(row.sourceKey)) {
        audit.skippedRows.duplicate_source++;
        warnings.add('DUPLICATE_SOURCE_KEY');
        continue;
      }
      sources.set(row.sourceKey, row);
    }

    // Backfill missing display names for online levels from cached rows of same ID,
    // then offline level-names fallback map (never touches official levels or overrides k2).
    for (const row of sources.values()) {
      if (row.space === 'online' && !row.name) {
        if (cachedNames.has(row.originalKey)) {
          row.name = cachedNames.get(row.originalKey);
        } else {
          const fallbackName = lookupLevelName(row.levelID);
          if (fallbackName) row.name = fallbackName;
        }
      }
    }

    // Second-layer decode for k146 (Base64URL -> gzip, NO XOR). Failure isolates to that source only.
    for (const row of sources.values()) {
      if (row.k146Truncated) {
        row.k146Error = 'k146_too_large';
        audit.k146DecodeFailures++;
      } else if (row.rawK146Encoded) {
        try {
          const text = await decodeK146Text(row.rawK146Encoded);
          const parsed = parseK146Sessions(text);
          if (!parsed.ok) {
            row.k146Error = parsed.reason;
            audit.k146DecodeFailures++;
          } else {
            row.parsedK146 = parsed;
          }
        } catch {
          row.k146Error = 'k146_decode_failed';
          audit.k146DecodeFailures++;
        }
      }
      row.rawK146Encoded = null; // Release immediately
    }

    // Sanity check: refuse silent all-zero report if no level rows at all were recognized
    if (sources.size === 0 && wins.size === 0) {
      throw new Error('NO_LEVEL_STRUCTURE');
    }

    return {
      kind: 'game-manager',
      fileInfo,
      binaryVersion,
      sources,
      audit,
      warnings: Array.from(warnings),
    };
  }

  if (hasBetterInfoDict && !hasAnyLevelTable) {
    return {
      kind: 'betterinfo-stats',
      fileInfo,
      dicts: biDicts,
      warnings: Array.from(warnings),
    };
  }

  throw new Error('UNRECOGNIZED_PLIST_STRUCTURE');
}
