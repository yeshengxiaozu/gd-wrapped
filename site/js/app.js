// Main application controller for GD Wrapped (pure local, zero upload, bilingual zh/en).
// Supports both zero-build ES module static hosting (Worker file) and standalone single-file HTML
// (Blob Worker with graceful in-page fallback).

import { aggregateView, buildDataset } from './core/aggregate.js';
import { createSyntheticDemoDataset } from './core/demo-data.js';
import { buildCsvExport, buildHtmlReportExport, buildJsonExport } from './core/export.js';
import { decodeSaveFile } from './core/extract.js';
import { t } from './core/i18n.js';
import { defaultCutoffSec, parseUtc8DateTimeInput, toUtc8Parts, utc8YearEndInclusiveSec } from './core/keys.js';
import { triggerDownload } from './ui/dom.js';
import { renderFaqSection } from './ui/faq-view.js';
import { renderImportView } from './ui/import-view.js';
import { renderReportView } from './ui/report-view.js';
import { renderShareCardModal } from './ui/share-card.js';

const PREF_SCHEME_KEY = 'gd-wrapped-scheme';
const PREF_LANG_KEY = 'gd-wrapped-lang';

function readPref(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode / restricted file://) — stay in memory.
  }
}

function initialScheme() {
  const saved = readPref(PREF_SCHEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    // Ignore
  }
  return 'light';
}

function initialLang() {
  const saved = readPref(PREF_LANG_KEY);
  if (saved === 'zh' || saved === 'en') return saved;
  return 'zh';
}

const nowSecInit = Math.floor(Date.now() / 1000);
const maxAllowedYearInit = toUtc8Parts(nowSecInit).year;

const state = {
  lang: initialLang(),
  scheme: initialScheme(),
  maxAllowedYear: maxAllowedYearInit,
  selectedFiles: [],
  allowBackupMain: false,
  parsing: false,
  progress: null,
  importError: null,
  lastFileLog: null,
  dataset: null,
  sanitized: null, // Compact sanitized extracted docs (zero raw bytes/credentials) for instant cutoff tweaks
  year: maxAllowedYearInit,
  includeCandidates: true, // Default A + B per handoff spec!
  auditOpen: false,
  exportOpen: false,
  importAdvancedOpen: false,
  shareCardOpen: false,
  shareCardScheme: initialScheme(),
  shareCardName: '',
  notableSort: 'date',
  notableExpanded: false,
  faqOpen: false,
  tableLimit: 100,
  filters: {
    month: '',
    date: '',
    mode: '',
    demonDiff: '',
    demonOnly: false,
    group: '',
    origin: '',
    query: '',
    sortBy: 'date_desc',
  },
};

let activeWorker = null;
let activeWorkerUrl = null;
let toastTimer = null;
let searchRenderTimer = null;
let shareModalNode = null;

function syncShareModal(view) {
  if (shareModalNode) {
    shareModalNode.remove();
    shareModalNode = null;
  }
  if (state.shareCardOpen && state.dataset && view) {
    shareModalNode = renderShareCardModal(state, view, handlers);
    document.body.appendChild(shareModalNode);
  }
}

function disposeWorker() {
  if (activeWorker) {
    try { activeWorker.terminate(); } catch {}
    activeWorker = null;
  }
  if (activeWorkerUrl) {
    try { URL.revokeObjectURL(activeWorkerUrl); } catch {}
    activeWorkerUrl = null;
  }
}

function showToast(text) {
  const elToast = document.getElementById('toast');
  if (!elToast) return;
  elToast.textContent = text;
  elToast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    elToast.hidden = true;
  }, 3000);
}

