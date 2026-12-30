// Comprehensive synthetic test suite covering GD_WRAPPED_HANDOFF.md requirements.
// Zero real personal data — all DAT / XML / JSON payloads are generated synthetically.

import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateView, buildDataset, detectDataGaps, isLegacySaveVersion, sortNotableDemons } from '../site/js/core/aggregate.js';
import { createSyntheticDemoDataset } from '../site/js/core/demo-data.js';
import { buildCsvExport, buildHtmlReportExport, buildJsonExport, escapeCsvCell, escapeHtml } from '../site/js/core/export.js';
import { decodeSaveFile } from '../site/js/core/extract.js';
import { defaultCutoffSec, parseUtc8DateTimeInput, utc8YearStartSec } from '../site/js/core/keys.js';
import { lookupLevelName } from '../site/js/core/level-names.js';
import { parseAttemptSequence, parseK146Sessions } from '../site/js/core/sessions.js';
import { parsePlistByteStream } from '../site/js/parse/xml-plist.js';

const enc = new TextEncoder();

async function gzipBytes(inputBytes) {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(inputBytes);
      c.close();
    },
  }).pipeThrough(new CompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function toBase64Url(bytes, withPadding = false) {
  let b64 = Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  if (!withPadding) b64 = b64.replace(/=+$/g, '');
  return b64;
}

async function encodeGdDat(xmlText, { trailing = '' } = {}) {
  const gz = await gzipBytes(enc.encode(xmlText));
  const b64 = toBase64Url(gz, false) + trailing;
  const raw = new Uint8Array(b64.length);
  for (let i = 0; i < b64.length; i++) {
    raw[i] = b64.charCodeAt(i) ^ 0x0b;
  }
  return raw;
}

async function encodeK146(plainText) {
  const gz = await gzipBytes(enc.encode(plainText));
  return toBase64Url(gz, false);
}

function tsUtc8(isoLocal) {
  return parseUtc8DateTimeInput(isoLocal);
}

function xmlDictEntries(obj) {
  return Object.entries(obj)
    .map(([k, v]) => {
      if (v === true) return `<k>${k}</k><t />`;
      if (v === false) return `<k>${k}</k><f />`;
      if (typeof v === 'number') return `<k>${k}</k><i>${v}</i>`;
      return `<k>${k}</k><s>${v}</s>`;
    })
    .join('');
}

function buildMainPlist({ glm01 = {}, glm03 = {}, glm10 = {}, glm16 = {}, gsCompleted = {}, extraTop = {}, useLongTags = false }) {
  const d = useLongTags ? 'dict' : 'd';
  const k = useLongTags ? 'key' : 'k';
  const tableXml = (tbl) =>
    Object.entries(tbl)
      .map(([entryKey, fields]) => `<${k}>${entryKey}</${k}><${d}>${xmlDictEntries(fields)}</${d}>`)
      .join('');
  const extra = xmlDictEntries(extraTop);
  return `<?xml version="1.0"?><plist version="1.0" gjver="2.0"><${d}>`
    + `<${k}>binaryVersion</${k}><i>42</i>`
    + `<${k}>GJA_001</${k}><s>ShouldBeDiscarded</s>`
    + `<${k}>GJA_002</${k}><s>SecretPassword</s>`
    + extra
    + `<${k}>GLM_01</${k}><${d}>${tableXml(glm01)}</${d}>`
    + `<${k}>GLM_03</${k}><${d}>${tableXml(glm03)}</${d}>`
    + `<${k}>GLM_10</${k}><${d}>${tableXml(glm10)}</${d}>`
    + `<${k}>GLM_16</${k}><${d}>${tableXml(glm16)}</${d}>`
    + `<${k}>GS_completed</${k}><${d}>${xmlDictEntries(gsCompleted)}</${d}>`
    + `</${d}></plist>`;
}

function buildBetterInfoPlist({ normal = {}, practice = {}, firstPlayed = {}, lastPlayed = {} }) {
  return `<?xml version="1.0"?><plist version="1.0"><d>`
    + `<k>normalCompletions</k><d>${xmlDictEntries(normal)}</d>`
    + `<k>practiceCompletions</k><d>${xmlDictEntries(practice)}</d>`
    + `<k>firstPlayed</k><d>${xmlDictEntries(firstPlayed)}</d>`
    + `<k>lastPlayed</k><d>${xmlDictEntries(lastPlayed)}</d>`
    + `</d></plist>`;
}

test('format sniffing, DAT XOR+B64URL+gzip, plain plist, long tags, credentials discarded', async () => {
  const xml = buildMainPlist({
    glm03: {
      1001: { k1: 1001, k2: 'Alpha &amp; Beta', k4: 'HUGE_LEVEL_DATA_SKIPPED', k18: 42, k19: 100, k23: 3, k25: 1, k26: 10 },
    },
    gsCompleted: { c_1001: '1' },
    useLongTags: true,
  });

  const dat = await encodeGdDat(xml, { trailing: '\r\n' });
  const fromDat = await decodeSaveFile(dat, { name: 'renamed_save.bin' });
  assert.equal(fromDat.kind, 'game-manager');
  assert.equal(fromDat.binaryVersion, 42);
  const row = fromDat.sources.get('1001_3_0_false');
  assert.ok(row);
  assert.equal(row.name, 'Alpha & Beta');
  assert.equal(row.attempts, 42);
  assert.equal(row.mode, 'classic');
  assert.equal(row.isDemon, true);
  assert.equal(row.demonDiff, 'Hard'); // Omitted k76 on confirmed Demon defaults to 0 (Hard)
  assert.equal(JSON.stringify(Array.from(fromDat.sources.values())).includes('SecretPassword'), false);
  assert.equal(JSON.stringify(Array.from(fromDat.sources.values())).includes('HUGE_LEVEL_DATA_SKIPPED'), false);

  const fromPlain = await decodeSaveFile(enc.encode(xml), { name: 'plain.xml' });
  assert.equal(fromPlain.kind, 'game-manager');
  assert.equal(fromPlain.sources.size, 1);
});

test('DTD / ENTITY declaration strictly rejected & empty main save rejected', async () => {
  const evilXml = `<?xml version="1.0"?><!DOCTYPE plist [<!ENTITY xxe "boom">]><plist><d></d></plist>`;
  await assert.rejects(() => decodeSaveFile(enc.encode(evilXml)), /XML_FORBIDDEN_DTD_OR_ENTITY/);

  const emptyMain = buildMainPlist({});
  await assert.rejects(() => decodeSaveFile(enc.encode(emptyMain)), /NO_LEVEL_STRUCTURE/);

  const garbage = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]);
  await assert.rejects(() => decodeSaveFile(garbage), /UNRECOGNIZED_FORMAT/);
});

