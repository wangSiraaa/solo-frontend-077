// 公交调度墙 · 单机服务（零第三方依赖）
//  - 静态托管 src/web 首屏概览与 src/shared 同构模块
//  - /api 提供种子排班、版本快照、路况管制/机动运力查询、临调单封存
// 启动：node server/server.js [--config config/dispatch.config.json]
//                        [--port 8080] [--data-dir runtime]

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSchedule, reviseRoute, findTrip, scheduleStats } from '../src/shared/schedule-model.js';
import { packLanes } from '../src/shared/layout.js';
import { minToHHMM, formatDateTime } from '../src/shared/format.js';
import { OrderLedger } from './order-ledger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { config: 'config/dispatch.config.json', port: Number(process.env.PORT || 8080), dataDir: 'runtime' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config') args.config = argv[++i];
    else if (a === '--port') args.port = Number(argv[++i]);
    else if (a === '--data-dir') args.dataDir = argv[++i];
  }
  if (!path.isAbsolute(args.config)) args.config = path.join(ROOT, args.config);
  if (!path.isAbsolute(args.dataDir)) args.dataDir = path.join(ROOT, args.dataDir);
  return args;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, body, headers = {}) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length, ...headers });
  res.end(buf);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('BODY_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('BAD_JSON')); }
    });
    req.on('error', reject);
  });
}

