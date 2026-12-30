// Deterministic cross-year deduplication & A/B aggregation engine for GD Wrapped.
// Pure functions — zero DOM, zero storage, zero network.

import {
  DEMON_DIFF_ORDER,
  classifyTimestamp,
  compareSourceKeys,
  formatUtc8Date,
  parseBetterInfoKey,
  toUtc8Parts,
  utc8YearStartSec,
} from './keys.js';
import { evaluateSessionCandidate } from './sessions.js';

function bump(map, key) {
  map[key] = (map[key] || 0) + 1;
}

/**
 * Merge BetterInfo stats files and stats_diffs.json files into normalized per-source records.
 * Deduplicates across files strictly by picking the earliest valid positive timestamp,
 * independent of drag-and-drop file order.
 */
export function mergeBetterInfoSources(betterInfoDocs, cutoffSec) {
  const normalMap = new Map(); // sourceKey -> { parsedKey, earliestTs, conflictCount, hasMinusOne, hasFuture, fileCount, latestTs, sourceFiles }
  const firstPlayed = new Map();
  const lastPlayed = new Map();
  let practiceCount = 0;

  const excluded = {
    editor_excluded: 0,
    unknown_source: 0,
    invalid_key: 0,
    zero_time: 0,
    minus_one_sentinel: 0,
    invalid_time: 0,
    future_time: 0,
    duplicate_same_source: 0,
    conflict_diff_timestamp: 0,
  };

  let rawNormalEntries = 0;

  function ingestTimeMap(targetMap, entries, trackMin) {
    for (let i = 0; i < entries.length; i++) {
      const tuple = entries[i];
      const key = tuple[0];
      const val = tuple[1];
      const kind = tuple[2] || (typeof val === 'number' ? 'int' : 'string');
      const parsed = parseBetterInfoKey(key);
      if (!parsed.ok) continue;
      const cls = classifyTimestamp(val, kind);
      if (cls.status !== 'ok' || cls.ts > cutoffSec) continue;
      const prev = targetMap.get(parsed.sourceKey);
      if (prev === undefined) targetMap.set(parsed.sourceKey, cls.ts);
      else targetMap.set(parsed.sourceKey, trackMin ? Math.min(prev, cls.ts) : Math.max(prev, cls.ts));
    }
  }

  for (const doc of betterInfoDocs) {
    const dicts = doc.dicts || {};
    if (Array.isArray(dicts.practiceCompletions)) {
      practiceCount += dicts.practiceCompletions.length;
    }
    if (Array.isArray(dicts.firstPlayed)) ingestTimeMap(firstPlayed, dicts.firstPlayed, true);
    if (Array.isArray(dicts.lastPlayed)) ingestTimeMap(lastPlayed, dicts.lastPlayed, false);

    const list = Array.isArray(dicts.normalCompletions) ? dicts.normalCompletions : [];
    for (let i = 0; i < list.length; i++) {
      rawNormalEntries++;
      const tuple = list[i];
      const rawKey = tuple[0];
      const rawVal = tuple[1];
      const kind = tuple[2] || (typeof rawVal === 'number' ? 'int' : 'string');
      const parsed = parseBetterInfoKey(rawKey);
      if (!parsed.ok) {
        bump(excluded, parsed.reason);
        continue;
      }

      let rec = normalMap.get(parsed.sourceKey);
      if (!rec) {
        rec = {
          parsed,
          earliestTs: null,
          latestTs: null,
          validCount: 0,
          conflictCount: 0,
          hasMinusOne: false,
          hasZero: false,
          hasFuture: false,
          hasInvalid: false,
        };
        normalMap.set(parsed.sourceKey, rec);
      }

      const cls = classifyTimestamp(rawVal, kind);
      if (cls.status === 'minus_one') {
        rec.hasMinusOne = true;
        excluded.minus_one_sentinel++;
        continue;
      }
      if (cls.status === 'zero') {
        rec.hasZero = true;
        excluded.zero_time++;
        continue;
      }
      if (cls.status === 'invalid') {
        rec.hasInvalid = true;
        excluded.invalid_time++;
        continue;
      }
      if (cls.ts > cutoffSec) {
        rec.hasFuture = true;
        excluded.future_time++;
        continue;
      }

      rec.validCount++;
      if (rec.earliestTs === null) {
        rec.earliestTs = cls.ts;
        rec.latestTs = cls.ts;
      } else {
        excluded.duplicate_same_source++;
        if (cls.ts !== rec.earliestTs) {
          rec.conflictCount++;
          excluded.conflict_diff_timestamp++;
          if (cls.ts < rec.earliestTs) rec.earliestTs = cls.ts;
          if (cls.ts > rec.latestTs) rec.latestTs = cls.ts;
        }
      }
    }
  }

  return {
    normalMap,
    firstPlayed,
    lastPlayed,
    practiceCount,
    rawNormalEntries,
    excluded,
  };
}

