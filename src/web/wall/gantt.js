// 甘特排布包（进入调度墙后才被 wall-entry 动态 import）。
// 三条路径共用同一份排班模型与 packLanes 约束：
//   grid    路径一：声明式容器查询 + 预设分钟网格轨道，碰撞由网格自动换行使其不可能叠压；
//   dynamic 路径二：单个 ResizeObserver 集中测量可用宽度，rAF 单帧批量写几何 + 精确泳道着色；
//   legacy  旧系统重演：写死列宽 + 读写交错强排，刻意复现叠压/横溢/跳动，仅作验收对照。

import { computePixelGeometry, packLanes } from '/shared/layout.js';
import { minToHHMM } from '/shared/format.js';
import { findTrip } from '/shared/schedule-model.js';
import { escHtml } from '../assets/api.js';

const MINUTE_COLUMNS = 1140; // 05:00–24:00，1 分钟一条预设轨道
const ROW_H = 20;
const ROW_GAP = 3;
const LEGACY_PX_PER_MIN = 3; // 旧系统写死的列宽
const LEGACY_LABEL_W = 120;

function hourTicks(schedule) {
  const startH = schedule.dayStartMin / 60;
  const endH = schedule.dayEndMin / 60;
  const span = schedule.dayEndMin - schedule.dayStartMin;
  const lines = [];
  const labels = [];
  for (let h = startH; h <= endH; h++) {
    const pct = ((h * 60 - schedule.dayStartMin) / span) * 100;
    const edge = h === startH ? ' tick-edge-start' : h === endH ? ' tick-edge-end' : '';
    lines.push(`<div class="hour-line ${h % 3 === 0 ? 'hour-major' : ''}" style="left:${pct.toFixed(3)}%"></div>`);
    labels.push(
      `<span class="tick tick-${h % 2 ? 'odd' : 'even'} ${h % 3 === 0 ? 'tick-3' : ''}${edge}" style="left:${pct.toFixed(3)}%">${h}:00</span>`,
    );
  }
  return { lines: `<div class="grid-lines" aria-hidden="true">${lines.join('')}</div>`, labels: labels.join('') };
}

function controlPill(route) {
  const c = route.trafficControl;
  if (c && c.active) {
    return `<span class="pill pill-bad" title="${escHtml(c.segment || '')}｜${escHtml(c.reason)}">管制</span>`;
  }
  return `<span class="pill pill-ok" title="沿线无交通管制">畅通</span>`;
}

