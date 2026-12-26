// 「判已存入待发」这句话必须是真的（下半：界面与补发）。
//
// 规矩：
//   - 断网时发的判，本机真的存下了才说「已存入待发」并收起判框；没存下就如实说没发出去，判框和字留着。
//   - 队列里有待发的判时，回到前台也补发一次，不只等开机和「联网」事件。同一时刻只跑一轮补发，同一条不发两遍。
//
// 整个 App 真跑起来测（test/app-harness.mjs）。入队本身的规矩见 test/outbox-enqueue.test.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review, queuedRuling } from './app-harness.mjs';

const R1 = { id: 'rv_01DDDDDDDDDDDDDDDDDDDDDDD1', title: '断网时写判的那一折' };
const R2 = { id: 'rv_01DDDDDDDDDDDDDDDDDDDDDDD2', title: '有一条判等着补发的那一折' };
const WAITING = '上次断网时写的判';
const app = await bootApp({
  width: 1440,
  reviews: [R1, R2].map((r) => review(r.id, r.title)),
  outbox: [queuedRuling(R2.id, 'queued-1', WAITING)],
  down: ['decide'],                       // 开机时发决定这一类请求不通：开机那一轮补发发不出去
});
const { $, $$, until, service } = app;
const topJudge = () => $$('.actions .btn-ghost').find((b) => b.textContent.trim() === '判');
const sendButton = () => $$('.zongpi-card .anno-save').pop();

test('队列里有待发的判：回到前台补发一次（不只等开机和联网事件）', async () => {
  await until(() => app.outbox().find((it) => it.id === 'queued-1')?.tries === 1, '开机那一轮补发试过、没发出去，仍在队列里');
  assert.equal(service.decisions.length, 0);
  await until(() => /待发 1 条/.test($('.offline-outbox')?.textContent || ''), '顶上挂着「待发 1 条」');

  service.down.delete('decide');          // 服务恢复了；浏览器一直「在线」，不会有联网事件
  app.pollNow();                          // 读者切回这个标签页
  await until(() => service.decisions.length === 1, '回到前台时把待发的那条补发出去');
  assert.equal(service.decisions[0].review_id, R2.id);
  assert.equal(service.decisions[0].note, WAITING);
  await until(() => app.outbox().length === 0 && !$('.offline-outbox'), '发成后出队，「待发」条收掉');

  // 紧接着再回一次前台：队列已空，不该再发第二条
  app.pollNow();
  await app.sleep(60);
  assert.equal(service.decisionPosts.length, 1, '同一条判只发一遍');
});

test('断网时发判、本机又存不下：判框不收、字还在，提示没发出去而不是「已存入待发」', async () => {
  assert.equal(app.openId(), R1.id);
  app.click(topJudge());
  await until(() => app.card(), '判框打开');
  const typed = '信号不好的地方写的一长段判';
  app.type($('.zongpi-card textarea'), typed);

  service.down.add('detail');             // 断网：发判的请求直接失败
  app.setStorageFull(true);               // 本机也存不下
  app.click(sendButton());
  await until(() => /判呈递失败/.test(app.notice()), '如实提示没发出去');
  assert.doesNotMatch(app.notice(), /已存入待发/);
  assert.equal(app.card()?.note, typed, '没存下就不该收判框、丢掉打的字');
  assert.equal(app.outbox().length, 0, '队列里确实没有这一条');

  // 本机又存得下了：再发一次，这回入队，判框才收
  app.setStorageFull(false);
  app.click(sendButton());
  await until(() => /已存入待发/.test(app.notice()), '存下了才说已存入待发');
  await until(() => !app.card(), '入队后判框收起');
  assert.deepEqual(app.outbox().map((it) => it.body), [typed]);
});