test('attempt sequence & k146 repeat counting without expanding huge arrays', () => {
  const seq = parseAttemptSequence('12,45x50000,100');
  assert.deepEqual(seq, { ok: true, count100: 1, eventCount: 50002 });

  const dup = parseAttemptSequence('10,100x2');
  assert.deepEqual(dup, { ok: true, count100: 2, eventCount: 3 });

  assert.equal(parseAttemptSequence('101').ok, false);
  assert.equal(parseAttemptSequence('50x0').ok, false);
  assert.equal(parseAttemptSequence('50xabc').ok, false);
  assert.equal(parseAttemptSequence('10,,20').ok, false);

  const parsed = parseK146Sessions('|1767225600:12,45x3,100::120:100|');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.total100, 1);
  assert.equal(parsed.sessions.length, 1);
  assert.equal(parsed.sessions[0].startTs, 1767225600);

  assert.equal(parseK146Sessions('bad:segment').ok, false);
});

test('official vs online vs gauntlet same ID, daily/weekly/event slots, Editor excluded', async () => {
  const t2026 = tsUtc8('2026-05-01T12:00:00');
  const mainXml = buildMainPlist({
    glm01: {
      14: { k1: 14, k2: 'Theory of Everything', k18: 500, k19: 100, k23: 3, k26: 12 },
    },
    glm03: {
      14: { k1: 14, k2: 'Online Fourteen', k18: 10, k19: 100, k23: 3, k26: 5 },
    },
    glm10: {
      // Slot comes from k74=100007 (weekly), NOT raw key 999
      999: { k1: 14, k74: 100007, k2: 'Online Fourteen Weekly', k18: 5, k19: 100, k23: 3, k26: 5 },
      200005: { k1: 777, k2: 'Event Level', k19: 100, k23: 5, k26: 8 }, // missing k18!
    },
    glm16: {
      14: { k1: 14, k2: 'Online Fourteen Gauntlet', k18: 3, k19: 100, k23: 3, k26: 5 },
    },
    gsCompleted: {
      n_14: '1',
      star_14: '1',      // tests star_ prefix!
      dstar_100007: '1', // tests dstar_ prefix!
      gstar_14: '1',     // tests gstar_ prefix!
      d_200005: '1',
    },
  });

  const biXml = buildBetterInfoPlist({
    normal: {
      '14_1_0_false': t2026,
      '14_3_0_false': t2026 + 3600,
      '14_3_100007_false': t2026 + 100, // Earlier than normal online -> wins online:14!
      '14_3_0_true': t2026 + 7200,
      '777_3_200005_false': t2026 + 1000,
      '555_2_0_false': t2026, // Editor (type 2) excluded
      '14_3_0_1': t2026,      // Non-lowercase bool rejected
    },
    practice: {
      '888_3_0_false': t2026, // Practice never enters main table
    },
  });

  const mainDoc = await decodeSaveFile(await encodeGdDat(mainXml), { name: 'CCGameManager.dat' });
  const biDoc = await decodeSaveFile(await encodeGdDat(biXml), { name: 'CCBetterInfoStats.dat' });
  const ds = buildDataset(mainDoc, [biDoc], tsUtc8('2026-12-30T02:27:00'));
  const view = aggregateView(ds, { year: 2026, includeCandidates: true });

  // official:14 + online:14 (deduped from 3 sources!) + online:777 = 3 distinct levels
  assert.equal(view.summary.totalLevels, 3);
  assert.equal(view.summary.countA, 3);
  assert.equal(view.summary.modes.classic, 2);
  assert.equal(view.summary.modes.plat, 1);
  assert.equal(view.summary.starsTotal, 17);
  assert.equal(view.summary.moonsTotal, 8);
  assert.equal(ds.audit.biExcluded.editor_excluded, 1);
  assert.equal(ds.audit.biExcluded.invalid_key, 1);
  assert.equal(ds.audit.biPracticeCount, 1);

  const online14 = view.allRows.find((r) => r.originalKey === 'online:14');
  assert.equal(online14.origin, 'weekly');
  assert.equal(online14.dailyID, 100007);
  assert.equal(online14.duplicateSourceCount, 2);

  // Missing k18 is retained with attempts === null
  const evt777 = view.allRows.find((r) => r.originalKey === 'online:777');
  assert.equal(evt777.attempts, null);
  assert.equal(evt777.origin, 'event');
});

