// Inline Contour-style SVG visualizations (zero chart libraries).
// Unified solid bars & clean intensity calendar — zero dashed/hatched styling.

import { t } from '../core/i18n.js';
import { GD_UPDATE_DATES } from '../core/keys.js';
import { svgEl } from './dom.js';

/**
 * Render interactive 12-month bar chart with unified solid bars.
 */
export function buildMonthlyChart({ byMonth, selectedMonth, lang, onSelectMonth }) {
  const s = t(lang);
  const width = 660;
  const height = 216;
  const padL = 38;
  const padR = 14;
  const padT = 20;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const rawMax = Math.max(1, ...byMonth.map((m) => m.total));
  const tickStep = rawMax <= 10 ? 2 : rawMax <= 40 ? 10 : rawMax <= 100 ? 25 : rawMax <= 250 ? 50 : Math.ceil(rawMax / 4 / 50) * 50;
  const yMax = Math.max(tickStep, Math.ceil(rawMax / tickStep) * tickStep);

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': s.monthlyTitle,
  });

  // Horizontal gridlines & Y ticks
  for (let v = 0; v <= yMax; v += tickStep) {
    const y = padT + plotH - (v / yMax) * plotH;
    svg.appendChild(svgEl('line', {
      x1: padL,
      y1: y,
      x2: width - padR,
      y2: y,
      stroke: v === 0 ? 'var(--frame-strong)' : 'var(--hair)',
      'stroke-width': v === 0 ? '1.5' : '1',
    }));
    svg.appendChild(svgEl('text', {
      x: padL - 8,
      y: y + 4,
      'text-anchor': 'end',
      fill: 'var(--muted)',
      'font-size': '10',
      'font-family': 'var(--display)',
    }, String(v)));
  }

  const slotW = plotW / 12;
  const barW = Math.min(34, slotW * 0.68);

  byMonth.forEach((m, idx) => {
    const slotX = padL + idx * slotW;
    const barX = slotX + (slotW - barW) / 2;
    const isSelected = Number(selectedMonth) === m.month;
    const h = (m.total / yMax) * plotH;
    const baseY = padT + plotH;

    const tip = `${s.monthNames[idx]}: ${m.total}`;

    const g = svgEl('g', {
      class: 'bar-hit',
      role: 'button',
      tabindex: '0',
      'aria-label': tip,
      onClick: () => onSelectMonth(isSelected ? '' : String(m.month)),
      onKeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectMonth(isSelected ? '' : String(m.month));
        }
      },
    },
      svgEl('title', null, tip),
      svgEl('rect', {
        class: 'bar-bg',
        x: slotX + 1,
        y: padT,
        width: slotW - 2,
        height: plotH,
        fill: isSelected ? 'var(--needle-soft)' : 'transparent',
      }),
    );

    if (m.total === 0) {
      g.appendChild(svgEl('text', {
        x: barX + barW / 2,
        y: baseY - 6,
        'text-anchor': 'middle',
        fill: 'var(--muted)',
        'font-size': '10',
        'font-family': 'var(--display)',
      }, '0'));
    } else {
      g.appendChild(svgEl('rect', {
        x: barX,
        y: baseY - h,
        width: barW,
        height: h,
        fill: 'var(--needle)',
      }));
      g.appendChild(svgEl('text', {
        x: barX + barW / 2,
        y: Math.max(12, baseY - h - 5),
        'text-anchor': 'middle',
        fill: isSelected ? 'var(--needle)' : 'var(--ink)',
        'font-size': '10',
        'font-weight': '600',
        'font-family': 'var(--display)',
      }, String(m.total)));
    }

    // X label
    g.appendChild(svgEl('text', {
      x: slotX + slotW / 2,
      y: height - 12,
      'text-anchor': 'middle',
      fill: isSelected ? 'var(--needle)' : 'var(--muted)',
      'font-size': '11',
      'font-weight': isSelected ? '700' : '500',
      'font-family': 'var(--display)',
    }, s.monthNames[idx]));

    svg.appendChild(g);
  });

  return svg;
}

/**
 * Render full-year UTC+8 calendar grid (53 columns x 7 rows) with unified solid intensity cells.
 */
