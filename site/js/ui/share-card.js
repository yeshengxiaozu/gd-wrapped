// Pure-local HTML5 Canvas Share Card PNG generator (1080 x 1260, zero external fonts/assets).
// Designed in Contour drafting-sheet style for crisp sharing in QQ groups / social feeds.

import { sortNotableDemons } from '../core/aggregate.js';
import { diffLabel, t } from '../core/i18n.js';
import { GD_UPDATE_DATES } from '../core/keys.js';
import { el, triggerDownload } from './dom.js';

const CARD_W = 1080;
const CARD_H = 1260;

const PALETTES = {
  light: {
    canvas: '#f3f5f4',
    paper: '#f8fafa',
    paper2: '#e9edec',
    ink: '#14181a',
    ink2: '#38413f',
    muted: '#596562',
    frame: '#14181a',
    hair: '#c9d1ce',
    grid: 'rgba(175, 188, 184, 0.36)',
    needle: '#c2410c',
    needleSoft: '#fbeae2',
    cand: '#2b6472',
    warn: '#8c5a10',
    warnSoft: '#f7eedb',
    cal0: '#e9edec',
    cal1: '#f2c3ad',
    cal2: '#e28a62',
    cal3: '#c2410c',
  },
  dark: {
    canvas: '#0e1419',
    paper: '#151e25',
    paper2: '#1c2831',
    ink: '#dce5ec',
    ink2: '#bcc9d4',
    muted: '#8fa3b3',
    frame: '#4e6c82',
    hair: '#24333f',
    grid: 'rgba(160, 210, 240, 0.05)',
    needle: '#72cfbc',
    needleSoft: '#183637',
    cand: '#d9a05b',
    warn: '#e0b15a',
    warnSoft: '#2e2516',
    cal0: '#1c2831',
    cal1: '#234c49',
    cal2: '#3d8980',
    cal3: '#72cfbc',
  },
};

const DISPLAY_FONT = 'Bahnschrift, "DIN Alternate", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif';
const UI_FONT = '"Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif';

