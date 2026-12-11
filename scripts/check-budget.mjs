// 检视线三（首屏体积部分）：
//  1) 静态模块图审计：从 index.html 出发递归解析本地 import，求和首屏源码字节；
//  2) 浏览器真实加载 `/`：Resource Timing 统计首屏静态资源 decodedBodySize，
//     并断言甘特包/临调包在首屏绝不被请求；
//  3) 统计懒载甘特排布包体积。
// 阈值：首发体积 <= 123 KiB（125952 字节）。
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { startTestServer, writeReport, summarizeChecks, ROOT } from './lib/server.mjs';
import { launchBrowser, browserAvailable } from './lib/browser.mjs';

const LIMIT = 123 * 1024;
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 600) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${String(detail).slice(0, 220)}`); };

const SRC = path.join(ROOT, 'src');
const urlToDisk = (urlPath) => {
  const p = decodeURIComponent(urlPath.split('?')[0]);
  if (p === '/' || p === '/index.html') return path.join(SRC, 'web', 'index.html');
  return path.normalize(path.join(SRC, p));
};
const diskToUrl = (file) => '/' + path.relative(SRC, file).split(path.sep).join('/');

async function walkGraph(entryUrl, seen = new Map()) {
  const file = urlToDisk(entryUrl);
  if (seen.has(file)) return seen;
  const st = await stat(file);
  seen.set(file, { url: diskToUrl(file), bytes: st.size, imports: [] });
  if (file.endsWith('.html')) {
    const html = await readFile(file, 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))(?:\?[^"]*)?"/g)].map((m) => m[1]);
    for (const ref of refs) {
      if (ref.startsWith('http') || ref.startsWith('data:')) continue;
      const childUrl = ref.startsWith('/') ? ref : new URL(ref, `http://local${path.posix.dirname(entryUrl)}/`).pathname;
      seen.get(file).imports.push(childUrl);
      await walkGraph(childUrl, seen);
    }
  }
  if (file.endsWith('.js') || file.endsWith('.mjs')) {
    const code = await readFile(file, 'utf8');
    const specs = [...code.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    // 动态 import('./x.js') 也被上面的正则覆盖（import 后可接 (）
    for (const spec of specs) {
      if (spec.startsWith('http') || spec.startsWith('data:') || spec.startsWith('node:')) continue;
      const resolved = spec.startsWith('/') ? spec : new URL(spec, `http://local${path.posix.dirname(entryUrl)}/`).pathname;
      const childUrl = resolved;
      if (!seen.has(urlToDisk(childUrl))) {
        const child = await walkGraph(childUrl, seen);
        seen.get(file).imports.push(childUrl);
      }
    }
  }
  return seen;
}

// 首屏入口 HTML 中的本地样式/脚本
const indexHtml = await readFile(path.join(SRC, 'web', 'index.html'), 'utf8');
const headRefs = [...indexHtml.matchAll(/(?:href|src)="(\/[^"]+\.(?:css|js))"/g)].map((m) => m[1]);
check('首屏 HTML 仅引用概览资源（无 wall/gantt/adjust）', headRefs.every((u) => !/wall|gantt|adjust/i.test(u)), headRefs.join(', '));

const initialGraph = await walkGraph('/web/index.html');
let initialBytes = 0;
const initialFiles = [];
for (const [, meta] of initialGraph) { initialBytes += meta.bytes; initialFiles.push(`${meta.url} ${meta.bytes}B`); }
check(`首屏模块图源码体积 ${initialBytes} B <= 123 KiB`, initialBytes <= LIMIT, `${(initialBytes / 1024).toFixed(2)} KiB；${initialFiles.join(' | ')}`);

// 懒载包按真实加载边界显式归集：
//  甘特排布包 = wall.html + wall-entry + gantt 引擎 + gantt.css + 其专属共享内核
//  临调端包   = adjust.js + adjust.css（首次点选车次才注入/加载）
const bytesOfUrl = async (u) => (await stat(urlToDisk(u))).size;
const sumUrls = async (urls) => { let n = 0; for (const u of urls) n += await bytesOfUrl(u); return n; };

