// Pure synthetic demo dataset generator (zero real personal data).
// Produces a realistic 2026 + 2025 structure including Group A, Group B candidates,
// gap month (Nov gap for A), cross-day session, -1 sentinel, unmarked mode, and conflicts
// so the user can immediately preview all UI features before importing real saves.

import { buildDataset } from './aggregate.js';
import { makeOriginalKey, makeSourceKey, utc8YearStartSec } from './keys.js';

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

const ADJ = ['Cobalt', 'Paper', 'Signal', 'Draft', 'Static', 'Metric', 'Prism', 'Vector', 'Transit', 'Quartz', 'Contour', 'Horizon'];
const NOUN = ['Grid', 'Passage', 'Pulse', 'Line', 'Archive', 'Drift', 'Relay', 'Vault', 'Module', 'Echo', 'Frame', 'Circuit'];

export function createSyntheticDemoDataset() {
  const rng = mulberry32(20261230);
  const cutoffSec = utc8YearStartSec(2026) + 363 * 86_400 + 2 * 3600 + 27 * 60; // 2026-12-30 02:27 UTC+8
  const sources = new Map();
  const biNormal = [];
  const biFirst = [];
  const biLast = [];

  function pick(arr) {
    return arr[Math.floor(rng() * arr.length)];
  }

  function makeName(idx) {
    return `${pick(ADJ)} ${pick(NOUN)} ${idx}`;
  }

  function monthDayToTs(year, month, day, hour = 14, min = 20) {
    return Math.floor(Date.UTC(year, month - 1, day, hour - 8, min, 0) / 1000);
  }

  // Monthly synthetic counts mirroring realistic cadence with an autumn BetterInfo gap (Nov = 0 for A)
  const monthlyA = [18, 12, 30, 22, 16, 10, 14, 19, 24, 6, 0, 8];
  const monthlyB = [0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 11, 4];
  const demonPool = ['Easy', 'Medium', 'Hard', 'Insane', 'Extreme'];

  let nextId = 81000000;

  // Prior year (2025) levels so cross-year dedup shows cleanly
  for (let i = 0; i < 42; i++) {
    const id = nextId++;
    const isPlat = i % 4 === 0;
    const isDemon = i % 5 === 0;
    const m = (i % 12) + 1;
    const d = (i % 25) + 1;
    const ts = monthDayToTs(2025, m, d, 19, i % 59);
    const sourceKey = makeSourceKey(id, 3, 0, false);
    sources.set(sourceKey, {
      sourceKey,
      originalKey: makeOriginalKey('online', id),
      space: 'online',
      levelID: id,
      levelType: 3,
      dailyID: 0,
      gauntlet: false,
      origin: 'normal',
      name: makeName(i + 1),
      attempts: 12 + Math.floor(rng() * 480),
      normalPct: 100,
      practicePct: 100,
      mode: isPlat ? 'plat' : 'classic',
      isDemon,
      starsOrMoons: isDemon ? 10 : 2 + Math.floor(rng() * 8),
      demonDiff: isDemon ? demonPool[Math.min(4, Math.floor(rng() * 5))] : null,
      pb: { count: 4, max: 100 },
      hasK19_100: true,
      hasWinMark: true,
      completed: true,
      completionState: 'completed',
      rawK133: '2',
      rawK136: null,
      k136Truncated: false,
      rawK138: null,
      rawK139: String(ts),
      rawK142: '120',
      rawK145: '1',
      rawK146Encoded: null,
      k146Truncated: false,
      k146Error: null,
      parsedK146: { ok: true, sessions: [], total100: 0, totalEvents: 0 },
    });
    biNormal.push([sourceKey, ts, 'int']);
  }

  // Group A levels in 2026
  let idx = 100;
  for (let month = 1; month <= 12; month++) {
    const count = monthlyA[month - 1];
    const maxDay = month === 2 ? 28 : month === 12 ? 29 : (month === 10 ? 14 : 30);
    for (let j = 0; j < count; j++) {
      idx++;
      const id = nextId++;
      const r = rng();
      const mode = r < 0.65 ? 'classic' : r < 0.96 ? 'plat' : 'unknown';
      const isDemon = mode !== 'unknown' && rng() < 0.22;
      const diffRoll = rng();
      const demonDiff = !isDemon ? null : diffRoll < 0.5 ? 'Easy' : diffRoll < 0.72 ? 'Medium' : diffRoll < 0.88 ? 'Hard' : diffRoll < 0.96 ? 'Insane' : 'Extreme';
      const originRoll = rng();
      const isGauntlet = originRoll > 0.9;
      const isDaily = !isGauntlet && originRoll > 0.78;
      const dailyID = isDaily ? (rng() < 0.85 ? 3000 + idx : 100100 + idx) : 0;
      const origin = isGauntlet ? 'gauntlet' : isDaily ? (dailyID >= 100000 ? 'weekly' : 'daily') : 'normal';
      const day = 1 + Math.floor(rng() * maxDay);
      const ts = monthDayToTs(2026, month, day, 8 + Math.floor(rng() * 15), Math.floor(rng() * 59));
      const sourceKey = makeSourceKey(id, 3, dailyID, isGauntlet);
      sources.set(sourceKey, {
        sourceKey,
        originalKey: makeOriginalKey('online', id),
        space: 'online',
        levelID: id,
        levelType: 3,
        dailyID,
        gauntlet: isGauntlet,
        origin,
        name: makeName(idx),
        attempts: rng() < 0.04 ? null : (isDemon ? 80 + Math.floor(rng() * 2400) : 3 + Math.floor(rng() * 65)),
        normalPct: 100,
        practicePct: 100,
        mode,
        isDemon,
        starsOrMoons: isDemon ? 10 : 2 + Math.floor(rng() * 8),
        demonDiff,
        pb: { count: 3, max: 100 },
        hasK19_100: true,
        hasWinMark: true,
        completed: true,
        completionState: 'completed',
        rawK133: '2',
        rawK136: null,
        k136Truncated: false,
        rawK138: null,
        rawK139: String(ts),
        rawK142: '60',
        rawK145: '1',
        rawK146Encoded: null,
        k146Truncated: false,
        k146Error: null,
        parsedK146: { ok: true, sessions: [], total100: 0, totalEvents: 0 },
      });
      biNormal.push([sourceKey, ts, 'int']);
      if (j === 0 && month === 3) {
        // Synthetic -1 sentinel alongside dated entry
        biNormal.push([sourceKey, -1, 'int']);
      }
      if (j === 1 && month === 5) {
        // Synthetic duplicate timestamp conflict across backup files
        biNormal.push([sourceKey, ts + 86400 * 3, 'int']);
      }
      biFirst.push([sourceKey, ts - 3600, 'int']);
      biLast.push([sourceKey, ts, 'int']);
    }
  }

  // Group B vanilla session candidates in Oct-Dec 2026
  for (let month = 10; month <= 12; month++) {
    const count = monthlyB[month - 1];
    for (let j = 0; j < count; j++) {
      idx++;
      const id = nextId++;
      const isDemon = rng() < 0.25;
      const demonDiff = !isDemon ? null : rng() < 0.55 ? 'Easy' : rng() < 0.8 ? 'Medium' : 'Hard';
      const minDay = month === 10 ? 16 : 1;
      const maxDay = month === 12 ? 12 : 30;
      const day = minDay + Math.floor(rng() * (maxDay - minDay + 1));
      const crossDay = month === 11 && j === 0;
      const startTs = crossDay
        ? monthDayToTs(2026, 11, 14, 23, 45)
        : monthDayToTs(2026, month, day, 12 + Math.floor(rng() * 10), Math.floor(rng() * 59));
      const k139Ts = crossDay ? startTs + 3600 : startTs + 600 + Math.floor(rng() * 1800);
      const sourceKey = makeSourceKey(id, 3, 0, false);
      const isArchivedOnly = month === 11 && j === 1;
      sources.set(sourceKey, {
        sourceKey,
        originalKey: makeOriginalKey('online', id),
        space: 'online',
        levelID: id,
        levelType: 3,
        dailyID: 0,
        gauntlet: false,
        origin: 'normal',
        name: makeName(idx),
        attempts: 15 + Math.floor(rng() * 600),
        normalPct: 100,
        practicePct: 0,
        mode: 'classic',
        isDemon,
        starsOrMoons: isDemon ? 10 : 3 + Math.floor(rng() * 7),
        demonDiff,
        pb: { count: 2, max: 100 },
        hasK19_100: true,
        hasWinMark: true,
        completed: true,
        completionState: 'completed',
        rawK133: '2',
        rawK136: isArchivedOnly ? '' : '14,32x2,78,100',
        k136Truncated: false,
        rawK138: isArchivedOnly ? null : String(startTs),
        rawK139: String(k139Ts),
        rawK142: '180',
        rawK145: '1',
        rawK146Encoded: null,
        k146Truncated: false,
        k146Error: null,
        parsedK146: isArchivedOnly
          ? { ok: true, sessions: [{ kind: 'archived', startTs, count100: 1 }], total100: 1, totalEvents: 5 }
          : { ok: true, sessions: [], total100: 0, totalEvents: 0 },
      });
    }
  }

  // A few undated Plat levels + 1 state conflict row for audit panel demonstration
  for (let p = 0; p < 6; p++) {
    const id = nextId++;
    const sourceKey = makeSourceKey(id, 3, 0, false);
    sources.set(sourceKey, {
      sourceKey,
      originalKey: makeOriginalKey('online', id),
      space: 'online',
      levelID: id,
      levelType: 3,
      dailyID: 0,
      gauntlet: false,
      origin: 'normal',
      name: `Plat Demo ${p + 1}`,
      attempts: 40 + p * 7,
      normalPct: 100,
      practicePct: 0,
      mode: 'plat',
      isDemon: p % 2 === 0,
      starsOrMoons: p % 2 === 0 ? 10 : 6,
      demonDiff: p % 2 === 0 ? 'Easy' : null,
      pb: null,
      hasK19_100: true,
      hasWinMark: true,
      completed: true,
      completionState: 'completed',
      rawK133: '2',
      rawK136: '100',
      k136Truncated: false,
      rawK138: String(cutoffSec - 86400 * 10),
      rawK139: String(cutoffSec - 86400 * 10 + 100),
      rawK142: '100',
      rawK145: '1',
      rawK146Encoded: null,
      k146Truncated: false,
      k146Error: null,
      parsedK146: { ok: true, sessions: [], total100: 0, totalEvents: 0 },
    });
  }

  // One conflict row (k19=100 only, no GS_completed)
  const conflictId = nextId++;
  const conflictKey = makeSourceKey(conflictId, 3, 0, false);
  sources.set(conflictKey, {
    sourceKey: conflictKey,
    originalKey: makeOriginalKey('online', conflictId),
    space: 'online',
    levelID: conflictId,
    levelType: 3,
    dailyID: 0,
    gauntlet: false,
    origin: 'normal',
    name: 'Conflict Sample Level',
    attempts: 22,
    normalPct: 100,
    practicePct: 0,
    mode: 'classic',
    isDemon: false,
    starsOrMoons: 5,
    demonDiff: null,
    pb: null,
    hasK19_100: true,
    hasWinMark: false,
    completed: false,
    completionState: 'conflict_k19_only',
    rawK133: null,
    rawK136: null,
    k136Truncated: false,
    rawK138: null,
    rawK139: null,
    rawK142: null,
    rawK145: null,
    rawK146Encoded: null,
    k146Truncated: false,
    k146Error: null,
    parsedK146: null,
  });
  biNormal.push([conflictKey, monthDayToTs(2026, 4, 10), 'int']);

  // One Editor entry excluded from BetterInfo
  biNormal.push(['999_2_0_false', monthDayToTs(2026, 2, 14), 'int']);

  const mainDoc = {
    kind: 'game-manager',
    binaryVersion: 42,
    sources,
    audit: {
      totalTableRows: sources.size + 4,
      malformedEntries: 0,
      skippedRows: { invalid_level_id: 2, invalid_timely_slot: 0, duplicate_source: 0 },
      k146DecodeFailures: 1,
    },
    warnings: [],
    fileInfo: { name: 'SYNTHETIC_DEMO_CCGameManager.dat', size: 0, lastModifiedSec: cutoffSec, container: 'gd-dat' },
  };

  const biDoc = {
    kind: 'betterinfo-stats',
    fileInfo: { name: 'SYNTHETIC_DEMO_CCBetterInfoStats.dat', size: 0, lastModifiedSec: cutoffSec, container: 'gd-dat' },
    dicts: {
      normalCompletions: biNormal,
      practiceCompletions: [['81000001_3_0_false', monthDayToTs(2026, 1, 5), 'int']],
      firstPlayed: biFirst,
      lastPlayed: biLast,
    },
    warnings: [],
  };

  const dataset = buildDataset(mainDoc, [biDoc], cutoffSec);
  dataset.fileLog = [
    { name: 'SYNTHETIC_DEMO_CCGameManager.dat', size: 0, kind: 'game-manager', status: 'ok', count: sources.size, warnings: [] },
    { name: 'SYNTHETIC_DEMO_CCBetterInfoStats.dat', size: 0, kind: 'betterinfo-stats', status: 'ok', count: biNormal.length, warnings: [] },
  ];
  dataset.isDemo = true;
  return dataset;
}