test('shuffled file order, duplicate imports, earliest wins & conflict does not fall through', async () => {
  const tEarly = tsUtc8('2025-12-10T10:00:00');
  const tMid = tsUtc8('2026-03-01T10:00:00');
  const tLate = tsUtc8('2026-09-01T10:00:00');

  const mainXml = buildMainPlist({
    glm03: {
      10: { k1: 10, k2: 'Cross Year', k18: 5, k19: 100, k23: 3, k26: 4 },
      20: { k1: 20, k2: 'Revoked Normal', k18: 5, k19: 92, k23: 3, k26: 4 }, // earliest BI conflicts!
      30: { k1: 30, k2: 'Mark Only', k18: 5, k19: 99, k23: 3, k26: 4 },
      40: { k1: 40, k2: 'K19 Only', k18: 5, k19: 100, k23: 3, k26: 4 },
    },
    glm16: {
      10: { k1: 10, k2: 'Cross Year Gauntlet', k18: 2, k19: 100, k23: 3, k26: 4 },
      20: { k1: 20, k2: 'Completed Gauntlet', k18: 2, k19: 100, k23: 3, k26: 4 },
    },
    gsCompleted: {
      c_10: '1',
      g_10: '1',
      g_20: '1',
      c_30: '1',
      // No mark for c_40!
    },
  });

  const bi1 = await decodeSaveFile(await encodeGdDat(buildBetterInfoPlist({
    normal: {
      '10_3_0_false': tEarly, // 2025!
      '20_3_0_false': tEarly, // Conflicts with k19=92 -> must block 20_3_0_true in 2026!
      '30_3_0_false': tMid,
      '40_3_0_false': tMid,
    },
  })), { name: 'bi1.dat' });

  const bi2 = await decodeSaveFile(await encodeGdDat(buildBetterInfoPlist({
    normal: {
      '10_3_0_true': tLate,  // 2026 duplicate of 2025 win -> excluded from 2026!
      '20_3_0_true': tLate,  // Must NOT be promoted because 20_3_0_false conflicted!
      '10_3_0_false': tMid,  // Later duplicate of same source -> earliest tEarly kept!
    },
  })), { name: 'bi2.dat' });

  const mainDoc = await decodeSaveFile(await encodeGdDat(mainXml), { name: 'CCGameManager.dat' });
  const cutoff = tsUtc8('2026-12-30T02:27:00');

  const dsA = buildDataset(mainDoc, [bi1, bi2], cutoff);
  const dsB = buildDataset(mainDoc, [bi2, bi1], cutoff); // Reversed order!

  const viewA = aggregateView(dsA, { year: 2026, includeCandidates: true });
  const viewB = aggregateView(dsB, { year: 2026, includeCandidates: true });

  assert.equal(viewA.summary.totalLevels, 0);
  assert.equal(viewA.yearFunnel.priorYearA, 1); // Level 10 in 2025
  assert.equal(dsA.audit.pendingReviewCount, 3); // 20, 30, 40 all conflict!
  assert.equal(dsA.audit.biExcluded.conflict_diff_timestamp, 1);
  assert.deepEqual(viewA.summary, viewB.summary);
  assert.deepEqual(dsA.audit, dsB.audit);
});

