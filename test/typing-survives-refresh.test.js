// 读者打了一半的字，后台刷新不许动。
//
// App 每 60 秒（以及回到前台时）在后台查一次有没有新动态；查到正在读的这一折出了新版，平时会自动切过去。
// 规矩：
//   - 读者正在写（判框开着、某条涂归在编辑、「更新」小框开着）时，后台刷新不换页——字原样留着，
//     只告诉他「有新版」，给一颗「刷新看新版」，由他自己切。
//   - 他自己点了「刷新看新版」，写了一半的也不丢：判框连同里面的字留着，编辑中的涂归先存成草稿。
//   - 版本校验一点不松：没切之前发出去的判，带的仍是他读的那一版，服务端照旧拦下，字留在判框里。
//   - 没在写的时候，行为和以前一样：自动切到新版。
//
// 整个 App 真跑起来测（test/app-harness.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review, draft } from './app-harness.mjs';

// 每条用例用自己的一折，互不牵连
const R1 = { id: 'rv_01AAAAAAAAAAAAAAAAAAAAAAA1', title: '写判的那一折' };
const R2 = { id: 'rv_01AAAAAAAAAAAAAAAAAAAAAAA2', title: '改涂归的那一折' };
const R3 = { id: 'rv_01AAAAAAAAAAAAAAAAAAAAAAA3', title: '写更新说明的那一折' };
const app = await bootApp({
  width: 1440,
  reviews: [R1, R2, R3].map((r) => review(r.id, r.title)),
  drafts: { [R2.id]: [draft(R2.id, 'd1', '原来的批注')] },
});
const { $, $$, until, service } = app;
const sendButton = () => $$('.zongpi-card .anno-save').pop();
const topJudge = () => $$('.actions .btn-ghost').find((b) => b.textContent.trim() === '判');
const fetchedRevisions = (id) => service.contentHits.filter((h) => h.id === id).map((h) => h.no);
const openReview = async ({ id, title }) => {
  if (app.card()) { app.click($('.zongpi-card .anno-ghost')); await until(() => !app.card(), '判框收起'); }
  if (app.openId() !== id) app.click(app.listItem(title));
  await until(() => app.openId() === id && $('#doc [data-line]'), `打开 ${title}`);
};
/** agent 推一版新的，后台轮询跑一轮，等这一轮把「有新版」说出来。 */
const newRevisionArrives = async (id) => {
  const no = service.pushRevision(id);
  app.pollNow();
  await until(() => app.notice().includes(`v${no}`), `后台轮询报出 v${no}`);
  return no;
};
const switchButton = () => $('.notice-new-rev') || $('.new-rev-bar .refresh-reload');

test('正在写判时这折出了新版：页面不换、字还在；没切之前呈的判仍按他读的那版校验；自己点「刷新看新版」后带着字切过去', async () => {
  await openReview(R1);
  app.click(topJudge());
  await until(() => app.card(), '判框打开');
  const typed = '写了三分钟的一长段判：第一……第二……';
  app.type($('.zongpi-card textarea'), typed);

  // ① 后台查到新版：不换页，字还在，有「刷新看新版」
  await newRevisionArrives(R1.id);
  assert.equal(app.card()?.note, typed, '后台刷新不该收掉判框、丢掉打了一半的字');
  assert.deepEqual(fetchedRevisions(R1.id), [1], '读者没点之前，不该替他换到新版');
  assert.ok($('.new-rev-bar'), '题签下应挂着「有新版」条');
  assert.ok($('.notice-new-rev'), '提示里应有「刷新看新版」');

  // ② 没切就呈：带的是他读的 v1，服务端拦下；字留在判框里，决定没落库
  app.click(sendButton());
  await until(() => /判呈递失败/.test(app.notice()), '过期的判被拦下并提示');
  assert.equal(service.decisions.length, 0, '写在旧版上的判不该生效');
  assert.equal(app.card()?.note, typed, '被拦下后字应留在判框里');
  assert.ok($('.notice-new-rev'), '被拦下的提示旁就该有「刷新看新版」');

  // ③ 他自己点「刷新看新版」：切到 v2，判框和字原样留着；再呈就落在 v2 上
  app.click(switchButton());
  await until(() => fetchedRevisions(R1.id).includes(2), '切到新版，取 v2 的正文');
  await until(() => !$('.new-rev-bar') && !$('.notice-new-rev'), '切过去后「有新版」提示收掉');
  await until(() => /已切到最新版/.test(app.notice()), '提示已切到最新版');
  assert.doesNotMatch(app.notice(), /再按一次/, '判的卡切过去还是判，提示里不用多说「再按一次」');
  assert.equal(app.card()?.note, typed, '他自己切版时，判框里的字也该留着');
  app.click(sendButton());
  await until(() => service.decisions.length === 1, '判发到服务端');
  assert.deepEqual(service.decisions[0], { review_id: R1.id, revision_no: 2, verdict: 'request_changes', note: typed });
  await until(() => !app.card(), '呈出后判框收起');

  // ④ 没在写了：再来新版，照旧自动切过去
  const no = await newRevisionArrives(R1.id);
  await until(() => fetchedRevisions(R1.id).includes(no), `自动切到 v${no}`);
  assert.match(app.notice(), /已切到最新版/);
  assert.equal($('.new-rev-bar'), null);
});

test('正在改一条涂归时这折出了新版：编辑框和字还在；点「刷新看新版」时把写了一半的存成草稿', async () => {
  await openReview(R2);
  app.click(await until(() => $('#margin-col .anno-note'), '草稿卡渲出来'));
  const editor = () => $('#margin-col .anno-card textarea');
  await until(editor, '草稿进入编辑');
  const typed = '改了一半的批注，比原来长得多';
  app.type(editor(), typed);

  await newRevisionArrives(R2.id);
  assert.equal(editor()?.value, typed, '后台刷新不该关掉编辑框、丢掉打了一半的字');
  assert.deepEqual(fetchedRevisions(R2.id), [1], '读者没点之前，不该替他换到新版');

  app.click(switchButton());
  await until(() => fetchedRevisions(R2.id).includes(2), '切到新版');
  assert.equal(app.savedDrafts(R2.id).find((d) => d.id === 'd1')?.note, typed, '切版时编辑中的字应存进草稿');
});

test('正在「更新」小框里写说明时这折出了新版：小框和字还在', async () => {
  await openReview(R3);
  app.click($('.refresh-req-btn'));
  const box = () => $('.refresh-ask textarea');
  await until(box, '「更新」小框打开');
  const typed = '价格再核一遍，尤其第二节';
  app.type(box(), typed);

  await newRevisionArrives(R3.id);
  assert.equal(box()?.value, typed, '后台刷新不该关掉小框、丢掉打了一半的字');
  assert.deepEqual(fetchedRevisions(R3.id), [1], '读者没点之前，不该替他换到新版');

  app.click(switchButton());
  await until(() => fetchedRevisions(R3.id).includes(2), '切到新版');
  assert.equal(box()?.value, typed, '他自己切版时，小框里的字也该留着');
});
