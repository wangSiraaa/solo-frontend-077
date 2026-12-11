// 时间/文案格式化（浏览器与 Node 通用）。

export function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 相对日起点的分钟数 -> HH:MM（1440 记作 24:00；更晚的收班跨零点带 +1）。 */
export function minToHHMM(min) {
  const m = Math.round(min);
  if (m === 24 * 60) return '24:00';
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h >= 24) return `${pad2(h - 24)}:${pad2(mm)}+1`;
  return `${pad2(h)}:${pad2(mm)}`;
}

export function formatClock(d = new Date()) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(2)} MiB`;
}

export function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sortedAsc.length) - 1;
  return sortedAsc[Math.max(0, Math.min(sortedAsc.length - 1, idx))];
}
