// 验收脚本公共：拉起/关闭本机零依赖服务（独立端口 + 临时数据目录）。
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const REPORT_DIR = path.join(ROOT, 'runtime', 'reports');
export const SHOT_DIR = path.join(ROOT, 'runtime', 'shots');

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

export async function startTestServer({ config = 'config/verify.config.json', dataDir } = {}) {
  const port = await getFreePort();
  const dir = dataDir || mkdtempSync(path.join(os.tmpdir(), 'bus-verify-'));
  const child = spawn(process.execPath, [
    path.join(ROOT, 'server', 'server.js'),
    '--config', path.join(ROOT, config),
    '--port', String(port),
    '--data-dir', dir,
  ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });
  child.on('exit', (code) => { if (code !== 0 && code !== null) logs += `\n[server exited code ${code}]`; });

  const baseUrl = `http://127.0.0.1:${port}`;
  let lastErr = null;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) break;
    } catch (e) { lastErr = e; }
    await new Promise((r) => setTimeout(r, 100));
    if (i === 119) throw new Error(`测试服务未就绪: ${lastErr?.message || ''}\n${logs}`);
  }

  return {
    baseUrl, port, dataDir: dir, child,
    logs: () => logs,
    async stop() {
      if (child.killed) return;
      child.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      if (!child.killed) child.kill('SIGKILL');
    },
  };
}

export async function writeReport(name, report) {
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(REPORT_DIR, { recursive: true });
  const file = path.join(REPORT_DIR, `${name}.json`);
  await writeFile(file, JSON.stringify(report, null, 2), 'utf8');
  return file;
}

export function summarizeChecks(checks) {
  const passed = checks.filter((c) => c.ok).length;
  return { total: checks.length, passed, failed: checks.length - passed };
}
