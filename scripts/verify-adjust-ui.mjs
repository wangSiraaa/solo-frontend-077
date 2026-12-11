// 检视线二（UI 实战）：在真实浏览器里点选车次 -> 临调端抽屉：
//  南环畅通+有机动车 => 填表签发成功并出现在封存存档；
//  管制线 / 运力清零线 => 闸门红阻、提交禁用、点击不产生请求；
//  南环发起排班修订 v1->v2 => 墙刷新；基于 v2 新快照可签新单，v1 旧单仍封存可读。
import { startTestServer, writeReport, summarizeChecks } from './lib/server.mjs';
import { launchBrowser, browserAvailable } from './lib/browser.mjs';

const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 700) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${String(detail).slice(0, 220)}`); };

if (!browserAvailable()) {
  console.log('SKIP verify-adjust-ui：未找到浏览器');
  await writeReport('verify-adjust-ui', { line: 'adjust-ui', status: 'SKIPPED', reason: 'NO_BROWSER', checks: [] });
  process.exit(0);
}

const srv = await startTestServer({ config: 'config/verify.config.json' });
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
const postAdjusts = [];
page.on('request', (req) => {
  if (req.method() === 'POST' && req.url().includes('/api/adjustments') && !req.url().includes('/adjust/')) {
    postAdjusts.push(req.url());
  }
});

async function openDrawer(routeId, tripIndex = 10) {
  const tripId = await page.evaluate(async ({ rid, idx }) => {
    const s = await (await fetch('/api/schedule')).json();
    const r = s.routes.find((x) => x.routeId === rid);
    return r.trips[Math.min(idx, r.trips.length - 1)].id;
  }, { rid: routeId, idx: tripIndex });
  await page.click(`[data-trip-id="${tripId}"]`);
  await page.waitForSelector('.adjust-drawer', { timeout: 8000 });
  await page.waitForFunction(() => {
    const v = document.querySelector('#gate-control-value')?.textContent;
    return v && v !== '—' && v !== '正在查询…';
  }, { timeout: 8000 });
  await page.waitForTimeout(350);
  return tripId;
}
const closeDrawer = async () => {
  await page.keyboard.press('Escape');
  await page.waitForSelector('.adjust-drawer', { state: 'detached', timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(200);
};

try {
  await page.goto(`${srv.baseUrl}/wall.html?mode=grid`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__WALL__?.ready && document.querySelectorAll('.bar').length > 500, { timeout: 20000 });
  await page.waitForTimeout(500);

  // ---- A. 南环：畅通 + 运力充足 -> 成功开单 ----
  const nhTrip = await openDrawer('R-NH01', 12);
  const gatesA = await page.evaluate(() => ({
    control: document.querySelector('#gate-control-value')?.textContent.trim(),
    capacity: document.querySelector('#gate-capacity-value')?.textContent.trim(),
    submitDisabled: document.querySelector('#adj-submit')?.disabled,
    version: document.querySelector('#adj-current-version')?.textContent.trim(),
  }));
  check('UI 南环闸门：畅通 / 6 辆 / 可提交', gatesA.control === '畅通' && gatesA.capacity.includes('6') && gatesA.submitDisabled === false, JSON.stringify(gatesA));

  await page.selectOption('#adj-kind', 'DELAY');
  await page.fill('#adj-reason', '验收UI：南环环线路况畅通且有机动车余数，临时延后 6 分钟发车');
  await page.fill('#adj-operator', '验收调度员');
  await page.click('#adj-submit');
  await page.waitForSelector('.adj-order', { timeout: 10000 });
  await page.waitForTimeout(500);
  const orderCard = await page.locator('.adj-order .adj-order-id').first().textContent();
  const apiNh = await (await fetch(`${srv.baseUrl}/api/adjustments?routeId=R-NH01`)).json();
  const uiOrder = apiNh.orders.find((o) => o.reason.includes('验收UI'));
  check('UI 南环开单成功并封存（单据卡 + API 可溯）', /ADJ-\d{8}-\d{4}/.test(orderCard) && uiOrder && uiOrder.scheduleVersion === 1 && uiOrder.kind === 'DELAY',
    `card=${orderCard.trim()} api=${uiOrder?.id} v${uiOrder?.scheduleVersion}`);
  const archiveCount = await page.locator('.adj-order').count();
  check('抽屉存档区展示已封存单据（含哈希前缀）', archiveCount >= 1 && await page.locator('.adj-order-hash').first().textContent().then((t) => t.includes('hash=')),
    `cards=${archiveCount}`);
  await closeDrawer();

  // ---- B. 管制线：UI 拦截，提交禁用且无写请求 ----
  postAdjusts.length = 0;
  await openDrawer('R-JG01', 0);
  const blockedCtrl = await page.evaluate(() => ({
    control: document.querySelector('#gate-control-value')?.textContent.trim(),
    submitDisabled: document.querySelector('#adj-submit')?.disabled,
    reasonDisabled: document.querySelector('#adj-reason')?.disabled,
    blocker: document.querySelector('.adj-blocker')?.textContent.trim(),
  }));
  check('UI 管制线：挂起 + 提交禁用 + 原因框禁用 + 阻断文案',
    blockedCtrl.control === '挂起' && blockedCtrl.submitDisabled === true && blockedCtrl.reasonDisabled === true && blockedCtrl.blocker.includes('交通管制'),
    JSON.stringify(blockedCtrl).slice(0, 300));
  await page.evaluate(() => document.querySelector('#adj-submit').click());
  await page.waitForTimeout(600);
  check('管制态点击提交未发出任何开单 POST', postAdjusts.length === 0, `posts=${postAdjusts.length}`);
  await closeDrawer();

  // ---- C. 运力清零线 ----
  await openDrawer('R-CAP0', 0);
  const blockedCap = await page.evaluate(() => ({
    capacity: document.querySelector('#gate-capacity-value')?.textContent.trim(),
    submitDisabled: document.querySelector('#adj-submit')?.disabled,
    blocker: document.querySelector('.adj-blocker')?.textContent.trim(),
  }));
  check('UI 运力清零线：0 辆 + 禁止开单 + CAPACITY 文案',
    blockedCap.capacity === '0 辆' && blockedCap.submitDisabled === true && blockedCap.blocker.includes('机动运力'),
    JSON.stringify(blockedCap).slice(0, 300));
  await closeDrawer();

  // ---- D. 排班迭代：修订南环 -> v2 -> 新快照开新单，旧单封存 ----
  await openDrawer('R-NH01', 20);
  await page.click('#adj-revise-btn');
  await page.waitForTimeout(120);
  await page.click('#adj-revise-btn'); // 二次确认
  await page.waitForSelector('.adjust-drawer', { state: 'detached', timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('wall-version')?.textContent.includes('v2'), { timeout: 10000 });
  check('UI 发起单线路排班修订后墙版本徽标升至 v2', true, await page.textContent('#wall-version'));

  await openDrawer('R-NH01', 5);
  const v2Gate = await page.evaluate(() => ({
    current: document.querySelector('#adj-current-version')?.textContent.trim(),
    snapshot: document.querySelector('.adj-head p')?.textContent.trim(),
    submitDisabled: document.querySelector('#adj-submit')?.disabled,
  }));
  check('v2 新快照打开临调端：当前版本 v2 且可开单', v2Gate.current.includes('v2') && v2Gate.snapshot.includes('v2') && v2Gate.submitDisabled === false, JSON.stringify(v2Gate));
  await page.fill('#adj-reason', '验收UI：排班修订 v2 后针对新班次签发临调');
  await page.click('#adj-submit');
  await page.waitForSelector('.adj-order', { timeout: 10000 });
  await page.waitForTimeout(400);
  const apiNh2 = await (await fetch(`${srv.baseUrl}/api/adjustments?routeId=R-NH01`)).json();
  const v2Order = apiNh2.orders.find((o) => o.reason.includes('排班修订 v2'));
  const v1Order = apiNh2.orders.find((o) => o.reason.includes('验收UI：南环环线路况畅通'));
  const chain = await (await fetch(`${srv.baseUrl}/api/adjustments/verify`)).json();
  check('v2 新单落账且版本号=2；v1 旧单仍在且版本=1；哈希链完整',
    v2Order?.scheduleVersion === 2 && v1Order?.scheduleVersion === 1 && chain.ok === true && chain.count >= 2,
    `v2=${v2Order?.id}@v${v2Order?.scheduleVersion}; v1=${v1Order?.id}@v${v1Order?.scheduleVersion}; chain=${chain.ok}/${chain.count}`);
  await closeDrawer();

  check('UI 全程无未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | ') || 'none');
} finally {
  await browser.close();
  await srv.stop();
}

const summary = summarizeChecks(checks);
const report = { line: 'adjust-ui', title: '检视线二（浏览器 UI）：临调端开单/拦截/迭代/封存', time: new Date().toISOString(), ...summary, status: summary.failed === 0 ? 'PASS' : 'FAIL', checks };
const file = await writeReport('verify-adjust-ui', report);
console.log(`\n[verify-adjust-ui] ${summary.passed}/${summary.total} passed -> ${file}`);
process.exit(summary.failed === 0 ? 0 : 1);
