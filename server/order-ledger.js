// 临调单封存账本：仅追加 JSONL + 逐条 SHA-256 哈希链。
// 服务不提供任何修改/删除接口；历史单据只能读取与验链，满足“严密封存可溯”。

import { createHash } from 'node:crypto';
import { readFile, appendFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const GENESIS_HASH = '0'.repeat(64);

/** 稳定序列化：对象键排序，保证哈希与字段顺序无关。 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export class OrderLedger {
  constructor(file) {
    this.file = file;
    this.orders = [];
    this.chainOk = true;
    this.brokenAt = null;
  }

  async load() {
    await mkdir(path.dirname(this.file), { recursive: true });
    if (!existsSync(this.file)) return this;
    const raw = await readFile(this.file, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        this.orders.push(JSON.parse(trimmed));
      } catch {
        this.chainOk = false;
        this.brokenAt = this.orders.length + 1;
      }
    }
    const verify = this.verifyChain();
    this.chainOk = verify.ok;
    this.brokenAt = verify.brokenSeq ?? null;
    return this;
  }

  /** 重算哈希链；任何对历史行的篡改/补写都会在这里暴露。 */
  verifyChain() {
    let prev = GENESIS_HASH;
    for (const o of this.orders) {
      const { hash, ...payload } = o;
      const expectPrev = o.prevHash ?? GENESIS_HASH;
      if (expectPrev !== prev) return { ok: false, brokenSeq: o.seq, reason: 'PREV_HASH_MISMATCH' };
      const expectHash = sha256(stableStringify(payload));
      if (hash !== expectHash) return { ok: false, brokenSeq: o.seq, reason: 'HASH_MISMATCH' };
      prev = hash;
    }
    return { ok: true, count: this.orders.length };
  }

  /** 追加一张已封存单据；返回带 seq/hash 的完整记录。 */
  async append(record) {
    const seq = this.orders.length + 1;
    const prevHash = this.orders.length ? this.orders[this.orders.length - 1].hash : GENESIS_HASH;
    const order = {
      ...record,
      seq,
      sealed: true,
      prevHash,
    };
    order.hash = sha256(stableStringify({ ...order }));
    await appendFile(this.file, `${JSON.stringify(order)}\n`, 'utf8');
    this.orders.push(order);
    return order;
  }

  list(routeId) {
    const rows = routeId ? this.orders.filter((o) => o.routeId === routeId) : [...this.orders];
    return rows.reverse(); // 最新在前，存档可溯
  }

  countForRoute(routeId) {
    return this.orders.reduce((n, o) => n + (o.routeId === routeId ? 1 : 0), 0);
  }

  getById(id) {
    return this.orders.find((o) => o.id === id) ?? null;
  }
}
