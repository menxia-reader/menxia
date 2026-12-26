// 停在折清单页时，后台刷新只更新清单，不替读者打开任何一折。
//
// App 每 60 秒（以及回到前台时）在后台查一次有没有新动态，查到就重拉清单。
// 规矩：
//   - 「没有哪一折开着」时自动打开队首，只在开机那一次；后台刷新重拉清单不算。
//   - 所以读者在手机上退回清单页之后，后台刷新不把他带进某一折，也不替他把那一折记成「读过」。
//
// 整个 App 真跑起来测（test/app-harness.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review, dispatch } from './app-harness.mjs';

const A = { id: 'rv_01BBBBBBBBBBBBBBBBBBBBBBB1', title: '队首那一折' };
const B = { id: 'rv_01BBBBBBBBBBBBBBBBBBBBBBB2', title: '另外一折' };
const app = await bootApp({ width: 390, reviews: [A, B].map((r) => review(r.id, r.title)) });
const { $, until, service } = app;

// 记下发给服务的每个请求（方法 + 路径），看有没有替读者取正文、记已读
const seen = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const u = new URL(String(typeof input === 'string' ? input : input.url), location.href);
  seen.push(`${init.method || 'GET'} ${u.pathname}`);
  return realFetch(input, init);
};

/** 手机上按返回键 / 侧滑返回：回到折清单页。 */
const backToList = async () => {
  dispatch(globalThis, { type: 'popstate', state: { menxia: 'list' }, bubbles: false });
  await until(() => !$('.crumb-no'), '回到清单页（没有哪一折开着）');
};

test('停在清单页时后台刷新：清单更新，但不打开任何一折，也不记已读', async () => {
  assert.equal(app.openId(), A.id, '前提：开机时自动打开队首');
  await backToList();
  seen.length = 0;
  const contentBefore = service.contentHits.length;

  service.pushRevision(B.id);            // 别的折有了新动态
  app.pollNow();
  await until(() => /清单已刷新/.test(app.notice()), '后台刷新跑完并提示清单已刷新');
  await app.sleep(50);                   // 若有人顺手开折，取文件清单 / 正文的请求这时已经发出

  assert.equal(app.openId(), '', '读者停在清单页：后台刷新不该替他打开一折');
  assert.equal(service.contentHits.length, contentBefore, '没开折就不该取正文');
  assert.deepEqual(seen.filter((r) => /\/read-state$/.test(r) && !r.startsWith('GET ')), [], '没开折就不该把哪一折记成读过');
  assert.ok(app.listItem(B.title), '清单照常在');
});

test('读者自己从清单点一折，照常打开', async () => {
  app.click(app.listItem(B.title));
  await until(() => app.openId() === B.id && $('#doc [data-line]'), `打开 ${B.title}`);
});
