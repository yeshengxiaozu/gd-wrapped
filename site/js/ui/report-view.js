// Main interactive report view: clean unified visuals (no A/B jargon or dashed boxes on primary surface).
// The strict "BetterInfo dates only" toggle and full pipeline audit stay tucked inside the collapsed details panel.

import { isLegacySaveVersion, sortNotableDemons } from '../core/aggregate.js';
import { diffLabel, errorLabel, formatGapMessage, modeLabel, originLabel, reasonLabel, t } from '../core/i18n.js';
import { DEMON_DIFF_ORDER, formatUtc8DateTime, formatUtc8DateTimeInput, utc8YearEndInclusiveSec } from '../core/keys.js';
import { buildCalendarChart, buildMonthlyChart } from './charts.js';
import { el, formatBytes } from './dom.js';

const PAGE_SIZE = 100;

function formatKindLabel(s, kind) {
  if (kind === 'game-manager') return s.fmtMain;
  if (kind === 'betterinfo-stats') return s.fmtBI;
  if (kind === 'stats-diffs-json') return s.fmtDiff;
  return s.fmtUnknown;
}

function buildDistRow(label, count, total, colorVar, onClick = null) {
  const pct = total > 0 ? (count / total) * 100 : 0;
  return el('div', {
    className: `dist-row${onClick ? ' is-clickable' : ''}`,
    onClick: onClick || null,
  },
    el('span', { className: 'dist-label', text: label, title: label }),
    el('div', { className: 'dist-track' },
      el('span', { className: 'dist-fill', style: `width:${pct.toFixed(2)}%;background:var(${colorVar})` }),
    ),
    el('span', { className: 'dist-val', text: `${count.toLocaleString()}` }),
  );
}

function buildKvEntries(entries, emptyText) {
  if (!entries.length) {
    return el('p', { className: 'panel-sub', text: emptyText });
  }
  const dl = el('dl', { className: 'kv-list' });
  for (const [label, val] of entries) {
    dl.appendChild(el('dt', { text: label }));
    dl.appendChild(el('dd', { text: typeof val === 'number' ? val.toLocaleString() : String(val) }));
  }
  return dl;
}