function applyChrome() {
  document.documentElement.lang = state.lang;
  document.documentElement.dataset.scheme = state.scheme;
  const s = t(state.lang);
  document.title = state.dataset
    ? `${s.brand} · ${state.year}`
    : `${s.brand} · GD Wrapped`;
  document.getElementById('brand-text').textContent = s.brand;
  document.getElementById('brand-sub').textContent = s.brandSub;
  document.getElementById('privacy-pill').textContent = s.privacyPill;
  document.getElementById('lang-toggle').textContent = s.langToggle;
  document.getElementById('lang-toggle').title = s.langToggleTitle;
  document.getElementById('scheme-label-light').textContent = s.schemeLight;
  document.getElementById('scheme-label-dark').textContent = s.schemeDark;
  document.getElementById('scheme-toggle').title = s.themeToggleTitle;
  document.getElementById('page-footer').textContent = s.pageFooter;
}

function getCurrentView() {
  if (!state.dataset) return null;
  return aggregateView(state.dataset, {
    year: state.year,
    includeCandidates: state.includeCandidates,
    filters: state.filters,
  });
}

function render() {
  applyChrome();
  const importSec = document.getElementById('view-import');
  const reportSec = document.getElementById('view-report');
  const faqSec = document.getElementById('view-faq');

  if (!state.dataset) {
    importSec.hidden = false;
    reportSec.hidden = true;
    renderImportView(importSec, state, handlers);
    syncShareModal(null);
  } else {
    importSec.hidden = true;
    reportSec.hidden = false;
    const view = getCurrentView();
    renderReportView(reportSec, state, view, handlers);
    syncShareModal(view);
  }
  if (faqSec) {
    renderFaqSection(faqSec, state, handlers);
  }
}

