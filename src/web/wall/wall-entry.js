// 调度墙页面入口：外壳先行，甘特排布包在本模块内动态 import（懒载），
// 临调端包再在首次点选车次时按需加载。
import { apiGet } from '../assets/api.js';
import { formatClock } from '/shared/format.js';

const root = document.getElementById('wall-root');
const toastHost = document.getElementById('toast-host');

function toast(message, kind = 'ok', ms = 3200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  toastHost.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, ms - 250);
  setTimeout(() => el.remove(), ms);
}

function updateViewportReadout() {
  const el = document.getElementById('vp-readout');
  if (el) el.textContent = `视口 ${window.innerWidth}×${window.innerHeight}`;
}
window.addEventListener('resize', updateViewportReadout);
updateViewportReadout();
setInterval(() => {
  const t = document.getElementById('wall-clock');
  if (t) t.textContent = formatClock();
}, 1000);

const params = new URLSearchParams(location.search);
const initialMode = ['grid', 'dynamic', 'legacy'].includes(params.get('mode')) ? params.get('mode') : 'grid';
const focusRoute = params.get('route');

let wall = null;
let schedule = null;
let config = null;
let adjustHandle = null;

async function openAdjust(trip, route) {
  try {
    const { openAdjustTerminal } = await import('./adjust.js');
    adjustHandle = await openAdjustTerminal({
      trip: {
        id: trip.id,
        departure: `${String(Math.floor(trip.depMin / 60)).padStart(2, '0')}:${String(trip.depMin % 60).padStart(2, '0')}`,
        endDeparture: `${String(Math.floor(trip.endMin / 60)).padStart(2, '0')}:${String(trip.endMin % 60).padStart(2, '0')}`,
        dir: trip.dir,
        loadPct: trip.loadPct,
      },
      route,
      version: schedule.version,
      operator: config?.app?.operator || '值班调度员',
      onScheduleReloaded: async () => {
        schedule = await apiGet('/api/schedule');
        wall.refresh(schedule);
        document.getElementById('wall-version').textContent = `排班 v${schedule.version}`;
        toast(`排班已修订至 v${schedule.version}，甘特墙已重排，请重新点选车次`);
      },
    });
  } catch (err) {
    toast(`临调端加载失败：${err.message}`, 'err', 5000);
  }
}

async function boot() {
  try {
    const [cfg, sched] = await Promise.all([apiGet('/api/config'), apiGet('/api/schedule')]);
    config = cfg;
    schedule = sched;
    document.getElementById('wall-title').textContent = config.app?.wallTitle || '多线路班次甘特调度墙';
    document.getElementById('wall-version').textContent = `排班 v${schedule.version}`;
    document.getElementById('wall-seed').textContent = `种子 ${schedule.seed}`;

    // 甘特排布包：动态导入，独立于首屏概览体积。
    const { createWall } = await import('./gantt.js');
    wall = createWall(root, {
      schedule,
      config,
      mode: initialMode,
      onTripSelect: (trip, route) => { openAdjust(trip, route); },
    });

    // 暴露验收探针（只读指标 + 控制器），供 Playwright 三条检视线采集。
    window.__WALL__ = {
      wall,
      metrics: wall.metrics,
      get mode() { return wall.getMode(); },
      refresh: () => document.getElementById('refresh-wall').click(),
    };

    document.querySelectorAll('[data-mode-btn]').forEach((btn) => {
      const sync = () => btn.setAttribute('aria-selected', String(btn.dataset.modeBtn === wall.getMode()));
      btn.addEventListener('click', () => {
        wall.setMode(btn.dataset.modeBtn);
        document.querySelectorAll('[data-mode-btn]').forEach((b) =>
          b.setAttribute('aria-selected', String(b.dataset.modeBtn === wall.getMode())));
        const banner = document.getElementById('legacy-banner');
        if (banner) banner.hidden = wall.getMode() !== 'legacy';
        toast(`已切换排布路径：${btn.textContent.trim()}`, wall.getMode() === 'legacy' ? 'err' : 'ok', 1800);
      });
      sync();
    });
    const banner = document.getElementById('legacy-banner');
    if (banner) banner.hidden = initialMode !== 'legacy';

    document.getElementById('refresh-wall').addEventListener('click', async () => {
      const btn = document.getElementById('refresh-wall');
      btn.disabled = true;
      try {
        schedule = await apiGet('/api/schedule');
        wall.refresh(schedule);
        document.getElementById('wall-version').textContent = `排班 v${schedule.version}`;
        toast('已刷新最新排班');
      } catch (err) {
        toast(`刷新失败：${err.message}`, 'err');
      } finally {
        btn.disabled = false;
      }
    });

    if (focusRoute) setTimeout(() => wall.scrollToRoute(focusRoute), 250);
    window.__WALL__.ready = true;
  } catch (err) {
    root.innerHTML = `<div class="wall-loading" style="flex-direction:column">
      <strong style="color:#fca5a5">调度墙启动失败：${err.message}</strong>
      <span>请确认服务已启动（node server/server.js）后刷新页面。</span>
      <a class="btn btn-primary" href="/" style="margin-top:8px">返回线路概览</a></div>`;
    console.error(err);
  }
}

boot();