function routeBlock(route, schedule, mode) {
  const lanePack = packLanes(route.trips.map((t) => ({ id: t.id, start: t.depMin, end: t.endMin })));
  const laneCount = lanePack.laneCount;
  let trackInner = '';
  if (mode === 'grid') {
    trackInner = route.trips.map((t) => {
      const c0 = Math.max(0, t.depMin - schedule.dayStartMin);
      const c1 = Math.min(MINUTE_COLUMNS, t.endMin - schedule.dayStartMin);
      return `<button type="button" class="bar bar-grid" data-trip-id="${escHtml(t.id)}" data-route-id="${escHtml(route.routeId)}"
        style="--rc:${route.palette};--dir:${t.dir};grid-column:${c0 + 1} / ${c1 + 1}"
        title="${escHtml(route.code)} ${minToHHMM(t.depMin)}–${minToHHMM(t.endMin)}｜${t.id}｜载客 ${t.loadPct}%">
        <span class="bar-label">${minToHHMM(t.depMin)}</span></button>`;
    }).join('');
    return `
      <section class="route-block" data-route-id="${escHtml(route.routeId)}">
        <div class="route-row">
          <div class="lane-label" style="--rc:${route.palette}">
            <button type="button" class="lane-chip ${/[一-龥]/.test(route.code) ? 'text-chip' : ''}" data-toggle-sheet="${escHtml(route.routeId)}"
              title="展开 ${escHtml(route.name)} 全部车次">${escHtml(route.code)}</button>
            <span class="lane-meta">
              <span class="lane-name">${escHtml(route.name)}</span>
              <span class="lane-sub">${escHtml(route.kind)} · ${route.tripCount}班 · 峰值${laneCount}道</span>
            </span>
            <span class="lane-state">${controlPill(route)}</span>
          </div>
          <div class="lane-track grid-engine" data-track="${escHtml(route.routeId)}" style="--minutes:${MINUTE_COLUMNS}">
            ${trackInner}
            ${hourTicks(schedule).lines}
          </div>
        </div>
        ${tripSheet(route)}
      </section>`;
  }

  if (mode === 'dynamic') {
    trackInner = route.trips.map((t) => `
      <button type="button" class="bar bar-dyn" data-trip-id="${escHtml(t.id)}" data-route-id="${escHtml(route.routeId)}"
        style="--rc:${route.palette};--dir:${t.dir}"
        title="${escHtml(route.code)} ${minToHHMM(t.depMin)}–${minToHHMM(t.endMin)}｜${t.id}｜载客 ${t.loadPct}%">
        <span class="bar-label">${minToHHMM(t.depMin)}</span></button>`).join('');
    return `
      <section class="route-block" data-route-id="${escHtml(route.routeId)}">
        <div class="route-row">
          <div class="lane-label" style="--rc:${route.palette}">
            <button type="button" class="lane-chip ${/[一-龥]/.test(route.code) ? 'text-chip' : ''}" data-toggle-sheet="${escHtml(route.routeId)}"
              title="展开 ${escHtml(route.name)} 全部车次">${escHtml(route.code)}</button>
            <span class="lane-meta">
              <span class="lane-name">${escHtml(route.name)}</span>
              <span class="lane-sub">${escHtml(route.kind)} · ${route.tripCount}班 · 精排${laneCount}道</span>
            </span>
            <span class="lane-state">${controlPill(route)}</span>
          </div>
          <div class="lane-track dyn-engine" data-track="${escHtml(route.routeId)}">
            ${trackInner}
            ${hourTicks(schedule).lines}
          </div>
        </div>
        ${tripSheet(route)}
      </section>`;
  }

  // legacy：固定像素画布 + 固定泳道 top，初始（设计宽度）自洽。
  const canvasHeight = laneCount * (ROW_H + ROW_GAP) + 8;
  const bars = route.trips.map((t) => {
    const lane = lanePack.assignment.get(t.id);
    const x = (t.depMin - schedule.dayStartMin) * LEGACY_PX_PER_MIN;
    const w = t.durMin * LEGACY_PX_PER_MIN;
    const y = lane * (ROW_H + ROW_GAP);
    return `<button type="button" class="bar bar-legacy" data-trip-id="${escHtml(t.id)}" data-route-id="${escHtml(route.routeId)}"
      data-offset-min="${t.depMin - schedule.dayStartMin}" data-dur-min="${t.durMin}" data-y="${y}"
      style="--rc:${route.palette};--dir:${t.dir};left:${x}px;top:${y}px;width:${w}px;height:${ROW_H}px"
      title="${escHtml(t.id)}">
      <span class="bar-label">${minToHHMM(t.depMin)}</span></button>`;
  }).join('');
  return `
    <section class="route-block" data-route-id="${escHtml(route.routeId)}">
      <div class="route-row">
        <div class="lane-label" style="--rc:${route.palette}">
          <span class="lane-chip ${/[一-龥]/.test(route.code) ? 'text-chip' : ''}">${escHtml(route.code)}</span>
          <span class="lane-meta">
            <span class="lane-name">${escHtml(route.name)}</span>
            <span class="lane-sub">${escHtml(route.kind)} · ${route.tripCount}班（定宽 ${LEGACY_PX_PER_MIN}px/分）</span>
          </span>
        </div>
        <div class="lane-track legacy-track" data-track="${escHtml(route.routeId)}">
          <div class="legacy-canvas" style="height:${canvasHeight}px">
            ${bars}
            ${hourTicks(schedule).lines}
          </div>
        </div>
      </div>
      ${tripSheet(route)}
    </section>`;
}

function tripSheet(route) {
  return `
    <div class="trip-sheet" id="sheet-${escHtml(route.routeId)}" hidden>
      <div class="sheet-head">${escHtml(route.name)} · 全部 ${route.tripCount} 趟（点击任一班次色块/条目下发临调）</div>
      <div class="sheet-list">
        ${route.trips.map((t) => `
          <button type="button" class="sheet-trip" data-trip-id="${escHtml(t.id)}" data-route-id="${escHtml(route.routeId)}">
            <span class="num">${minToHHMM(t.depMin)}</span>
            <span class="num" style="color:var(--text-dim)">→ ${minToHHMM(t.endMin)}</span>
            <span class="sheet-tag">${t.dir ? '下行' : route.loop ? '环线' : '上行'}</span>
            <span class="sheet-go">临调</span>
          </button>`).join('')}
      </div>
    </div>`;
}