/**
 * Build the complete cross-year resolved dataset from one main GameManager extract
 * and zero or more BetterInfo / stats_diffs extracts at a fixed cutoffSec.
 *
 * Strictly processes ALL years first before any target-year filtering!
 */
export function buildDataset(mainDoc, betterInfoDocs, cutoffSec) {
  const bi = mergeBetterInfoSources(betterInfoDocs, cutoffSec);
  const sources = mainDoc.sources;

  // Group main-save completed sources by originalKey
  const completedByOriginal = new Map();
  const conflictSources = [];
  let completedSourceCount = 0;

  for (const src of sources.values()) {
    if (src.completionState === 'completed') {
      completedSourceCount++;
      let arr = completedByOriginal.get(src.originalKey);
      if (!arr) {
        arr = [];
        completedByOriginal.set(src.originalKey, arr);
      }
      arr.push(src);
    } else if (src.completionState === 'conflict_k19_only' || src.completionState === 'conflict_mark_only') {
      conflictSources.push({
        sourceKey: src.sourceKey,
        originalKey: src.originalKey,
        levelID: src.levelID,
        name: src.name,
        origin: src.origin,
        dailyID: src.dailyID,
        state: src.completionState,
        normalPct: src.normalPct,
        hasWinMark: src.hasWinMark,
      });
    }
  }

  // Sort sources deterministically within each original level
  for (const arr of completedByOriginal.values()) {
    arr.sort(compareSourceKeys);
  }

  // Match all valid BetterInfo normalCompletions records against main save state
  const groupAExcluded = {
    missing_in_main_save: 0,
    not_completed_in_main: 0,
    conflict_k19_only: 0,
    conflict_mark_only: 0,
    duplicate_original_level: 0,
  };

  const validARecordsByOriginal = new Map(); // originalKey -> array of { src, biRec, ts }
  const conflictedAOriginals = new Map();    // originalKey -> earliest conflicted entry (cannot fall through!)
  const allCandidatesForA = [];

  for (const biRec of bi.normalMap.values()) {
    if (biRec.earliestTs === null) continue; // Only -1 / 0 / invalid / future entries
    const src = sources.get(biRec.parsed.sourceKey);
    if (!src) {
      groupAExcluded.missing_in_main_save++;
      continue;
    }
    allCandidatesForA.push({ src, biRec, ts: biRec.earliestTs });
  }

  // Deterministic ordering across ALL years: earliest timestamp first, then source priority tie-break.
  allCandidatesForA.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return compareSourceKeys(a.src, b.src);
  });

  // Track the earliest dated BetterInfo record per original level, even if conflicted with current state!
  const earliestBiByOriginal = new Map();
  for (const item of allCandidatesForA) {
    const origKey = item.src.originalKey;
    if (!earliestBiByOriginal.has(origKey)) {
      earliestBiByOriginal.set(origKey, item);
    }
    if (!item.src.completed) {
      if (item.src.completionState === 'conflict_k19_only') {
        groupAExcluded.conflict_k19_only++;
      } else if (item.src.completionState === 'conflict_mark_only') {
        groupAExcluded.conflict_mark_only++;
      } else {
        groupAExcluded.not_completed_in_main++;
      }
      // If the earliest BetterInfo record itself conflicts with current state, block fallthrough!
      if (earliestBiByOriginal.get(origKey) === item && !conflictedAOriginals.has(origKey)) {
        conflictedAOriginals.set(origKey, item);
      }
      continue;
    }
    let arr = validARecordsByOriginal.get(origKey);
    if (!arr) {
      arr = [];
      validARecordsByOriginal.set(origKey, arr);
    }
    arr.push(item);
  }

  // Resolve final Group A winner per original level across ALL years
  const resolvedA = new Map(); // originalKey -> Record
  const pendingReview = [];

  for (const [origKey, conflictItem] of conflictedAOriginals.entries()) {
    const isCompletedNow = completedByOriginal.has(origKey);
    pendingReview.push({
      reason: 'earliest_bi_conflicts_state',
      originalKey: origKey,
      sourceKey: conflictItem.src.sourceKey,
      levelID: conflictItem.src.levelID,
      name: conflictItem.src.name,
      origin: conflictItem.src.origin,
      dailyID: conflictItem.src.dailyID,
      ts: conflictItem.ts,
      year: toUtc8Parts(conflictItem.ts).year,
      completionState: conflictItem.src.completionState,
      isCompletedNow,
    });
    if (validARecordsByOriginal.has(origKey)) {
      // Per handoff rule: do not promote a later win when the earliest conflicts with state.
      groupAExcluded.duplicate_original_level += validARecordsByOriginal.get(origKey).length;
    }
  }

  for (const [origKey, items] of validARecordsByOriginal.entries()) {
    if (conflictedAOriginals.has(origKey)) continue;
    const winner = items[0];
    if (items.length > 1) {
      groupAExcluded.duplicate_original_level += items.length - 1;
    }
    const allCompletedSources = completedByOriginal.get(origKey) || [winner.src];
    let hasUndatedCompletedSource = false;
    let hasMinusOneSentinel = winner.biRec.hasMinusOne;
    for (const s of allCompletedSources) {
      const biForS = bi.normalMap.get(s.sourceKey);
      if (!biForS || biForS.earliestTs === null) {
        hasUndatedCompletedSource = true;
      }
      if (biForS && biForS.hasMinusOne) {
        hasMinusOneSentinel = true;
      }
    }
    const dt = toUtc8Parts(winner.ts);
    resolvedA.set(origKey, {
      group: 'A',
      originalKey: origKey,
      sourceKey: winner.src.sourceKey,
      space: winner.src.space,
      levelID: winner.src.levelID,
      name: winner.src.name,
      origin: winner.src.origin,
      dailyID: winner.src.dailyID,
      gauntlet: winner.src.gauntlet,
      mode: winner.src.mode,
      isDemon: winner.src.isDemon,
      starsOrMoons: winner.src.starsOrMoons,
      demonDiff: winner.src.demonDiff,
      attempts: winner.src.attempts,
      pb: winner.src.pb,
      ts: winner.ts,
      date: formatUtc8Date(winner.ts),
      year: dt.year,
      month: dt.month,
      day: dt.day,
      duplicateSourceCount: items.length - 1,
      conflictDiffTimestamp: winner.biRec.conflictCount > 0,
      hasMinusOneSentinel,
      hasUndatedCompletedSource,
      crossDay: false,
      k139: null,
      sessionKind: null,
      hasArchived: false,
      singlePointShape: false,
      firstPlayedTs: bi.firstPlayed.get(winner.src.sourceKey) ?? null,
      lastPlayedTs: bi.lastPlayed.get(winner.src.sourceKey) ?? null,
    });
  }

  // Group B: vanilla session candidates ONLY for completed original levels unresolved by A
  const resolvedB = new Map();
  const undatedOriginals = [];
  const groupBExcluded = {};
  let groupBQualifiedSources = 0;
  let groupBDuplicateSources = 0;
  let groupBCrossDayCount = 0;
  let groupBSinglePointCount = 0;
  let groupBArchivedOnlyCount = 0;

  for (const [origKey, srcs] of completedByOriginal.entries()) {
    if (resolvedA.has(origKey) || conflictedAOriginals.has(origKey)) continue;

    // Also exclude if any source of this original level had a -1 sentinel?
    // Wait: handoff says "已知往年通关、安装前已通标记、跨年边界不清或计数不符时不自动纳入".
    // Specifically: check if ANY source has -1 ("may already be completed prior to BetterInfo").
    const hasPreExistingSentinel = srcs.some((s) => bi.normalMap.get(s.sourceKey)?.hasMinusOne);
    if (hasPreExistingSentinel) {
      bump(groupBExcluded, 'has_minus_one_marker');
      undatedOriginals.push({
        originalKey: origKey,
        levelID: srcs[0].levelID,
        name: srcs[0].name,
        mode: srcs[0].mode,
        isDemon: srcs[0].isDemon,
        reasons: ['has_minus_one_marker'],
      });
      continue;
    }

    const eligibleList = [];
    const reasons = new Set();
    for (const src of srcs) {
      const res = evaluateSessionCandidate(src, cutoffSec);
      if (res.eligible) {
        groupBQualifiedSources++;
        eligibleList.push({ src, res });
      } else {
        reasons.add(res.reason);
      }
    }

    if (eligibleList.length === 0) {
      for (const r of reasons) bump(groupBExcluded, r);
      undatedOriginals.push({
        originalKey: origKey,
        levelID: srcs[0].levelID,
        name: srcs[0].name,
        mode: srcs[0].mode,
        isDemon: srcs[0].isDemon,
        reasons: Array.from(reasons),
      });
      continue;
    }

    // Earliest session start across qualified sources of same original level (all years first!)
    eligibleList.sort((a, b) => {
      if (a.res.startTs !== b.res.startTs) return a.res.startTs - b.res.startTs;
      return compareSourceKeys(a.src, b.src);
    });

    if (eligibleList.length > 1) {
      groupBDuplicateSources += eligibleList.length - 1;
    }

    const winner = eligibleList[0];
    const dt = toUtc8Parts(winner.res.startTs);
    const hasUndatedCompletedSource = srcs.length > eligibleList.length;

    if (winner.res.crossDay) groupBCrossDayCount++;
    if (winner.res.singlePointShape) groupBSinglePointCount++;
    if (winner.res.sessionKind === 'archived') groupBArchivedOnlyCount++;

    resolvedB.set(origKey, {
      group: 'B',
      originalKey: origKey,
      sourceKey: winner.src.sourceKey,
      space: winner.src.space,
      levelID: winner.src.levelID,
      name: winner.src.name,
      origin: winner.src.origin,
      dailyID: winner.src.dailyID,
      gauntlet: winner.src.gauntlet,
      mode: winner.src.mode,
      isDemon: winner.src.isDemon,
      starsOrMoons: winner.src.starsOrMoons,
      demonDiff: winner.src.demonDiff,
      attempts: winner.src.attempts,
      pb: winner.src.pb,
      ts: winner.res.startTs,
      date: formatUtc8Date(winner.res.startTs),
      year: dt.year,
      month: dt.month,
      day: dt.day,
      duplicateSourceCount: eligibleList.length - 1,
      conflictDiffTimestamp: false,
      hasMinusOneSentinel: false,
      hasUndatedCompletedSource,
      crossDay: winner.res.crossDay,
      k139: winner.res.k139,
      sessionKind: winner.res.sessionKind,
      hasArchived: winner.res.hasArchived,
      singlePointShape: winner.res.singlePointShape,
      firstPlayedTs: bi.firstPlayed.get(winner.src.sourceKey) ?? null,
      lastPlayedTs: bi.lastPlayed.get(winner.src.sourceKey) ?? null,
    });
  }

  // Collect available years (from resolved A & B records plus current cutoff year)
  const yearSet = new Set([toUtc8Parts(cutoffSec).year]);
  for (const r of resolvedA.values()) yearSet.add(r.year);
  for (const r of resolvedB.values()) yearSet.add(r.year);
  const availableYears = Array.from(yearSet).sort((a, b) => b - a);

  // Also count Plat undated items (useful for audit clarity per handoff note)
  const undatedPlatCount = undatedOriginals.filter((u) => u.mode === 'plat').length;

  return {
    cutoffSec,
    binaryVersion: mainDoc.binaryVersion,
    hasBetterInfo: betterInfoDocs.length > 0,
    availableYears,
    resolvedA,
    resolvedB,
    completedByOriginal,
    undatedOriginals,
    pendingReview,
    conflictSources,
    audit: {
      totalSourceRows: sources.size,
      totalTableRows: mainDoc.audit.totalTableRows,
      malformedEntries: mainDoc.audit.malformedEntries,
      skippedRows: mainDoc.audit.skippedRows,
      k146DecodeFailures: mainDoc.audit.k146DecodeFailures,
      completedSourceCount,
      completedOriginalCount: completedByOriginal.size,
      conflictSourceCount: conflictSources.length,
      biRawNormalEntries: bi.rawNormalEntries,
      biPracticeCount: bi.practiceCount,
      biExcluded: bi.excluded,
      groupAExcluded,
      groupBQualifiedSources,
      groupBDuplicateSources,
      groupBCrossDayCount,
      groupBSinglePointCount,
      groupBArchivedOnlyCount,
      groupBExcluded,
      undatedOriginalCount: undatedOriginals.length,
      undatedPlatCount,
      pendingReviewCount: pendingReview.length,
    },
  };
}