function createWorkerHandle() {
  // Standalone single-file HTML mode: spawn Blob Worker from embedded script tag
  const inlineSrcEl = document.getElementById('gd-worker-source');
  if (inlineSrcEl && inlineSrcEl.textContent) {
    try {
      const blob = new Blob([inlineSrcEl.textContent], { type: 'text/javascript' });
      const url = URL.createObjectURL(blob);
      const w = new Worker(url);
      activeWorkerUrl = url;
      return w;
    } catch {
      return null; // Fall back to in-page chunked async parse
    }
  }
  try {
    return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

async function parseViaInPageFallback(files, cutoffSec, allowBackupMain) {
  let mainDoc = null;
  let mainIsBackup = false;
  let mainLogIndex = -1;
  const betterInfoDocs = [];
  const fileLog = [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    state.progress = { done: i, total: files.length, name: f.name };
    render();
    await new Promise((r) => setTimeout(r, 0));

    let buf = null;
    let bytes = null;
    try {
      buf = await f.arrayBuffer();
      bytes = new Uint8Array(buf);
      const doc = await decodeSaveFile(bytes, { name: f.name, lastModified: f.lastModified });
      buf = null;
      bytes = null;

      if (doc.kind === 'game-manager') {
        const looksBackup = /ccgamemanager2/i.test(f.name || '');
        if (looksBackup && !allowBackupMain) {
          fileLog.push({ name: f.name, size: f.size, kind: 'game-manager', status: 'skipped', reason: 'BACKUP_NOT_ALLOWED', count: 0, warnings: doc.warnings });
        } else if (!mainDoc) {
          mainDoc = doc;
          mainIsBackup = looksBackup;
          mainLogIndex = fileLog.length;
          fileLog.push({ name: f.name, size: f.size, kind: 'game-manager', status: 'ok', isBackup: looksBackup, count: doc.sources.size, warnings: doc.warnings });
        } else if (mainIsBackup && !looksBackup) {
          if (mainLogIndex >= 0 && fileLog[mainLogIndex]) {
            fileLog[mainLogIndex].status = 'skipped';
            fileLog[mainLogIndex].reason = 'EXTRA_MAIN_IGNORED';
            fileLog[mainLogIndex].count = 0;
          }
          mainDoc = doc;
          mainIsBackup = false;
          mainLogIndex = fileLog.length;
          fileLog.push({ name: f.name, size: f.size, kind: 'game-manager', status: 'ok', isBackup: false, count: doc.sources.size, warnings: doc.warnings });
        } else {
          fileLog.push({ name: f.name, size: f.size, kind: 'game-manager', status: 'skipped', reason: 'EXTRA_MAIN_IGNORED', count: 0, warnings: doc.warnings });
        }
      } else if (doc.kind === 'betterinfo-stats' || doc.kind === 'stats-diffs-json') {
        betterInfoDocs.push(doc);
        fileLog.push({ name: f.name, size: f.size, kind: doc.kind, status: 'ok', count: doc.dicts.normalCompletions.length, warnings: doc.warnings });
      }
    } catch (err) {
      buf = null;
      bytes = null;
      fileLog.push({ name: f.name, size: f.size, kind: 'unknown', status: 'error', error: err?.message || 'UNRECOGNIZED_FORMAT', count: 0, warnings: [] });
    }
  }

  state.progress = { done: files.length, total: files.length, name: '' };
  if (!mainDoc) {
    return { ok: false, code: 'MAIN_SAVE_MISSING', fileLog };
  }
  const dataset = buildDataset(mainDoc, betterInfoDocs, cutoffSec);
  dataset.fileLog = fileLog;
  dataset.mainIsBackup = mainIsBackup;
  dataset.isDemo = false;
  return { ok: true, dataset, sanitized: { mainDoc, betterInfoDocs, fileLog, mainIsBackup } };
}

function parseViaWorker(worker, files, cutoffSec, allowBackupMain) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const fileLog = [];
    let index = 0;

    async function sendNext() {
      if (index >= files.length) {
        state.progress = { done: files.length, total: files.length, name: '…' };
        render();
        worker.postMessage({ type: 'finalize', cutoffSec });
        return;
      }
      const f = files[index];
      state.progress = { done: index, total: files.length, name: f.name };
      render();
      try {
        const buffer = await f.arrayBuffer();
        worker.postMessage(
          {
            type: 'file',
            id: index,
            name: f.name,
            size: f.size,
            lastModified: f.lastModified,
            allowBackupMain,
            buffer,
          },
          [buffer], // Transfer ownership so main thread retains ZERO copy of raw buffer!
        );
      } catch {
        fileLog.push({ name: f.name, size: f.size, kind: 'unknown', status: 'error', error: 'FILE_EMPTY', count: 0, warnings: [] });
        index++;
        sendNext();
      }
    }

    worker.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'started') {
        sendNext();
      } else if (msg.type === 'file_done') {
        fileLog.push(msg.entry);
        index++;
        sendNext();
      } else if (msg.type === 'complete') {
        finish({ ok: true, dataset: msg.dataset, sanitized: msg.sanitized });
      } else if (msg.type === 'error') {
        finish({ ok: false, code: msg.code, fileLog: msg.fileLog || fileLog });
      }
    };

    worker.onerror = () => {
      finish({ ok: false, code: 'WORKER_CRASHED', fileLog });
    };

    worker.postMessage({ type: 'start' });
  });
}

function resetFilters() {
  state.filters = {
    month: '',
    date: '',
    mode: '',
    demonDiff: '',
    demonOnly: false,
    group: '',
    origin: '',
    query: '',
    sortBy: 'date_desc',
  };
  state.tableLimit = 100;
}

