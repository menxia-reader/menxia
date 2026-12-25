// 判框的「用途」（判 / 画可 / 关）跟着这一折、这一次打开走。
//
// 带题的折，画可与关也要先在判框里答题，所以三种决定共用一张卡，卡上的标题和按钮说明它这次是哪一种。
// 规矩：
//   - 读者按「判」打开的卡，发出去的就是判（request_changes）——不管之前在哪一折、按过什么。
//   - 换一折，卡从头来过，不带上一折选的用途。
//   - 卡上写的是哪一种，发出去的就是哪一种。
// 手机底栏和题签行各有一颗「判」，两处是同一条规矩。
//
// 整个 App 真跑起来测（test/app-harness.mjs）：点按钮、打字，看假服务收到的决定。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review, question } from './app-harness.mjs';

// 每条用例用自己的一对折（带题的甲、没题的乙），互不牵连：前一条就算把折判掉了，后一条照测
const pair = (n) => ({
  a: { id: `rv_01AAAAAAAAAAAAAAAAAAAAAAA${n}`, title: `甲${n}（带题）` },
  b: { id: `rv_01BBBBBBBBBBBBBBBBBBBBBBB${n}`, title: `乙${n}（没题）` },
});
const P = [pair(1), pair(2), pair(3), pair(4)];
const app = await bootApp({
  width: 390,
  reviews: P.flatMap(({ a, b }) => [review(a.id, a.title, { questions: [question('q1', '选 A 还是 B？')] }), review(b.id, b.title)]),
});
const { $, $$, until, service } = app;
const sendButton = () => $$('.zongpi-card .anno-save').pop();
const lastDecision = () => service.decisions.at(-1);
const topJudge = () => $$('.actions .btn-ghost').find((b) => b.textContent.trim() === '判');
const closeCard = async () => {
  if (!app.card()) return;
  app.click($('.zongpi-card .anno-ghost'));
  await until(() => !app.card(), '判框收起');
};
const openReview = async ({ id, title }) => {
  await closeCard();
  if (app.openId() !== id) app.click(app.listItem(title));
  await until(() => app.openId() === id && $('#doc [data-line]'), `打开 ${title}`);
};
const statusOf = ({ id }) => service.reviews.find((r) => r.id === id).status;

test('同一折：先按画可（出答题卡），再从底栏按判——打开的是判，呈出去的也是判', async () => {
  const { a } = P[0];
  await openReview(a);
  app.click(app.barButton('画 可'));
  await until(() => app.card()?.verdict === 'approve', '画可的答题卡打开');

  app.click(app.barButton('判'));                       // 改主意了：底栏「判」先把卡收起
  await until(() => !app.card(), '卡收起');
  app.click(app.barButton('判'));                       // 再按一次打开
  const card = await until(() => app.card(), '判框打开');
  assert.equal(card.verdict, 'request_changes', '底栏「判」打开的卡应是判，不该还是上一次的画可');
  assert.equal(card.sendLabel, '呈判');

  const before = service.decisions.length;
  await app.choose($('.zongpi-card .decision-opt input'));
  app.type($('.zongpi-card textarea'), '这版不行，第二节要重写');
  app.click(sendButton());
  await until(() => service.decisions.length > before, '决定发到服务端');
  assert.equal(lastDecision().review_id, a.id);
  assert.equal(lastDecision().verdict, 'request_changes');
  assert.equal(lastDecision().note, '这版不行，第二节要重写');
  assert.equal(statusOf(a), 'open', '这折不该被画可');
});

test('换一折：上一折按过画可、卡还开着，到下一折从底栏按判——打开的是判，呈出去的也是判', async () => {
  const { a, b } = P[1];
  await openReview(a);
  app.click(app.barButton('画 可'));
  await until(() => app.card()?.verdict === 'approve', '甲折的画可答题卡打开');

  app.click(app.listItem(b.title));                     // 卡还开着就去点清单里的另一折
  await until(() => app.openId() === b.id && $('#doc [data-line]'), `打开 ${b.title}`);
  assert.equal(app.card(), null, '换折后卡应收起');
  app.click(app.barButton('判'));
  const card = await until(() => app.card(), '乙折的判框打开');
  assert.equal(card.verdict, 'request_changes', '乙折的卡不该带着甲折选的画可');
  assert.equal(card.sendLabel, '呈判');

  const before = service.decisions.length;
  app.type($('.zongpi-card textarea'), '先别动，等我想想');
  app.click(sendButton());
  await until(() => service.decisions.length > before, '决定发到服务端');
  assert.equal(lastDecision().review_id, b.id);
  assert.equal(lastDecision().verdict, 'request_changes');
  assert.equal(statusOf(b), 'open', '乙折不该被画可');
});

test('换一折：上一折选了「关」，到下一折从底栏按判——同样是判', async () => {
  const { a, b } = P[2];
  await openReview(a);
  app.click($('.reject-btn'));
  await until(() => app.card()?.verdict === 'reject', '甲折的「关」答题卡打开');

  app.click(app.listItem(b.title));
  await until(() => app.openId() === b.id && $('#doc [data-line]'), `打开 ${b.title}`);
  app.click(app.barButton('判'));
  const card = await until(() => app.card(), '乙折的判框打开');
  assert.equal(card.verdict, 'request_changes', '乙折的卡不该带着甲折选的「关」');
  assert.equal(card.sendLabel, '呈判');
});

test('卡上写的是哪一种，发出去的就是哪一种：题签行的判、画可答题卡各发各的', async () => {
  const { a } = P[3];
  await openReview(a);
  app.click(topJudge());
  const judge = await until(() => app.card(), '题签行「判」打开判框');
  assert.equal(judge.verdict, 'request_changes');
  await closeCard();

  // 画可的答题卡：卡上是画可，发出去就是画可（这条路本来就对，钉住别让上面的复位把它也关掉）
  app.click(app.barButton('画 可'));
  const approve = await until(() => app.card(), '画可的答题卡打开');
  assert.equal(approve.verdict, 'approve');
  assert.equal(approve.sendLabel, '画 可');
  const before = service.decisions.length;
  await app.choose($('.zongpi-card .decision-opt input'));
  app.click(sendButton());
  await until(() => service.decisions.length > before, '决定发到服务端');
  assert.equal(lastDecision().review_id, a.id);
  assert.equal(lastDecision().verdict, 'approve');
});
