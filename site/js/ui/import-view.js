// Streamlined import view for casual players:
// 1. Dropzone ("just drop CCGameManager.dat + optional BetterInfo files")
// 2. Quick-copy Windows directory buttons (+ collapsible macOS / mobile note)
// 3. Collapsed advanced section for the 5-row file spec & CCGameManager2.dat fallback checkbox.

import { errorLabel, t } from '../core/i18n.js';
import { copyText, el, formatBytes } from './dom.js';

const WIN_MAIN_DIR = '%LOCALAPPDATA%\\GeometryDash';
const WIN_BI_DIR = '%LOCALAPPDATA%\\GeometryDash\\geode\\mods\\cvolton.betterinfo';
const MAC_MAIN_DIR = '~/Library/Application Support/GeometryDash';
const MAC_BI_DIR = '~/Library/Application Support/GeometryDash/geode/mods/cvolton.betterinfo';

function buildCopyPathRow(label, pathStr, s, onNotify) {
  const btn = el('button', {
    type: 'button',
    className: 'btn btn-sm copy-btn',
    text: s.copyBtn,
    onClick: async () => {
      const ok = await copyText(pathStr);
      if (ok) {
        btn.textContent = s.copiedBtn;
        btn.classList.add('is-copied');
        onNotify(s.copiedToast(pathStr));
        setTimeout(() => {
          btn.textContent = s.copyBtn;
          btn.classList.remove('is-copied');
        }, 1600);
      } else {
        onNotify(s.copyFail);
      }
    },
  });

  return el('div', { className: 'quick-path-row' },
    el('div', { className: 'quick-path-info' },
      el('span', { className: 'quick-path-label', text: label }),
      el('code', { className: 'path-code', text: pathStr }),
    ),
    btn,
  );
}

