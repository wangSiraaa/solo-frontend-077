import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { buildSchedule, reviseRoute, findTrip, scheduleStats } from '../src/shared/schedule-model.js';
import { packLanes, computePixelGeometry, findOverlapPairs } from '../src/shared/layout.js';
import { minToHHMM } from '../src/shared/format.js';
import { OrderLedger, stableStringify, sha256 } from '../server/order-ledger.js';

const cfg = JSON.parse(await readFile(path.join(import.meta.dirname, '../config/verify.config.json'), 'utf8'));

test('可控种子：同种子同版排班，换种子不同铺表', () => {
  const a = buildSchedule(cfg);
  const b = buildSchedule(cfg);
  assert.equal(a.version, 1);
  assert.deepEqual(a.routes.map((r) => r.trips), b.routes.map((r) => r.trips));
  const other = buildSchedule({ ...cfg, seed: 999 });
  assert.notDeepEqual(other.routes.map((r) => r.trips).flat(), a.routes.map((r) => r.trips).flat());
});

test('规模符合规格：数十条线路、数百趟班次、全天时间落在服务窗', () => {
  const s = buildSchedule(cfg);
  const st = scheduleStats(s);
  assert.ok(st.routeCount >= 24, `线路数 ${st.routeCount}`);
  assert.ok(st.tripCount >= 400 && st.tripCount <= 1200, `班次 ${st.tripCount}`);
  for (const r of s.routes) {
    assert.ok(r.tripCount >= 15);
    for (const t of r.trips) {
      assert.ok(t.depMin >= cfg.service.dayStartMin - 10);
      assert.ok(t.endMin <= cfg.service.dayEndMin + 120);
      assert.ok(t.durMin > 0);
    }
  }
});

test('特殊线路状态被配置清单确定性声明', () => {
  const s = buildSchedule(cfg);
  const nh = s.routes.find((r) => r.routeId === 'R-NH01');
  assert.equal(nh.name, '南环环线');
  assert.equal(nh.trafficControl, null);
  assert.equal(nh.spareCapacity, 6);
  const ctrl = s.routes.find((r) => r.routeId === 'R-JG01');
  assert.equal(ctrl.trafficControl.active, true);
  assert.equal(s.routes.find((r) => r.routeId === 'R-CAP0').spareCapacity, 0);
  assert.equal(s.routes.find((r) => r.routeId === 'R-CAP1').spareCapacity, 1);
});

test('泳道着色后同泳道班次时间区间不相交（零重叠底线）', () => {
  const s = buildSchedule(cfg);
  for (const r of s.routes) {
    const intervals = r.trips.map((t) => ({ id: t.id, start: t.depMin, end: t.endMin }));
    const { assignment, laneCount } = packLanes(intervals, 1);
    assert.equal(assignment.size, r.trips.length);
    const lanes = new Map();
    for (const t of r.trips) {
      const lane = assignment.get(t.id);
      const arr = lanes.get(lane) ?? [];
      arr.push(t);
      lanes.set(lane, arr);
    }
    for (const [, trips] of lanes) {
      const sorted = [...trips].sort((a, b) => a.depMin - b.depMin);
      for (let i = 1; i < sorted.length; i++) {
        assert.ok(sorted[i].depMin >= sorted[i - 1].endMin + 1,
          `${r.routeId} 同泳道重叠: ${sorted[i - 1].id} vs ${sorted[i].id}`);
      }
    }
    assert.ok(laneCount >= 1);
  }
});

test('像素几何在 390/1920/3440 宽度下均无矩形重叠且不出轨道', () => {
  const s = buildSchedule(cfg);
  const span = s.dayEndMin - s.dayStartMin;
  for (const width of [390 - 90, 1920 - 240, 3440 - 250]) {
    for (const r of s.routes) {
      const offsetTrips = r.trips.map((t) => ({ ...t, depMin: t.depMin - s.dayStartMin }));
      const geo = computePixelGeometry(offsetTrips, width, span, { rowH: 20, gap: 3 });
      const rects = r.trips.map((t) => {
        const rc = geo.rects.get(t.id);
        return { id: t.id, x: rc.x, y: rc.y, w: rc.w, h: rc.h };
      });
      assert.equal(findOverlapPairs(rects).length, 0, `${r.routeId} width=${width}`);
      for (const rc of rects) assert.ok(rc.x + rc.w <= width + 0.6, `${r.routeId} 超出右边界`);
    }
  }
});

test('单线路修订生成新版本且不改写旧快照', () => {
  const s1 = buildSchedule(cfg);
  const oldNh = s1.routes.find((r) => r.routeId === 'R-NH01');
  const { schedule: s2, revision } = reviseRoute(s1, cfg, 'R-NH01', '测试修订', new Date('2026-12-11T08:00:00Z'));
  assert.equal(s2.version, 2);
  assert.equal(revision.version, 2);
  assert.equal(s1.version, 1); // 旧对象保持 v1
  assert.equal(s1.routes.find((r) => r.routeId === 'R-NH01').rev, 1);
  assert.notEqual(s2.routes.find((r) => r.routeId === 'R-NH01'), oldNh);
  assert.equal(s2.routes.find((r) => r.routeId === 'R-JG01'), s1.routes.find((r) => r.routeId === 'R-JG01'));
  assert.equal(s2.revisions.length, 1);
  assert.ok(findTrip(s1, oldNh.trips[0].id) !== null);
});

test('时间格式：1440 -> 24:00，跨零点带 +1', () => {
  assert.equal(minToHHMM(300), '05:00');
  assert.equal(minToHHMM(1440), '24:00');
  assert.equal(minToHHMM(1470), '00:30+1');
});

test('临调账本：追加即哈希链，篡改历史可被验链发现', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bus-ledger-'));
  const file = path.join(dir, 'orders.jsonl');
  const ledger = new OrderLedger(file);
  await ledger.load();
  const o1 = await ledger.append({ id: 'ADJ-1', routeId: 'R-NH01', scheduleVersion: 1, reason: 'r1' });
  const o2 = await ledger.append({ id: 'ADJ-2', routeId: 'R-NH01', scheduleVersion: 1, reason: 'r2' });
  assert.equal(o2.prevHash, o1.hash);
  assert.equal(ledger.verifyChain().ok, true);

  const reopened = await new OrderLedger(file).load();
  assert.equal(reopened.orders.length, 2);
  assert.equal(reopened.verifyChain().ok, true);

  // 篡改第一行的原因（模拟直接改库）
  const raw = await readFile(file, 'utf8');
  const tampered = raw.replace('"reason":"r1"', '"reason":"HACKED"');
  assert.notEqual(tampered, raw);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, tampered);
  const tamperedLedger = await new OrderLedger(file).load();
  assert.equal(tamperedLedger.chainOk, false);
  assert.equal(tamperedLedger.verifyChain().reason, 'HASH_MISMATCH');
  await rm(dir, { recursive: true, force: true });
});

test('稳定序列化与哈希确定性', () => {
  assert.equal(stableStringify({ a: 1, b: [2, 3] }), stableStringify({ b: [2, 3], a: 1 }));
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
