// 检视线二：临调端严密性验收（API 级，确定性种子 + 独立临时账本）。
// 覆盖：排班迭代、旧快照滞后消费、交通管制拦阻、运力清零/耗尽、
//       南环畅通有机动车照常开单、既有单据不可修改、哈希链封存与篡改发现。
import { writeFile, appendFile, readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, writeReport, summarizeChecks, ROOT } from './lib/server.mjs';
import { OrderLedger } from '../server/order-ledger.js';

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 500) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 180)}` : ''}`);
}

const srv = await startTestServer({ config: 'config/verify.config.json' });
const api = async (method, p, body) => {
  const res = await fetch(`${srv.baseUrl}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  const text = await res.text();
  if (text) { try { json = JSON.parse(text); } catch { json = { raw: text }; } }
  return { status: res.status, json };
};

try {
  // 0. 基础数据
  const ov = await api('GET', '/api/overview');
  check('overview 200 且含 28 线/789 趟量级', ov.status === 200 && ov.json.stats.routeCount >= 24 && ov.json.stats.tripCount >= 400,
    `${ov.json?.stats?.routeCount} 线 / ${ov.json?.stats?.tripCount} 趟 / v${ov.json?.version}`);
  const nh = ov.json.routes.find((r) => r.routeId === 'R-NH01');
  const ctrl = ov.json.routes.find((r) => r.routeId === 'R-JG01');
  const cap0 = ov.json.routes.find((r) => r.routeId === 'R-CAP0');
  const cap1 = ov.json.routes.find((r) => r.routeId === 'R-CAP1');
  check('南环线路状态：畅通且运力 6', nh.trafficControl.controlled === false && nh.spareRemaining === 6, JSON.stringify(nh.trafficControl));
  check('管制线状态：管制挂起', ctrl.trafficControl.controlled === true);
  check('清零线状态：余数 0', cap0.spareRemaining === 0);
  check('运力 1 线状态：余数 1', cap1.spareRemaining === 1);

  const schedV1 = await api('GET', '/api/schedule');
  const nhTrip = schedV1.json.routes.find((r) => r.routeId === 'R-NH01').trips[12];
  const ctrlTrip = schedV1.json.routes.find((r) => r.routeId === 'R-JG01').trips[0];
  const cap0Trip = schedV1.json.routes.find((r) => r.routeId === 'R-CAP0').trips[0];
  const cap1Trip = schedV1.json.routes.find((r) => r.routeId === 'R-CAP1').trips[0];

  // 1. 聚合闸门查询：南环通过
  let elig = await api('GET', `/api/adjust/eligibility?tripId=${nhTrip.id}&version=1`);
  check('南环闸门查询 eligible=true（畅通+有运力）', elig.status === 200 && elig.json.eligible === true && elig.json.blockers.length === 0,
    `control=${elig.json?.trafficControl?.status} remain=${elig.json?.capacity?.spareRemaining}`);

  // 2. 管制线：查询即拦截，提交被服务端拒绝且不落单
  elig = await api('GET', `/api/adjust/eligibility?tripId=${ctrlTrip.id}&version=1`);
  check('管制线闸门查询给出 TRAFFIC_CONTROL 阻断', elig.json.eligible === false && elig.json.blockers.some((b) => b.code === 'TRAFFIC_CONTROL'));
  const beforeCtrl = (await api('GET', '/api/adjustments?routeId=R-JG01')).json.count;
  let post = await api('POST', '/api/adjustments', { tripId: ctrlTrip.id, version: 1, kind: 'DIVERT', reason: '试图在管制下开单' });
  check('管制线路开单被 422 拦截', post.status === 422 && post.json.error === 'TRAFFIC_CONTROL_BLOCKED', `${post.status} ${post.json?.error}`);
  const afterCtrl = (await api('GET', '/api/adjustments?routeId=R-JG01')).json.count;
  check('被拦截的管制单未写入账本', beforeCtrl === 0 && afterCtrl === 0, `before=${beforeCtrl} after=${afterCtrl}`);

  // 3. 运力清零线：查询拦截 + 提交 422
  elig = await api('GET', `/api/adjust/eligibility?tripId=${cap0Trip.id}&version=1`);
  check('运力清零线给出 CAPACITY_ZERO 阻断', elig.json.blockers.some((b) => b.code === 'CAPACITY_ZERO') && elig.json.capacity.spareRemaining === 0);
  post = await api('POST', '/api/adjustments', { tripId: cap0Trip.id, version: 1, kind: 'SPARE', reason: '运力为 0 仍试图派车' });
  check('运力归零开单被 422 拦截', post.status === 422 && post.json.error === 'CAPACITY_EXHAUSTED');

  // 4. 运力 1 线：首单成功消耗余数，第二单即刻被拦
  post = await api('POST', '/api/adjustments', { tripId: cap1Trip.id, version: 1, kind: 'SPARE', reason: '北环快线高峰加派 1 辆机动车', operator: '验收员甲' });
  check('运力余量 1 时首张单 201 封存', post.status === 201 && post.json.order.status === 'SEALED' && post.json.order.scheduleVersion === 1,
    `${post.status} ${post.json?.order?.id}`);
  elig = await api('GET', `/api/adjust/eligibility?tripId=${cap1Trip.id}&version=1`);
  check('首单消耗后余数变 0', elig.json.capacity.spareRemaining === 0 && elig.json.eligible === false);
  post = await api('POST', '/api/adjustments', { tripId: cap1Trip.id, version: 1, kind: 'SPARE', reason: '第二张单（应被运力拦截）' });
  check('运力耗尽后第二单被 422 拦截', post.status === 422 && post.json.error === 'CAPACITY_EXHAUSTED');

  // 5. 南环正常开单（题意：旁边畅通且有机动车的南环照旧开单）
  post = await api('POST', '/api/adjustments', {
    tripId: nhTrip.id, version: 1, kind: 'ADVANCE', newDepartureMin: nhTrip.depMin - 5,
    reason: '南环环线晚高峰客流上行，提前 5 分钟发车', operator: '验收调度员', note: '车号 粤A·D0231',
  });
  check('南环线路畅通有运力，临调单签发成功', post.status === 201 && post.json.order.id.startsWith('ADJ-') && post.json.order.hash.length === 64,
    post.json?.order?.id);
  const nhOrderV1 = post.json.order;
  const listNh = await api('GET', '/api/adjustments?routeId=R-NH01');
  check('南环存档可查到该单且链状态正常', listNh.json.orders.some((o) => o.id === nhOrderV1.id) && listNh.json.chainOk === true,
    `count=${listNh.json.count}`);

  // 6. 排班迭代：修订南环 -> v2
  const rev = await api('POST', '/api/schedule/revise', { routeId: 'R-NH01', reason: '验收：南环午间班次微调' });
  check('单线路排班修订成功，版本 v1 -> v2', rev.status === 200 && rev.json.scheduleVersion === 2 && rev.json.previousVersion === 1,
    JSON.stringify(rev.json?.revision));
  const versions = await api('GET', '/api/schedule/versions');
  check('版本快照列表保留 v1/v2', versions.json.versions.map((v) => v.version).join(',') === '1,2');

  // 7. 旧快照滞后消费：持 v1 版本号开单 -> 409，且不落单
  const countBeforeStale = (await api('GET', '/api/adjustments')).json.count;
  post = await api('POST', '/api/adjustments', { tripId: nhTrip.id, version: 1, kind: 'DELAY', reason: '旧快照滞后提交（应拒绝）' });
  check('旧版本快照开单被 409 SCHEDULE_STALE 拦截', post.status === 409 && post.json.error === 'SCHEDULE_STALE' && post.json.currentVersion === 2,
    `${post.status} ${post.json?.message?.slice(0, 80)}`);
  const countAfterStale = (await api('GET', '/api/adjustments')).json.count;
  check('滞后请求未产生单据', countBeforeStale === countAfterStale, `count ${countBeforeStale} -> ${countAfterStale}`);
  elig = await api('GET', `/api/adjust/eligibility?tripId=${nhTrip.id}&version=1`);
  check('旧版本闸门查询标记 fresh=false 并给 STALE 阻断', elig.json.fresh === false && elig.json.blockers.some((b) => b.code === 'SCHEDULE_STALE'));

  // 8. 刷新到 v2 后对新排班可签新单；旧单保持 v1 不可变
  const schedV2 = await api('GET', '/api/schedule?version=2');
  const nhTripV2 = schedV2.json.routes.find((r) => r.routeId === 'R-NH01').trips[14];
  check('v2 快照中南环 rev=2', schedV2.json.routes.find((r) => r.routeId === 'R-NH01').rev === 2);
  post = await api('POST', '/api/adjustments', { tripId: nhTripV2.id, version: 2, kind: 'DIVERT', reason: 'v2 新排班下的南环临调单' });
  check('基于 v2 新快照可签新临调单', post.status === 201 && post.json.order.scheduleVersion === 2 && post.json.order.routeRev === 2,
    post.json?.order?.id);
  const listNh2 = await api('GET', '/api/adjustments?routeId=R-NH01');
  const oldStill = listNh2.json.orders.find((o) => o.id === nhOrderV1.id);
  check('过往 v1 单据原文封存：版本/原因/哈希不变', oldStill && oldStill.scheduleVersion === 1 && oldStill.reason === nhOrderV1.reason && oldStill.hash === nhOrderV1.hash);

  // 9. 既有单据禁止修改/删除
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const r = await api(method, `/api/adjustments/${nhOrderV1.id}`, { reason: '篡改尝试' });
    check(`${method} 单据资源被 405 拒绝`, r.status === 405 && r.json.error === 'METHOD_NOT_ALLOWED', `status=${r.status}`);
  }
  const delCol = await api('DELETE', '/api/adjustments');
  check('DELETE 集合被 405 拒绝', delCol.status === 405);
  const getOne = await api('GET', `/api/adjustments/${nhOrderV1.id}`);
  check('单据仍可只读 GET 溯源', getOne.status === 200 && getOne.json.order.id === nhOrderV1.id);

  // 10. 哈希链在线校验 + 落盘篡改发现
  const verify = await api('GET', '/api/adjustments/verify');
  check('在线哈希链校验 ok', verify.status === 200 && verify.json.ok === true && verify.json.count >= 3, JSON.stringify(verify.json));
  const ledgerFile = path.join(srv.dataDir, 'orders.jsonl');
  const onDisk = await new OrderLedger(ledgerFile).load();
  check('重启式重载账本：链完整、单据数一致', onDisk.chainOk && onDisk.orders.length === (await api('GET', '/api/adjustments')).json.count);
  const forged = { seq: 999, id: 'ADJ-FORGE', createdAt: new Date().toISOString(), routeId: 'R-NH01', tripId: 'X', scheduleVersion: 1, reason: 'forge', status: 'SEALED', prevHash: '0'.repeat(64), hash: 'a'.repeat(64) };
  await appendFile(ledgerFile, JSON.stringify(forged) + '\n', 'utf8');
  const tampered = await new OrderLedger(ledgerFile).load();
  check('账本文件被追加伪造行后验链失败（封存可溯/防篡改）', tampered.chainOk === false);

  // 11. 入参校验
  const bad = await api('POST', '/api/adjustments', { tripId: nhTripV2.id, version: 2, kind: 'WAT', reason: '' });
  check('非法 kind/空原因返回 400 校验错误', bad.status === 400 && bad.json.error === 'VALIDATION_FAILED');
} finally {
  await srv.stop();
}

const summary = summarizeChecks(checks);
const report = {
  line: 'adjust-terminal',
  title: '检视线二：临调端排班迭代/滞后消费/管制/运力/封存',
  time: new Date().toISOString(),
  serverConfig: path.join(ROOT, 'config', 'verify.config.json'),
  ...summary,
  status: summary.failed === 0 ? 'PASS' : 'FAIL',
  checks,
};
const file = await writeReport('verify-adjust-api', report);
console.log(`\n[verify-adjust-api] ${summary.passed}/${summary.total} passed -> ${file}`);
process.exit(summary.failed === 0 ? 0 : 1);