export function renderImportView(container, state, handlers) {
  const s = t(state.lang);
  container.replaceChildren();

  // Hero
  container.appendChild(el('div', { className: 'import-hero' },
    el('p', { className: 'eyebrow', text: s.importEyebrow }),
    el('h1', { text: s.importTitle }),
    el('p', { className: 'import-lead', text: s.importLead }),
  ));

  // Error banner if previous parse failed
  if (state.importError) {
    container.appendChild(el('div', { className: 'banner banner-error', style: 'margin:16px 24px 0' },
      el('div', null,
        el('strong', { text: s.parseErrorTitle + ': ' }),
        el('span', { text: errorLabel(state.lang, state.importError) }),
      ),
    ));
  }

  // Hidden file input
  const fileInput = el('input', {
    type: 'file',
    multiple: true,
    hidden: true,
    accept: '.dat,.json,.xml,.plist',
    onChange: (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handlers.onAddFiles(Array.from(e.target.files));
      }
      e.target.value = '';
    },
  });

  // Dropzone
  const dz = el('div', {
    className: 'dropzone',
    onDragover: (e) => {
      e.preventDefault();
      dz.classList.add('is-dragover');
    },
    onDragleave: () => dz.classList.remove('is-dragover'),
    onDrop: (e) => {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handlers.onAddFiles(Array.from(e.dataTransfer.files));
      }
    },
  },
    fileInput,
    el('p', { className: 'drop-title', text: s.dropTitle }),
    el('p', { className: 'drop-hint', text: s.dropHint }),
    el('div', { className: 'drop-actions' },
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        disabled: state.parsing,
        onClick: () => fileInput.click(),
        text: s.pickFiles,
      }),
      el('button', {
        type: 'button',
        className: 'btn',
        disabled: state.parsing,
        onClick: () => handlers.onLoadDemo(),
        text: s.trySynthetic,
      }),
    ),
    el('p', { className: 'demo-note', text: s.trySyntheticNote }),
  );
  container.appendChild(dz);

  // Active parsing progress
  if (state.parsing && state.progress) {
    const pct = state.progress.total > 0
      ? Math.min(100, Math.round((state.progress.done / state.progress.total) * 100))
      : 0;
    container.appendChild(el('div', { className: 'progress-box' },
      el('div', { style: 'display:flex;justify-content:space-between;gap:12px;font-size:12px;font-weight:600' },
        el('span', { text: s.parsingTitle }),
        el('span', { className: 'mono', text: `${pct}%` }),
      ),
      el('div', { className: 'panel-sub', style: 'margin-top:4px', text: s.parsingProgress(state.progress.done, state.progress.total, state.progress.name) }),
      el('div', { className: 'progress-track' },
        el('div', { className: 'progress-fill', style: `width:${pct}%` }),
      ),
    ));
  }

  // Selected files queue
  if (state.selectedFiles.length > 0) {
    const tbody = el('tbody');
    state.selectedFiles.forEach((file, idx) => {
      const logEntry = state.lastFileLog?.find((l) => l.name === file.name && l.size === file.size);
      const statusText = logEntry
        ? (logEntry.status === 'ok'
            ? (logEntry.kind === 'game-manager' ? s.fmtMain : logEntry.kind === 'betterinfo-stats' ? s.fmtBI : s.fmtDiff)
            : logEntry.status === 'skipped'
              ? errorLabel(state.lang, logEntry.reason)
              : errorLabel(state.lang, logEntry.error))
        : '—';
      const badgeCls = logEntry
        ? (logEntry.status === 'ok' ? 'badge badge-ok' : logEntry.status === 'skipped' ? 'badge badge-warn' : 'badge badge-bad')
        : 'badge';

      tbody.appendChild(el('tr', null,
        el('td', { className: 'mono', text: file.name }),
        el('td', { className: 'mono', text: formatBytes(file.size) }),
        el('td', null, el('span', { className: badgeCls, text: statusText })),
        el('td', { style: 'text-align:right' },
          el('button', {
            type: 'button',
            className: 'btn btn-sm',
            disabled: state.parsing,
            onClick: () => handlers.onRemoveFile(idx),
            text: s.removeBtn,
          }),
        ),
      ));
    });

    container.appendChild(el('div', { className: 'selected-wrap' },
      el('div', { className: 'selected-head' },
        el('span', { text: `${s.selectedFiles} (${state.selectedFiles.length})` }),
        el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
          el('button', {
            type: 'button',
            className: 'btn btn-sm',
            disabled: state.parsing,
            onClick: () => handlers.onClearSelected(),
            text: s.clearFiles,
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            disabled: state.parsing,
            onClick: () => handlers.onStartParse(),
            text: s.startParse,
          }),
        ),
      ),
      el('div', { className: 'table-scroll' },
        el('table', { className: 'data-table' },
          el('thead', null,
            el('tr', null,
              el('th', { text: s.fileListColName }),
              el('th', { text: s.fileListColSize }),
              el('th', { text: s.fileListColStatus }),
              el('th', { text: '' }),
            ),
          ),
          tbody,
        ),
      ),
    ));
  }

  // Quick copy directory paths (Windows default + collapsible macOS / other platforms)
  container.appendChild(el('div', { className: 'import-paths' },
    el('h2', { className: 'spec-title', text: s.quickPathsTitle }),
    el('div', { className: 'quick-paths' },
      buildCopyPathRow(s.quickPathMainLabel, WIN_MAIN_DIR, s, handlers.onNotify),
      buildCopyPathRow(s.quickPathBILabel, WIN_BI_DIR, s, handlers.onNotify),
    ),
    el('details', { className: 'sub-disclosure' },
      el('summary', { className: 'sub-summary' },
        el('span', { className: 'audit-arrow', text: '▸' }),
        s.otherPlatformsToggle,
      ),
      el('div', { className: 'sub-body' },
        el('div', { className: 'quick-paths' },
          buildCopyPathRow(s.macPathMainLabel, MAC_MAIN_DIR, s, handlers.onNotify),
          buildCopyPathRow(s.macPathBILabel, MAC_BI_DIR, s, handlers.onNotify),
        ),
        el('p', { className: 'panel-sub', style: 'margin-top:8px', text: s.crossPlatformNote }),
      ),
    ),
  ));

  // Collapsed advanced file spec + CCGameManager2.dat fallback checkbox
  const specRows = [
    ['CCGameManager.dat', s.fileRequired, 'badge-a', s.fileDescMain],
    ['CCGameManager2.dat', s.fileFallback, 'badge-warn', s.fileDescMain2],
    ['CCBetterInfoStats.dat', s.fileOptional, 'badge-ok', s.fileDescBI],
    ['CCBetterInfoStats-*.dat', s.fileOptional, 'badge-ok', s.fileDescBIBak],
    ['stats_diffs.json', s.fileOptional, 'badge-ok', s.fileDescDiff],
  ];

  container.appendChild(el('div', { className: 'import-spec' },
    el('details', {
      className: 'sub-disclosure',
      open: Boolean(state.allowBackupMain || state.importAdvancedOpen),
      onToggle: (e) => handlers.onToggleImportAdvanced(e.target.open),
    },
      el('summary', { className: 'sub-summary' },
        el('span', { className: 'audit-arrow', text: '▸' }),
        s.advancedImportToggle,
      ),
      el('div', { className: 'sub-body' },
        el('label', { className: 'check-row', style: 'margin-bottom:8px' },
          el('input', {
            type: 'checkbox',
            checked: state.allowBackupMain,
            disabled: state.parsing,
            onChange: (e) => handlers.onToggleBackupMain(e.target.checked),
          }),
          el('span', { text: s.allowBackupMain }),
        ),
        el('p', { className: 'panel-sub', style: 'margin-bottom:12px', text: s.samePlayerWarn }),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'data-table' },
            el('tbody', null,
              specRows.map(([fname, req, cls, desc]) =>
                el('tr', null,
                  el('td', { className: 'mono', style: 'white-space:nowrap;font-weight:600', text: fname }),
                  el('td', { style: 'white-space:nowrap' }, el('span', { className: `badge ${cls}`, text: req })),
                  el('td', { className: 'panel-sub', text: desc }),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  ));
}
