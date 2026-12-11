// 车次临调端（懒加载包）：消费“所选车次 + 排班版本号”，
// 单次聚合查询交通管制与机动运力余数，任一闸门关闭即刻拦截；
// 开单走服务端复核，历史单据只读、哈希链封存可溯。

import { apiGet, apiPost, ApiError, escHtml } from '../assets/api.js';
import { formatDateTime } from '/shared/format.js';

let cssInjected = false;
function injectCss() {
  if (cssInjected) return;
  cssInjected = true;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/web/wall/adjust.css';
  document.head.appendChild(link);
}

const KIND_OPTIONS = [
  ['ADVANCE', '提前发车'],
  ['DELAY', '延后发车'],
  ['DIVERT', '临时绕行'],
  ['SPARE', '加派机动车'],
];
const REASON_PRESETS = ['高峰客流激增，需临时调整', '前方路段拥堵，临时绕行', '车辆故障，机动运力顶替', '交通管制配合，调整发车时刻', '活动保障，加开临调班次'];

export async function openAdjustTerminal(deps) {
  injectCss();
  const { trip, route, version, operator = '值班调度员', onScheduleReloaded } = deps;

  // 关闭已有终端
  document.querySelector('.adjust-drawer')?.remove();
  document.querySelector('.adjust-backdrop')?.remove();

  const backdrop = document.createElement('div');
  backdrop.className = 'adjust-backdrop';
  const drawer = document.createElement('aside');
  drawer.className = 'adjust-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-label', '车次临调终端');
  drawer.innerHTML = `
    <header class="adj-head">
      <div>
        <h2>车次临调终端</h2>
        <p>单机调度 · 只读闸门查询 + 封存开单 · 消费排班版本 v${escHtml(version)}</p>
      </div>
      <button class="adj-close" type="button" aria-label="关闭临调终端">✕</button>
    </header>
    <div class="adj-body">
      <section class="adj-context" style="--rc:${route.palette}">
        <div class="adj-context-top">
          <span class="adj-route-chip" style="background:${route.palette}">${escHtml(route.code)}</span>
          <span class="adj-trip-id">${escHtml(trip.id)} · ${escHtml(route.name)}</span>
        </div>
        <div class="adj-context-grid">
          <div class="adj-ctx-item"><label>发车</label><b>${escHtml(trip.departure || '')}</b></div>
          <div class="adj-ctx-item"><label>到达约</label><b>${escHtml(trip.endDeparture || '')}</b></div>
          <div class="adj-ctx-item"><label>方向/载客</label><b>${trip.dir ? '下行' : route.loop ? '环线' : '上行'} · ${trip.loadPct ?? '—'}%</b></div>
        </div>
        <div class="adj-version-line">
          <span class="badge badge-version" style="padding:2px 9px">所选快照 v${escHtml(version)}</span>
          <span id="adj-current-version"></span>
        </div>
      </section>

      <section class="gate-card" aria-label="开单闸门">
        <div class="gate-row" id="gate-control">
          <span class="gate-icon wait">…</span>
          <div class="gate-text"><b>道路交通管制状态</b><span id="gate-control-detail">正在查询…</span></div>
          <span class="gate-value" id="gate-control-value">—</span>
        </div>
        <div class="gate-row" id="gate-capacity">
          <span class="gate-icon wait">…</span>
          <div class="gate-text"><b>机动运力余数</b><span id="gate-capacity-detail">正在查询…</span></div>
          <span class="gate-value" id="gate-capacity-value">—</span>
        </div>
      </section>

      <div class="adj-blockers" id="adj-blockers" hidden></div>
      <div class="adj-flash" id="adj-flash" hidden></div>

      <form class="adj-form" id="adj-form" autocomplete="off">
        <div class="adj-field">
          <label for="adj-kind">临调类型</label>
          <select id="adj-kind" name="kind">
            ${KIND_OPTIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}
          </select>
        </div>
        <div class="adj-row2">
          <div class="adj-field">
            <label for="adj-new-time">新发车时刻（可选）</label>
            <input id="adj-new-time" type="time" />
          </div>
          <div class="adj-field">
            <label for="adj-operator">调度员</label>
            <input id="adj-operator" maxlength="40" value="${escHtml(operator)}" />
          </div>
        </div>
        <div class="adj-field">
          <label for="adj-reason">调整原因</label>
          <select id="adj-reason-preset">
            ${REASON_PRESETS.map((r) => `<option>${escHtml(r)}</option>`).join('')}
          </select>
          <textarea id="adj-reason" maxlength="200" placeholder="补充说明（必填，将随单据封存）" required></textarea>
        </div>
        <div class="adj-field">
          <label for="adj-note">备注（可选）</label>
          <textarea id="adj-note" maxlength="500" placeholder="现场协同、车辆牌号等"></textarea>
        </div>
        <button class="btn btn-primary adj-submit" type="submit" id="adj-submit">核验闸门并签发临调单</button>
        <p class="adj-lock-note" id="adj-lock-note">提交时服务端将再次复核管制与运力，旧版本快照会被拒绝</p>
      </form>

      <div class="adj-revise">
        <div>
          <p><b>排班迭代</b>：对本线路发起修订后版本号 +1，旧单据仍封存可溯。</p>
        </div>
        <button class="btn btn-ghost" type="button" id="adj-revise-btn">模拟排班修订</button>
      </div>

      <section>
        <div class="adj-section-title">
          <h3>本线路临调单存档（封存只读）</h3>
          <button class="adj-link-btn" type="button" id="adj-verify-chain">校验哈希链</button>
        </div>
        <div class="adj-orders" id="adj-orders"><div class="adj-empty">加载存档中…</div></div>
        <div id="adj-chain-status" style="margin-top:7px"></div>
      </section>
    </div>
  `;
  document.body.append(backdrop, drawer);

  const $ = (sel) => drawer.querySelector(sel);
  const close = () => { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  $('.adj-close').addEventListener('click', close);
  backdrop.addEventListener('click', close);
  setTimeout(() => $('.adj-close')?.focus(), 30);

  let eligibility = null;
  let submitting = false;

  function flash(message, kind = 'ok') {
    const el = $('#adj-flash');
    el.hidden = false;
    el.className = `adj-flash ${kind}`;
    el.textContent = message;
    clearTimeout(flash._t);
    flash._t = setTimeout(() => { el.hidden = true; }, 4200);
  }

  function renderGates(data) {
    eligibility = data;
    $('#adj-current-version').textContent = `当前服务版本 v${data.currentVersion}`;

    const c = data.trafficControl;
    const ctrlIcon = $('#gate-control .gate-icon');
    if (c?.controlled) {
      ctrlIcon.className = 'gate-icon bad';
      ctrlIcon.textContent = '!';
      $('#gate-control-detail').textContent = `${c.segment ? c.segment + '｜' : ''}${c.reason || '管制中'}`;
      $('#gate-control-value').textContent = '挂起';
      $('#gate-control-value').className = 'gate-value bad';
    } else {
      ctrlIcon.className = 'gate-icon ok';
      ctrlIcon.textContent = '✓';
      $('#gate-control-detail').textContent = '沿线道路畅通，无交通管制';
      $('#gate-control-value').textContent = '畅通';
      $('#gate-control-value').className = 'gate-value ok';
    }

    const cap = data.capacity;
    const capIcon = $('#gate-capacity .gate-icon');
    if (!cap) {
      capIcon.className = 'gate-icon wait';
      capIcon.textContent = '…';
      $('#gate-capacity-detail').textContent = '无运力数据';
      $('#gate-capacity-value').textContent = '—';
    } else if (cap.spareRemaining <= 0) {
      capIcon.className = 'gate-icon bad';
      capIcon.textContent = '!';
      $('#gate-capacity-detail').textContent = `机动运力 ${cap.spareTotal} 辆已全部动用（已签 ${cap.consumed} 单）`;
      $('#gate-capacity-value').textContent = '0 辆';
      $('#gate-capacity-value').className = 'gate-value bad';
    } else {
      capIcon.className = 'gate-icon ok';
      capIcon.textContent = '✓';
      $('#gate-capacity-detail').textContent = `机动运力总数 ${cap.spareTotal} 辆，已动用 ${cap.consumed} 辆`;
      $('#gate-capacity-value').textContent = `${cap.spareRemaining} 辆`;
      $('#gate-capacity-value').className = 'gate-value ok';
    }

    const blockerBox = $('#adj-blockers');
    if (data.blockers?.length) {
      blockerBox.hidden = false;
      blockerBox.innerHTML = data.blockers
        .map((b) => `<div class="adj-blocker"><span>⛔</span><span>${escHtml(b.message)}</span></div>`)
        .join('');
    } else {
      blockerBox.hidden = true;
      blockerBox.innerHTML = '';
    }

    const form = $('#adj-form');
    const locked = !data.eligible;
    form.querySelectorAll('input,select,textarea,button').forEach((el) => {
      if (el.id !== 'adj-submit') el.disabled = locked;
    });
    $('#adj-submit').disabled = locked || submitting;
    $('#adj-submit').textContent = locked ? '闸门未通过，禁止开单' : submitting ? '正在封存单据…' : '核验闸门并签发临调单';
    $('#adj-lock-note').textContent = data.fresh
      ? '提交时服务端将再次复核管制与运力，旧版本快照会被拒绝'
      : '所选排班版本已滞后，请刷新调度墙后重新点选车次';
  }

  async function loadEligibility() {
    try {
      const data = await apiGet(`/api/adjust/eligibility?tripId=${encodeURIComponent(trip.id)}&version=${version}`);
      renderGates(data);
    } catch (err) {
      $('#gate-control-detail').textContent = `查询失败：${err.message}`;
      $('#gate-capacity-detail').textContent = '查询失败';
      flash(`闸门查询失败：${err.message}`, 'err');
    }
  }

  function renderOrders(orders, chainOk) {
    const box = $('#adj-orders');
    if (!orders.length) {
      box.innerHTML = '<div class="adj-empty">该线路尚无临调单；通过闸门后可签发第一张。</div>';
    } else {
      box.innerHTML = orders.map((o) => `
        <article class="adj-order" data-order-id="${escHtml(o.id)}">
          <div class="adj-order-head">
            <span class="adj-order-id">${escHtml(o.id)} · ${escHtml(o.kindText)}</span>
            <span class="adj-sealed">🔒 已封存 v${o.scheduleVersion}</span>
          </div>
          <div class="adj-order-meta">
            <span>车次 ${escHtml(o.tripId)}（${escHtml(o.tripDeparture)}）</span>
            <span>${escHtml(o.operator)}</span>
            <span>${escHtml(formatDateTime(o.createdAt))}</span>
          </div>
          <div class="adj-order-reason">${escHtml(o.reason)}${o.newDeparture ? `｜新时刻 ${escHtml(o.newDeparture)}` : ''}</div>
          ${o.note ? `<div class="adj-order-meta" style="margin-top:3px">备注：${escHtml(o.note)}</div>` : ''}
          <div class="adj-order-hash">seq#${o.seq} prev=${escHtml(o.prevHash.slice(0, 12))}… hash=${escHtml(o.hash.slice(0, 24))}…</div>
        </article>`).join('');
    }
    $('#adj-chain-status').innerHTML = chainOk
      ? '<span class="chain-ok">✓ 哈希链完整，历史单据不可篡改</span>'
      : '<span class="chain-bad">✗ 哈希链校验失败</span>';
  }

  async function loadOrders() {
    try {
      const data = await apiGet(`/api/adjustments?routeId=${encodeURIComponent(route.routeId)}`);
      renderOrders(data.orders, data.chainOk);
    } catch (err) {
      $('#adj-orders').innerHTML = `<div class="adj-empty">存档加载失败：${escHtml(err.message)}</div>`;
    }
  }

  $('#adj-reason-preset').addEventListener('change', (e) => { $('#adj-reason').value = e.target.value; });

  $('#adj-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitting) return;
    const reason = $('#adj-reason').value.trim();
    if (!reason) { flash('请填写调整原因', 'err'); $('#adj-reason').focus(); return; }
    const timeVal = $('#adj-new-time').value;
    let newDepartureMin = null;
    if (timeVal) {
      const [h, m] = timeVal.split(':').map(Number);
      newDepartureMin = h * 60 + m;
    }
    submitting = true;
    $('#adj-submit').disabled = true;
    $('#adj-submit').textContent = '正在封存单据…';
    try {
      const result = await apiPost('/api/adjustments', {
        tripId: trip.id,
        version,
        kind: $('#adj-kind').value,
        newDepartureMin,
        reason,
        note: $('#adj-note').value.trim(),
        operator: $('#adj-operator').value.trim() || operator,
      });
      flash(`临调单 ${result.order.id} 已签发并封存（排班 v${result.order.scheduleVersion}）`, 'ok');
      $('#adj-reason').value = '';
      $('#adj-note').value = '';
      $('#adj-new-time').value = '';
      await Promise.all([loadEligibility(), loadOrders()]);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SCHEDULE_STALE') {
        $('#adj-blockers').hidden = false;
        $('#adj-blockers').innerHTML = `<div class="adj-stale"><b>旧快照滞后消费被拦截</b><span>${escHtml(err.message)}</span>
          <button class="btn btn-primary" type="button" id="adj-reload-wall" style="padding:8px 12px">刷新最新排班并重新选车</button></div>`;
        $('#adj-reload-wall').addEventListener('click', async () => {
          close();
          await onScheduleReloaded?.();
        });
      } else if (err instanceof ApiError) {
        flash(`${err.code === 'TRAFFIC_CONTROL_BLOCKED' ? '交通管制拦截' : err.code === 'CAPACITY_EXHAUSTED' ? '运力归零拦截' : '开单失败'}：${err.message}`, 'err');
        await loadEligibility();
      } else {
        flash(`网络异常：${err.message}`, 'err');
      }
    } finally {
      submitting = false;
      if (eligibility) renderGates(eligibility);
    }
  });

  $('#adj-verify-chain').addEventListener('click', async () => {
    try {
      const r = await apiGet('/api/adjustments/verify');
      $('#adj-chain-status').innerHTML = `<span class="${r.ok ? 'chain-ok' : 'chain-bad'}">${r.ok ? `✓ 哈希链校验通过（${r.count} 张单据）` : '✗ 链断裂'}</span>`;
    } catch (err) {
      $('#adj-chain-status').innerHTML = `<span class="chain-bad">校验失败：${escHtml(err.message)}</span>`;
    }
  });

  let revising = false;
  $('#adj-revise-btn').addEventListener('click', async () => {
    if (revising) return;
    const btn = $('#adj-revise-btn');
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1';
      btn.textContent = '再点一次确认修订';
      setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = '模拟排班修订'; }, 3000);
      return;
    }
    revising = true;
    btn.disabled = true;
    btn.textContent = '修订中…';
    try {
      const r = await apiPost('/api/schedule/revise', { routeId: route.routeId, reason: '临调端发起的单线路排班修订演练' });
      flash(`线路 ${route.code} 排班已修订：v${r.previousVersion} → v${r.scheduleVersion}`, 'ok');
      close();
      await onScheduleReloaded?.(r);
    } catch (err) {
      flash(`修订失败：${err.message}`, 'err');
      btn.disabled = false;
      btn.textContent = '模拟排班修订';
      revising = false;
    }
  });

  await Promise.all([loadEligibility(), loadOrders()]);
  return { close };
}