/**
 * Filter & summarize a dataset for a given target year, A/B mode toggle, and UI filters.
 */
export function aggregateView(dataset, options = {}) {
  const targetYear = options.year ?? dataset.availableYears[0];
  const includeCandidates = options.includeCandidates !== false; // Default true (A + B)!
  const filters = options.filters || {};

  const yearStart = utc8YearStartSec(targetYear);
  const yearEnd = utc8YearStartSec(targetYear + 1); // Exclusive

  let priorYearA = 0;
  let priorYearB = 0;
  let laterYearA = 0;
  let laterYearB = 0;
  let targetYearA = 0;
  let targetYearB = 0;
  let targetYearUndatedFollowupsA = 0;

  const yearRecordsAll = [];

  for (const r of dataset.resolvedA.values()) {
    if (r.ts < yearStart) {
      priorYearA++;
    } else if (r.ts >= yearEnd) {
      laterYearA++;
    } else {
      targetYearA++;
      if (r.hasUndatedCompletedSource) targetYearUndatedFollowupsA++;
      yearRecordsAll.push(r);
    }
  }

  for (const r of dataset.resolvedB.values()) {
    if (r.ts < yearStart) {
      priorYearB++;
    } else if (r.ts >= yearEnd) {
      laterYearB++;
    } else {
      if (includeCandidates) {
        targetYearB++;
        yearRecordsAll.push(r);
      }
    }
  }

  // Sort chronologically by default (earliest -> latest), tie-break by levelID
  yearRecordsAll.sort((a, b) => a.ts - b.ts || a.levelID - b.levelID || (a.originalKey < b.originalKey ? -1 : 1));

  // Unfiltered year KPIs
  const summary = computeSummary(yearRecordsAll, targetYear);

  // Apply UI filters (month, date, mode, demonDiff, group, origin, query)
  const query = typeof filters.query === 'string' ? filters.query.trim().toLowerCase() : '';
  const filtered = yearRecordsAll.filter((r) => {
    if (filters.month && r.month !== Number(filters.month)) return false;
    if (filters.date && r.date !== filters.date) return false;
    if (filters.mode && r.mode !== filters.mode) return false;
    if (filters.group && r.group !== filters.group) return false;
    if (filters.origin && r.origin !== filters.origin) return false;
    if (filters.demonOnly && !r.isDemon) return false;
    if (filters.demonDiff) {
      if (!r.isDemon || r.demonDiff !== filters.demonDiff) return false;
    }
    if (query) {
      const nameMatch = r.name && r.name.toLowerCase().includes(query);
      const idMatch = String(r.levelID).includes(query);
      const keyMatch = r.sourceKey.toLowerCase().includes(query);
      if (!nameMatch && !idMatch && !keyMatch) return false;
    }
    return true;
  });

  // Sort filtered rows
  const sortBy = filters.sortBy || 'date_desc';
  const sorted = filtered.slice();
  sorted.sort((a, b) => {
    switch (sortBy) {
      case 'date_asc':
        return a.ts - b.ts || a.levelID - b.levelID;
      case 'date_desc':
        return b.ts - a.ts || a.levelID - b.levelID;
      case 'attempts_desc':
        return (b.attempts ?? -1) - (a.attempts ?? -1) || b.ts - a.ts;
      case 'attempts_asc':
        return (a.attempts ?? Number.MAX_SAFE_INTEGER) - (b.attempts ?? Number.MAX_SAFE_INTEGER) || a.ts - b.ts;
      case 'stars_desc':
        return (b.starsOrMoons ?? -1) - (a.starsOrMoons ?? -1) || b.ts - a.ts;
      case 'name_asc': {
        const na = (a.name || String(a.levelID)).toLowerCase();
        const nb = (b.name || String(b.levelID)).toLowerCase();
        return na < nb ? -1 : na > nb ? 1 : a.levelID - b.levelID;
      }
      case 'id_asc':
        return a.levelID - b.levelID || a.ts - b.ts;
      default:
        return b.ts - a.ts || a.levelID - b.levelID;
    }
  });

  const filteredCandidateCount = sorted.reduce((acc, r) => acc + (r.group === 'B' ? 1 : 0), 0);
  const dataGaps = detectDataGaps(dataset, targetYear, summary);

  return {
    targetYear,
    includeCandidates,
    summary,
    dataGaps,
    yearFunnel: {
      priorYearA,
      priorYearB,
      laterYearA,
      laterYearB,
      targetYearA,
      targetYearB: includeCandidates ? targetYearB : 0,
      hiddenCandidateCount: includeCandidates ? 0 : countYearB(dataset, yearStart, yearEnd),
      targetYearUndatedFollowupsA,
    },
    allRows: yearRecordsAll,
    filteredRows: sorted,
    filteredTotal: sorted.length,
    filteredCandidateCount,
  };
}

