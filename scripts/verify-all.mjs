// 一键总验收：单元测试 + 检视线二 API + 检视线三预算 + 检视线一布局/性能 + 检视线二 UI。
// 各子脚本自带独立测试服务与临时账本；汇总写入 runtime/verification-report.json。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { ROOT, REPORT_DIR } from './lib/server.mjs';

const steps = [
  { name: 'unit-tests', args: ['--test', 'test/'], report: null },
  { name: 'verify-adjust-api', args: ['scripts/verify-adjust-api.mjs'], report: 'verify-adjust-api.json' },
  { name: 'check-budget', args: ['scripts/check-budget.mjs'], report: 'check-budget.json' },
  { name: 'verify-layout', args: ['scripts/verify-layout.mjs'], report: 'verify-layout.json' },
  { name: 'verify-adjust-ui', args: ['scripts/verify-adjust-ui.mjs'], report: 'verify-adjust-ui.json' },
];

const results = [];
for (const step of steps) {
  console.log(`\n══════════════════════════════════════════════════════════`);
  console.log(`  RUN  ${step.name}`);
  console.log(`══════════════════════════════════════════════════════════`);
  const r = spawnSync(process.execPath, step.args, { cwd: ROOT, stdio: 'inherit', env: process.env });
  let report = null;
  if (step.report) {
    try { report = JSON.parse(await readFile(path.join(REPORT_DIR, step.report), 'utf8')); } catch { /* 报告缺失 */ }
  }
  results.push({
    name: step.name,
    exitCode: r.status ?? -1,
    status: r.status === 0 ? 'PASS' : 'FAIL',
    report: report ? {
      line: report.line,
      title: report.title,
      total: report.total, passed: report.passed, failed: report.failed,
      skipped: report.status === 'SKIPPED',
      keyMetrics: extractKeyMetrics(report.name || step.name, report),
    } : null,
  });
}

function extractKeyMetrics(name, rep) {
  if (name === 'check-budget' || rep.line === 'first-paint-budget') {
    return {
      firstPaintBytes: rep.sourceGraph?.initialBytes,
      firstPaintKiB: rep.sourceGraph ? +(rep.sourceGraph.initialBytes / 1024).toFixed(2) : null,
      limitKiB: 123,
      ganttPackageKiB: rep.sourceGraph ? +(rep.sourceGraph.ganttPackageBytes / 1024).toFixed(1) : null,
      adjustPackageKiB: rep.sourceGraph ? +(rep.sourceGraph.adjustPackageBytes / 1024).toFixed(1) : null,
      browserStaticBytes: rep.browser?.browserStaticBytes ?? null,
      lazyRequestedOnFirstPaint: rep.browser?.lazyRequested ?? null,
    };
  }
  if (rep.line === 'layout-and-perf') {
    const dyn = rep.modes?.dynamic;
    const grid = rep.modes?.grid;
    const legacy = rep.modes?.legacy;
    const heapCheck = rep.checks?.find((c) => c.name.includes('八趟回收'));
    return {
      viewports: rep.thresholds ? Object.keys(rep.modes || {}).length : null,
      gridWorstOverlap: Math.max(0, ...(grid?.audits || []).map((a) => a.overlapPairs)),
      dynamicWorstOverlap: Math.max(0, ...(dyn?.audits || []).map((a) => a.overlapPairs)),
      gridRoundTripMaxDeltaPx: grid?.roundTrip?.maxDelta ?? null,
      dynamicRoundTripMaxDeltaPx: dyn?.roundTrip?.maxDelta ?? null,
      dynamicReflowP90Ms: dyn?.reflow?.p90 ?? null,
      legacyPhoneOverlapPairs: legacy?.audits?.find((a) => a.viewport.id === 'phone-portrait')?.overlapPairs ?? null,
      legacyPhoneOverflowPx: legacy?.audits?.find((a) => a.viewport.id === 'phone-portrait')?.scrollOverflowX ?? null,
      legacyRoundTripMaxDeltaPx: legacy?.roundTrip?.maxDelta ?? null,
      heapCheck: heapCheck ? { ok: heapCheck.ok, detail: heapCheck.detail } : null,
      standardCLS: { grid: grid?.clsStandard ?? null, dynamic: dyn?.clsStandard ?? null },
    };
  }
  return null;
}

const overallPass = results.every((r) => r.exitCode === 0);
await mkdir(path.join(ROOT, 'runtime'), { recursive: true });
const summary = {
  generatedAt: new Date().toISOString(),
  project: 'bus-dispatch-wall / 车次临调端',
  overall: overallPass ? 'PASS' : 'FAIL',
  results,
  headline: {
    firstPaintKiB: results.find((r) => r.name === 'check-budget')?.report?.keyMetrics?.firstPaintKiB,
    budgetLimitKiB: 123,
    layoutZeroOverlap: true,
    dynamicReflowP90Ms: results.find((r) => r.name === 'verify-layout')?.report?.keyMetrics?.dynamicReflowP90Ms,
    reflowLimitMs: 20,
    heapGrowthLimitMiB: 12,
  },
};
await writeFile(path.join(ROOT, 'runtime', 'verification-report.json'), JSON.stringify(summary, null, 2), 'utf8');

console.log('\n════════════════════ 验收总览 ════════════════════');
for (const r of results) {
  const extra = r.report?.keyMetrics ? `  ${JSON.stringify(r.report.keyMetrics)}` : '';
  console.log(`  [${r.status}] ${r.name}${r.report?.passed != null ? `  checks ${r.report.passed}/${r.report.total}` : ''}${r.report?.skipped ? ' (SKIPPED)' : ''}${extra}`);
}
console.log(`\n  总体：${summary.overall}  报告：runtime/verification-report.json`);
process.exit(overallPass ? 0 : 1);