test('Group B candidates: k136 only, k146 only, 100x2, corrupt k146, Plat, UTC+8 boundary, toggle A vs A+B', async () => {
  const tBoundary2025 = tsUtc8('2025-12-31T23:59:59');
  const tBoundary2026 = tsUtc8('2026-01-01T00:00:00');
  const tOct = tsUtc8('2026-10-20T14:00:00');
  const tNovCrossStart = tsUtc8('2026-11-10T23:50:00');
  const tNovCrossEnd = tsUtc8('2026-11-11T00:20:00');
  const tCrossYearStart = tsUtc8('2025-12-31T23:50:00');
  const tCrossYearEnd = tsUtc8('2026-01-01T00:10:00');

  const k146Only = await encodeK146(`${tOct}:10,25x3,100::300:100`);
  const k146With100 = await encodeK146(`${tOct}:100::50:100`);

  const mainXml = buildMainPlist({
    glm03: {
      // 1. Valid Group A in 2026 (UTC+8 midnight exact boundary) + corrupt k146 (must NOT drop A!)
      101: { k1: 101, k2: 'A With Corrupt K146', k18: 3, k19: 100, k23: 3, k25: 1, k26: 10, k76: 6, k146: 'not_valid_base64!!!' },
      // 2. Valid Group A at 2025-12-31 23:59:59 UTC+8 -> belongs to 2025, NOT 2026!
      102: { k1: 102, k2: 'Late 2025', k18: 3, k19: 100, k23: 3, k26: 5 },
      // 3. Valid Group B: k136 only, cross-day within 2026, single-point shape
      201: { k1: 201, k2: 'B Current Only', k18: 1, k19: 100, k23: 0, k26: 4, k133: 2, k136: '100', k138: tNovCrossStart, k139: tNovCrossEnd, k145: 1 },
      // 4. Valid Group B: k146 only (empty k136)
      202: { k1: 202, k2: 'B Archived Only', k18: 12, k19: 100, k23: 4, k25: 1, k26: 10, k76: 99, k133: 2, k136: '', k138: tOct, k139: tOct + 600, k145: 1, k146: k146Only },
      // 5. Rejected B: 100x2 in k136
      203: { k1: 203, k2: 'Double 100', k18: 4, k19: 100, k23: 3, k26: 5, k133: 2, k136: '50,100x2', k138: tOct, k139: tOct + 100, k145: 1 },
      // 6. Rejected B: 100 in both k136 and k146
      204: { k1: 204, k2: 'Split Double 100', k18: 4, k19: 100, k23: 3, k26: 5, k133: 2, k136: '100', k138: tOct + 50, k139: tOct + 100, k145: 1, k146: k146With100 },
      // 7. Valid Group B: Plat level with k145=1, single 100, and valid k139
      205: { k1: 205, k2: 'Plat Single Win', k18: 4, k19: 100, k23: 5, k26: 8, k133: 2, k136: '100', k138: tOct, k139: tOct + 50, k145: 1 },
      // 8. Rejected B: unknown mode (missing k23)
      206: { k1: 206, k2: 'Unknown Mode', k18: 4, k19: 100, k26: 5, k133: 2, k136: '100', k138: tOct, k139: tOct + 50, k145: 1 },
      // 9. Rejected B: cross-year session
      207: { k1: 207, k2: 'Cross Year Session', k18: 4, k19: 100, k23: 3, k26: 5, k133: 2, k136: '100', k138: tCrossYearStart, k139: tCrossYearEnd, k145: 1 },
      // 10. Rejected B: -1 sentinel in BetterInfo blocks promotion
      208: { k1: 208, k2: 'Preexisting -1', k18: 4, k19: 100, k23: 3, k26: 5, k133: 2, k136: '100', k138: tOct, k139: tOct + 50, k145: 1 },
      // 11. Valid Group A Plat (enters A normally!)
      209: { k1: 209, k2: 'Plat Dated In BI', k18: 9, k19: 100, k23: 5, k26: 7 },
    },
    gsCompleted: {
      c_101: '1', c_102: '1', c_201: '1', c_202: '1', c_203: '1',
      c_204: '1', c_205: '1', c_206: '1', c_207: '1', c_208: '1', c_209: '1',
    },
  });

  const biXml = buildBetterInfoPlist({
    normal: {
      '101_3_0_false': tBoundary2026,
      '102_3_0_false': tBoundary2025,
      '208_3_0_false': -1,
      '209_3_0_false': tOct,
    },
  });

  const mainDoc = await decodeSaveFile(await encodeGdDat(mainXml), { name: 'CCGameManager.dat' });
  const biDoc = await decodeSaveFile(await encodeGdDat(biXml), { name: 'CCBetterInfoStats.dat' });
  const ds = buildDataset(mainDoc, [biDoc], tsUtc8('2026-12-30T02:27:00'));

  assert.equal(ds.audit.k146DecodeFailures, 1);

  const viewAB = aggregateView(ds, { year: 2026, includeCandidates: true });
  const viewA = aggregateView(ds, { year: 2026, includeCandidates: false });

  // Strict A only: 101 + 209 = 2
  assert.equal(viewA.summary.totalLevels, 2);
  assert.equal(viewA.summary.countA, 2);
  assert.equal(viewA.summary.countB, 0);
  assert.equal(viewA.summary.demonDiffs.Extreme, 1);
  assert.equal(viewA.summary.starsTotal, 10);
  assert.equal(viewA.summary.moonsTotal, 7);

  // Default A + B: 101 + 209 + 201 + 202 + 205 (Plat!) = 5
  assert.equal(viewAB.summary.totalLevels, 5);
  assert.equal(viewAB.summary.countA, 2);
  assert.equal(viewAB.summary.countB, 3);
  assert.equal(viewAB.summary.moonsTotal, 15);
  assert.equal(viewAB.summary.demonDiffs.Unknown, 1); // Level 202 has k76=99
  assert.equal(viewAB.summary.hints.crossDayCount, 1);
  assert.equal(viewAB.yearFunnel.priorYearA, 1); // Level 102 in 2025

  const row201 = viewAB.allRows.find((r) => r.levelID === 201);
  assert.equal(row201.crossDay, true);
  assert.equal(row201.singlePointShape, true);
  assert.equal(row201.group, 'B');

  const row202 = viewAB.allRows.find((r) => r.levelID === 202);
  assert.equal(row202.sessionKind, 'archived');
  assert.equal(row202.singlePointShape, false);

  const row205 = viewAB.allRows.find((r) => r.levelID === 205);
  assert.equal(row205.mode, 'plat');
  assert.equal(row205.group, 'B');

  assert.equal(ds.audit.groupBExcluded.multiple_100_in_sessions, 2);
  assert.equal(ds.audit.groupBExcluded.plat_excluded, undefined);
  assert.equal(ds.audit.groupBExcluded.mode_unknown, 1);
  assert.equal(ds.audit.groupBExcluded.cross_year_boundary_unclear, 1);
  assert.equal(ds.audit.groupBExcluded.has_minus_one_marker, 1);
});

