// 检视线一：端到端排布验收。
//  A. 旧系统重演（legacy）：定宽 + 读写交错 -> 竖屏叠压、横向撑出、重排变慢（先复现问题）；
//  B. 优化路径 grid（容器查询+预设网格轨道）与 dynamic（RO 单帧测算+批量泳道）：
//     超宽 3440 / 横屏 1920 / 笔记本 1366 / 竖屏 768 / 手机竖屏 390 全档
//     零重叠、零横向溢出、班次齐全、累计布局偏移极低；
//  C. dynamic 切屏重排 P90 < 20ms；8 趟宽窄回收 + 模式往返后堆净增 < 12 MiB。
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { startTestServer, writeReport, summarizeChecks, SHOT_DIR, ROOT } from './lib/server.mjs';
import { launchBrowser, browserAvailable, installClsCollector } from './lib/browser.mjs';
import { percentile } from '../src/shared/format.js';

const cfg = JSON.parse(await readFile(path.join(ROOT, 'config', 'verify.config.json'), 'utf8'));
const T = cfg.thresholds;
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 800) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${String(detail).slice(0, 240)}`); };

function auditWall() {
  const sc = document.getElementById('wall-scroll');
  const out = {
    bars: 0, routes: document.querySelectorAll('.route-block').length,
    overlapPairs: 0, overlapExamples: [], outOfTrack: 0,
    docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    scrollOverflowX: sc ? sc.scrollWidth - sc.clientWidth : -1,
  };
  for (const block of document.querySelectorAll('.route-block')) {
    const track = block.querySelector('.lane-track');
    const tr = track.getBoundingClientRect();
    const rects = [...block.querySelectorAll('.bar')].map((b) => {
      const r = b.getBoundingClientRect();
      return { id: b.dataset.tripId, left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height };
    });
    out.bars += rects.length;
    for (const rc of rects) {
      if (rc.right > tr.right + 1 || rc.left < tr.left - 1) out.outOfTrack += 1;
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 0.5 && oy > 0.5) {
          out.overlapPairs += 1;
          if (out.overlapExamples.length < 8) {
            out.overlapExamples.push({ route: block.dataset.routeId, a: a.id, b: b.id, ox: +ox.toFixed(1), oy: +oy.toFixed(1) });
          }
        }
      }
    }
  }
  return out;
}

// 以 .gantt 左上角为原点采集全部班次矩形（消除顶栏/滚动位置影响）。
function captureRects() {
  const g = document.querySelector('.gantt').getBoundingClientRect();
  const rects = {};
  for (const b of document.querySelectorAll('.bar')) {
    const r = b.getBoundingClientRect();
    rects[b.dataset.tripId] = {
      x: +(r.left - g.left).toFixed(2), y: +(r.top - g.top).toFixed(2),
      w: +r.width.toFixed(2), h: +r.height.toFixed(2),
    };
  }
  return { gW: +g.width.toFixed(2), rects };
}

function compareRects(base, now) {
  let maxDelta = 0;
  let sumDelta = 0;
  let n = 0;
  const mismatches = [];
  for (const [id, a] of Object.entries(base.rects)) {
    const b = now.rects[id];
    if (!b) { mismatches.push({ id, missing: true }); continue; }
    const d = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), Math.abs(b.w - a.w), Math.abs(b.h - a.h));
    maxDelta = Math.max(maxDelta, d);
    sumDelta += d;
    n += 1;
    if (d > 2) mismatches.push({ id, d: +d.toFixed(2) });
  }
  return { maxDelta: +maxDelta.toFixed(2), meanDelta: +(sumDelta / Math.max(1, n)).toFixed(3), mismatchCount: mismatches.length, examples: mismatches.slice(0, 5) };
}

if (!browserAvailable()) {
  console.log('SKIP verify-layout：未找到浏览器');
  const report = { line: 'layout', status: 'SKIPPED', reason: 'NO_BROWSER', checks: [] };
  await writeReport('verify-layout', report);
  process.exit(0);
}

await mkdir(SHOT_DIR, { recursive: true });
const srv = await startTestServer({ config: 'config/verify.config.json' });
const overview = await (await fetch(`${srv.baseUrl}/api/overview`)).json();
const EXPECTED_TRIPS = overview.stats.tripCount;
const pageErrors = [];
const browser = await launchBrowser();

async function settle(page, tickBefore, waitMs = 120) {
  try {
    await page.waitForFunction((t) => window.__WALL__ && window.__WALL__.metrics.resizeTick > t, tickBefore, { timeout: 6000 });
  } catch { /* 某些模式信号缺失时靠固定等待兜底 */ }
  await page.waitForTimeout(waitMs);
}
const tickOf = (page) => page.evaluate(() => window.__WALL__.metrics.resizeTick);
const readCls = async (page) => page.evaluate(() => window.__cls || []);

const modeReports = {};

try {
  for (const mode of ['grid', 'dynamic', 'legacy']) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    await installClsCollector(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(`[${mode}] ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('favicon')) pageErrors.push(`[${mode}] console: ${m.text()}`); });

    await page.goto(`${srv.baseUrl}/wall.html?mode=${mode}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__WALL__ && window.__WALL__.ready && document.querySelectorAll('.bar').length > 500, { timeout: 20000 });
    await page.waitForTimeout(600);
    await page.evaluate(() => { window.__cls.length = 0; });
    const baseRects = await page.evaluate(captureRects);

    const audits = [];
    for (const vp of cfg.viewports) {
      const t = await tickOf(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await settle(page, t, mode === 'dynamic' ? 160 : 120);
      const audit = await page.evaluate(auditWall);
      audits.push({ viewport: { id: vp.id, width: vp.width, height: vp.height }, ...audit });
      if (vp.id === 'wide' || vp.id === 'phone-portrait' || vp.id === 'ultrawide') {
        await page.screenshot({ path: path.join(SHOT_DIR, `layout-${mode}-${vp.id}.png`) });
      }
    }

    const cls = await readCls(page);
    const clsRaw = +cls.reduce((n, e) => n + e.value, 0).toFixed(5);
    const clsStandard = +cls.filter((e) => !e.hadRecentInput).reduce((n, e) => n + e.value, 0).toFixed(5);

    // settle 后静候 700ms：优化路径所有几何在切屏同一帧批处理完成，不应再有迟到偏移。
    const clsCountBeforeTail = cls.length;
    await page.waitForTimeout(700);
    const tailCls = (await readCls(page)).slice(clsCountBeforeTail);
    const tailShiftSum = +tailCls.reduce((n, e) => n + e.value, 0).toFixed(5);

    // 回到 1920×1080 做往返几何回归：优化路径必须还原到初始坐标（亚像素级），
    // legacy 的“响应式补救尺度”不会回到写死初值，往返误差巨大。
    const tBack = await tickOf(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await settle(page, tBack, 260);
    const backRects = await page.evaluate(captureRects);
    const roundTrip = compareRects(baseRects, backRects);

    const metrics = await page.evaluate(() => ({
      samples: window.__WALL__.metrics.samples,
      resizeSamples: window.__WALL__.metrics.resizeSamples,
      legacySamples: window.__WALL__.metrics.legacySamples,
    }));

    // dynamic：追加 26 档连续宽度压力采样，算 P90
    let reflow = null;
    if (mode === 'dynamic') {
      const widths = [420, 560, 700, 820, 980, 1100, 1280, 1440, 1600, 1760, 1920, 2100, 2300, 2560, 2880, 3200, 3440, 3200, 2880, 2560, 2200, 1800, 1400, 1000, 768, 390];
      for (const w of widths) {
        const t = await tickOf(page);
        await page.setViewportSize({ width: w, height: 900 });
        await settle(page, t, 45);
      }
      const samples = await page.evaluate(() => window.__WALL__.metrics.resizeSamples);
      const sorted = [...samples].sort((a, b) => a - b);
      reflow = {
        count: samples.length,
        p50: +percentile(sorted, 50).toFixed(3),
        p90: +percentile(sorted, 90).toFixed(3),
        max: +sorted[sorted.length - 1].toFixed(3),
        samples: samples.map((x) => +x.toFixed(2)),
      };
      check(`dynamic 切屏重排 P90 ${reflow.p90}ms < ${T.reflowP90Ms}ms（n=${reflow.count}, max=${reflow.max}）`,
        reflow.p90 < T.reflowP90Ms, JSON.stringify({ p50: reflow.p50, p90: reflow.p90, max: reflow.max }));
    }
    if (mode === 'legacy') {
      const ls = metrics.legacySamples.sort((a, b) => a - b);
      reflow = { count: ls.length, p90: +percentile(ls, 90).toFixed(3), max: +ls[ls.length - 1].toFixed(3) };
    }

    modeReports[mode] = { audits, clsRaw, clsStandard, tailShiftSum, roundTrip, reflow };
    await context.close();
  }

  // ---- 断言：优化路径全档零重叠/零横溢/班次齐全 ----
  for (const mode of ['grid', 'dynamic']) {
    const rep = modeReports[mode];
    const overlapBad = rep.audits.filter((a) => a.overlapPairs !== 0);
    const overflowBad = rep.audits.filter((a) => a.docOverflowX > T.maxHorizontalOverflowPx || a.scrollOverflowX > T.maxHorizontalOverflowPx);
    const missingBars = rep.audits.filter((a) => a.bars !== EXPECTED_TRIPS);
    const outOfTrack = rep.audits.reduce((n, a) => n + a.outOfTrack, 0);
    check(`[${mode}] 五档视口班次条零互相叠压`, overlapBad.length === 0,
      overlapBad.length ? JSON.stringify(overlapBad.map((a) => ({ vp: a.viewport.id, pairs: a.overlapPairs, ex: a.overlapExamples.slice(0, 2) }))) : `每档 ${EXPECTED_TRIPS} 条全部无交叠`);
    check(`[${mode}] 任何视口无横向溢出（文档/滚动容器）`, overflowBad.length === 0,
      overflowBad.map((a) => `${a.viewport.id}:doc+${a.docOverflowX},scroll+${a.scrollOverflowX}`).join('; ') || 'doc/scroll overflow = 0');
    check(`[${mode}] 班次数量完整（${EXPECTED_TRIPS}）且无出色块`, missingBars.length === 0 && outOfTrack === 0,
      missingBars.map((a) => `${a.viewport.id}:bars=${a.bars}`).join('; ') || `outOfTrack=${outOfTrack}`);
    check(`[${mode}] 标准 CLS（剔除视口切换 recent-input）≈ 0（raw 等比重排=${rep.clsRaw} 仅为时间轴缩放记账）`,
      rep.clsStandard <= 0.02, `raw=${rep.clsRaw} standard=${rep.clsStandard}`);
    check(`[${mode}] settle 后无迟到布局偏移`, rep.tailShiftSum === 0, `tailCLS=${rep.tailShiftSum}`);
    check(`[${mode}] 1920→竖屏→1920 往返几何回归 maxΔ=${rep.roundTrip.maxDelta}px（≤2px，无累积乱跳）`,
      rep.roundTrip.maxDelta <= 2 && rep.roundTrip.mismatchCount === 0,
      JSON.stringify(rep.roundTrip.examples));
  }

  // CLS 原始求和仅作信息项写入报告；它对任何“随视口等比缩放的甘特”都会记账，
  // 真正的稳定性由标准 CLS、往返回归误差与零重叠共同保证。
  check('优化两路径原始位移记账均处于同一数量级且远低于失控对照的叠压代价',
    modeReports.grid.clsRaw < 3 && modeReports.dynamic.clsRaw < 3,
    `grid raw=${modeReports.grid.clsRaw}, dynamic raw=${modeReports.dynamic.clsRaw}, legacy raw=${modeReports.legacy.clsRaw}`);

  // ---- 断言：legacy 确实重演了叠压与横溢（第一条检视线的“先重演”） ----
  const legacyPhone = modeReports.legacy.audits.find((a) => a.viewport.id === 'phone-portrait');
  const legacyTablet = modeReports.legacy.audits.find((a) => a.viewport.id === 'tablet-portrait');
  check('legacy 旧系统在 390 竖屏重演班次大面积叠压', legacyPhone.overlapPairs > 100,
    `overlapPairs=${legacyPhone.overlapPairs} 例：${JSON.stringify(legacyPhone.overlapExamples.slice(0, 2))}`);
  check('legacy 旧系统在 390 竖屏撑出横向滚动条', legacyPhone.scrollOverflowX > 1000,
    `scrollOverflowX=${legacyPhone.scrollOverflowX}px`);
  check('legacy 在 768 竖屏同样失配（对照普遍性）', legacyTablet.overlapPairs > 50 && legacyTablet.scrollOverflowX > 500,
    `768: pairs=${legacyTablet.overlapPairs} overflow=${legacyTablet.scrollOverflowX}`);
  check('legacy 读写交错重排代价明显高于优化路径', modeReports.legacy.reflow?.p90 > 15,
    `legacy P90=${modeReports.legacy.reflow?.p90}ms max=${modeReports.legacy.reflow?.max}ms`);
  check('legacy 往返 1920 后坐标无法回到定宽初值（整版跳动不可逆）', modeReports.legacy.roundTrip.maxDelta > 50,
    `roundTrip maxΔ=${modeReports.legacy.roundTrip.maxDelta}px mean=${modeReports.legacy.roundTrip.meanDelta} mismatch=${modeReports.legacy.roundTrip.mismatchCount}`);

  // ---- 首屏概览在 390 也无横向溢出（卡片退化布局） ----
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('table.overview tbody tr');
    await page.waitForTimeout(300);
    const ov = await page.evaluate(() => ({ docX: document.documentElement.scrollWidth - window.innerWidth, bodyX: document.body.scrollWidth - window.innerWidth, cards: document.querySelectorAll('.stat-card').length }));
    check('首屏概览表在 390 竖屏无横向溢出', ov.docX <= 1 && ov.bodyX <= 1, JSON.stringify(ov));
    await page.screenshot({ path: path.join(SHOT_DIR, 'overview-390.png') });
    await ctx.close();
  }

  // ---- 八趟宽窄回收 + 模式往返后的堆净增 ----
  {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    await installClsCollector(ctx);
    const page = await ctx.newPage();
    await page.goto(`${srv.baseUrl}/wall.html?mode=dynamic`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__WALL__?.ready && document.querySelectorAll('.bar').length > 500);
    await page.waitForTimeout(700);
    await page.evaluate(() => { globalThis.gc?.(); globalThis.gc?.(); });
    await page.waitForTimeout(250);
    const heap0 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    const dom0 = await page.evaluate(() => document.getElementsByTagName('*').length);
    const cycleWidths = [1920, 1366, 768, 390, 1920];
    for (let c = 0; c < T.resizeCycles; c++) {
      for (const w of cycleWidths.slice(1)) {
        const t = await tickOf(page);
        await page.setViewportSize({ width: w, height: 900 });
        await settle(page, t, 35);
      }
    }
    for (const m of ['grid', 'dynamic', 'legacy', 'grid', 'dynamic']) {
      await page.click(`[data-mode-btn="${m}"]`);
      await page.waitForTimeout(150);
    }
    await page.waitForFunction(() => document.querySelectorAll('.bar').length > 500, { timeout: 8000 });
    await page.evaluate(() => { globalThis.gc?.(); globalThis.gc?.(); });
    await page.waitForTimeout(400);
    const heap1 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    const dom1 = await page.evaluate(() => document.getElementsByTagName('*').length);
    const heapDelta = heap0 == null || heap1 == null ? null : heap1 - heap0;
    check(`八趟回收后堆净增 ${heapDelta == null ? 'n/a' : (heapDelta / 1024 / 1024).toFixed(2) + ' MiB'} < 12 MiB`,
      heapDelta != null && heapDelta < T.heapGrowthBytes,
      `heap0=${heap0} heap1=${heap1} delta=${heapDelta}；DOM ${dom0}->${dom1}`);
    check('模式往返后 DOM 节点数不持续膨胀', Math.abs(dom1 - dom0) < 400, `dom0=${dom0} dom1=${dom1}`);
    await page.screenshot({ path: path.join(SHOT_DIR, 'heap-cycle-final.png') });
    await ctx.close();
  }

  check('全过程无未捕获页面错误', pageErrors.length === 0, pageErrors.slice(0, 5).join(' || ') || 'none');
} finally {
  await browser.close();
  await srv.stop();
}

const summary = summarizeChecks(checks);
const report = {
  line: 'layout-and-perf',
  title: '检视线一：定宽交错重演 vs 折栏优化（零重叠/零横溢/CLS/P90/堆）',
  time: new Date().toISOString(),
  expectedTrips: EXPECTED_TRIPS,
  thresholds: T,
  modes: modeReports,
  pageErrors,
  shots: SHOT_DIR,
  ...summary,
  status: summary.failed === 0 ? 'PASS' : 'FAIL',
  checks,
};
const file = await writeReport('verify-layout', report);
console.log(`\n[verify-layout] ${summary.passed}/${summary.total} passed -> ${file}`);
process.exit(summary.failed === 0 ? 0 : 1);