function fitText(ctx, text, maxWidth) {
  const str = String(text ?? '');
  if (ctx.measureText(str).width <= maxWidth) return str;
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(str.slice(0, mid) + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return str.slice(0, Math.max(1, lo)) + '…';
}

function drawPanel(ctx, x, y, w, h, p, strongTop = false) {
  ctx.fillStyle = p.paper;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = p.frame;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  if (strongTop) {
    ctx.fillStyle = p.needle;
    ctx.fillRect(x, y, w, 4);
  }
}

function drawCornerTicks(ctx, x, y, w, h, color) {
  const len = 14;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  // TL
  ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
  // TR
  ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
  // BL
  ctx.moveTo(x, y + h - len); ctx.lineTo(x, y + h); ctx.lineTo(x + len, y + h);
  // BR
  ctx.moveTo(x + w - len, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - len);
  ctx.stroke();
}

export function drawShareCard(canvas, dataset, view, options = {}) {
  const lang = options.lang === 'en' ? 'en' : 'zh';
  const scheme = options.scheme === 'dark' ? 'dark' : 'light';
  const nickname = typeof options.nickname === 'string' ? options.nickname.trim().slice(0, 28) : '';
  const p = PALETTES[scheme];
  const s = t(lang);
  const sum = view.summary;

  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Background + drafting grid
  ctx.fillStyle = p.canvas;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  ctx.strokeStyle = p.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let gx = 0; gx <= CARD_W; gx += 32) {
    ctx.moveTo(gx + 0.5, 0);
    ctx.lineTo(gx + 0.5, CARD_H);
  }
  for (let gy = 0; gy <= CARD_H; gy += 32) {
    ctx.moveTo(0, gy + 0.5);
    ctx.lineTo(CARD_W, gy + 0.5);
  }
  ctx.stroke();

  // Outer neatline
  const pad = 36;
  const innerW = CARD_W - pad * 2;
  ctx.strokeStyle = p.frame;
  ctx.lineWidth = 2;
  ctx.strokeRect(pad + 0.5, pad + 0.5, innerW - 1, CARD_H - pad * 2 - 1);
  drawCornerTicks(ctx, pad - 8, pad - 8, innerW + 16, CARD_H - pad * 2 + 16, p.needle);

  // Header band
  const mx = 64;
  const mw = CARD_W - mx * 2;
  ctx.fillStyle = p.needle;
  ctx.fillRect(mx, 68, 16, 16);

  ctx.fillStyle = p.ink;
  ctx.font = `700 32px ${DISPLAY_FONT}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  const brandLine = lang === 'en' ? `GD WRAPPED · ${view.targetYear}` : `GD 年度回顾 · ${view.targetYear}`;
  ctx.fillText(brandLine, mx + 28, 60);

  if (nickname) {
    ctx.fillStyle = p.muted;
    ctx.font = `600 18px ${UI_FONT}`;
    ctx.fillText(fitText(ctx, nickname, mw - 260), mx + 28, 102);
  } else {
    ctx.fillStyle = p.muted;
    ctx.font = `600 15px ${DISPLAY_FONT}`;
    ctx.fillText(s.cardTagline, mx + 28, 104);
  }

  // Right status pill
  const pillText = dataset.isDemo
    ? s.cardDemoBadge
    : (!view.includeCandidates ? s.scopeStrictTag : 'UTC+8');
  ctx.font = `700 14px ${DISPLAY_FONT}`;
  const pillW = Math.ceil(ctx.measureText(pillText).width) + 28;
  const pillX = mx + mw - pillW;
  const pillY = 66;
  ctx.fillStyle = dataset.isDemo ? p.warnSoft : p.needleSoft;
  ctx.fillRect(pillX, pillY, pillW, 34);
  ctx.strokeStyle = dataset.isDemo ? p.warn : p.needle;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, 33);
  ctx.fillStyle = dataset.isDemo ? p.warn : p.needle;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pillText, pillX + pillW / 2, pillY + 17);

  // Header divider
  ctx.strokeStyle = p.frame;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(mx, 140);
  ctx.lineTo(mx + mw, 140);
  ctx.stroke();

  // 1. Hero KPI block
  const heroY = 166;
  const heroH = 212;
  drawPanel(ctx, mx, heroY, mw, heroH, p, true);

  const splitX = mx + 360;
  ctx.strokeStyle = p.hair;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(splitX + 0.5, heroY + 4);
  ctx.lineTo(splitX + 0.5, heroY + heroH - 1);
  // Horizontal mid split on right 2x2
  const midY = heroY + Math.floor(heroH / 2);
  ctx.moveTo(splitX, midY + 0.5);
  ctx.lineTo(mx + mw, midY + 0.5);
  // Vertical mid split on right 2x2
  const rightMidX = splitX + Math.floor((mx + mw - splitX) / 2);
  ctx.moveTo(rightMidX + 0.5, heroY + 4);
  ctx.lineTo(rightMidX + 0.5, heroY + heroH - 1);
  ctx.stroke();

  // Left hero stat
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = p.muted;
  ctx.font = `700 15px ${UI_FONT}`;
  ctx.fillText(s.kpiLevels, mx + 28, heroY + 26);

  ctx.fillStyle = p.needle;
  ctx.font = `700 104px ${DISPLAY_FONT}`;
  ctx.fillText(sum.totalLevels.toLocaleString(), mx + 26, heroY + 54);

  ctx.fillStyle = p.ink2;
  ctx.font = `500 14px ${UI_FONT}`;
  ctx.fillText(s.cardHeroSub, mx + 28, heroY + 170);

  // Right 2x2 mini KPIs
  const demonPct = sum.totalLevels > 0 ? `${Math.round((sum.demonCount / sum.totalLevels) * 1000) / 10}%` : '0%';
  const modeStr = sum.modes.unknown > 0
    ? `${sum.modes.classic} / ${sum.modes.plat} / ${sum.modes.unknown}`
    : `${sum.modes.classic} / ${sum.modes.plat}`;
  const miniCells = [
    [splitX + 24, heroY + 22, s.cardDemonLabel, sum.demonCount.toLocaleString(), demonPct],
    [rightMidX + 24, heroY + 22, s.kpiDays, sum.recordedDays.toLocaleString(), 'UTC+8'],
    [splitX + 24, midY + 18, sum.modes.unknown > 0 ? s.kpiModes : 'CLASSIC / PLAT', modeStr, ''],
    [rightMidX + 24, midY + 18, s.cardRewardsLabel, `${sum.starsTotal.toLocaleString()}★ / ${sum.moonsTotal.toLocaleString()}☽`, ''],
  ];
  for (const [cx, cy, label, val, sub] of miniCells) {
    ctx.fillStyle = p.muted;
    ctx.font = `700 13px ${UI_FONT}`;
    ctx.fillText(fitText(ctx, label, 240), cx, cy);
    ctx.fillStyle = p.ink;
    const isLong = val.length > 9;
    ctx.font = `700 ${isLong ? 28 : 38}px ${DISPLAY_FONT}`;
    ctx.fillText(fitText(ctx, val, 250), cx, cy + (isLong ? 30 : 24));
    if (sub) {
      ctx.fillStyle = p.muted;
      ctx.font = `600 13px ${DISPLAY_FONT}`;
      ctx.fillText(sub, cx, cy + 68);
    }
  }

  // 2. Monthly bar chart panel
  const mY = 404;
  const mH = 228;
  drawPanel(ctx, mx, mY, mw, mH, p);
  ctx.fillStyle = p.ink;
  ctx.font = `700 16px ${UI_FONT}`;
  ctx.fillText(s.monthlyTitle, mx + 24, mY + 20);

  let peakMonth = sum.byMonth[0];
  for (const mb of sum.byMonth) {
    if (mb.total > peakMonth.total) peakMonth = mb;
  }
  if (peakMonth && peakMonth.total > 0) {
    ctx.textAlign = 'right';
    ctx.fillStyle = p.muted;
    ctx.font = `600 14px ${DISPLAY_FONT}`;
    ctx.fillText(`${s.cardPeakMonth}: ${s.monthNames[peakMonth.month - 1]} (${peakMonth.total})`, mx + mw - 24, mY + 21);
  }

  const plotX = mx + 28;
  const plotW = mw - 56;
  const plotBaseY = mY + mH - 42;
  const plotH = 122;
  const maxMonthVal = Math.max(1, ...sum.byMonth.map((m) => m.total));

  // Subtle horizontal gridlines
  ctx.strokeStyle = p.hair;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plotX, plotBaseY - plotH + 0.5); ctx.lineTo(plotX + plotW, plotBaseY - plotH + 0.5);
  ctx.moveTo(plotX, plotBaseY - Math.floor(plotH / 2) + 0.5); ctx.lineTo(plotX + plotW, plotBaseY - Math.floor(plotH / 2) + 0.5);
  ctx.stroke();
  ctx.strokeStyle = p.frame;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(plotX, plotBaseY + 0.5);
  ctx.lineTo(plotX + plotW, plotBaseY + 0.5);
  ctx.stroke();

  const slotW = plotW / 12;
  const barW = Math.min(48, Math.floor(slotW * 0.62));
  ctx.textAlign = 'center';
  sum.byMonth.forEach((m, idx) => {
    const cx = plotX + idx * slotW + slotW / 2;
    const bh = Math.round((m.total / maxMonthVal) * plotH);
    if (m.total > 0) {
      ctx.save();
      ctx.fillStyle = p.needle;
      if (m.month !== peakMonth.month) ctx.globalAlpha = 0.72;
      ctx.fillRect(Math.round(cx - barW / 2), plotBaseY - bh, barW, bh);
      ctx.restore();
      ctx.fillStyle = p.ink;
      ctx.font = `700 13px ${DISPLAY_FONT}`;
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(m.total), cx, plotBaseY - bh - 5);
    } else {
      ctx.fillStyle = p.muted;
      ctx.font = `500 12px ${DISPLAY_FONT}`;
      ctx.textBaseline = 'bottom';
      ctx.fillText('0', cx, plotBaseY - 4);
    }
    ctx.fillStyle = p.muted;
    ctx.font = `600 13px ${DISPLAY_FONT}`;
    ctx.textBaseline = 'top';
    ctx.fillText(s.monthNames[idx], cx, plotBaseY + 10);
  });

  // 3. Full-year 53-week calendar heatmap panel
  const cY = 656;
  const cH = 202;
  drawPanel(ctx, mx, cY, mw, cH, p);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = p.ink;
  ctx.font = `700 16px ${UI_FONT}`;
  ctx.fillText(s.calendarTitle, mx + 24, cY + 20);

  // Mini ramp legend
  const legSwatches = [p.cal0, p.cal1, p.cal2, p.cal3];
  ctx.textAlign = 'right';
  ctx.fillStyle = p.muted;
  ctx.font = `600 12px ${UI_FONT}`;
  ctx.fillText(s.calLegendHigh, mx + mw - 24, cY + 22);
  let lx = mx + mw - 62;
  for (let i = legSwatches.length - 1; i >= 0; i--) {
    lx -= 16;
    ctx.fillStyle = legSwatches[i];
    ctx.fillRect(lx, cY + 22, 12, 12);
    ctx.strokeStyle = i === 0 ? p.hair : legSwatches[i];
    ctx.lineWidth = 1;
    ctx.strokeRect(lx + 0.5, cY + 22.5, 11, 11);
  }
  ctx.fillStyle = p.muted;
  ctx.fillText(s.calLegendNone, lx - 6, cY + 22);

  // Draw calendar squares
  const isLeap = (view.targetYear % 4 === 0 && view.targetYear % 100 !== 0) || view.targetYear % 400 === 0;
  const totalDays = isLeap ? 366 : 365;
  const jan1Wd = new Date(Date.UTC(view.targetYear, 0, 1)).getUTCDay();
  const weeks = Math.ceil((jan1Wd + totalDays) / 7);
  const cell = 14;
  const gap = 3;
  const step = cell + gap;
  const calW = weeks * step - gap;
  const calStartX = mx + Math.floor((mw - calW) / 2);
  const calStartY = cY + 58;
  const milestones = GD_UPDATE_DATES.filter((u) => u.date.startsWith(`${view.targetYear}-`));
  const milestoneByDate = new Map(milestones.map((u) => [u.date, u]));
  const milestonePositions = [];

  let maxDay = 1;
  for (const d of Object.values(sum.calendarDays)) {
    if (d.total > maxDay) maxDay = d.total;
  }

  let prevMonth = -1;
  ctx.textAlign = 'left';
  ctx.font = `600 11px ${DISPLAY_FONT}`;
  for (let i = 0; i < totalDays; i++) {
    const dt = new Date(Date.UTC(view.targetYear, 0, 1 + i));
    const mo = dt.getUTCMonth() + 1;
    const da = dt.getUTCDate();
    const dateStr = `${view.targetYear}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    const slot = jan1Wd + i;
    const col = Math.floor(slot / 7);
    const row = slot % 7;
    const sx = calStartX + col * step;
    const sy = calStartY + row * step;

    if (mo !== prevMonth) {
      prevMonth = mo;
      ctx.fillStyle = p.muted;
      ctx.fillText(String(mo), sx, calStartY - 16);
    }

    const info = sum.calendarDays[dateStr];
    const milestone = milestoneByDate.get(dateStr) || null;
    if (milestone) {
      milestonePositions.push({ sx, sy, milestone });
    }
    let fill = p.cal0;
    let stroke = p.hair;
    if (info) {
      const ratio = info.total / maxDay;
      if (ratio > 0.6) { fill = p.cal3; stroke = p.cal3; }
      else if (ratio > 0.25) { fill = p.cal2; stroke = p.cal2; }
      else { fill = p.cal1; stroke = p.cal2; }
    }
    ctx.fillStyle = fill;
    ctx.fillRect(sx, sy, cell, cell);
    ctx.strokeStyle = milestone ? p.warn : stroke;
    ctx.lineWidth = milestone ? 2.2 : 0.8;
    ctx.strokeRect(sx + (milestone ? 0 : 0.4), sy + (milestone ? 0 : 0.4), cell - (milestone ? 0 : 0.8), cell - (milestone ? 0 : 0.8));
  }

  // Draw GD update milestone ticks & version labels below heatmap columns
  const gridBottom = calStartY + 7 * step - gap;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `700 11px ${DISPLAY_FONT}`;
  for (const pos of milestonePositions) {
    const cx = pos.sx + cell / 2;
    ctx.strokeStyle = p.warn;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, gridBottom + 2);
    ctx.lineTo(cx, gridBottom + 7);
    ctx.stroke();
    ctx.fillStyle = p.warn;
    ctx.fillText(pos.milestone.version, cx, gridBottom + 9);
  }

  // 4. Highlights 2x2 grid
  const hY = 882;
  const cardGap = 16;
  const cardW = Math.floor((mw - cardGap) / 2);
  const cardH = 122;
  const hl = sum.highlights;

  // Card A: Notable Demons
  drawPanel(ctx, mx, hY, cardW, cardH, p);
  ctx.textAlign = 'left';
  ctx.fillStyle = p.muted;
  ctx.font = `700 13px ${UI_FONT}`;
  const notableRows = sortNotableDemons(view, options.notableSort || 'date');
  const cardATitle = notableRows.length > 0
    ? `${s.hlNotables(hl.notableLabel)} (${notableRows.length})`
    : s.hlNotables(hl.notableLabel);
  ctx.fillText(cardATitle, mx + 20, hY + 18);
  if (notableRows.length > 0) {
    notableRows.slice(0, 2).forEach((rec, i) => {
      const ry = hY + 46 + i * 32;
      const diffShort = rec.demonDiff ? diffLabel(lang, rec.demonDiff).replace(' Demon', '') : '';
      let rightLabel = diffShort || rec.date;
      if (rec.attempts !== null) {
        const attStr = `${rec.attempts.toLocaleString()} att`;
        rightLabel = hl.notableLabel === 'extreme' ? attStr : `${attStr}${diffShort ? ` · ${diffShort}` : ''}`;
      }
      ctx.fillStyle = p.ink;
      ctx.font = `700 18px ${UI_FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText(fitText(ctx, rec.name ?? String(rec.levelID), cardW - 190), mx + 20, ry);
      ctx.fillStyle = p.muted;
      ctx.font = `600 12px ${DISPLAY_FONT}`;
      ctx.textAlign = 'right';
      ctx.fillText(rightLabel, mx + cardW - 20, ry + 4);
    });
  } else {
    ctx.fillStyle = p.muted;
    ctx.font = `500 16px ${UI_FONT}`;
    ctx.fillText(s.hlNoData, mx + 20, hY + 54);
  }

  // Card B: Peak Day
  const rx = mx + cardW + cardGap;
  drawPanel(ctx, rx, hY, cardW, cardH, p);
  ctx.textAlign = 'left';
  ctx.fillStyle = p.muted;
  ctx.font = `700 13px ${UI_FONT}`;
  ctx.fillText(s.hlPeakDays, rx + 20, hY + 18);
  if (sum.peakDays.length > 0) {
    const top = sum.peakDays[0];
    ctx.fillStyle = p.needle;
    ctx.font = `700 32px ${DISPLAY_FONT}`;
    ctx.fillText(s.hlLevelCount(top.total), rx + 20, hY + 44);
    ctx.fillStyle = p.ink2;
    ctx.font = `600 15px ${DISPLAY_FONT}`;
    ctx.fillText(top.date, rx + 20, hY + 86);
    if (sum.peakDays[1]) {
      ctx.textAlign = 'right';
      ctx.fillStyle = p.muted;
      ctx.font = `600 13px ${DISPLAY_FONT}`;
      ctx.fillText(`#2 ${sum.peakDays[1].date} (${sum.peakDays[1].total})`, rx + cardW - 20, hY + 88);
    }
  } else {
    ctx.fillStyle = p.muted;
    ctx.font = `500 16px ${UI_FONT}`;
    ctx.fillText(s.hlNoData, rx + 20, hY + 54);
  }

  // Card C: Earliest record
  const hY2 = hY + cardH + cardGap;
  drawPanel(ctx, mx, hY2, cardW, 102, p);
  ctx.textAlign = 'left';
  ctx.fillStyle = p.muted;
  ctx.font = `700 13px ${UI_FONT}`;
  ctx.fillText(s.hlFirst, mx + 20, hY2 + 16);
  if (hl.firstRecord) {
    ctx.fillStyle = p.ink;
    ctx.font = `700 20px ${UI_FONT}`;
    ctx.fillText(fitText(ctx, hl.firstRecord.name ?? String(hl.firstRecord.levelID), cardW - 40), mx + 20, hY2 + 42);
    ctx.fillStyle = p.muted;
    ctx.font = `600 13px ${DISPLAY_FONT}`;
    ctx.fillText(hl.firstRecord.date, mx + 20, hY2 + 72);
  } else {
    ctx.fillStyle = p.muted;
    ctx.font = `500 15px ${UI_FONT}`;
    ctx.fillText(s.hlNoData, mx + 20, hY2 + 46);
  }

  // Card D: Latest record
  drawPanel(ctx, rx, hY2, cardW, 102, p);
  ctx.textAlign = 'left';
  ctx.fillStyle = p.muted;
  ctx.font = `700 13px ${UI_FONT}`;
  ctx.fillText(s.hlLast, rx + 20, hY2 + 16);
  if (hl.lastRecord) {
    ctx.fillStyle = p.ink;
    ctx.font = `700 20px ${UI_FONT}`;
    ctx.fillText(fitText(ctx, hl.lastRecord.name ?? String(hl.lastRecord.levelID), cardW - 40), rx + 20, hY2 + 42);
    ctx.fillStyle = p.muted;
    ctx.font = `600 13px ${DISPLAY_FONT}`;
    ctx.fillText(hl.lastRecord.date, rx + 20, hY2 + 72);
  } else {
    ctx.fillStyle = p.muted;
    ctx.font = `500 15px ${UI_FONT}`;
    ctx.fillText(s.hlNoData, rx + 20, hY2 + 46);
  }

  // Subtle gap note if present
  let footLineY = 1170;
  if (view.dataGaps && view.dataGaps.length > 0) {
    ctx.textAlign = 'center';
    ctx.fillStyle = p.warn;
    ctx.font = `600 13px ${UI_FONT}`;
    ctx.fillText(s.cardGapNote, CARD_W / 2, 1142);
    footLineY = 1172;
  }

  // Footer
  ctx.strokeStyle = p.hair;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(mx, footLineY);
  ctx.lineTo(mx + mw, footLineY);
  ctx.stroke();

  ctx.textBaseline = 'top';
  ctx.font = `500 12px ${UI_FONT}`;
  ctx.fillStyle = p.muted;
  ctx.textAlign = 'left';
  ctx.fillText(s.cardFooterLeft, mx, footLineY + 14);
  ctx.textAlign = 'right';
  ctx.font = `600 12px ${DISPLAY_FONT}`;
  ctx.fillText('gd-wrapped.pages.dev', mx + mw, footLineY + 14);
}