test('main save alone without BetterInfo + non-empty stats_diffs.json + cutoff cap', async () => {
  const t2026 = tsUtc8('2026-08-15T10:00:00');
  const tFuture = tsUtc8('2026-12-31T23:59:59') + 10;

  const mainXml = buildMainPlist({
    glm03: {
      1: { k1: 1, k2: 'No Session Clue', k18: 20, k19: 100, k23: 3, k26: 5 },
      2: { k1: 2, k2: 'From Diff Json', k18: 5, k19: 100, k23: 3, k26: 6 },
      3: { k1: 3, k2: 'Future Record', k18: 2, k19: 100, k23: 3, k26: 4 },
    },
    gsCompleted: { c_1: '1', c_2: '1', c_3: '1' },
  });
  const mainDoc = await decodeSaveFile(await encodeGdDat(mainXml), { name: 'CCGameManager.dat' });

  // Main save alone -> must NOT dump all 100% into 2026!
  const dsAlone = buildDataset(mainDoc, [], tsUtc8('2026-12-30T02:27:00'));
  const viewAlone = aggregateView(dsAlone, { year: 2026, includeCandidates: true });
  assert.equal(dsAlone.hasBetterInfo, false);
  assert.equal(viewAlone.summary.totalLevels, 0);
  assert.equal(dsAlone.audit.undatedOriginalCount, 3);

  // Empty stats_diffs.json accepted cleanly
  const emptyDiff = await decodeSaveFile(enc.encode('{}'), { name: 'stats_diffs.json' });
  assert.equal(emptyDiff.kind, 'stats-diffs-json');
  assert.equal(emptyDiff.isEmpty, true);

  // Non-empty stats_diffs.json merges recognized dicts only & ignores unknown keys / future values
  const diffPayload = JSON.stringify({
    normalCompletions: { '2_3_0_false': t2026, '3_3_0_false': tFuture },
    practiceCompletions: { '1_3_0_false': t2026 },
    unknownSection: { foo: 'bar' },
  });
  const nonEmptyDiff = await decodeSaveFile(enc.encode(diffPayload), { name: 'stats_diffs.json' });
  assert.equal(nonEmptyDiff.unknownKeyCount, 1);

  const cutoff = utc8YearStartSec(2027) - 1; // 2026-12-31 23:59:59 UTC+8
  assert.equal(defaultCutoffSec(tsUtc8('2026-12-30T03:00:00')), tsUtc8('2026-12-30T03:00:00'));
  assert.equal(defaultCutoffSec(cutoff), cutoff);

  const dsWithDiff = buildDataset(mainDoc, [nonEmptyDiff], cutoff);
  const viewWithDiff = aggregateView(dsWithDiff, { year: 2026, includeCandidates: true });
  assert.equal(viewWithDiff.summary.totalLevels, 1);
  assert.equal(viewWithDiff.allRows[0].levelID, 2);
  assert.equal(dsWithDiff.audit.biExcluded.future_time, 1);
});

