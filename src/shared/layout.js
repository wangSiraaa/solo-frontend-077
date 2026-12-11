// 甘特排布的纯几何内核：泳道分配（区间着色）与像素几何，
// 不依赖 DOM，Node 单测与浏览器两条渲染路径共用同一套零重叠约束。

/**
 * 贪心区间着色，把时间互相重叠的班次分到不同泳道。
 * intervals: [{ id, start, end }]，时间单位为“相对日起点的分钟”。
 * gapMin 为同泳道相邻班次的安全间隔。
 * 返回 { assignment: Map<id, lane>, laneCount }。
 */
export function packLanes(intervals, gapMin = 1) {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end || String(a.id).localeCompare(String(b.id)));
  const laneLastEnd = [];
  const assignment = new Map();
  for (const iv of sorted) {
    let lane = -1;
    for (let i = 0; i < laneLastEnd.length; i++) {
      if (laneLastEnd[i] + gapMin <= iv.start) {
        lane = i;
        break;
      }
    }
    if (lane === -1) {
      lane = laneLastEnd.length;
      laneLastEnd.push(iv.end);
    } else {
      laneLastEnd[lane] = iv.end;
    }
    assignment.set(iv.id, lane);
  }
  return { assignment, laneCount: laneLastEnd.length };
}

/** 分钟偏移 -> 预设网格桶序号（Path A 的声明式网格轨道）。 */
export function bucketOf(offsetMin, bucketMin) {
  return Math.floor(offsetMin / bucketMin);
}

/**
 * Path B：按实测可用宽度集中换算每条班次的像素矩形。
 * 所有几何一次算出，调用方应批量写样式，避免读写交错。
 * rowH / gap 为泳道行高与行间距（px）。
 */
export function computePixelGeometry(trips, widthPx, spanMin, { rowH = 20, gap = 3, padPx = 0 } = {}) {
  const intervals = trips.map((t) => ({ id: t.id, start: t.depMin, end: t.depMin + t.durMin }));
  const { assignment, laneCount } = packLanes(intervals);
  const ppm = widthPx / spanMin;
  const rects = new Map();
  for (const t of trips) {
    const lane = assignment.get(t.id);
    // 右端钳制，杜绝亚像素舍入把色块推出轨道。
    const x = padPx + t.depMin * ppm;
    const w = Math.max(1, Math.min(t.durMin * ppm, widthPx - x - padPx));
    const y = lane * (rowH + gap);
    rects.set(t.id, { x, y, w, h: rowH, lane });
  }
  const trackHeight = laneCount === 0 ? 0 : laneCount * rowH + (laneCount - 1) * gap;
  return { rects, laneCount, trackHeight, ppm };
}

/**
 * 对一组已渲染矩形做两两相交审计（验收脚本在浏览器里用真实 DOMRect 复核，
 * 这里保留纯函数版本供 Node 单测）。
 * rects: [{ id, routeId, x, y, w, h }]，坐标系需在同一轨道内。
 */
export function findOverlapPairs(rects, tolerancePx = 0.5) {
  const pairs = [];
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i];
    for (let j = i + 1; j < rects.length; j++) {
      const b = rects[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > tolerancePx && oy > tolerancePx) {
        pairs.push({ a: a.id, b: b.id, overlapX: +ox.toFixed(2), overlapY: +oy.toFixed(2) });
      }
    }
  }
  return pairs;
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}
