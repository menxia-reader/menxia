// 没取到，要说出来——不能让「没取到」看起来和「没有」一个样。
//
// 开一折时，正文之外还要取这折的批注串和判；清单之外还要取「已画可」那一栏。规矩：
//   - 这些取不到时，和别的取不到（已关的折、清单、正文）一样在屏幕上给一条提示，
//     而不是悄悄当成「这折没有批注 / 没有判」「还没有画可过的折」。
//   - 取到的那一半照常显示，读折不受影响。
//
// 整个 App 真跑起来测（test/app-harness.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review } from './app-harness.mjs';

const R1 = { id: 'rv_01EEEEEEEEEEEEEEEEEEEEEEE1', title: '开机打开的那一折' };
const R2 = { id: 'rv_01EEEEEEEEEEEEEEEEEEEEEEE2', title: '批注取不到的那一折' };
const R3 = { id: 'rv_01EEEEEEEEEEEEEEEEEEEEEEE3', title: '判取不到的那一折' };
const app = await bootApp({
  width: 1440,
  reviews: [R1, R2, R3].map((r) => review(r.id, r.title)),
  down: ['approved'],                     // 开机时「已画可」那一栏的清单取不到
});
const { $, until, service } = app;
const openReview = async ({ id, title }) => {
  app.click(app.listItem(title));
  await until(() => app.openId() === id && $('#doc [data-line]'), `打开 ${title}`);
};

test('「已画可」的清单没取到：给一条提示；待审清单和读折照常', async () => {
  await until(() => /已画可的折没取到/.test(app.notice()), '提示已画可的折没取到');
  assert.equal(app.openId(), R1.id, '待审清单照常、第一折照常打开');
  assert.ok(app.listItem(R2.title) && app.listItem(R3.title));
  service.down.delete('approved');
});

test('这折的批注串没取到：给一条提示，正文照常读', async () => {
  service.down.add('comments');
  await openReview(R2);
  await until(() => /批注.*没取到/.test(app.notice()), '提示这折的批注没取到');
  assert.ok($('#doc [data-line]'), '正文照常');
  service.down.delete('comments');
});

test('这折的判没取到（批注串取到了）：同样给一条提示', async () => {
  service.down.add('decisions');
  await openReview(R3);
  await until(() => /判.*没取到/.test(app.notice()), '提示这折的判没取到');
  assert.ok($('#doc [data-line]'), '正文照常');
  service.down.delete('decisions');
});

test('都取到时不多话：开一折没有「没取到」的提示', async () => {
  await openReview(R1);
  await app.sleep(80);
  assert.doesNotMatch(app.notice(), /没取到/);
});