test('streaming plist handles tiny chunk boundaries, UTF-8, comments, CDATA, and numeric entities', async () => {
  const xml = `<?xml version="1.0"?><!-- header --><plist><d><k>GLM_03</k><d><k>77</k><d><k>k1</k><i>77</i><k>k2</k><s><![CDATA[A&B]]> &#x4E2D;&#25991; &amp; ok</s><k>k19</k><i>100</i></d></d><k>GS_completed</k><d><k>c_77</k><s>1</s></d></d></plist>`;
  const raw = enc.encode(xml);
  let pos = 0;
  const tinyStream = new ReadableStream({
    pull(controller) {
      if (pos >= raw.length) {
        controller.close();
        return;
      }
      const next = Math.min(pos + 7, raw.length); // 7-byte chunks split tags, UTF-8, entities & CDATA!
      controller.enqueue(raw.subarray(pos, next));
      pos = next;
    },
  });

  let capturedName = null;
  let capturedK19 = null;
  await parsePlistByteStream(tinyStream, {
    shouldCaptureSection: (s) => s === 'GLM_03' || s === 'GS_completed',
    getFieldCap: (_sec, _k, fk) => (fk === 'k2' || fk === 'k19' ? 128 : 0),
    onTableField: (_sec, _k, fk, val) => {
      if (fk === 'k2') capturedName = val;
      if (fk === 'k19') capturedK19 = val;
    },
  });
  assert.equal(capturedName, 'A&B 中文 & ok');
  assert.equal(capturedK19, '100');
});

test('k146 decompression cap rejects oversized gzip bomb cleanly per source', async () => {
  const hugeText = '1767225600:' + '1,'.repeat(140_000) + '100::10:100'; // > 256 KiB uncompressed
  const hugeK146 = await encodeK146(hugeText);
  const t2026 = tsUtc8('2026-06-01T12:00:00');
  const mainXml = buildMainPlist({
    glm03: {
      500: { k1: 500, k2: 'Bomb K146', k18: 5, k19: 100, k23: 3, k26: 5, k133: 2, k145: 1, k146: hugeK146 },
    },
    gsCompleted: { c_500: '1' },
  });
  const biXml = buildBetterInfoPlist({ normal: { '500_3_0_false': t2026 } });
  const mainDoc = await decodeSaveFile(await encodeGdDat(mainXml), { name: 'CCGameManager.dat' });
  const biDoc = await decodeSaveFile(await encodeGdDat(biXml), { name: 'CCBetterInfoStats.dat' });
  const ds = buildDataset(mainDoc, [biDoc], tsUtc8('2026-12-30T02:27:00'));

  assert.equal(ds.audit.k146DecodeFailures, 1);
  const view = aggregateView(ds, { year: 2026, includeCandidates: true });
  // Group A BetterInfo timestamp MUST survive k146 failure!
  assert.equal(view.summary.countA, 1);
});