function createServer({ config, ledger }) {
  // 起盘：可控种子即时铺就整版排班；保留每个版本的不可变快照。
  let schedule = buildSchedule(config);
  const snapshots = new Map([[schedule.version, schedule]]);

  const capacityRemaining = (route) => {
    const used = ledger.countForRoute(route.routeId);
    return Math.max(0, Number(route.spareCapacity ?? 0) - used);
  };

  const controlStatus = (route) => {
    const c = route.trafficControl;
    if (c && c.active) {
      return { controlled: true, status: 'CONTROLLED', reason: c.reason, segment: c.segment ?? null, updatedAt: c.updatedAt ?? null };
    }
    return { controlled: false, status: 'CLEAR', reason: null, segment: null, updatedAt: null };
  };

  const overviewRow = (route) => {
    const { laneCount } = packLanes(route.trips.map((t) => ({ id: t.id, start: t.depMin, end: t.depMin + t.durMin })));
    return {
      routeId: route.routeId,
      code: route.code,
      name: route.name,
      kind: route.kind,
      from: route.from,
      to: route.to,
      loop: !!route.loop,
      palette: route.palette,
      rev: route.rev,
      tripCount: route.tripCount,
      peakLanes: laneCount,
      firstDeparture: route.firstDepMin == null ? null : minToHHMM(route.firstDepMin),
      lastDeparture: route.lastDepMin == null ? null : minToHHMM(route.lastDepMin),
      trafficControl: controlStatus(route),
      spareCapacity: Number(route.spareCapacity ?? 0),
      spareRemaining: capacityRemaining(route),
      orderCount: ledger.countForRoute(route.routeId),
    };
  };

  const eligibilityFor = ({ tripId, version }) => {
    const currentVersion = schedule.version;
    const versionNum = version == null || version === '' ? null : Number(version);
    const fresh = versionNum === null || Number.isNaN(versionNum) ? true : versionNum === currentVersion;
    const found = findTrip(schedule, tripId);
    const blockers = [];
    if (!fresh) blockers.push({ code: 'SCHEDULE_STALE', message: `排班快照已滞后：客户端版本 v${versionNum}，当前版本 v${currentVersion}` });
    if (!found) {
      blockers.push({ code: 'TRIP_NOT_FOUND', message: `当前排班中找不到车次 ${tripId}` });
      return {
        trip: null, scheduleVersion: versionNum ?? currentVersion, currentVersion, fresh,
        trafficControl: null, capacity: null, eligible: false, blockers,
      };
    }
    const { route, trip } = found;
    const control = controlStatus(route);
    const remaining = capacityRemaining(route);
    if (control.controlled) blockers.push({ code: 'TRAFFIC_CONTROL', message: `交通管制挂起：${control.reason}` });
    if (remaining <= 0) blockers.push({ code: 'CAPACITY_ZERO', message: '机动运力余数为 0，无法再派车' });
    return {
      trip: {
        tripId: trip.id, routeId: route.routeId, routeCode: route.code, routeName: route.name,
        depMin: trip.depMin, departure: minToHHMM(trip.depMin), durMin: trip.durMin,
        endDeparture: minToHHMM(trip.endMin), dir: trip.dir, loadPct: trip.loadPct,
      },
      scheduleVersion: currentVersion,
      clientVersion: versionNum ?? currentVersion,
      currentVersion,
      fresh,
      trafficControl: control,
      capacity: { routeId: route.routeId, spareTotal: Number(route.spareCapacity ?? 0), spareRemaining: remaining, consumed: ledger.countForRoute(route.routeId) },
      eligible: blockers.length === 0,
      blockers,
    };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method;

    try {
      // ---------- API ----------
      if (pathname.startsWith('/api/')) {
        if (pathname === '/api/health' && method === 'GET') {
          return sendJson(res, 200, { ok: true, service: 'bus-dispatch-wall', time: new Date().toISOString() });
        }
        if (pathname === '/api/config' && method === 'GET') {
          return sendJson(res, 200, config);
        }
        if (pathname === '/api/overview' && method === 'GET') {
          return sendJson(res, 200, {
            version: schedule.version,
            seed: schedule.seed,
            generatedAt: schedule.generatedAt,
            stats: scheduleStats(schedule),
            routes: schedule.routes.map(overviewRow),
          });
        }
        if (pathname === '/api/schedule' && method === 'GET') {
          const v = url.searchParams.get('version');
          if (v != null && v !== '') {
            const snap = snapshots.get(Number(v));
            if (!snap) return sendJson(res, 404, { error: 'SCHEDULE_VERSION_UNKNOWN', version: Number(v) });
            return sendJson(res, 200, snap);
          }
          return sendJson(res, 200, schedule);
        }
        if (pathname === '/api/schedule/versions' && method === 'GET') {
          return sendJson(res, 200, {
            current: schedule.version,
            versions: [...snapshots.keys()].sort((a, b) => a - b).map((v) => ({
              version: v,
              generatedAt: snapshots.get(v).generatedAt,
              revisions: snapshots.get(v).revisions,
            })),
            revisions: schedule.revisions,
          });
        }
        if (pathname === '/api/schedule/revise' && method === 'POST') {
          const body = await readBody(req);
          if (!body.routeId) return sendJson(res, 400, { error: 'ROUTE_ID_REQUIRED' });
          const result = reviseRoute(schedule, config, String(body.routeId), String(body.reason || '').slice(0, 200));
          if (result.error) return sendJson(res, 404, { error: result.error });
          schedule = result.schedule;
          snapshots.set(schedule.version, schedule);
          return sendJson(res, 200, { ok: true, scheduleVersion: schedule.version, revision: result.revision, previousVersion: result.previousVersion });
        }
        if (pathname === '/api/adjust/eligibility' && method === 'GET') {
          const tripId = url.searchParams.get('tripId') || '';
          const version = url.searchParams.get('version');
          if (!tripId) return sendJson(res, 400, { error: 'TRIP_ID_REQUIRED' });
          return sendJson(res, 200, eligibilityFor({ tripId, version }));
        }
        if (pathname === '/api/adjustments' && method === 'GET') {
          const routeId = url.searchParams.get('routeId') || undefined;
          const chain = ledger.verifyChain();
          return sendJson(res, 200, { orders: ledger.list(routeId), count: ledger.orders.length, routeCount: routeId ? ledger.countForRoute(routeId) : ledger.orders.length, chainOk: chain.ok });
        }
        if (pathname === '/api/adjustments/verify' && method === 'GET') {
          const chain = ledger.verifyChain();
          return sendJson(res, chain.ok ? 200 : 409, chain);
        }
        if (pathname === '/api/adjustments' && method === 'POST') {
          const body = await readBody(req);
          const errors = [];
          if (!body.tripId || typeof body.tripId !== 'string') errors.push('tripId 必填');
          if (!Number.isInteger(Number(body.version))) errors.push('version 必须为排班版本号');
          const KINDS = ['ADVANCE', 'DELAY', 'DIVERT', 'SPARE'];
          if (!KINDS.includes(body.kind)) errors.push('kind 必须是 ADVANCE/DELAY/DIVERT/SPARE');
          if (typeof body.reason !== 'string' || !body.reason.trim()) errors.push('reason 必填');
          if (body.reason && body.reason.length > 200) errors.push('reason 过长');
          if (body.note && String(body.note).length > 500) errors.push('note 过长');
          if (body.newDepartureMin != null && (Number.isNaN(Number(body.newDepartureMin)) || Number(body.newDepartureMin) < 0 || Number(body.newDepartureMin) > 1500)) {
            errors.push('newDepartureMin 非法');
          }
          if (errors.length) return sendJson(res, 400, { error: 'VALIDATION_FAILED', errors });

          const version = Number(body.version);
          if (version !== schedule.version) {
            return sendJson(res, 409, {
              error: 'SCHEDULE_STALE',
              message: `所选车次基于排班 v${version}，当前已修订至 v${schedule.version}；请刷新排班墙后重新开单`,
              clientVersion: version,
              currentVersion: schedule.version,
            });
          }
          const found = findTrip(schedule, body.tripId);
          if (!found) return sendJson(res, 404, { error: 'TRIP_NOT_FOUND', tripId: body.tripId });
          const { route, trip } = found;

          // 服务端独立复核两道闸门，绝不信任客户端的拦截结论。
          const control = controlStatus(route);
          if (control.controlled) {
            return sendJson(res, 422, { error: 'TRAFFIC_CONTROL_BLOCKED', message: `交通管制挂起，禁止开单：${control.reason}`, trafficControl: control });
          }
          const remaining = capacityRemaining(route);
          if (remaining <= 0) {
            return sendJson(res, 422, { error: 'CAPACITY_EXHAUSTED', message: '机动运力余数归零，禁止开单', capacity: { spareTotal: route.spareCapacity, spareRemaining: 0 } });
          }

          const now = new Date();
          const day = now.toISOString().slice(0, 10).replace(/-/g, '');
          const id = `ADJ-${day}-${String(ledger.orders.length + 1).padStart(4, '0')}`;
          const order = await ledger.append({
            id,
            createdAt: now.toISOString(),
            createdAtText: formatDateTime(now),
            routeId: route.routeId,
            routeCode: route.code,
            routeName: route.name,
            tripId: trip.id,
            tripDeparture: minToHHMM(trip.depMin),
            tripDurationMin: trip.durMin,
            scheduleVersion: schedule.version,
            routeRev: route.rev,
            kind: body.kind,
            kindText: { ADVANCE: '提前发车', DELAY: '延后发车', DIVERT: '临时绕行', SPARE: '加派机动车' }[body.kind],
            newDepartureMin: body.newDepartureMin == null ? null : Number(body.newDepartureMin),
            newDeparture: body.newDepartureMin == null ? null : minToHHMM(Number(body.newDepartureMin)),
            reason: String(body.reason).trim(),
            note: body.note ? String(body.note).trim() : '',
            operator: String(body.operator || config.app?.operator || '值班调度员').slice(0, 40),
            status: 'SEALED',
            capacityConsumed: 1,
          });
          return sendJson(res, 201, { ok: true, order, eligibility: eligibilityFor({ tripId: trip.id, version: schedule.version }) });
        }
        // 单据资源的其他写方法一律拒绝（封存不可改）。
        if (pathname.startsWith('/api/adjustments')) {
          if (method === 'GET') {
            const id = pathname.split('/').pop();
            const order = ledger.getById(decodeURIComponent(id));
            if (!order) return sendJson(res, 404, { error: 'ORDER_NOT_FOUND' });
            return sendJson(res, 200, { order });
          }
          res.setHeader('allow', 'GET, POST');
          return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: '临调单已封存，不允许修改或删除' });
        }
        return sendJson(res, 404, { error: 'NO_API_ROUTE', path: pathname });
      }

      // ---------- 静态资源（源码即站点，无构建产物） ----------
      let relPath = pathname;
      if (pathname === '/' || pathname === '/index.html') relPath = '/web/index.html';
      else if (pathname === '/wall.html' || pathname === '/wall') relPath = '/web/wall.html';
      const filePath = path.normalize(path.join(ROOT, 'src', relPath));
      const srcRoot = path.join(ROOT, 'src');
      if (!filePath.startsWith(srcRoot + path.sep) && filePath !== srcRoot) {
        return sendJson(res, 403, { error: 'FORBIDDEN' });
      }
      let st;
      try { st = await stat(filePath); } catch { return sendJson(res, 404, { error: 'NOT_FOUND', path: pathname }); }
      if (st.isDirectory()) {
        return sendJson(res, 404, { error: 'NOT_FOUND', path: pathname });
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'content-length': st.size,
        'cache-control': 'no-store',
      });
      const buf = await readFile(filePath);
      res.end(buf);
    } catch (err) {
      if (err?.message === 'BAD_JSON') return sendJson(res, 400, { error: 'BAD_JSON' });
      if (err?.message === 'BODY_TOO_LARGE') return sendJson(res, 413, { error: 'BODY_TOO_LARGE' });
      console.error('[server]', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'INTERNAL', message: String(err?.message || err) });
      else res.end();
    }
  });

  return { server, getSchedule: () => schedule, snapshots };
}