function ganttTemplate(schedule, mode) {
  const ticks = hourTicks(schedule);
  return `
  <div class="gantt" data-mode="${mode}">
    <div class="axis-row">
      <div class="axis-corner">线路 <em>/ 时间轴（${minToHHMM(schedule.dayStartMin)}–${minToHHMM(schedule.dayEndMin)}）</em></div>
      <div class="axis-track" id="axis-track">${ticks.labels}</div>
    </div>
    ${schedule.routes.map((r) => routeBlock(r, schedule, mode)).join('')}
  </div>`;
}

function capSamples(arr, n = 240) {
  if (arr.length > n) arr.splice(0, arr.length - n);
}

/** 路径二渲染器：集中测量一次可用宽度，批量写全部几何。 */
function createDynamicRenderer(root, schedule, metrics) {
  const span = schedule.dayEndMin - schedule.dayStartMin;
  const trackEls = [...root.querySelectorAll('.lane-track.dyn-engine')];
  const barEls = new Map();
  root.querySelectorAll('.bar-dyn').forEach((el) => barEls.set(el.dataset.tripId, el));
  const routeById = new Map(schedule.routes.map((r) => [r.routeId, r]));
  let raf = 0;

  function relayout({ fromResize = false } = {}) {
    const t0 = performance.now();
    // 集中测算：所有轨道同属一个两列网格，宽度一致，只测首个轨道。
    const width = trackEls[0]?.clientWidth ?? 0;
    for (const trackEl of trackEls) {
      const route = routeById.get(trackEl.dataset.track);
      if (!route) continue;
      // 坐标以“日起点”为 0；跨零点收班车在轴端钳制，绝不推出轨道。
      const offsetTrips = route.trips.map((t) => ({ ...t, depMin: Math.max(0, t.depMin - schedule.dayStartMin) }));
      const geo = computePixelGeometry(offsetTrips, width, span, { rowH: ROW_H, gap: ROW_GAP });
      trackEl.style.height = `${geo.trackHeight + 14}px`; // 上下各 7px 内边距
      for (const t of route.trips) {
        const rc = geo.rects.get(t.id);
        const el = barEls.get(t.id);
        if (!el || !rc) continue;
        el.style.left = `${Math.min(rc.x, Math.max(0, width - 1))}px`;
        el.style.top = `${rc.y + 7}px`;
        el.style.width = `${rc.w}px`;
        el.style.height = `${rc.h}px`;
      }
    }
    void root.getBoundingClientRect(); // 一次性刷新布局，计入重排成本
    const dt = performance.now() - t0;
    metrics.samples.push(Number(dt.toFixed(3)));
    capSamples(metrics.samples);
    if (fromResize) { metrics.resizeSamples.push(Number(dt.toFixed(3))); capSamples(metrics.resizeSamples); }
    metrics.lastRelayoutAt = performance.now();
    metrics.tick += 1;
  }

  const ro = new ResizeObserver(() => {
    metrics.resizeTick += 1;
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; relayout({ fromResize: true }); });
  });
  const axis = root.querySelector('#axis-track');
  if (axis) ro.observe(axis);
  relayout(); // 首帧同步落位，避免首帧闪烁/错位
  return {
    relayout: (opts) => relayout(opts),
    destroy() { ro.disconnect(); if (raf) cancelAnimationFrame(raf); },
  };
}

/** 路径一渲染器：resize 全部由容器查询 + 网格轨道完成，JS 零几何重算。 */
function createGridRenderer(root, metrics) {
  const ro = new ResizeObserver(() => { metrics.resizeTick += 1; });
  ro.observe(root.querySelector('.gantt'));
  metrics.lastRelayoutAt = performance.now();
  return { relayout() { metrics.tick += 1; }, destroy() { ro.disconnect(); } };
}