test('exports sanitize XSS in HTML and formula injection in CSV', () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(escapeCsvCell('=HYPERLINK("http://evil")'), '"\'=HYPERLINK(""http://evil"")"');
  assert.equal(escapeCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");

  const ds = createSyntheticDemoDataset();
  const view = aggregateView(ds, { year: 2026, includeCandidates: true });
  view.filteredRows[0] = { ...view.filteredRows[0], name: '=cmd|<script>alert(1)</script>' };

  const json = JSON.parse(buildJsonExport(ds, view, { lang: 'en', isDemo: true }));
  assert.equal(json.schema, 'gd-wrapped-export-v1');
  assert.equal(json.includeCandidates, true);

  const csv = buildCsvExport(view, 'zh');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes("'=cmd|<script>alert(1)</script>"));

  const html = buildHtmlReportExport(ds, view, { lang: 'en', scheme: 'dark', isDemo: true });
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(!html.includes('tag-b'));
});

test('detectDataGaps flags leading half-year gap, middle gap, majority empty, no BI, and ignores future months', () => {
  const mkSummary = (totals) => ({
    totalLevels: totals.reduce((a, b) => a + b, 0),
    byMonth: totals.map((total, idx) => ({ month: idx + 1, total, countA: total, countB: 0 })),
  });
  const mkDs = ({ cutoff = '2026-12-30T02:27:00', hasBI = true, comp = 100, undated = 0, binaryVersion = null } = {}) => ({
    cutoffSec: tsUtc8(cutoff),
    hasBetterInfo: hasBI,
    binaryVersion,
    audit: { completedOriginalCount: comp, undatedOriginalCount: undated },
  });

  // First half of year empty (Jan–Jun = 0, Jul–Dec populated)
  const leading = detectDataGaps(mkDs(), 2026, mkSummary([0, 0, 0, 0, 0, 0, 10, 12, 8, 9, 11, 6]));
  assert.ok(leading.some((g) => g.code === 'leading_gap' && g.startMonth === 1 && g.endMonth === 6));

  // Middle 3-month gap (Apr–Jun = 0)
  const mid = detectDataGaps(mkDs(), 2026, mkSummary([5, 5, 5, 0, 0, 0, 5, 5, 5, 5, 5, 5]));
  assert.ok(mid.some((g) => g.code === 'consecutive_gap' && g.startMonth === 4 && g.endMonth === 6));

  // Healthy year (only 1 month empty) -> no warning
  const healthy = detectDataGaps(mkDs(), 2026, mkSummary([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0, 5]));
  assert.deepEqual(healthy, []);

  // Scattered majority empty (6 of 12 months empty, max consecutive = 1)
  const scattered = detectDataGaps(mkDs(), 2026, mkSummary([0, 5, 0, 5, 0, 5, 0, 5, 0, 5, 0, 5]));
  assert.ok(scattered.some((g) => g.code === 'majority_months_empty' && g.emptyCount === 6));

  // Future months after cutoff (cutoff in June) must NOT trigger gap
  const midYearCutoff = detectDataGaps(
    mkDs({ cutoff: '2026-06-20T12:00:00' }),
    2026,
    mkSummary([5, 5, 5, 5, 5, 5, 0, 0, 0, 0, 0, 0]),
  );
  assert.deepEqual(midYearCutoff, []);

  // No BetterInfo + zero target year records + all undated -> avoids duplicating the count
  const noBi = detectDataGaps(mkDs({ hasBI: false, comp: 80, undated: 80, binaryVersion: 50 }), 2026, mkSummary(new Array(12).fill(0)));
  assert.ok(noBi.some((g) => g.code === 'no_betterinfo'));
  assert.ok(noBi.some((g) => g.code === 'year_empty_with_completions'));
  assert.ok(!noBi.some((g) => g.code === 'high_undated_ratio'));

  // Partial undated (e.g. some completed levels belong to other years) still reports high_undated_ratio
  const noBiPartial = detectDataGaps(mkDs({ hasBI: false, comp: 80, undated: 60, binaryVersion: 50 }), 2026, mkSummary(new Array(12).fill(0)));
  assert.ok(noBiPartial.some((g) => g.code === 'high_undated_ratio'));

  // Legacy save version detection (GD 2.2081 and below: binaryVersion < 50)
  assert.equal(isLegacySaveVersion(47), true);
  assert.equal(isLegacySaveVersion(49), true);
  assert.equal(isLegacySaveVersion(50), false);
  assert.equal(isLegacySaveVersion(51), false);
  assert.equal(isLegacySaveVersion(null), false);
  assert.equal(isLegacySaveVersion(0), false);

  const legacyNoBi = detectDataGaps(mkDs({ hasBI: false, comp: 2075, undated: 2075, binaryVersion: 47 }), 2026, mkSummary(new Array(12).fill(0)));
  assert.ok(legacyNoBi.some((g) => g.code === 'legacy_save_no_bi' && g.binaryVersion === 47));
  assert.ok(!legacyNoBi.some((g) => g.code === 'no_betterinfo'));
  assert.ok(legacyNoBi.some((g) => g.code === 'year_empty_with_completions' && g.completedCount === 2075));
  assert.ok(!legacyNoBi.some((g) => g.code === 'high_undated_ratio'));

  // Legacy save WITH BetterInfo and healthy year does not trigger a gap warning
  const legacyWithBi = detectDataGaps(mkDs({ hasBI: true, comp: 50, undated: 0, binaryVersion: 47 }), 2026, mkSummary([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]));
  assert.deepEqual(legacyWithBi, []);
});