export function buildCalendarChart({ year, calendarDays, selectedDate, lang, onSelectDate }) {
  const s = t(lang);
  const cell = 11;
  const gap = 2;
  const step = cell + gap;
  const padL = 24;
  const padT = 18;

  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const totalDays = isLeap ? 366 : 365;
  const jan1Weekday = new Date(Date.UTC(year, 0, 1)).getUTCDay();
  const weeks = Math.ceil((jan1Weekday + totalDays) / 7);

  const milestones = GD_UPDATE_DATES.filter((u) => u.date.startsWith(`${year}-`));
  const milestoneByDate = new Map(milestones.map((u) => [u.date, u]));
  const milestonePositions = [];
  const padB = milestones.length > 0 ? 20 : 6;

  const width = padL + weeks * step + 6;
  const height = padT + 7 * step + padB;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'cal-svg',
    role: 'img',
    'aria-label': s.calendarTitle,
  });

  // Weekday labels
  [1, 3, 5].forEach((wd) => {
    svg.appendChild(svgEl('text', {
      x: padL - 6,
      y: padT + wd * step + cell - 2,
      'text-anchor': 'end',
      fill: 'var(--muted)',
      'font-size': '9',
      'font-family': 'var(--display)',
    }, s.calWeekdays[wd]));
  });

  let maxDay = 1;
  for (const d of Object.values(calendarDays)) {
    if (d.total > maxDay) maxDay = d.total;
  }

  let prevMonth = -1;
  for (let i = 0; i < totalDays; i++) {
    const dt = new Date(Date.UTC(year, 0, 1 + i));
    const m = dt.getUTCMonth() + 1;
    const day = dt.getUTCDate();
    const dateStr = `${year}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const slot = jan1Weekday + i;
    const col = Math.floor(slot / 7);
    const row = slot % 7;
    const x = padL + col * step;
    const y = padT + row * step;

    if (m !== prevMonth) {
      prevMonth = m;
      svg.appendChild(svgEl('text', {
        x,
        y: padT - 5,
        fill: 'var(--muted)',
        'font-size': '9',
        'font-family': 'var(--display)',
      }, String(m)));
    }

    const info = calendarDays[dateStr];
    const isSelected = selectedDate === dateStr;
    const milestone = milestoneByDate.get(dateStr) || null;
    if (milestone) {
      milestonePositions.push({ x, y, col, row, milestone });
    }
    let fill = 'var(--cal-0)';
    let stroke = 'var(--hair)';

    if (info) {
      const ratio = info.total / maxDay;
      if (ratio > 0.6) {
        fill = 'var(--cal-3)';
        stroke = 'var(--cal-3)';
      } else if (ratio > 0.25) {
        fill = 'var(--cal-2)';
        stroke = 'var(--cal-2)';
      } else {
        fill = 'var(--cal-1)';
        stroke = 'var(--cal-2)';
      }
    }

    const baseTip = info
      ? `${dateStr}: ${s.hlLevelCount(info.total)}`
      : `${dateStr}: ${s.calLegendNone}`;
    const tip = milestone ? `${dateStr} (GD ${milestone.version}) · ${info ? s.hlLevelCount(info.total) : s.calLegendNone}` : baseTip;

    const rect = svgEl('rect', {
      x,
      y,
      width: cell,
      height: cell,
      fill,
      stroke: isSelected ? 'var(--ink)' : milestone ? 'var(--warn)' : stroke,
      'stroke-width': isSelected ? '2' : milestone ? '1.8' : '0.6',
      class: `cal-day${isSelected ? ' is-selected' : ''}`,
    }, svgEl('title', null, tip));

    if (info) {
      rect.addEventListener('click', () => onSelectDate(isSelected ? '' : dateStr));
    }
    svg.appendChild(rect);
  }

  // Draw GD update milestone pins & labels cleanly below the heatmap columns
  for (const pos of milestonePositions) {
    const cx = pos.x + cell / 2;
    const gridBottom = padT + 7 * step - gap;
    svg.appendChild(svgEl('line', {
      x1: cx,
      y1: gridBottom + 2,
      x2: cx,
      y2: gridBottom + 6,
      stroke: 'var(--warn)',
      'stroke-width': '1.5',
    }));
    svg.appendChild(svgEl('text', {
      x: cx,
      y: gridBottom + 15,
      'text-anchor': 'middle',
      fill: 'var(--warn)',
      'font-size': '9',
      'font-weight': '700',
      'font-family': 'var(--display)',
    }, pos.milestone.version));
  }

  return svg;
}