async function main() {
  const args = parseArgs(process.argv);
  const config = JSON.parse(await readFile(args.config, 'utf8'));
  const ledger = await new OrderLedger(path.join(args.dataDir, 'orders.jsonl')).load();
  if (!ledger.chainOk) console.warn(`[ledger] 警告：封存链校验未通过 @seq ${ledger.brokenAt}`);
  const { server, getSchedule } = createServer({ config, ledger });
  server.listen(args.port, '0.0.0.0', () => {
    const stats = scheduleStats(getSchedule());
    console.log('────────────────────────────────────────────────────');
    console.log('  公交调度墙 · 服务起盘完成（单机，零依赖）');
    console.log(`  配置清单 : ${args.config}`);
    console.log(`  可控种子 : ${config.seed}（重跑同种子即同一版排班）`);
    console.log(`  排班规模 : ${stats.routeCount} 条线路 / ${stats.tripCount} 趟班次 / 峰值最大并发 ${stats.peakOverlapMax}`);
    console.log(`  首屏概览 : http://localhost:${args.port}/`);
    console.log(`  调度墙   : http://localhost:${args.port}/wall.html`);
    console.log(`  封存账本 : ${path.join(args.dataDir, 'orders.jsonl')}（链校验 ${ledger.chainOk ? 'OK' : 'BROKEN'}，已有单据 ${ledger.orders.length}）`);
    console.log('────────────────────────────────────────────────────');
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => { console.error(err); process.exit(1); });