const ganttPackageUrls = [
  '/web/wall.html', '/web/wall/wall-entry.js', '/web/wall/gantt.js', '/web/wall/gantt.css',
  '/shared/layout.js', '/shared/schedule-model.js', '/shared/prng.js',
];
const adjustPackageUrls = ['/web/wall/adjust.js', '/web/wall/adjust.css'];
const ganttPackageBytes = await sumUrls(ganttPackageUrls);
const adjustPackageBytes = await sumUrls(adjustPackageUrls);
const ganttDetail = [];
for (const u of ganttPackageUrls) ganttDetail.push(`${u}:${await bytesOfUrl(u)}B`);
const adjustDetail = [];
for (const u of adjustPackageUrls) adjustDetail.push(`${u}:${await bytesOfUrl(u)}B`);
check(`懒载甘特排布包 ${(ganttPackageBytes / 1024).toFixed(1)} KiB < 96 KiB`, ganttPackageBytes < 96 * 1024, ganttDetail.join(' | '));
check(`临调端包 ${(adjustPackageBytes / 1024).toFixed(1)} KiB < 32 KiB`, adjustPackageBytes < 32 * 1024, adjustDetail.join(' | '));

// 浏览器真实口径
let browser = null;
let browserResult = null;
if (!browserAvailable()) {
  console.log('SKIP 浏览器口径：未找到 Chromium/Playwright 浏览器（静态模块图审计仍有效）');
  browserResult = { skipped: true, reason: 'NO_BROWSER' };
} else {
  const srv = await startTestServer({ config: 'config/verify.config.json' });
  try {
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(srv.baseUrl + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('table.overview tbody tr');
    await page.waitForTimeout(400);
    const rt = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] || {};
      const res = performance.getEntriesByType('resource').map((e) => ({
        name: e.name, initiator: e.initiatorType, decoded: e.decodedBodySize || 0, transfer: e.transferSize || 0,
      }));
      return { navDecoded: nav.decodedBodySize || 0, res };
    });
    const origin = new URL(srv.baseUrl).origin;
    const staticRes = rt.res.filter((r) => /\.(html|css|js)(\?|$)/.test(r.name) && new URL(r.name).origin === origin);
    const browserStaticBytes = rt.navDecoded + staticRes.reduce((n, r) => n + r.decoded, 0);
    const lazyRequested = rt.res.filter((r) => /\/wall\/|gantt|adjust/i.test(r.name)).map((r) => r.name);
    const apiBytes = rt.res.filter((r) => r.initiator === 'fetch' || r.name.includes('/api/')).reduce((n, r) => n + r.decoded, 0);
    browserResult = { browserStaticBytes, apiBytes, staticResources: staticRes.map((r) => ({ url: new URL(r.name).pathname, decoded: r.decoded })), lazyRequested, pageErrors: errors };
    check(`浏览器首屏静态资源 decodedBodySize ${browserStaticBytes} B <= 123 KiB`, browserStaticBytes <= LIMIT,
      `${(browserStaticBytes / 1024).toFixed(2)} KiB；资源 ${browserResult.staticResources.map((r) => `${r.url}:${r.decoded}`).join(', ')}`);
    check('首屏未请求甘特/临调懒载包', lazyRequested.length === 0, lazyRequested.join(', ') || '无 wall/gantt/adjust 请求');
    check('首屏无页面脚本错误', errors.length === 0, errors.join(' | '));
    await browser.close();
  } catch (e) {
    browserResult = { error: String(e?.message || e) };
    check('浏览器预算采集', false, e?.message || String(e));
    await browser.close().catch(() => {});
  } finally {
    await srv.stop();
  }
}

const summary = summarizeChecks(checks);
const report = {
  line: 'first-paint-budget',
  title: '检视线三·首屏体积与懒载分包',
  time: new Date().toISOString(),
  limitBytes: LIMIT,
  sourceGraph: {
    initialBytes,
    initialFiles,
    ganttPackageBytes,
    adjustPackageBytes,
  },
  browser: browserResult,
  ...summary,
  status: summary.failed === 0 ? 'PASS' : 'FAIL',
  checks,
};
const file = await writeReport('check-budget', report);
console.log(`\n[check-budget] ${summary.passed}/${summary.total} passed; 首屏源码 ${(initialBytes / 1024).toFixed(2)} KiB / 甘特包 ${(ganttPackageBytes / 1024).toFixed(1)} KiB / 临调包 ${(adjustPackageBytes / 1024).toFixed(1)} KiB -> ${file}`);
process.exit(summary.failed === 0 ? 0 : 1);
