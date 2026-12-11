// 首屏入口：仅拉取线路概览并渲染概览表；不加载任何甘特排布代码。
import { apiGet, escHtml } from './api.js';
import { formatClock } from '/shared/format.js';

const $ = (id) => document.getElementById(id);

function startClock() {
  const el = $('clock');
  const tick = () => { el.textContent = formatClock(new Date()); };
  tick();
  setInterval(tick, 1000);
}

function pillForControl(ctrl) {
  if (ctrl && ctrl.controlled) {
    return `<span class="pill pill-bad" title="${escHtml(ctrl.segment || '')}｜${escHtml(ctrl.reason)}">管制挂起</span>`;
  }
  return `<span class="pill pill-ok">路况畅通</span>`;
}

function pillForCapacity(row) {
  if (row.spareCapacity === 0 || row.spareRemaining <= 0) {
    return `<span class="pill pill-bad" title="机动运力余数 0">运力清零</span>`;
  }
  if (row.spareRemaining <= 1) {
    return `<span class="pill pill-warn">余 ${row.spareRemaining} 辆</span>`;
  }
  return `<span class="pill pill-ok">余 ${row.spareRemaining} 辆</span>`;
}

function renderTable(data) {
  const wrap = $('table-wrap');
  const routes = data.routes;
  $('row-count').textContent = `${routes.length} 条线路`;
  wrap.innerHTML = `
    <table class="overview" aria-label="线路概览表">
      <thead>
        <tr>
          <th>线路</th><th>类型</th><th>起讫站点</th><th>班次</th>
          <th>首末班</th><th>路况管制</th><th>机动运力</th><th>排班版本</th><th></th>
        </tr>
      </thead>
      <tbody>
        ${routes.map((r) => `
          <tr tabindex="0" data-route="${escHtml(r.routeId)}" aria-label="进入 ${escHtml(r.name)} 调度墙">
            <td class="cell-route" data-label="线路">
              <div class="route-cell">
                <span class="route-chip ${/[一-龥]/.test(r.code) ? 'text-chip' : ''}" style="--rc:${r.palette}">${escHtml(r.code)}</span>
                <span>
                  <span class="route-name" style="display:block">${escHtml(r.name)}</span>
                  <span class="route-sub">${escHtml(r.routeId)} · 峰值 ${r.peakLanes} 条泳道</span>
                </span>
              </div>
            </td>
            <td data-label="类型"><span class="kind-tag">${escHtml(r.kind)}</span></td>
            <td data-label="起讫"><span class="num-mono" style="font-family:var(--font)">${escHtml(r.from)} → ${escHtml(r.to)}</span></td>
            <td data-label="班次"><span class="num-mono">${r.tripCount}</span> 趟</td>
            <td data-label="首末班"><span class="num-mono">${escHtml(r.firstDeparture)}–${escHtml(r.lastDeparture)}</span></td>
            <td data-label="管制">${pillForControl(r.trafficControl)}</td>
            <td data-label="运力">${pillForCapacity(r)}</td>
            <td data-label="版本"><span class="badge badge-version" style="padding:3px 9px">v${r.rev}</span></td>
            <td class="cell-go" data-label="操作"><span class="go-wall">进入调度墙 →</span></td>
          </tr>`).join('')}
      </tbody>
    </table>`;

  const go = (tr) => {
    const route = tr.dataset.route;
    location.href = `/wall.html?route=${encodeURIComponent(route)}`;
  };
  wrap.querySelectorAll('tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => go(tr));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(tr); }
    });
  });

  const search = $('route-search');
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    wrap.querySelectorAll('tbody tr').forEach((tr) => {
      const hit = !q || tr.textContent.toLowerCase().includes(q);
      tr.style.display = hit ? '' : 'none';
      if (hit) shown++;
    });
    $('row-count').textContent = q ? `匹配 ${shown} / ${routes.length} 条` : `${routes.length} 条线路`;
  });
}

async function main() {
  startClock();
  try {
    const data = await apiGet('/api/overview');
    $('seed-badge').textContent = `种子 ${data.seed}`;
    $('version-badge').textContent = `排班 v${data.version}`;
    $('stat-routes').textContent = data.stats.routeCount;
    $('stat-trips').textContent = data.stats.tripCount;
    $('stat-peak').textContent = data.stats.peakOverlapMax;
    $('stat-control').textContent = data.routes.filter((r) => r.trafficControl?.controlled).length;
    $('stat-cap0').textContent = data.routes.filter((r) => r.spareRemaining <= 0).length;
    renderTable(data);
  } catch (err) {
    $('table-wrap').innerHTML = `
      <div class="error-row">
        <strong>排班概览加载失败：${escHtml(err.message)}</strong>
        <span>请确认已执行 <code>node server/server.js</code> 启动单机服务后刷新。</span>
        <button class="btn btn-ghost" id="retry">重新加载</button>
      </div>`;
    $('retry')?.addEventListener('click', () => location.reload());
  }
}

main();