export function renderReportView(container, state, view, handlers) {
  const s = t(state.lang);
  const ds = state.dataset;
  const sum = view.summary;
  container.replaceChildren();

  // Synthetic demo banner
  if (ds.isDemo) {
    container.appendChild(el('div', { className: 'banner banner-demo' },
      el('span', { text: s.fmtDemoBanner }),
      el('button', { type: 'button', className: 'btn btn-sm', onClick: handlers.onClearAll, text: s.clearAndReload }),
    ));
  }

  // Backup main save notice
  if (ds.mainIsBackup) {
    container.appendChild(el('div', { className: 'banner banner-warn' },
      el('span', { text: state.lang === 'en'
        ? 'Using CCGameManager2.dat in place of your main save.'
        : '当前正在用 CCGameManager2.dat 顶替主存档。' }),
    ));
  }

  // Prominent missing-data warning banner (e.g. first half of year empty, no BetterInfo, legacy save, high undated ratio)
  if (view.dataGaps && view.dataGaps.length > 0) {
    const isYearEmpty = sum.totalLevels === 0 && view.dataGaps.some((g) => g.code === 'year_empty_with_completions');
    container.appendChild(el('div', { className: 'banner banner-warn banner-stack', role: 'alert' },
      el('strong', { text: isYearEmpty ? s.gapBannerTitleEmpty : s.gapBannerTitle }),
      el('ul', { className: 'gap-list' },
        view.dataGaps.map((g) => el('li', { text: formatGapMessage(state.lang, g) })),
      ),
      el('span', { className: 'gap-hint', text: ds.hasBetterInfo ? s.gapHint : s.gapHintNoBI }),
    ));
  }

  // 1. Scope & Controls Bar (clean, uncluttered)
  const loadedTypes = [];
  if (ds.fileLog?.some((f) => f.kind === 'game-manager' && f.status === 'ok')) loadedTypes.push(s.fmtMain);
  if (ds.fileLog?.some((f) => f.kind === 'betterinfo-stats' && f.status === 'ok')) loadedTypes.push(s.fmtBI);
  if (ds.fileLog?.some((f) => f.kind === 'stats-diffs-json' && f.status === 'ok')) loadedTypes.push(s.fmtDiff);

  const maxCutoffInput = formatUtc8DateTimeInput(utc8YearEndInclusiveSec(state.maxAllowedYear));
  const currentCutoffInput = formatUtc8DateTimeInput(ds.cutoffSec);

  const exportDropdown = el('div', { className: 'dropdown-list', hidden: !state.exportOpen },
    el('button', { type: 'button', className: 'dropdown-item', onClick: () => handlers.onOpenShareCard(), text: s.exportCard }),
    el('button', { type: 'button', className: 'dropdown-item', onClick: () => handlers.onExport('json'), text: s.exportJson }),
    el('button', { type: 'button', className: 'dropdown-item', onClick: () => handlers.onExport('csv'), text: s.exportCsv }),
    el('button', { type: 'button', className: 'dropdown-item', onClick: () => handlers.onExport('html'), text: s.exportHtml }),
  );

  const yearSelect = el('select', {
    'aria-label': s.yearLabel,
    onChange: (e) => handlers.onYearChange(Number(e.target.value)),
  }, ds.availableYears.map((y) => el('option', { value: y, selected: y === view.targetYear, text: String(y) })));

  const cutoffInput = el('input', {
    type: 'datetime-local',
    step: '1',
    value: currentCutoffInput,
    max: maxCutoffInput,
    disabled: ds.isDemo,
    title: s.cutoffMaxNote(maxCutoffInput.replace('T', ' ')),
    onChange: (e) => handlers.onCutoffChange(e.target.value),
  });

  const scopeBar = el('section', { className: 'scope-bar' },
    el('div', { className: 'scope-top' },
      el('div', null,
        el('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' },
          el('h1', {
            className: 'scope-heading',
            text: s.scopeTitle(view.targetYear),
          }),
          !view.includeCandidates
            ? el('span', { className: 'badge badge-a', text: s.scopeStrictTag })
            : null,
        ),
        el('div', { className: 'scope-meta' },
          el('span', null, `${s.tzLabel}: `, el('strong', { text: s.tzValue })),
          el('span', null, `${s.cutoffLabel}: `, el('strong', { className: 'mono', text: formatUtc8DateTime(ds.cutoffSec) })),
          el('span', null, `${s.filesSummaryLabel}: `, el('strong', { text: loadedTypes.join(' + ') || '—' })),
          ds.binaryVersion ? el('span', null,
            'Save v',
            el('strong', { className: 'mono', text: String(ds.binaryVersion) }),
            isLegacySaveVersion(ds.binaryVersion) ? ` (${s.legacySaveTag})` : null,
          ) : null,
        ),
        el('p', { className: 'scope-caveat', text: s.scopeSubCaveat }),
      ),
      el('div', { className: 'export-menu' },
        el('button', { type: 'button', className: 'btn btn-primary btn-sm', onClick: handlers.onOpenShareCard, text: s.shareCardBtn }),
        el('button', { type: 'button', className: 'btn btn-sm', onClick: handlers.onClearAll, text: s.clearAndReload }),
        el('div', { style: 'position:relative' },
          el('button', {
            type: 'button',
            className: 'btn btn-sm',
            onClick: (e) => {
              e.stopPropagation();
              handlers.onToggleExportMenu();
            },
            text: `${s.exportBtn} ▾`,
          }),
          exportDropdown,
        ),
      ),
    ),
    el('div', { className: 'scope-controls' },
      el('div', { className: 'ctrl-group' },
        el('span', { className: 'ctrl-label', text: s.yearLabel }),
        yearSelect,
      ),
      el('div', { className: 'ctrl-group' },
        el('span', { className: 'ctrl-label', text: s.cutoffLabel }),
        cutoffInput,
        !ds.isDemo ? el('button', { type: 'button', className: 'btn btn-sm', onClick: handlers.onResetCutoff, text: s.cutoffReset }) : null,
      ),
    ),
  );
  container.appendChild(scopeBar);

  // 2. KPI Strip
  const demonPct = sum.totalLevels > 0 ? `${(Math.round((sum.demonCount / sum.totalLevels) * 1000) / 10)}%` : '0%';
  container.appendChild(el('section', { className: 'kpi-strip' },
    el('div', { className: 'kpi-cell' },
      el('div', { className: 'kpi-label', text: s.kpiLevels }),
      el('div', { className: 'kpi-val', text: sum.totalLevels.toLocaleString() }),
      el('div', { className: 'kpi-sub', text: s.kpiLevelsSub(sum.totalLevels, view.includeCandidates) }),
    ),
    el('div', { className: 'kpi-cell' },
      el('div', { className: 'kpi-label', text: s.kpiDemons }),
      el('div', { className: 'kpi-val', text: sum.demonCount.toLocaleString() }),
      el('div', { className: 'kpi-sub', text: s.kpiDemonsSub(demonPct) }),
    ),
    el('div', { className: 'kpi-cell' },
      el('div', { className: 'kpi-label', text: s.kpiModes }),
      el('div', { className: 'kpi-val kpi-val-sm', text: `${sum.modes.classic} / ${sum.modes.plat} / ${sum.modes.unknown}` }),
      el('div', { className: 'kpi-sub', text: s.kpiModesSub(sum.modes.classic, sum.modes.plat, sum.modes.unknown) }),
    ),
    el('div', { className: 'kpi-cell' },
      el('div', { className: 'kpi-label', text: s.kpiRewards }),
      el('div', { className: 'kpi-val kpi-val-sm', text: `${sum.starsTotal.toLocaleString()}★ / ${sum.moonsTotal.toLocaleString()}☽` }),
      el('div', { className: 'kpi-sub', text: s.kpiRewardsSub(sum.unattributedRewardCount) }),
    ),
    el('div', { className: 'kpi-cell' },
      el('div', { className: 'kpi-label', text: s.kpiDays }),
      el('div', { className: 'kpi-val', text: sum.recordedDays.toLocaleString() }),
      el('div', { className: 'kpi-sub', text: s.kpiDaysSub }),
    ),
  ));

  // 3. Monthly chart (solid unified bars) + Mode/Demon distribution
  const monthlyPanel = el('section', { className: 'panel' },
    el('div', { className: 'panel-head' },
      el('h2', { className: 'panel-title', text: s.monthlyTitle }),
      el('p', { className: 'panel-sub', text: s.monthlySub }),
    ),
    el('div', { className: 'panel-body' },
      buildMonthlyChart({
        byMonth: sum.byMonth,
        selectedMonth: state.filters.month,
        lang: state.lang,
        onSelectMonth: (m) => handlers.onFilterChange({ month: m, date: '' }),
      }),
    ),
  );

  const diffColors = {
    Easy: '--diff-easy',
    Medium: '--diff-medium',
    Hard: '--diff-hard',
    Insane: '--diff-insane',
    Extreme: '--diff-extreme',
    Unknown: '--diff-unknown',
  };

  const distPanel = el('section', { className: 'panel' },
    el('div', { className: 'panel-head' },
      el('h2', { className: 'panel-title', text: s.distTitle }),
      el('p', { className: 'panel-sub', text: s.distSub }),
    ),
    el('div', { className: 'panel-body' },
      el('div', { className: 'dist-group' },
        buildDistRow(modeLabel(state.lang, 'classic'), sum.modes.classic, sum.totalLevels, '--needle', () => handlers.onFilterChange({ mode: state.filters.mode === 'classic' ? '' : 'classic' })),
        buildDistRow(modeLabel(state.lang, 'plat'), sum.modes.plat, sum.totalLevels, '--cand', () => handlers.onFilterChange({ mode: state.filters.mode === 'plat' ? '' : 'plat' })),
        buildDistRow(modeLabel(state.lang, 'unknown'), sum.modes.unknown, sum.totalLevels, '--hair-2', () => handlers.onFilterChange({ mode: state.filters.mode === 'unknown' ? '' : 'unknown' })),
      ),
      el('div', { className: 'dist-group' },
        DEMON_DIFF_ORDER.map((dk) =>
          buildDistRow(
            diffLabel(state.lang, dk),
            sum.demonDiffs[dk] || 0,
            Math.max(1, sum.demonCount),
            diffColors[dk],
            () => handlers.onFilterChange({
              demonOnly: true,
              demonDiff: state.filters.demonDiff === dk ? '' : dk,
            }),
          ),
        ),
      ),
    ),
  );

  container.appendChild(el('div', { className: 'grid-2' }, monthlyPanel, distPanel));

  // 4. Calendar (clean solid intensity ramp) + Highlights/Peak Days
  const calPanel = el('section', { className: 'panel' },
    el('div', { className: 'panel-head' },
      el('h2', { className: 'panel-title', text: s.calendarTitle }),
      el('p', { className: 'panel-sub', text: s.calendarSub }),
    ),
    el('div', { className: 'panel-body' },
      el('div', { className: 'cal-scroll' },
        buildCalendarChart({
          year: view.targetYear,
          calendarDays: sum.calendarDays,
          selectedDate: state.filters.date,
          lang: state.lang,
          onSelectDate: (d) => handlers.onFilterChange({ date: d, month: '' }),
        }),
      ),
      el('div', { className: 'chart-legend' },
        el('span', { className: 'legend-item' }, el('i', { className: 'swatch', style: 'background:var(--cal-0);border-color:var(--hair)' }), s.calLegendNone),
        el('span', { className: 'legend-item' }, el('i', { className: 'swatch', style: 'background:var(--cal-1);border-color:var(--cal-2)' }), s.calLegendLow),
        el('span', { className: 'legend-item' }, el('i', { className: 'swatch', style: 'background:var(--cal-2);border-color:var(--cal-2)' })),
        el('span', { className: 'legend-item' }, el('i', { className: 'swatch', style: 'background:var(--cal-3);border-color:var(--cal-3)' }), s.calLegendHigh),
        el('span', { className: 'legend-item' }, el('i', { className: 'swatch', style: 'background:transparent;border:1.8px solid var(--warn)' }), s.calLegendUpdate),
      ),
    ),
  );

  const hl = sum.highlights;
  const peakList = sum.peakDays.length
    ? el('ul', { className: 'hl-list' },
        sum.peakDays.map((d) =>
          el('li', null,
            el('button', {
              type: 'button',
              className: 'peak-btn',
              onClick: () => handlers.onFilterChange({ date: d.date, month: '' }),
              text: d.date,
            }),
            el('span', { className: 'mono', text: s.hlLevelCount(d.total) }),
          ),
        ),
      )
    : el('p', { className: 'panel-sub', text: s.hlNoData });

  const notableAll = sortNotableDemons(view, state.notableSort || 'date');
  const notableCap = state.notableExpanded ? notableAll.length : 8;
  const notableShown = notableAll.slice(0, notableCap);
  const notableSort = state.notableSort || 'date';
  const notableSortBar = notableAll.length > 1
    ? el('div', { className: 'hl-sort', role: 'group', 'aria-label': s.hlNotables(hl.notableLabel) },
        [
          ['date', s.notableSortDate],
          ['att_desc', s.notableSortAttDesc],
          ['att_asc', s.notableSortAttAsc],
        ].map(([mode, label]) => el('button', {
          type: 'button',
          className: `hl-sort-btn${notableSort === mode ? ' is-active' : ''}`,
          'aria-pressed': notableSort === mode ? 'true' : 'false',
          onClick: () => handlers.onNotableSortChange(mode),
          text: label,
        })),
      )
    : null;

  const notableList = notableAll.length
    ? el('div', null,
        el('ul', { className: 'hl-list' },
          notableShown.map((r) => {
            const metaText = r.attempts !== null
              ? `${r.attempts.toLocaleString()} att · ${r.date}`
              : r.date;
            return el('li', null,
              el('span', { text: r.name ?? String(r.levelID) }),
              el('span', { className: 'mono', style: 'color:var(--muted);white-space:nowrap', text: metaText }),
            );
          }),
        ),
        notableAll.length > 8
          ? el('button', {
              type: 'button',
              className: 'hl-more-btn',
              onClick: handlers.onToggleNotableExpanded,
              text: state.notableExpanded ? s.hlShowLess : s.hlShowAll(notableAll.length),
            })
          : null,
      )
    : el('p', { className: 'panel-sub', text: s.hlNoData });

  const hlPanel = el('section', { className: 'panel' },
    el('div', { className: 'panel-head' },
      el('h2', { className: 'panel-title', text: s.highlightsTitle }),
      el('p', { className: 'panel-sub', text: s.highlightsSub }),
    ),
    el('div', { className: 'panel-body' },
      el('div', { className: 'hl-grid' },
        el('div', { className: 'hl-block' },
          el('div', { className: 'hl-label', text: s.hlFirst }),
          hl.firstRecord
            ? [
                el('div', { className: 'hl-name', text: hl.firstRecord.name ?? String(hl.firstRecord.levelID) }),
                el('div', { className: 'hl-meta mono', text: hl.firstRecord.date }),
              ]
            : el('p', { className: 'panel-sub', text: s.hlNoData }),
        ),
        el('div', { className: 'hl-block' },
          el('div', { className: 'hl-label', text: s.hlLast }),
          hl.lastRecord
            ? [
                el('div', { className: 'hl-name', text: hl.lastRecord.name ?? String(hl.lastRecord.levelID) }),
                el('div', { className: 'hl-meta mono', text: hl.lastRecord.date }),
              ]
            : el('p', { className: 'panel-sub', text: s.hlNoData }),
        ),
        el('div', { className: 'hl-block' },
          el('div', { className: 'hl-label', text: s.hlPeakDays }),
          peakList,
        ),
        el('div', { className: 'hl-block' },
          el('div', { className: 'hl-head' },
            el('div', { className: 'hl-label', text: notableAll.length > 0 ? `${s.hlNotables(hl.notableLabel)} (${notableAll.length})` : s.hlNotables(hl.notableLabel) }),
            notableSortBar,
          ),
          notableList,
        ),
      ),
    ),
  );

  container.appendChild(el('div', { className: 'grid-2-even' }, calPanel, hlPanel));

  // 5. Filterable & Sortable Level Details Table (clean, zero A/B column or dashed tags)
  const f = state.filters;
  const searchInput = el('input', {
    type: 'search',
    className: 'filter-search',
    placeholder: s.filterSearchPh,
    value: f.query,
    onInput: (e) => {
      if (!e.isComposing) handlers.onSearchInput(e.target.value);
    },
    onCompositionend: (e) => handlers.onSearchInput(e.target.value),
  });

  const filterBar = el('div', { className: 'filter-bar' },
    searchInput,
    el('select', { 'aria-label': s.filterAllMonths, onChange: (e) => handlers.onFilterChange({ month: e.target.value, date: '' }) },
      el('option', { value: '', selected: !f.month, text: s.filterAllMonths }),
      s.monthNames.map((mn, idx) => el('option', { value: String(idx + 1), selected: Number(f.month) === idx + 1, text: mn })),
    ),
    el('select', { 'aria-label': s.filterAllModes, onChange: (e) => handlers.onFilterChange({ mode: e.target.value }) },
      el('option', { value: '', selected: !f.mode, text: s.filterAllModes }),
      el('option', { value: 'classic', selected: f.mode === 'classic', text: s.modeClassic }),
      el('option', { value: 'plat', selected: f.mode === 'plat', text: s.modePlat }),
      el('option', { value: 'unknown', selected: f.mode === 'unknown', text: s.modeUnknown }),
    ),
    el('select', { 'aria-label': s.filterAllDiffs, onChange: (e) => handlers.onFilterChange({ demonDiff: e.target.value, demonOnly: Boolean(e.target.value) || f.demonOnly }) },
      el('option', { value: '', selected: !f.demonDiff, text: s.filterAllDiffs }),
      DEMON_DIFF_ORDER.map((dk) => el('option', { value: dk, selected: f.demonDiff === dk, text: diffLabel(state.lang, dk) })),
    ),
    el('select', { 'aria-label': s.filterAllOrigins, onChange: (e) => handlers.onFilterChange({ origin: e.target.value }) },
      el('option', { value: '', selected: !f.origin, text: s.filterAllOrigins }),
      ['official', 'normal', 'daily', 'weekly', 'event', 'gauntlet'].map((og) =>
        el('option', { value: og, selected: f.origin === og, text: originLabel(state.lang, og) }),
      ),
    ),
    el('label', { className: 'check-row', style: 'align-items:center;white-space:nowrap' },
      el('input', {
        type: 'checkbox',
        checked: Boolean(f.demonOnly),
        onChange: (e) => handlers.onFilterChange({ demonOnly: e.target.checked, demonDiff: e.target.checked ? f.demonDiff : '' }),
      }),
      el('span', { text: s.filterDemonOnly }),
    ),
    el('select', { 'aria-label': 'Sort', onChange: (e) => handlers.onFilterChange({ sortBy: e.target.value }) },
      el('option', { value: 'date_desc', selected: f.sortBy === 'date_desc', text: s.sortDateDesc }),
      el('option', { value: 'date_asc', selected: f.sortBy === 'date_asc', text: s.sortDateAsc }),
      el('option', { value: 'attempts_desc', selected: f.sortBy === 'attempts_desc', text: s.sortAttemptsDesc }),
      el('option', { value: 'attempts_asc', selected: f.sortBy === 'attempts_asc', text: s.sortAttemptsAsc }),
      el('option', { value: 'stars_desc', selected: f.sortBy === 'stars_desc', text: s.sortStarsDesc }),
      el('option', { value: 'name_asc', selected: f.sortBy === 'name_asc', text: s.sortNameAsc }),
      el('option', { value: 'id_asc', selected: f.sortBy === 'id_asc', text: s.sortIdAsc }),
    ),
    el('button', { type: 'button', className: 'btn btn-sm', onClick: handlers.onResetFilters, text: s.filterReset }),
  );

  const chips = [];
  if (f.month) {
    chips.push(el('span', { className: 'chip' }, s.activeMonthChip(f.month), el('button', { type: 'button', onClick: () => handlers.onFilterChange({ month: '' }), text: '×' })));
  }
  if (f.date) {
    chips.push(el('span', { className: 'chip' }, s.activeDateChip(f.date), el('button', { type: 'button', onClick: () => handlers.onFilterChange({ date: '' }), text: '×' })));
  }

  const visibleRows = view.filteredRows.slice(0, state.tableLimit);
  const tbody = el('tbody');
  if (visibleRows.length === 0) {
    tbody.appendChild(el('tr', null, el('td', { colSpan: 6, className: 'empty-cell', text: s.emptyFilter })));
  } else {
    for (const r of visibleRows) {
      const rewardStr = r.starsOrMoons !== null
        ? `${r.starsOrMoons}${r.mode === 'plat' ? '☽' : r.mode === 'classic' ? '★' : ''}`
        : '—';

      tbody.appendChild(el('tr', null,
        el('td', { className: 'mono', style: 'white-space:nowrap', text: r.date }),
        el('td', null,
          el('span', { className: 'lvl-name', text: r.name ?? String(r.levelID) }),
          el('span', { className: 'lvl-sub mono', text: `${r.space === 'official' ? 'Official' : 'Online'} ID ${r.levelID}${r.dailyID ? ` · Slot ${r.dailyID}` : ''}` }),
        ),
        el('td', { style: 'white-space:nowrap', text: originLabel(state.lang, r.origin) }),
        el('td', { style: 'white-space:nowrap', text: modeLabel(state.lang, r.mode) }),
        el('td', { className: 'mono', style: 'white-space:nowrap' },
          el('span', { text: rewardStr }),
          r.isDemon ? el('span', { className: 'lvl-sub', text: diffLabel(state.lang, r.demonDiff) }) : null,
        ),
        el('td', { className: 'mono', style: 'white-space:nowrap', text: r.attempts !== null ? r.attempts.toLocaleString() : s.unknownVal }),
      ));
    }
  }

  const remaining = view.filteredRows.length - visibleRows.length;
  const tablePanel = el('section', { className: 'panel' },
    el('div', { className: 'panel-head' },
      el('h2', { className: 'panel-title', text: s.tableTitle }),
      el('span', { className: 'mono panel-sub', text: s.filteredStat(view.filteredTotal) }),
    ),
    filterBar,
    chips.length > 0 ? el('div', { className: 'filter-stat' },
      el('div', { className: 'chip-row' }, chips),
      el('span', { className: 'mono', text: s.filteredStat(view.filteredTotal) }),
    ) : null,
    el('div', { className: 'table-scroll' },
      el('table', { className: 'data-table' },
        el('thead', null,
          el('tr', null,
            el('th', { text: s.colDate }),
            el('th', { text: s.colLevel }),
            el('th', { text: s.colOrigin }),
            el('th', { text: s.colMode }),
            el('th', { text: s.colReward }),
            el('th', { text: s.colAttempts }),
          ),
        ),
        tbody,
      ),
    ),
    remaining > 0 ? el('div', { className: 'table-foot' },
      el('button', {
        type: 'button',
        className: 'btn btn-sm',
        onClick: () => handlers.onShowMore(PAGE_SIZE),
        text: s.showMore(remaining),
      }),
    ) : null,
  );
  container.appendChild(tablePanel);

  // 6. Collapsible Data Notes & Advanced Options (strict toggle & audit details tucked quietly here)
  const a = ds.audit;
  const yf = view.yearFunnel;

  const funnelEntries = [
    [s.auditRowTable, a.totalTableRows],
    [s.auditRowValid, a.totalSourceRows],
    [s.auditRowMalformed, a.malformedEntries + a.skippedRows.invalid_level_id + a.skippedRows.invalid_timely_slot + a.skippedRows.duplicate_source],
    [s.auditRowCompletedSrc, a.completedSourceCount],
    [s.auditRowCompletedOrig, a.completedOriginalCount],
    [s.auditRowConflictSrc, a.conflictSourceCount],
    [s.auditRowPriorA, yf.priorYearA],
    [s.auditRowPriorB, yf.priorYearB],
    [s.auditRowTargetA, yf.targetYearA],
    [s.auditRowTargetB, yf.targetYearB],
    [s.auditRowLaterA, yf.laterYearA],
    [s.auditRowLaterB, yf.laterYearB],
    [s.auditRowUndated, a.undatedOriginalCount],
    [s.auditRowUndatedPlat, a.undatedPlatCount],
    [s.auditRowPending, a.pendingReviewCount],
    [s.auditRowK146Fail, a.k146DecodeFailures],
    [s.auditRowBICross, a.biRawNormalEntries],
    [s.auditRowBIPractice, a.biPracticeCount],
  ];

  const biEntries = Object.entries({ ...a.biExcluded, ...a.groupAExcluded })
    .filter(([, n]) => n > 0)
    .map(([code, n]) => [reasonLabel(state.lang, code), n]);

  const bEntries = Object.entries(a.groupBExcluded)
    .filter(([, n]) => n > 0)
    .map(([code, n]) => [reasonLabel(state.lang, code), n]);

  const fileLogRows = (ds.fileLog || []).map((fItem) =>
    el('tr', null,
      el('td', { className: 'mono', text: fItem.name }),
      el('td', { text: formatKindLabel(s, fItem.kind) }),
      el('td', { className: 'mono', text: fItem.size > 0 ? formatBytes(fItem.size) : '—' }),
      el('td', { className: 'mono', text: String(fItem.count ?? 0) }),
      el('td', null,
        el('span', {
          className: `badge ${fItem.status === 'ok' ? 'badge-ok' : fItem.status === 'skipped' ? 'badge-warn' : 'badge-bad'}`,
          text: fItem.status === 'ok' ? 'OK' : errorLabel(state.lang, fItem.reason || fItem.error || fItem.status),
        }),
      ),
    ),
  );

  const pendingPreview = ds.pendingReview.slice(0, 30);
  const undatedPreview = ds.undatedOriginals.slice(0, 30);

  const strictToggle = el('label', { className: `switch-pill${!state.includeCandidates ? ' is-active' : ''}` },
    el('input', {
      type: 'checkbox',
      checked: !state.includeCandidates,
      onChange: (e) => handlers.onToggleStrict(e.target.checked),
    }),
    el('span', { text: s.strictSwitch }),
  );

  const auditPanel = el('details', {
    className: 'audit-details',
    open: state.auditOpen,
    onToggle: (e) => handlers.onToggleAudit(e.target.open),
  },
    el('summary', { className: 'audit-summary' },
      el('span', null, el('span', { className: 'audit-arrow', text: '▸' }), s.auditToggle),
      el('span', {
        className: 'audit-badge',
        text: s.auditSummaryBadge(a.totalSourceRows, a.completedOriginalCount, sum.totalLevels, a.undatedOriginalCount, a.pendingReviewCount),
      }),
    ),
    el('div', { className: 'audit-body' },
      el('div', { className: 'audit-box', style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap' },
        el('span', { className: 'panel-sub', text: s.strictSwitchHint }),
        strictToggle,
      ),
      el('div', { className: 'audit-cols' },
        el('div', { className: 'audit-box' },
          el('h3', { text: s.auditFunnelTitle }),
          buildKvEntries(funnelEntries, s.auditZero),
        ),
        el('div', { className: 'audit-box' },
          el('h3', { text: s.auditGroupATitle }),
          buildKvEntries(biEntries, s.auditZero),
        ),
        el('div', { className: 'audit-box' },
          el('h3', { text: s.auditGroupBTitle }),
          buildKvEntries(bEntries, s.auditZero),
        ),
      ),
      el('div', { className: 'audit-box' },
        el('h3', { text: s.auditFileLogTitle }),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'data-table' },
            el('thead', null,
              el('tr', null,
                el('th', { text: s.fileListColName }),
                el('th', { text: s.fileListColFormat }),
                el('th', { text: s.fileListColSize }),
                el('th', { text: '#' }),
                el('th', { text: s.fileListColStatus }),
              ),
            ),
            el('tbody', null, fileLogRows),
          ),
        ),
      ),
      pendingPreview.length > 0 ? el('div', { className: 'audit-box' },
        el('h3', { text: s.auditPendingListTitle }),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'data-table' },
            el('tbody', null,
              pendingPreview.map((item) =>
                el('tr', null,
                  el('td', { className: 'mono', text: `${item.year} · ${item.sourceKey}` }),
                  el('td', { text: item.name ?? String(item.levelID) }),
                  el('td', null, el('span', { className: 'badge badge-warn', text: reasonLabel(state.lang, item.completionState === 'conflict_k19_only' ? 'conflict_k19_only' : item.completionState === 'conflict_mark_only' ? 'conflict_mark_only' : 'not_completed_in_main') })),
                ),
              ),
            ),
          ),
        ),
      ) : null,
      undatedPreview.length > 0 ? el('div', { className: 'audit-box' },
        el('h3', { text: s.auditUndatedListTitle }),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'data-table' },
            el('tbody', null,
              undatedPreview.map((item) =>
                el('tr', null,
                  el('td', { className: 'mono', text: item.originalKey }),
                  el('td', { text: item.name ?? String(item.levelID) }),
                  el('td', { text: modeLabel(state.lang, item.mode) }),
                  el('td', { className: 'panel-sub', text: item.reasons.map((rc) => reasonLabel(state.lang, rc)).join(' · ') }),
                ),
              ),
            ),
          ),
        ),
      ) : null,
    ),
  );
  container.appendChild(auditPanel);
}