const handlers = {
  onAddFiles(newFiles) {
    state.importError = null;
    for (const f of newFiles) {
      const exists = state.selectedFiles.some((x) => x.name === f.name && x.size === f.size && x.lastModified === f.lastModified);
      if (!exists) state.selectedFiles.push(f);
    }
    render();
  },
  onRemoveFile(idx) {
    state.selectedFiles.splice(idx, 1);
    render();
  },
  onClearSelected() {
    state.selectedFiles = [];
    state.lastFileLog = null;
    state.importError = null;
    render();
  },
  onToggleBackupMain(checked) {
    state.allowBackupMain = Boolean(checked);
    render();
  },
  onLoadDemo() {
    disposeWorker();
    state.importError = null;
    state.sanitized = null;
    state.dataset = createSyntheticDemoDataset();
    state.year = state.dataset.availableYears[0];
    state.includeCandidates = true;
    state.auditOpen = false;
    state.exportOpen = false;
    state.notableSort = 'date';
    state.notableExpanded = false;
    resetFilters();
    render();
  },
  async onStartParse() {
    if (state.parsing || state.selectedFiles.length === 0) return;
    disposeWorker();
    state.parsing = true;
    state.importError = null;
    state.lastFileLog = null;
    const cutoffSec = defaultCutoffSec();
    const filesSnapshot = state.selectedFiles.slice();
    render();

    const worker = createWorkerHandle();
    let result;
    if (worker) {
      activeWorker = worker;
      result = await parseViaWorker(worker, filesSnapshot, cutoffSec, state.allowBackupMain);
      disposeWorker();
    } else {
      result = await parseViaInPageFallback(filesSnapshot, cutoffSec, state.allowBackupMain);
    }

    state.parsing = false;
    state.progress = null;

    if (!result.ok) {
      state.lastFileLog = result.fileLog || [];
      state.importError = result.code === 'WORKER_CRASHED' ? 'UNRECOGNIZED_FORMAT' : result.code;
      render();
      return;
    }

    state.dataset = result.dataset;
    state.sanitized = result.sanitized;
    state.year = state.dataset.availableYears[0];
    state.includeCandidates = true; // Always start with A + B per handoff spec
    state.auditOpen = false;
    state.exportOpen = false;
    state.selectedFiles = []; // Drop OS File handles once extracted
    state.lastFileLog = null;
    state.notableSort = 'date';
    state.notableExpanded = false;
    resetFilters();
    render();
  },
  onClearAll() {
    disposeWorker();
    state.dataset = null;
    state.sanitized = null;
    state.selectedFiles = [];
    state.lastFileLog = null;
    state.importError = null;
    state.exportOpen = false;
    state.auditOpen = false;
    state.shareCardOpen = false;
    state.includeCandidates = true;
    state.notableSort = 'date';
    state.notableExpanded = false;
    resetFilters();
    render();
  },
  onYearChange(year) {
    state.year = year;
    state.filters.month = '';
    state.filters.date = '';
    state.tableLimit = 100;
    render();
  },
  onToggleStrict(isStrict) {
    state.includeCandidates = !isStrict;
    state.tableLimit = 100;
    render();
  },
  onCutoffChange(val) {
    if (!state.sanitized || state.dataset?.isDemo) return;
    const parsed = parseUtc8DateTimeInput(val);
    if (parsed === null || parsed <= 0) return;
    const maxAllowed = utc8YearEndInclusiveSec(state.maxAllowedYear);
    const clamped = Math.min(parsed, maxAllowed);
    const prevLog = state.sanitized.fileLog;
    const prevIsBackup = state.sanitized.mainIsBackup;
    const ds = buildDataset(state.sanitized.mainDoc, state.sanitized.betterInfoDocs, clamped);
    ds.fileLog = prevLog;
    ds.mainIsBackup = prevIsBackup;
    ds.isDemo = false;
    state.dataset = ds;
    if (!ds.availableYears.includes(state.year)) {
      state.year = ds.availableYears[0];
    }
    state.tableLimit = 100;
    render();
  },
  onResetCutoff() {
    if (!state.sanitized || state.dataset?.isDemo) return;
    const cutoffSec = defaultCutoffSec();
    const ds = buildDataset(state.sanitized.mainDoc, state.sanitized.betterInfoDocs, cutoffSec);
    ds.fileLog = state.sanitized.fileLog;
    ds.mainIsBackup = state.sanitized.mainIsBackup;
    ds.isDemo = false;
    state.dataset = ds;
    render();
  },
  onFilterChange(patch) {
    Object.assign(state.filters, patch);
    state.tableLimit = 100;
    render();
  },
  onSearchInput(val) {
    state.filters.query = val;
    state.tableLimit = 100;
    if (searchRenderTimer) clearTimeout(searchRenderTimer);
    searchRenderTimer = setTimeout(() => {
      const prevCursor = document.activeElement?.classList?.contains('filter-search')
        ? document.activeElement.selectionStart
        : null;
      render();
      const input = document.querySelector('.filter-search');
      if (input && prevCursor !== null) {
        input.focus();
        try { input.setSelectionRange(prevCursor, prevCursor); } catch {}
      }
    }, 120);
  },
  onResetFilters() {
    resetFilters();
    render();
  },
  onNotableSortChange(sortMode) {
    state.notableSort = sortMode === 'att_desc' || sortMode === 'att_asc' ? sortMode : 'date';
    render();
  },
  onToggleNotableExpanded() {
    state.notableExpanded = !state.notableExpanded;
    render();
  },
  onShowMore(delta) {
    state.tableLimit += delta;
    render();
  },
  onToggleAudit(open) {
    state.auditOpen = Boolean(open);
  },
  onToggleImportAdvanced(open) {
    state.importAdvancedOpen = Boolean(open);
  },
  onToggleFaq(open) {
    state.faqOpen = Boolean(open);
  },
  onOpenShareCard() {
    state.exportOpen = false;
    state.shareCardScheme = state.scheme;
    state.shareCardOpen = true;
    render();
  },
  onCloseShareCard() {
    state.shareCardOpen = false;
    render();
  },
  onShareCardScheme(scheme) {
    state.shareCardScheme = scheme === 'dark' ? 'dark' : 'light';
    render();
  },
  onNotify(msg) {
    showToast(msg);
  },
  onToggleExportMenu() {
    state.exportOpen = !state.exportOpen;
    render();
  },
  onExport(kind) {
    state.exportOpen = false;
    const view = getCurrentView();
    if (!view || !state.dataset) return;
    const s = t(state.lang);
    const suffix = view.includeCandidates ? 'AB' : 'A';
    const base = `gd-wrapped-${view.targetYear}-${suffix}`;
    if (kind === 'json') {
      const fname = `${base}.json`;
      triggerDownload(fname, buildJsonExport(state.dataset, view, { lang: state.lang, isDemo: state.dataset.isDemo }), 'application/json;charset=utf-8');
      showToast(s.exportDone(fname));
    } else if (kind === 'csv') {
      const fname = `${base}.csv`;
      triggerDownload(fname, buildCsvExport(view, state.lang), 'text/csv;charset=utf-8');
      showToast(`${s.exportDone(fname)} · ${s.csvFormulaNotice}`);
    } else if (kind === 'html') {
      const fname = `${base}.html`;
      triggerDownload(fname, buildHtmlReportExport(state.dataset, view, { lang: state.lang, scheme: state.scheme, isDemo: state.dataset.isDemo }), 'text/html;charset=utf-8');
      showToast(s.exportDone(fname));
    }
    render();
  },
};

// Top-bar controls
document.getElementById('lang-toggle').addEventListener('click', () => {
  state.lang = state.lang === 'zh' ? 'en' : 'zh';
  writePref(PREF_LANG_KEY, state.lang);
  render();
});

document.getElementById('scheme-toggle').addEventListener('click', () => {
  state.scheme = state.scheme === 'dark' ? 'light' : 'dark';
  writePref(PREF_SCHEME_KEY, state.scheme);
  render();
});

document.addEventListener('click', () => {
  if (state.exportOpen) {
    state.exportOpen = false;
    render();
  }
});

// Close modal/dropdown on Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.shareCardOpen) {
      state.shareCardOpen = false;
      render();
    } else if (state.exportOpen) {
      state.exportOpen = false;
      render();
    }
  }
});

render();