/**
 * Return all target-year notable Demons (Extreme -> Insane -> any Demon), sorted by
 * date (default), attempts descending, or attempts ascending (null attempts always last).
 */
export function sortNotableDemons(view, sortMode = 'date') {
  const rows = Array.isArray(view?.allRows) ? view.allRows : [];
  const kind = view?.summary?.highlights?.notableLabel;
  let pool;
  if (kind === 'extreme') {
    pool = rows.filter((r) => r.isDemon && r.demonDiff === 'Extreme');
  } else if (kind === 'insane') {
    pool = rows.filter((r) => r.isDemon && r.demonDiff === 'Insane');
  } else {
    pool = rows.filter((r) => r.isDemon);
  }
  const out = pool.slice();
  if (sortMode === 'att_desc') {
    out.sort((a, b) => (b.attempts ?? -1) - (a.attempts ?? -1) || a.ts - b.ts || a.levelID - b.levelID);
  } else if (sortMode === 'att_asc') {
    out.sort((a, b) => (a.attempts ?? Number.MAX_SAFE_INTEGER) - (b.attempts ?? Number.MAX_SAFE_INTEGER) || a.ts - b.ts || a.levelID - b.levelID);
  } else {
    out.sort((a, b) => a.ts - b.ts || a.levelID - b.levelID);
  }
  return out;
}

