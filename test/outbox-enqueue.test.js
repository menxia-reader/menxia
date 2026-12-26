// 「判已存入待发」这句话必须是真的（上半：入队本身）。
//
// 断网时发的判落进本机的 outbox（IndexedDB）。规矩：
//   - 只有这一条**真的存下了**（写它的那个事务提交了）才算入队；写请求出错、或事务在提交时被中止
//     （本机存不下了等），enqueue 如实回 false——调用方据此不收判框、不丢字。
//
// 在 node 里拿一个最小的假 IndexedDB 直接测 src/offline.js。界面上的那一半见 test/outbox-retry.test.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── enqueue：存下了才算入队 ──
// mode：'ok'＝照常提交；'request-error'＝写请求出错；'abort-on-commit'＝写请求成功，事务提交时被中止
function fakeIndexedDB(mode, rows) {
  const later = (fn) => setTimeout(fn, 0);
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      const t = {};
      t.objectStore = () => ({
        put: (v) => {
          const r = {};
          later(() => {
            if (mode === 'request-error') { r.error = new Error('QuotaExceededError'); r.onerror?.(); t.error = r.error; later(() => t.onabort?.()); return; }
            r.result = v.id; r.onsuccess?.();
            if (mode === 'abort-on-commit') { t.error = new Error('QuotaExceededError'); later(() => t.onabort?.()); return; }
            rows.set(v.id, v); later(() => t.oncomplete?.());
          });
          return r;
        },
      });
      return t;
    },
  };
  return { open: () => { const r = {}; later(() => { r.result = db; r.onsuccess?.(); }); return r; } };
}
// offline.js 把打开的库记在模块里：每种情形各用一份新加载的模块
const enqueueWith = async (mode) => {
  const rows = new Map();
  globalThis.indexedDB = fakeIndexedDB(mode, rows);
  try {
    const { enqueue, makeOutboxItem } = await import(`../src/offline.js?case=${mode}`);
    const ok = await enqueue(makeOutboxItem({ pr: 'rv_X', body: '断网时写的判', backend: 'service' }));
    return { ok, stored: rows.size };
  } finally { delete globalThis.indexedDB; }
};

test('enqueue：这一条存下了（事务提交了）才回 true', async () => {
  assert.deepEqual(await enqueueWith('ok'), { ok: true, stored: 1 });
});

test('enqueue：写请求出错 → 回 false，不谎报已入队', async () => {
  assert.deepEqual(await enqueueWith('request-error'), { ok: false, stored: 0 });
});

test('enqueue：写请求成功、但事务提交时被中止 → 回 false，不谎报已入队', async () => {
  assert.deepEqual(await enqueueWith('abort-on-commit'), { ok: false, stored: 0 });
});