/** 旧系统重演渲染器：窗口 resize 即全量交错读写重算（含刻意缺陷）。 */
function createLegacyRenderer(root, schedule, metrics) {
  const span = schedule.dayEndMin - schedule.dayStartMin;
  const records = [...root.querySelectorAll('.bar-legacy')].map((el) => ({
    el,
    offsetMin: Number(el.dataset.offsetMin),
    durMin: Number(el.dataset.durMin),
    y: Number(el.dataset.y),
  }));

  function relayout() {
    const t0 = performance.now();
    const gantt = root.querySelector('.gantt');
    // 旧团队“临场补救”：用当前视口宽度反推尺度写 left，却仍沿用写死的列宽写 width。
    const avail = gantt.clientWidth - 28 /*gantt padding*/ - LEGACY_LABEL_W - 10 /*gap*/;
    const scale = avail / span;
    for (const rec of records) {
      void rec.el.getBoundingClientRect(); // 读：强制同步布局（读写交错根源）
      rec.el.style.left = `${(rec.offsetMin * scale).toFixed(1)}px`; // 写：坐标随窗口重算
      rec.el.style.width = `${rec.durMin * LEGACY_PX_PER_MIN}px`;    // 写：列宽依然写死
      void rec.el.offsetHeight;                                      // 读：再次强制布局
      rec.el.style.top = `${rec.y}px`;
    }
    const dt = performance.now() - t0;
    metrics.legacySamples.push(Number(dt.toFixed(3)));
    capSamples(metrics.legacySamples);
    metrics.lastRelayoutAt = performance.now();
    metrics.tick += 1;
    metrics.resizeTick += 1;
  }

  window.addEventListener('resize', relayout);
  return { relayout, destroy() { window.removeEventListener('resize', relayout); } };
}

export function createWall(root, options) {
  const { schedule: initialSchedule, config, mode: initialMode = 'grid', onTripSelect } = options;
  let schedule = initialSchedule;
  let mode = initialMode === 'legacy' || initialMode === 'dynamic' ? initialMode : 'grid';
  let renderer = null;
  let selectedTripId = null;
  const metrics = {
    mode,
    samples: [],          // dynamic 单帧批量重排耗时 ms（含首次落位）
    resizeSamples: [],    // 仅视口变化驱动的重排耗时 ms（P90 验收口径）
    legacySamples: [],    // legacy 交错重排耗时 ms
    tick: 0,              // 实际重排完成次数
    resizeTick: 0,        // 尺寸变化信号次数（验收同步用）
    lastRelayoutAt: 0,
    barCount: schedule.routes.reduce((n, r) => n + r.tripCount, 0),
    routeCount: schedule.routes.length,
  };

  const appEl = document.getElementById('wall-app');
  if (appEl) appEl.dataset.mode = mode;

  function render() {
    root.innerHTML = ganttTemplate(schedule, mode);
    if (mode === 'dynamic') renderer = createDynamicRenderer(root, schedule, metrics);
    else if (mode === 'legacy') renderer = createLegacyRenderer(root, schedule, metrics);
    else renderer = createGridRenderer(root, metrics);
  }

  function markSelected(tripId) {
    selectedTripId = tripId;
    root.querySelectorAll('[data-trip-id]').forEach((el) => {
      el.classList.toggle('selected', el.dataset.tripId === tripId && el.classList.contains('bar'));
    });
  }

  root.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-toggle-sheet]');
    if (chip) {
      const sheet = document.getElementById(`sheet-${chip.dataset.toggleSheet}`);
      if (sheet) sheet.hidden = !sheet.hidden;
      return;
    }
    const tripEl = event.target.closest('[data-trip-id]');
    if (!tripEl || !root.contains(tripEl)) return;
    const found = findTrip(schedule, tripEl.dataset.tripId);
    if (!found) return;
    markSelected(found.trip.id);
    onTripSelect?.(found.trip, found.route, tripEl);
  });

  function setMode(next) {
    if (next === mode) return;
    renderer?.destroy?.();
    mode = next;
    metrics.mode = next;
    if (appEl) appEl.dataset.mode = next;
    render();
    document.querySelectorAll('[data-mode-btn]').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.modeBtn === next));
    });
    const banner = document.getElementById('legacy-banner');
    if (banner) banner.hidden = next !== 'legacy';
  }

  function refresh(nextSchedule) {
    schedule = nextSchedule;
    metrics.barCount = schedule.routes.reduce((n, r) => n + r.tripCount, 0);
    metrics.routeCount = schedule.routes.length;
    renderer?.destroy?.();
    render();
  }

  function scrollToRoute(routeId) {
    const section = root.querySelector(`.route-block[data-route-id="${CSS.escape(routeId)}"]`);
    const scroller = document.getElementById('wall-scroll');
    if (!section || !scroller) return;
    const top = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 58;
    scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    section.classList.add('flash');
    setTimeout(() => section.classList.remove('flash'), 1500);
  }

  function relayoutNow() { renderer?.relayout?.(); }

  render();

  return { setMode, refresh, scrollToRoute, relayoutNow, markSelected, metrics, getMode: () => mode, getSchedule: () => schedule };
}