function countYearB(dataset, yearStart, yearEnd) {
  let n = 0;
  for (const r of dataset.resolvedB.values()) {
    if (r.ts >= yearStart && r.ts < yearEnd) n++;
  }
  return n;
}

export const LEGACY_SAVE_VERSION_THRESHOLD = 50;

export function isLegacySaveVersion(binaryVersion) {
  return typeof binaryVersion === 'number'
    && Number.isFinite(binaryVersion)
    && binaryVersion > 0
    && binaryVersion < LEGACY_SAVE_VERSION_THRESHOLD;
}

/**
 * Detect substantial missing-data patterns (never claiming the player didn't play).
 * Only evaluates elapsed months up to dataset.cutoffSec in UTC+8.
 */
export function detectDataGaps(dataset, targetYear, summary) {
  const gaps = [];
  const cutoff = toUtc8Parts(dataset.cutoffSec);
  const elapsedMonths = targetYear < cutoff.year ? 12 : targetYear === cutoff.year ? cutoff.month : 0;
  const isLegacySave = isLegacySaveVersion(dataset.binaryVersion);

  if (!dataset.hasBetterInfo) {
    if (isLegacySave) {
      gaps.push({ code: 'legacy_save_no_bi', binaryVersion: dataset.binaryVersion });
    } else {
      gaps.push({ code: 'no_betterinfo' });
    }
  }

  let emittedYearEmpty = false;
  if (elapsedMonths > 0) {
    if (summary.totalLevels === 0 && dataset.audit.completedOriginalCount > 0) {
      gaps.push({ code: 'year_empty_with_completions', completedCount: dataset.audit.completedOriginalCount });
      emittedYearEmpty = true;
    } else if (summary.totalLevels > 0) {
      // Find contiguous zero-record runs across elapsed months [1..elapsedMonths]
      const runs = [];
      let runStart = null;
      let emptyCount = 0;
      for (let m = 1; m <= elapsedMonths; m++) {
        const count = summary.byMonth[m - 1]?.total ?? 0;
        if (count === 0) {
          emptyCount++;
          if (runStart === null) runStart = m;
        } else if (runStart !== null) {
          runs.push({ start: runStart, end: m - 1, length: m - runStart });
          runStart = null;
        }
      }
      if (runStart !== null) {
        runs.push({ start: runStart, end: elapsedMonths, length: elapsedMonths - runStart + 1 });
      }

      const substantialRuns = runs.filter((r) => r.length >= 3);
      for (const r of substantialRuns) {
        if (r.start === 1) {
          gaps.push({ code: 'leading_gap', startMonth: r.start, endMonth: r.end, length: r.length });
        } else {
          gaps.push({ code: 'consecutive_gap', startMonth: r.start, endMonth: r.end, length: r.length });
        }
      }

      if (substantialRuns.length === 0 && emptyCount >= Math.max(4, Math.ceil(elapsedMonths / 2))) {
        gaps.push({ code: 'majority_months_empty', emptyCount, elapsedMonths });
      }
    }
  }

  const totalComp = dataset.audit.completedOriginalCount || 0;
  const undated = dataset.audit.undatedOriginalCount || 0;
  if (
    totalComp >= 10
    && undated >= Math.max(20, Math.ceil(totalComp * 0.25))
    && !(emittedYearEmpty && undated === totalComp)
  ) {
    gaps.push({ code: 'high_undated_ratio', count: undated, total: totalComp, pct: Math.round((undated / totalComp) * 100) });
  }

  return gaps;
}

