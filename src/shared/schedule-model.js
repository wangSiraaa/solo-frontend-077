// 排班表领域模型：可控种子即时铺就数十条线路、数百趟全天班次；
// 排班修订以不可变方式生成新版本，旧快照原样保留供滞后消费与封存追溯。
// 本模块为纯 ESM，Node 服务与 Node 单测共用。

import { mulberry32, hashSeed, randInt, pick } from './prng.js';

const KIND_POOL = ['主干线', '主干线', '主干线', '支线', '快线', '专线'];

function shuffle(rng, arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function inWindow(t, win) {
  return Array.isArray(win) && t >= win[0] && t <= win[1];
}

/** 依据时段给出下一发车间隔（分钟），高峰密、平峰疏。 */
function nextHeadway(t, g, rng) {
  if (inWindow(t, g.morningPeak) || inWindow(t, g.eveningPeak)) {
    return randInt(rng, g.peakHeadwayMin[0], g.peakHeadwayMin[1]);
  }
  if (t < g.morningPeak?.[0]) return randInt(rng, g.earlyHeadwayMin[0], g.earlyHeadwayMin[1]);
  if (t > g.eveningPeak?.[1]) return randInt(rng, g.lateHeadwayMin[0], g.lateHeadwayMin[1]);
  return randInt(rng, g.offHeadwayMin[0], g.offHeadwayMin[1]);
}

/** 一条线路的全天班次（含高峰密集插班，时长 > 高峰间隔 => 甘特必须分泳道防撞）。 */
export function generateTrips(routeId, spec, g, rng) {
  const trips = [];
  let seq = 0;
  let t = g.firstDepartureMin + randInt(rng, 0, 6);
  const last = g.lastDepartureMin;
  while (t <= last) {
    const dur = randInt(rng, g.tripDurationMin[0], g.tripDurationMin[1]);
    const dir = spec.loop ? 0 : trips.length % 2 === 0 ? 0 : 1;
    seq += 1;
    trips.push({
      id: `${routeId}-T${String(seq).padStart(3, '0')}`,
      routeId,
      seq,
      dir,
      depMin: t,
      durMin: dur,
      endMin: t + dur,
      loadPct: 22 + Math.floor(rng() * 76),
    });
    t += nextHeadway(t, g, rng);
  }
  return trips;
}

export function buildRoute(spec, config, salt, rev) {
  const rng = mulberry32(hashSeed(salt));
  const trips = generateTrips(spec.routeId, spec, config.generation, rng);
  return {
    ...spec,
    rev,
    tripCount: trips.length,
    firstDepMin: trips[0] ? trips[0].depMin : null,
    lastDepMin: trips.at(-1) ? trips.at(-1).depMin : null,
    trips,
  };
}

/** 服务起盘：用配置中的可控种子一次性铺出整版排班。 */
export function buildSchedule(config, now = new Date()) {
  const seed = Number(config.seed) >>> 0;
  const metaRng = mulberry32(hashSeed(`meta:${seed}`));
  const numberPool = shuffle(metaRng, config.namePools.routeNumbers);
  const placePool = shuffle(metaRng, config.namePools.places);
  const palette = config.palette;
  const routes = [];

  for (const spec of config.specialRoutes ?? []) {
    routes.push(buildRoute(spec, config, `${seed}:${spec.routeId}:rev1`, 1));
  }

  for (let i = 0; i < config.generation.generatedRoutes; i++) {
    const routeId = `R-${String(i + 1).padStart(2, '0')}`;
    const number = numberPool[i % numberPool.length];
    const placeA = placePool[(i * 2) % placePool.length];
    let placeB = placePool[(i * 2 + 1) % placePool.length];
    if (placeB === placeA) placeB = placePool[(i * 2 + 2) % placePool.length];
    const spec = {
      routeId,
      code: number,
      name: `${placeA}—${placeB}`,
      kind: pick(metaRng, KIND_POOL),
      from: placeA,
      to: placeB,
      loop: false,
      palette: palette[(i + (config.specialRoutes?.length ?? 0)) % palette.length],
      trafficControl: null,
      spareCapacity: config.defaultSpareCapacity ?? 4,
    };
    routes.push(buildRoute(spec, config, `${seed}:${routeId}:rev1`, 1));
  }

  return {
    version: 1,
    seed,
    generatedAt: now.toISOString(),
    dayStartMin: config.service.dayStartMin,
    dayEndMin: config.service.dayEndMin,
    routes,
    revisions: [],
  };
}

/**
 * 单条线路排班修订：只重建该线路（种子盐带新 rev），全局版本 +1，
 * 返回全新排班对象；旧对象由服务端快照表保留，绝不就地改写。
 */
export function reviseRoute(schedule, config, routeId, reason, now = new Date()) {
  const idx = schedule.routes.findIndex((r) => r.routeId === routeId);
  if (idx === -1) return { error: 'ROUTE_NOT_FOUND' };
  const oldRoute = schedule.routes[idx];
  const nextRev = oldRoute.rev + 1;
  const rebuilt = buildRoute(oldRoute, config, `${schedule.seed}:${routeId}:rev${nextRev}`, nextRev);
  const newVersion = schedule.version + 1;
  const revision = {
    version: newVersion,
    routeId,
    routeName: rebuilt.name,
    reason: reason || '调度员发起的排班修订',
    at: now.toISOString(),
  };
  const next = {
    ...schedule,
    version: newVersion,
    revisedAt: now.toISOString(),
    routes: schedule.routes.map((r, i) => (i === idx ? rebuilt : r)),
    revisions: [...schedule.revisions, revision],
  };
  return { schedule: next, revision, previousVersion: schedule.version };
}

export function findTrip(schedule, tripId) {
  for (const route of schedule.routes) {
    const trip = route.trips.find((t) => t.id === tripId);
    if (trip) return { route, trip };
  }
  return null;
}

export function scheduleStats(schedule) {
  return {
    routeCount: schedule.routes.length,
    tripCount: schedule.routes.reduce((n, r) => n + r.tripCount, 0),
    peakOverlapMax: schedule.routes.reduce((m, r) => {
      let maxOverlap = 0;
      const pts = [];
      for (const t of r.trips) {
        pts.push([t.depMin, 1], [t.endMin, -1]);
      }
      pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let cur = 0;
      for (const [, d] of pts) { cur += d; maxOverlap = Math.max(maxOverlap, cur); }
      return Math.max(m, maxOverlap);
    }, 0),
  };
}
