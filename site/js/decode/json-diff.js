// Strict JSON incremental parser for BetterInfo stats_diffs.json.
// Only merges recognized same-name timestamp dictionaries; ignores everything else.

import { LIMITS } from './bytes.js';

export const BETTERINFO_DICT_NAMES = Object.freeze([
  'normalCompletions',
  'practiceCompletions',
  'firstPlayed',
  'lastPlayed',
]);

export function parseStatsDiffsJson(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new Error('JSON_EMPTY');
  }
  if (bytes.byteLength > LIMITS.MAX_JSON_BYTES) {
    throw new Error('JSON_TOO_LARGE');
  }
  let text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSON_SYNTAX_ERROR');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('JSON_NOT_OBJECT');
  }

  const dicts = {
    normalCompletions: [],
    practiceCompletions: [],
    firstPlayed: [],
    lastPlayed: [],
  };
  let recognizedCount = 0;
  let totalEntries = 0;
  const unknownKeys = [];

  for (const key of Object.keys(data)) {
    if (!BETTERINFO_DICT_NAMES.includes(key)) {
      unknownKeys.push(key);
      continue;
    }
    const map = data[key];
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      throw new Error(`JSON_INVALID_DICT_${key}`);
    }
    recognizedCount++;
    for (const entryKey of Object.keys(map)) {
      if (++totalEntries > LIMITS.MAX_ENTRIES) {
        throw new Error('JSON_MAX_ENTRIES_EXCEEDED');
      }
      dicts[key].push([entryKey, map[entryKey]]);
    }
  }

  // An empty JSON object `{}` is a valid empty stats_diffs.json (matches handoff sample).
  return {
    format: 'stats-diffs-json',
    dicts,
    recognizedDictCount: recognizedCount,
    unknownKeyCount: unknownKeys.length,
    isEmpty: Object.keys(data).length === 0,
  };
}