export function renderShareCardModal(state, view, handlers) {
  const s = t(state.lang);
  const canvas = el('canvas', { className: 'share-canvas', 'aria-label': s.shareCardTitle });

  const redraw = () => {
    drawShareCard(canvas, state.dataset, view, {
      lang: state.lang,
      scheme: state.shareCardScheme,
      nickname: state.shareCardName,
      notableSort: state.notableSort,
    });
  };

  const nameInput = el('input', {
    type: 'text',
    className: 'share-name-input',
    maxlength: '28',
    placeholder: s.shareCardNamePh,
    value: state.shareCardName,
    onInput: (e) => {
      state.shareCardName = e.target.value;
      redraw();
    },
  });

  const copyBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary btn-sm',
    text: s.shareCardCopy,
    onClick: () => {
      canvas.toBlob(async (blob) => {
        if (!blob) {
          handlers.onNotify(s.shareCardCopyFail);
          return;
        }
        try {
          if (navigator.clipboard && typeof window.ClipboardItem === 'function') {
            await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
            handlers.onNotify(s.shareCardCopied);
            return;
          }
        } catch {
          // Fall through to helpful notice
        }
        handlers.onNotify(s.shareCardCopyFail);
      }, 'image/png');
    },
  });

  const saveBtn = el('button', {
    type: 'button',
    className: 'btn btn-sm',
    text: s.shareCardSave,
    onClick: () => {
      canvas.toBlob((blob) => {
        if (!blob) return;
        const fname = `gd-wrapped-${view.targetYear}-card.png`;
        triggerDownload(fname, blob, 'image/png');
        handlers.onNotify(s.exportDone(fname));
      }, 'image/png');
    },
  });

  const modal = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': s.shareCardTitle,
    onClick: (e) => {
      if (e.target === modal) handlers.onCloseShareCard();
    },
  },
    el('div', { className: 'modal-box share-modal' },
      el('div', { className: 'modal-head' },
        el('div', null,
          el('h2', { className: 'panel-title', text: s.shareCardTitle }),
          el('p', { className: 'panel-sub', text: s.shareCardSub }),
        ),
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          onClick: handlers.onCloseShareCard,
          text: s.closeBtn,
        }),
      ),
      el('div', { className: 'share-controls' },
        el('label', { className: 'ctrl-group', style: 'flex:1 1 200px' },
          el('span', { className: 'ctrl-label', text: s.shareCardNameLabel }),
          nameInput,
        ),
        el('div', { className: 'ctrl-group' },
          el('button', {
            type: 'button',
            className: `btn btn-sm${state.shareCardScheme === 'light' ? ' btn-primary' : ''}`,
            onClick: () => handlers.onShareCardScheme('light'),
            text: s.schemeLight,
          }),
          el('button', {
            type: 'button',
            className: `btn btn-sm${state.shareCardScheme === 'dark' ? ' btn-primary' : ''}`,
            onClick: () => handlers.onShareCardScheme('dark'),
            text: s.schemeDark,
          }),
        ),
      ),
      el('div', { className: 'share-preview' }, canvas),
      el('div', { className: 'modal-foot' },
        el('span', { className: 'panel-sub', text: s.shareCardLocalNote }),
        el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
          saveBtn,
          copyBtn,
        ),
      ),
    ),
  );

  redraw();
  return modal;
}
