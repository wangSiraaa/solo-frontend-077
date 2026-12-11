// 验收脚本公共：浏览器发现与启动。优先使用本工作区为 arm64 环境准备的
// 本地 Chromium 包装器，其次 Playwright 缓存与系统浏览器；都没有则返回 null（脚本跳过）。
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function resolveExecutable() {
  if (process.env.CHROME_EXECUTABLE && existsSync(process.env.CHROME_EXECUTABLE)) {
    return process.env.CHROME_EXECUTABLE;
  }
  const localWrapper = path.join(ROOT, '.tools', 'chrome-wrapper.sh');
  const localChromium = path.join(ROOT, '.tools', 'chrome-linux', 'chrome');
  if (existsSync(localWrapper) && existsSync(localChromium)) return localWrapper;
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch { /* ignore */ }
  for (const candidate of [
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/local/bin/chromium',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function browserAvailable() {
  return resolveExecutable() !== null;
}

export async function launchBrowser({ gc = true } = {}) {
  const executablePath = resolveExecutable();
  if (!executablePath) {
    const err = new Error('NO_BROWSER');
    err.code = 'NO_BROWSER';
    throw err;
  }
  const args = [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--force-color-profile=srgb',
  ];
  if (gc) {
    args.push('--js-flags=--expose-gc');
    args.push('--enable-precise-memory-info');
  }
  return chromium.launch({ executablePath, headless: true, args });
}

/** 在浏览器上下文里安装 CLS 采集（每次导航自动重挂）。 */
export async function installClsCollector(context) {
  await context.addInitScript(() => {
    window.__cls = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__cls.push({ value: Number(e.value.toFixed(6)), hadRecentInput: !!e.hadRecentInput });
        }
      }).observe({ type: 'layout-shift' });
    } catch { /* 旧内核忽略 */ }
  });
}