function computeSummary(records, year) {
  const byMonth = Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    total: 0,
    countA: 0,
    countB: 0,
  }));

  const modes = { classic: 0, plat: 0, unknown: 0 };
  const demonDiffs = Object.fromEntries(DEMON_DIFF_ORDER.map((k) => [k, 0]));
  const origins = { official: 0, normal: 0, daily: 0, weekly: 0, event: 0, gauntlet: 0 };
  const dailyMap = new Map(); // YYYY-MM-DD -> { date, total, countA, countB }

  let countA = 0;
  let countB = 0;
  let demonCount = 0;
  let starsTotal = 0; // Classic only (explicit k23 in 0..4)
  let moonsTotal = 0; // Plat only (k23 == 5)
  let unattributedRewardCount = 0;
  let crossDayCount = 0;
  let minusOneHintCount = 0;
  let undatedSourceHintCount = 0;
  let unknownAttemptsCount = 0;

  for (const r of records) {
    if (r.group === 'A') countA++;
    else countB++;

    const mBucket = byMonth[r.month - 1];
    mBucket.total++;
    if (r.group === 'A') mBucket.countA++;
    else mBucket.countB++;

    modes[r.mode] = (modes[r.mode] || 0) + 1;
    origins[r.origin] = (origins[r.origin] || 0) + 1;

    if (r.starsOrMoons !== null) {
      if (r.mode === 'classic') starsTotal += r.starsOrMoons;
      else if (r.mode === 'plat') moonsTotal += r.starsOrMoons;
      else unattributedRewardCount++;
    } else if (r.mode === 'classic' || r.mode === 'plat') {
      unattributedRewardCount++;
    }

    if (r.isDemon) {
      demonCount++;
      const dk = r.demonDiff && Object.prototype.hasOwnProperty.call(demonDiffs, r.demonDiff)
        ? r.demonDiff
        : 'Unknown';
      demonDiffs[dk]++;
    }

    if (r.crossDay) crossDayCount++;
    if (r.hasMinusOneSentinel) minusOneHintCount++;
    if (r.hasUndatedCompletedSource) undatedSourceHintCount++;
    if (r.attempts === null) unknownAttemptsCount++;

    let d = dailyMap.get(r.date);
    if (!d) {
      d = { date: r.date, total: 0, countA: 0, countB: 0 };
      dailyMap.set(r.date, d);
    }
    d.total++;
    if (r.group === 'A') d.countA++;
    else d.countB++;
  }

  // Peak days (top 5, sorted by count desc then date asc)
  const peakDays = Array.from(dailyMap.values())
    .sort((a, b) => b.total - a.total || (a.date < b.date ? -1 : 1))
    .slice(0, 5);

  // Representative highlights (Extreme/Insane Demons & earliest/latest — NEVER ranking Hardest by attempts!)
  const extremeDemons = records.filter((r) => r.isDemon && r.demonDiff === 'Extreme').slice(0, 8);
  const insaneDemons = records.filter((r) => r.isDemon && r.demonDiff === 'Insane').slice(0, 8);
  const notableDemons = extremeDemons.length > 0 ? extremeDemons : insaneDemons.length > 0 ? insaneDemons : records.filter((r) => r.isDemon).slice(0, 8);
  const firstRecord = records.length > 0 ? records[0] : null;
  const lastRecord = records.length > 0 ? records[records.length - 1] : null;

  // Gap months (zero records — labeled as gap/no-record, never claiming player didn't play!)
  const gapMonths = byMonth.filter((m) => m.total === 0).map((m) => m.month);

  // Calendar day list map
  const calendarDays = Object.fromEntries(dailyMap.entries());

  return {
    year,
    totalLevels: records.length,
    countA,
    countB,
    demonCount,
    modes,
    demonDiffs,
    origins,
    starsTotal,
    moonsTotal,
    unattributedRewardCount,
    recordedDays: dailyMap.size,
    byMonth,
    gapMonths,
    peakDays,
    calendarDays,
    highlights: {
      firstRecord,
      lastRecord,
      notableDemons,
      notableLabel: extremeDemons.length > 0 ? 'extreme' : insaneDemons.length > 0 ? 'insane' : 'demon',
    },
    hints: {
      crossDayCount,
      minusOneHintCount,
      undatedSourceHintCount,
      unknownAttemptsCount,
    },
  };
}
