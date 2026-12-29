// Dedicated Web Worker for serial, bounded, memory-safe decoding of user save files.
// Raw ArrayBuffers are transferred in and released immediately after each file is extracted.
// Returns compact sanitized extracted objects (zero credentials, zero k4, zero raw XML)
// so cutoff adjustments can re-aggregate instantaneously without re-reading large files.

import { buildDataset } from './core/aggregate.js';
import { decodeSaveFile } from './core/extract.js';

let mainDoc = null;
let mainIsBackup = false;
let mainLogIndex = -1;
let betterInfoDocs = [];
let fileLog = [];

function resetState() {
  mainDoc = null;
  mainIsBackup = false;
  mainLogIndex = -1;
  betterInfoDocs = [];
  fileLog = [];
}

function isBackupName(name) {
  return /ccgamemanager2/i.test(String(name || ''));
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'reset') {
    resetState();
    self.postMessage({ type: 'reset_ok' });
    return;
  }

  if (msg.type === 'start') {
    resetState();
    self.postMessage({ type: 'started' });
    return;
  }

  if (msg.type === 'file') {
    const { id, name, size, lastModified, buffer, allowBackupMain } = msg;
    let bytes = null;
    try {
      bytes = new Uint8Array(buffer);
      const doc = await decodeSaveFile(bytes, { name, lastModified });
      bytes = null; // Release raw buffer immediately.

      if (doc.kind === 'game-manager') {
        const looksBackup = isBackupName(name);
        if (looksBackup && !allowBackupMain) {
          fileLog.push({
            name,
            size,
            kind: 'game-manager',
            status: 'skipped',
            reason: 'BACKUP_NOT_ALLOWED',
            count: 0,
            warnings: doc.warnings,
          });
        } else if (!mainDoc) {
          mainDoc = doc;
          mainIsBackup = looksBackup;
          mainLogIndex = fileLog.length;
          fileLog.push({
            name,
            size,
            kind: 'game-manager',
            status: 'ok',
            isBackup: looksBackup,
            count: doc.sources.size,
            warnings: doc.warnings,
          });
        } else if (mainIsBackup && !looksBackup) {
          // Prefer primary main save over earlier backup if both were selected.
          if (mainLogIndex >= 0 && fileLog[mainLogIndex]) {
            fileLog[mainLogIndex].status = 'skipped';
            fileLog[mainLogIndex].reason = 'EXTRA_MAIN_IGNORED';
            fileLog[mainLogIndex].count = 0;
          }
          mainDoc = doc;
          mainIsBackup = false;
          mainLogIndex = fileLog.length;
          fileLog.push({
            name,
            size,
            kind: 'game-manager',
            status: 'ok',
            isBackup: false,
            count: doc.sources.size,
            warnings: doc.warnings,
          });
        } else {
          // Never merge two GameManager saves together!
          fileLog.push({
            name,
            size,
            kind: 'game-manager',
            status: 'skipped',
            reason: 'EXTRA_MAIN_IGNORED',
            count: 0,
            warnings: doc.warnings,
          });
        }
      } else if (doc.kind === 'betterinfo-stats') {
        betterInfoDocs.push(doc);
        fileLog.push({
          name,
          size,
          kind: 'betterinfo-stats',
          status: 'ok',
          count: doc.dicts.normalCompletions.length,
          warnings: doc.warnings,
        });
      } else if (doc.kind === 'stats-diffs-json') {
        betterInfoDocs.push(doc);
        fileLog.push({
          name,
          size,
          kind: 'stats-diffs-json',
          status: 'ok',
          count: doc.dicts.normalCompletions.length,
          isEmpty: doc.isEmpty,
          unknownKeyCount: doc.unknownKeyCount,
          warnings: doc.warnings,
        });
      }

      self.postMessage({ type: 'file_done', id, ok: true, entry: fileLog[fileLog.length - 1] });
    } catch (err) {
      bytes = null;
      const code = err && typeof err.message === 'string' ? err.message : 'UNRECOGNIZED_FORMAT';
      const entry = {
        name,
        size,
        kind: 'unknown',
        status: 'error',
        error: code,
        count: 0,
        warnings: [],
      };
      fileLog.push(entry);
      self.postMessage({ type: 'file_done', id, ok: false, entry });
    }
    return;
  }

  if (msg.type === 'finalize') {
    const cutoffSec = msg.cutoffSec;
    if (!mainDoc) {
      self.postMessage({ type: 'error', code: 'MAIN_SAVE_MISSING', fileLog });
      resetState();
      return;
    }
    try {
      const dataset = buildDataset(mainDoc, betterInfoDocs, cutoffSec);
      dataset.fileLog = fileLog;
      dataset.mainIsBackup = mainIsBackup;
      dataset.isDemo = false;
      self.postMessage({
        type: 'complete',
        dataset,
        sanitized: {
          mainDoc,
          betterInfoDocs,
          fileLog,
          mainIsBackup,
        },
      });
    } catch (err) {
      self.postMessage({
        type: 'error',
        code: err && typeof err.message === 'string' ? err.message : 'AGGREGATE_FAILED',
        fileLog,
      });
    } finally {
      resetState();
    }
  }
};
