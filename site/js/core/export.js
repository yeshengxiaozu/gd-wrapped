// Safe local exporters: JSON, Excel-safe CSV (formula-injection escaped + UTF-8 BOM),
// and self-contained offline HTML report snapshot (all user strings HTML-escaped, zero network).

import { diffLabel, formatGapMessage, modeLabel, originLabel, t } from './i18n.js';
import { formatUtc8DateTime } from './keys.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Neutralize spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) and quote per RFC 4180.
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (str.length > 0 && /^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

export function buildJsonExport(dataset, view, options = {}) {
  const lang = options.lang === 'en' ? 'en' : 'zh';
  const payload = {
    schema: 'gd-wrapped-export-v1',
    generatedLocal: formatUtc8DateTime(Math.floor(Date.now() / 1000)),
    timezone: 'UTC+8',
    cutoffUtc8: formatUtc8DateTime(dataset.cutoffSec),
    cutoffSec: dataset.cutoffSec,
    targetYear: view.targetYear,
    includeCandidates: view.includeCandidates,
    modeLabel: view.includeCandidates ? t(lang).scopeLabelAB : t(lang).scopeLabelA,
    isSyntheticDemo: Boolean(options.isDemo),
    caveat: t(lang).scopeSubCaveat,
    summary: view.summary,
    yearFunnel: view.yearFunnel,
    audit: dataset.audit,
    filteredTotal: view.filteredTotal,
    filteredCandidateCount: view.filteredCandidateCount,
    rows: view.filteredRows.map((r) => ({
      group: r.group,
      dateUtc8: r.date,
      timestampSec: r.ts,
      originalKey: r.originalKey,
      sourceKey: r.sourceKey,
      space: r.space,
      levelID: r.levelID,
      name: r.name,
      origin: r.origin,
      dailyID: r.dailyID,
      gauntlet: r.gauntlet,
      mode: r.mode,
      starsOrMoons: r.starsOrMoons,
      isDemon: r.isDemon,
      demonDiff: r.demonDiff,
      cumulativeAttempts: r.attempts,
      crossDay: r.crossDay,
      hasMinusOneSentinel: r.hasMinusOneSentinel,
      hasUndatedCompletedSource: r.hasUndatedCompletedSource,
      conflictDiffTimestamp: r.conflictDiffTimestamp,
      singlePointShape: r.singlePointShape,
      sessionKind: r.sessionKind,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function buildCsvExport(view, lang = 'zh') {
  const s = t(lang);
  const headers = [
    s.colDate,
    'Timestamp (Unix sec)',
    s.colType,
    'Original Key',
    'Source Key',
    'Level ID',
    lang === 'en' ? 'Level Name' : '关卡名',
    s.colOrigin,
    s.colMode,
    lang === 'en' ? 'Stars/Moons (k26)' : '星/月亮值 (k26)',
    'Demon',
    lang === 'en' ? 'Demon Diff (snapshot)' : 'Demon 难度（快照）',
    s.colAttempts,
    s.colNotes,
  ];
  const lines = [headers.map(escapeCsvCell).join(',')];

  for (const r of view.filteredRows) {
    const notes = [];
    if (r.crossDay) notes.push(s.noteCrossDay);
    if (r.hasMinusOneSentinel) notes.push(s.noteMinusOne);
    if (r.hasUndatedCompletedSource) notes.push(s.noteUndatedSrc);
    if (r.conflictDiffTimestamp) notes.push(s.noteConflictTs);
    if (r.singlePointShape) notes.push(s.noteSinglePoint);
    if (r.sessionKind === 'archived') notes.push(s.noteArchived);
    if (r.duplicateSourceCount > 0) notes.push(s.noteDupMerged(r.duplicateSourceCount));

    lines.push([
      r.date,
      r.ts,
      r.group === 'A' ? s.typeA : s.typeB,
      r.originalKey,
      r.sourceKey,
      r.levelID,
      r.name ?? String(r.levelID),
      originLabel(lang, r.origin),
      modeLabel(lang, r.mode),
      r.starsOrMoons ?? '',
      r.isDemon ? '1' : '0',
      r.isDemon ? diffLabel(lang, r.demonDiff) : '',
      r.attempts ?? '',
      notes.join('; '),
    ].map(escapeCsvCell).join(','));
  }

  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Generate a completely self-contained, zero-script, zero-network HTML snapshot report.
 * Every user-derived string (level names, file names) is strictly HTML-escaped.
 */
export function buildHtmlReportExport(dataset, view, options = {}) {
  const lang = options.lang === 'en' ? 'en' : 'zh';
  const scheme = options.scheme === 'dark' ? 'dark' : 'light';
  const s = t(lang);
  const sum = view.summary;
  const maxMonth = Math.max(1, ...sum.byMonth.map((m) => m.total));

  const monthBars = sum.byMonth.map((m, idx) => {
    const h = Math.round((m.total / maxMonth) * 120);
    const x = idx * 54 + 12;
    const label = escapeHtml(s.monthShort[idx]);
    const valMark = m.total === 0
      ? `<text x="${x + 18}" y="134" text-anchor="middle" class="svg-muted" font-size="10">0</text>`
      : `<text x="${x + 18}" y="${Math.max(14, 134 - h)}" text-anchor="middle" class="svg-ink" font-size="10">${m.total}</text>`;
    return `
      <g>
        <rect x="${x}" y="${140 - h}" width="36" height="${h}" fill="var(--needle)" />
        ${valMark}
        <text x="${x + 18}" y="158" text-anchor="middle" class="svg-muted" font-size="11">${label}</text>
      </g>`;
  }).join('');

  const rowsHtml = view.filteredRows.map((r) => {
    const reward = r.starsOrMoons !== null
      ? `${r.starsOrMoons}${r.mode === 'plat' ? '☽' : r.mode === 'classic' ? '★' : ''}${r.isDemon ? ' · ' + diffLabel(lang, r.demonDiff) : ''}`
      : (r.isDemon ? diffLabel(lang, r.demonDiff) : '—');
    return `<tr>
      <td class="mono">${escapeHtml(r.date)}</td>
      <td><span class="lvl-name">${escapeHtml(r.name ?? String(r.levelID))}</span><span class="sub mono">ID ${escapeHtml(r.levelID)}</span></td>
      <td>${escapeHtml(originLabel(lang, r.origin))}</td>
      <td>${escapeHtml(modeLabel(lang, r.mode))}</td>
      <td class="mono">${escapeHtml(reward)}</td>
      <td class="mono">${r.attempts !== null ? escapeHtml(r.attempts.toLocaleString()) : escapeHtml(s.unknownVal)}</td>
    </tr>`;
  }).join('');

  const demoBanner = options.isDemo
    ? `<div class="banner">${escapeHtml(s.fmtDemoBanner)}</div>`
    : '';
  const isYearEmpty = view.summary.totalLevels === 0
    && Boolean(view.dataGaps?.some((g) => g.code === 'year_empty_with_completions'));
  const gapTitle = isYearEmpty ? s.gapBannerTitleEmpty : s.gapBannerTitle;
  const gapHint = dataset.hasBetterInfo ? s.gapHint : s.gapHintNoBI;
  const gapBanner = view.dataGaps && view.dataGaps.length > 0
    ? `<div class="banner banner-warn"><strong>${escapeHtml(gapTitle)}</strong><ul style="margin:6px 0;padding-left:18px">${view.dataGaps.map((g) => `<li>${escapeHtml(formatGapMessage(lang, g))}</li>`).join('')}</ul><div>${escapeHtml(gapHint)}</div></div>`
    : '';

  return `<!doctype html>
<html lang="${lang}" data-scheme="${scheme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none';" />
<title>${escapeHtml(s.brand)} · ${escapeHtml(view.targetYear)}</title>
<style>
  :root {
    --canvas: #f3f5f4; --paper: #f3f5f4; --paper-2: #e9edec; --ink: #14181a;
    --muted: #5f6b68; --hair: #c9d1ce; --needle: #c2410c; --cand: #3b6f7a;
    --grid: rgba(201,209,206,.45);
    --display: Bahnschrift, "DIN Alternate", "Segoe UI", system-ui, sans-serif;
    --ui: "Segoe UI", system-ui, sans-serif;
  }
  [data-scheme="dark"] {
    --canvas: #0e1419; --paper: #151e25; --paper-2: #1e2a33; --ink: #dce5ec;
    --muted: #93a7b6; --hair: #24333f; --needle: #72cfbc; --cand: #d49b54;
    --grid: rgba(160,210,240,.045);
  }
  * { box-sizing: border-box; border-radius: 0; }
  body {
    margin: 0; padding: 24px; color: var(--ink); background-color: var(--canvas);
    background-image: linear-gradient(var(--grid) 1px, transparent 1px), linear-gradient(90deg, var(--grid) 1px, transparent 1px);
    background-size: 32px 32px; font: 13px/1.5 var(--ui);
  }
  .wrap { max-width: 1120px; margin: 0 auto; display: grid; gap: 16px; }
  .panel { background: var(--paper); border: 1px solid var(--ink); padding: 16px; }
  [data-scheme="dark"] .panel { border-color: #496578; }
  h1 { margin: 0 0 6px; font: 700 28px/1.15 var(--display); font-variant-numeric: tabular-nums; }
  h2 { margin: 0 0 10px; font: 600 13px/1.2 var(--ui); text-transform: uppercase; letter-spacing: .08em; }
  .meta { color: var(--muted); font-size: 12px; display: flex; flex-wrap: wrap; gap: 12px; }
  .banner { border: 1px dashed var(--cand); background: var(--paper-2); padding: 8px 12px; font-size: 12px; }
  .banner-warn { border: 1px solid #8c5a10; background: #f7eedb; color: #704608; }
  [data-scheme="dark"] .banner-warn { border-color: #e0b15a; background: #2e2516; color: #f0c97e; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0; border-top: 1px solid var(--hair); border-left: 1px solid var(--hair); }
  .kpi { padding: 12px; border-right: 1px solid var(--hair); border-bottom: 1px solid var(--hair); }
  .kpi-label { font-size: 11px; color: var(--muted); letter-spacing: .06em; text-transform: uppercase; }
  .kpi-val { font: 700 26px/1.2 var(--display); font-variant-numeric: tabular-nums; margin: 4px 0; }
  .kpi-sub { font-size: 11px; color: var(--muted); }
  .mono { font-family: var(--display); font-variant-numeric: tabular-nums; }
  .svg-ink { fill: var(--ink); font-family: var(--display); }
  .svg-muted { fill: var(--muted); font-family: var(--display); }
  .chart { width: 100%; height: auto; display: block; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { padding: 7px 8px; border-bottom: 1px solid var(--hair); text-align: left; vertical-align: top; }
  th { font-size: 11px; color: var(--muted); font-weight: 600; border-bottom: 1px solid var(--ink); }
  .lvl-name { font-weight: 600; display: block; }
  .sub { font-size: 11px; color: var(--muted); }
  .scroll { overflow-x: auto; }
  .foot { font-size: 11px; color: var(--muted); text-align: center; padding: 8px 0; }
</style>
</head>
<body>
<div class="wrap">
  ${demoBanner}
  ${gapBanner}
  <header class="panel">
    <h1>${escapeHtml(s.scopeTitle(view.targetYear))}</h1>
    <div class="meta">
      ${!view.includeCandidates ? `<span><strong>${escapeHtml(s.scopeStrictTag)}</strong></span>` : ''}
      <span>${escapeHtml(s.cutoffLabel)}: ${escapeHtml(formatUtc8DateTime(dataset.cutoffSec))}</span>
      <span>${escapeHtml(s.tzValue)}</span>
      <span>${escapeHtml(s.filteredStat(view.filteredTotal))}</span>
    </div>
    <p class="sub" style="margin:6px 0 0">${escapeHtml(s.scopeSubCaveat)}</p>
  </header>

  <section class="panel" style="padding:0">
    <div class="kpis">
      <div class="kpi">
        <div class="kpi-label">${escapeHtml(s.kpiLevels)}</div>
        <div class="kpi-val">${escapeHtml(sum.totalLevels.toLocaleString())}</div>
        <div class="kpi-sub">${escapeHtml(s.kpiLevelsSub(sum.totalLevels, view.includeCandidates))}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${escapeHtml(s.kpiDemons)}</div>
        <div class="kpi-val">${escapeHtml(sum.demonCount.toLocaleString())}</div>
        <div class="kpi-sub">${escapeHtml(s.kpiDemonsSub(sum.totalLevels ? Math.round((sum.demonCount / sum.totalLevels) * 1000) / 10 + '%' : '0%'))}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${escapeHtml(s.kpiModes)}</div>
        <div class="kpi-val">${escapeHtml(`${sum.modes.classic} / ${sum.modes.plat} / ${sum.modes.unknown}`)}</div>
        <div class="kpi-sub">${escapeHtml(s.kpiModesSub(sum.modes.classic, sum.modes.plat, sum.modes.unknown))}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${escapeHtml(s.kpiRewards)}</div>
        <div class="kpi-val">${escapeHtml(`${sum.starsTotal.toLocaleString()}★ / ${sum.moonsTotal.toLocaleString()}☽`)}</div>
        <div class="kpi-sub">${escapeHtml(s.kpiRewardsSub(sum.unattributedRewardCount))}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${escapeHtml(s.kpiDays)}</div>
        <div class="kpi-val">${escapeHtml(sum.recordedDays.toLocaleString())}</div>
        <div class="kpi-sub">${escapeHtml(s.kpiDaysSub)}</div>
      </div>
    </div>
  </section>

  <section class="panel">
    <h2>${escapeHtml(s.monthlyTitle)}</h2>
    <svg viewBox="0 0 660 170" class="chart" role="img" aria-label="${escapeHtml(s.monthlyTitle)}">
      <line x1="8" y1="140" x2="652" y2="140" stroke="var(--ink)" stroke-width="1" />
      ${monthBars}
    </svg>
  </section>

  <section class="panel">
    <h2>${escapeHtml(s.tableTitle)} (${escapeHtml(view.filteredTotal)})</h2>
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>${escapeHtml(s.colDate)}</th>
            <th>${escapeHtml(s.colLevel)}</th>
            <th>${escapeHtml(s.colOrigin)}</th>
            <th>${escapeHtml(s.colMode)}</th>
            <th>${escapeHtml(s.colReward)}</th>
            <th>${escapeHtml(s.colAttempts)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  </section>

  <div class="foot">${escapeHtml(s.pageFooter)}</div>
</div>
</body>
</html>`;
}
