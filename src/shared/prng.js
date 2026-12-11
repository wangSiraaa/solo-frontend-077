// 可控种子随机数：浏览器与 Node 共用，保证“同一颗种子铺出同一版排班”。

/** FNV-1a 32bit，把任意字符串/数字种子归一为 uint32。 */
export function hashSeed(input) {
  let h = 0x811c9dc5;
  const s = String(input);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32：轻量、确定性、足够均匀的 PRNG。 */
export function mulberry32(seed) {
  let a = typeof seed === 'number' ? seed >>> 0 : hashSeed(seed);
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 区间整数 [min, max]（含端点）。 */
export function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

/** 从数组中按确定性随机取一项。 */
export function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}