test('offline level-names fallback fills missing online k2 without overriding save k2 or official levels', async () => {
  assert.equal(lookupLevelName(129808953), 'Zenith');
  assert.equal(lookupLevelName(71692057), 'Based Gang');
  assert.equal(lookupLevelName(1), null); // Official level IDs (< 128) excluded from online fallback

  const xml = buildMainPlist({
    glm01: {
      1: { k1: 1, k18: 5, k19: 100, k23: 3, k26: 1 }, // Official ID 1 missing k2 must NOT pull online fallback
    },
    glm03: {
      129808953: { k1: 129808953, k18: 4321, k19: 100, k23: 3, k25: 1, k26: 10, k76: 6 }, // Missing k2 -> Zenith
      71692057: { k1: 71692057, k2: 'Custom Local Name', k18: 1500, k19: 100, k23: 3, k25: 1, k26: 10, k76: 6 }, // Explicit k2 wins
    },
    gsCompleted: { n_1: '1', c_129808953: '1', c_71692057: '1' },
  });
  const doc = await decodeSaveFile(await encodeGdDat(xml), { name: 'CCGameManager.dat' });
  assert.equal(doc.sources.get('1_1_0_false').name, null);
  assert.equal(doc.sources.get('129808953_3_0_false').name, 'Zenith');
  assert.equal(doc.sources.get('71692057_3_0_false').name, 'Custom Local Name');
});

test('sortNotableDemons and table attempts_asc handle Extreme Demons across >8 entries and null attempts last', () => {
  const rows = [
    { levelID: 1, ts: 100, isDemon: true, demonDiff: 'Extreme', attempts: 500 },
    { levelID: 2, ts: 200, isDemon: true, demonDiff: 'Extreme', attempts: null },
    { levelID: 3, ts: 300, isDemon: true, demonDiff: 'Extreme', attempts: 12000 },
    { levelID: 4, ts: 400, isDemon: true, demonDiff: 'Extreme', attempts: 0 },
    { levelID: 5, ts: 500, isDemon: true, demonDiff: 'Extreme', attempts: 2400 },
    { levelID: 6, ts: 600, isDemon: true, demonDiff: 'Extreme', attempts: 900 },
    { levelID: 7, ts: 700, isDemon: true, demonDiff: 'Extreme', attempts: 3500 },
    { levelID: 8, ts: 800, isDemon: true, demonDiff: 'Extreme', attempts: 1800 },
    { levelID: 9, ts: 900, isDemon: true, demonDiff: 'Extreme', attempts: 42000 },
    { levelID: 10, ts: 1000, isDemon: true, demonDiff: 'Insane', attempts: 99999 },
  ];
  const mockView = { allRows: rows, summary: { highlights: { notableLabel: 'extreme' } } };

  assert.deepEqual(sortNotableDemons(mockView, 'date').map((r) => r.levelID), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(sortNotableDemons(mockView, 'att_desc').map((r) => r.levelID), [9, 3, 7, 5, 8, 6, 1, 4, 2]);
  assert.deepEqual(sortNotableDemons(mockView, 'att_asc').map((r) => r.levelID), [4, 1, 6, 8, 5, 7, 3, 9, 2]);

  // Full table sortBy: 'attempts_asc' keeps null attempts strictly at the end
  const ds = createSyntheticDemoDataset();
  const demoView = aggregateView(ds, { year: 2026, includeCandidates: true, filters: { sortBy: 'attempts_asc' } });
  const atts = demoView.filteredRows.map((r) => r.attempts);
  const firstNull = atts.indexOf(null);
  const nonNulls = firstNull === -1 ? atts : atts.slice(0, firstNull);
  if (firstNull !== -1) assert.ok(atts.slice(firstNull).every((v) => v === null));
  for (let i = 1; i < nonNulls.length; i++) assert.ok(nonNulls[i] >= nonNulls[i - 1]);
});
