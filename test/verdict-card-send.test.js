// 画可 / 关 的答题卡：发出去的，必须是读者在**眼前这一版**上亲手按的那一种；没发成的，一个字不丢。
//
// 带题的折，画可与关要先在判框里答题（卡上的标题和按钮写着这次是画可还是关）。规矩：
//   - 卡开着时读者点「刷新看新版」切到新版：卡和里面的字、作答都留着，但用途回到「判」——
//     要画可 / 关新版，得在新版上再按一次画可 / 关。新版的详情还没到（或取不到）时，卡上的题照样在、必答照样拦。
//   - 新版把题换了：新版里已经没有的选项不算作答，这题要重新答。
//   - 画可 / 关没发成（比如这折已经出了新版，被服务端拦下）：卡不收，字和作答原样留着；发成了才收卡。
//   - 「更新」小框同理：没发成不收、说明还在；发成了才收。
//
// 整个 App 真跑起来测（test/app-harness.mjs）：点按钮、打字，看假服务收到的请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review, question, dispatch } from './app-harness.mjs';

// 每条用例用自己的一折，互不牵连
const R = (n, title) => ({ id: `rv_01AAAAAAAAAAAAAAAAAAAAAAA${n}`, title });
const R1 = R(1, '切版后马上呈的那一折');
const R2 = R(2, '新版取不到的那一折');
const R3 = R(3, '画可被拦下的那一折');
const R4 = R(4, '关被拦下的那一折');
const R5 = R(5, '新版换了题的那一折');
const R6 = R(6, '写更新说明的那一折');
const optional = (q) => ({ ...q, required: false });
const app = await bootApp({
  width: 1440,
  reviews: [
    ...[R1, R2, R3, R4].map((r) => review(r.id, r.title, { questions: [question('q1', '选 A 还是 B？')] })),
    review(R5.id, R5.title, { questions: [question('q1', '保留还是删除？'), optional(question('q2', '顺手改标题吗？'))] }),
    review(R6.id, R6.title),
  ],
});
const { $, $$, until, service } = app;
const sendButton = () => $$('.zongpi-card .anno-save').pop();
const approveButton = () => $('.btn-qinci');
const rejectButton = () => $('.reject-btn');
const noteBox = () => $('.zongpi-card textarea');
const option = (qid, oid) => $$(`.zongpi-card .decision-q[data-qid="${qid}"] .decision-opt input`).find((i) => i.value === oid);
const answersOnCard = () => app.cardQuestions().map(({ id, chosen }) => ({ id, chosen }));
const postsFor = ({ id }) => service.decisionPosts.filter((p) => p.review_id === id);
const statusOf = ({ id }) => service.reviews.find((r) => r.id === id).status;
const fetchedRevisions = ({ id }) => service.contentHits.filter((h) => h.id === id).map((h) => h.no);
const switchButton = () => $('.notice-new-rev') || $('.new-rev-bar .refresh-reload');
const openReview = async ({ id, title }) => {
  service.down.clear();                                 // 上一条不管成败，网先恢复，别牵连这一条
  if (app.card()) { app.click($('.zongpi-card .anno-ghost')); await until(() => !app.card(), '判框收起'); }
  if (app.openId() !== id) app.click(app.listItem(title));
  await until(() => app.openId() === id && $('#doc [data-line]'), `打开 ${title}`);
};
/** 打开画可（或关）的答题卡，选一个选项、写几句。 */
const fillCard = async (button, verdict, { choose = ['q1', 'a'], note }) => {
  app.click(button());
  await until(() => app.card()?.verdict === verdict, '答题卡打开');
  await app.choose(option(...choose));
  app.type(noteBox(), note);
};
/** agent 推一版新的，后台轮询跑一轮，等这一轮把「有新版」说出来（读者正在写，所以页面不换）。 */
const newRevisionArrives = async ({ id }, opts) => {
  const no = service.pushRevision(id, opts);
  app.pollNow();
  await until(() => app.notice().includes(`v${no}`), `后台轮询报出 v${no}`);
  assert.ok(switchButton(), '应有「刷新看新版」');
  return no;
};

test('画可的答题卡开着时切到新版：不替他把新版画可——卡回到「判」，题、作答、字都在；这时呈出去的是判', async () => {
  await openReview(R1);
  const note = '第二节的数字再核一遍';
  await fillCard(approveButton, 'approve', { note });
  await newRevisionArrives(R1);

  const release = service.holdDetail();                 // 新版的详情还在路上
  try {
    app.click(switchButton());
    await until(() => /已切到最新版/.test(app.notice()), '切到新版');
    const card = app.card();
    assert.equal(card?.verdict, 'request_changes', '切到新版后卡不该还停在「画可」上：新版他还没按过画可');
    assert.equal(card.sendLabel, '呈判');
    assert.equal(card.note, note, '字应留着');
    assert.deepEqual(answersOnCard(), [{ id: 'q1', chosen: ['a'] }], '新版详情没到之前，卡上的题和已答的也该在');
    app.click(sendButton());                            // 切过去紧接着就按了卡上的发送
  } finally {
    release();                                          // 这条不管成败都放行，别把后面的用例一起卡住
  }
  await until(() => postsFor(R1).length > 0, '决定发到服务端');
  await until(() => !app.card(), '呈出后卡收起');
  assert.deepEqual(postsFor(R1), [{ review_id: R1.id, revision_no: 2, verdict: 'request_changes', note, answers: [{ question_id: 'q1', option_ids: ['a'] }] }]);
  assert.equal(statusOf(R1), 'open', '这折不该被画可');
});

test('切到新版而新版的详情取不到：卡同样回到「判」，题和必答的校验都还在', async () => {
  await openReview(R2);
  const note = '先别定，等我看完新版';
  await fillCard(approveButton, 'approve', { note });
  await newRevisionArrives(R2);

  service.down.add('detail');
  app.click(switchButton());
  await until(() => /展折失败/.test($('#doc')?.textContent || ''), '新版取不到，正文区报错');
  const card = app.card();
  assert.equal(card?.verdict, 'request_changes', '切到新版后卡不该还停在「画可」上');
  assert.equal(card.note, note, '字应留着');
  assert.deepEqual(answersOnCard(), [{ id: 'q1', chosen: ['a'] }], '详情取不到时，卡上的题和已答的也该在');
  assert.deepEqual(postsFor(R2), [], '没人按过发送，不该有任何决定发出去');

  service.down.delete('detail');                        // 网好了，他按发送
  app.click(sendButton());
  await until(() => postsFor(R2).length > 0, '决定发到服务端');
  assert.deepEqual(postsFor(R2), [{ review_id: R2.id, revision_no: 2, verdict: 'request_changes', note, answers: [{ question_id: 'q1', option_ids: ['a'] }] }]);
  assert.equal(statusOf(R2), 'open', '这折不该被画可');
});

test('画可没发成：卡不收，字和作答原样留着；切到新版后要再按一次画可才发画可，发成了才收卡', async () => {
  await openReview(R3);
  const note = '可以，就按这版';
  await fillCard(approveButton, 'approve', { note });
  await newRevisionArrives(R3);

  // 没切就发：带的是他读的 v1，被服务端拦下
  app.click(sendButton());
  await until(() => /画可失败/.test(app.notice()), '过期的画可被拦下并提示');
  assert.equal(statusOf(R3), 'open');
  assert.equal(app.card()?.verdict, 'approve', '没发成，卡不该收');
  assert.equal(app.card().note, note, '没发成，字应留着');
  assert.deepEqual(answersOnCard(), [{ id: 'q1', chosen: ['a'] }], '没发成，作答应留着');

  // 切到新版：卡回到「判」；在新版上再按画可，才发画可
  app.click(switchButton());
  await until(() => fetchedRevisions(R3).includes(2), '切到新版，取 v2 的正文');
  assert.equal(app.card()?.verdict, 'request_changes');
  app.click(approveButton());
  await until(() => app.card()?.verdict === 'approve', '在新版上重新按了画可');
  assert.equal(app.card().note, note);
  app.click(sendButton());
  await until(() => statusOf(R3) === 'approved', '画可落库');
  await until(() => !app.card(), '发成后卡收起');
  assert.deepEqual(postsFor(R3).map((p) => [p.verdict, p.revision_no]), [['approve', 1], ['approve', 2]]);
  assert.deepEqual(postsFor(R3).at(-1), { review_id: R3.id, revision_no: 2, verdict: 'approve', note, answers: [{ question_id: 'q1', option_ids: ['a'] }] });
});

test('关没发成：卡不收，字和作答原样留着', async () => {
  await openReview(R4);
  const note = '方向不对，不做了';
  await fillCard(rejectButton, 'reject', { choose: ['q1', 'b'], note });
  await newRevisionArrives(R4);

  app.click(sendButton());
  await until(() => /关失败/.test(app.notice()), '过期的关被拦下并提示');
  assert.equal(statusOf(R4), 'open');
  assert.equal(app.card()?.verdict, 'reject', '没发成，卡不该收');
  assert.equal(app.card().note, note, '没发成，字应留着');
  assert.deepEqual(answersOnCard(), [{ id: 'q1', chosen: ['b'] }], '没发成，作答应留着');
});

test('新版把题换了：新版里已经没有的选项和题不带出去，这题要重新答', async () => {
  await openReview(R5);
  const note = '标题不用动';
  await fillCard(approveButton, 'approve', { note });
  await app.choose(option('q2', 'b'));
  assert.deepEqual(answersOnCard(), [{ id: 'q1', chosen: ['a'] }, { id: 'q2', chosen: ['b'] }]);

  // 新版：q1 换成另一道题（选项也换了），q2 没有了
  const newQ1 = { id: 'q1', prompt: '上线还是回滚？', kind: 'single_choice', required: true, options: [{ id: 'x', label: '上线' }, { id: 'y', label: '回滚' }] };
  await newRevisionArrives(R5, { questions: [newQ1] });
  app.click(switchButton());
  await until(() => app.cardQuestions()[0]?.prompt === newQ1.prompt, '新版的题到了');
  assert.deepEqual(answersOnCard(), [{ id: 'q1', chosen: [] }], '旧选项在新题里没有，不该还算答过');

  app.click(sendButton());
  await app.sleep(100);
  assert.deepEqual(postsFor(R5), [], '带着旧选项的决定不该发出去');
  assert.equal(app.cardQuestions()[0].flagged, true, '这题应被标出来，请他重新答');
  assert.equal(app.card()?.note, note, '字应留着');

  await app.choose(option('q1', 'x'));
  app.click(sendButton());
  await until(() => postsFor(R5).length > 0, '决定发到服务端');
  assert.deepEqual(postsFor(R5), [{ review_id: R5.id, revision_no: 2, verdict: 'request_changes', note, answers: [{ question_id: 'q1', option_ids: ['x'] }] }]);
});

test('「更新」没发成：小框不收，写的说明还在；发成了才收', async () => {
  await openReview(R6);
  app.click($('.refresh-req-btn'));
  const box = () => $('.refresh-ask textarea');
  await until(box, '「更新」小框打开');
  const typed = '价格再核一遍，尤其第二节';
  app.type(box(), typed);
  const submit = () => dispatch($('.refresh-ask'), { type: 'submit', bubbles: true });

  service.down.add('refresh');
  submit();
  await until(() => /更新没发出去/.test(app.notice()), '没发成并提示');
  assert.equal(box()?.value, typed, '没发成，小框和里面的字应留着');

  service.down.delete('refresh');
  submit();
  await until(() => service.refreshPosts.length > 0, '「更新」请求发到服务端');
  await until(() => !box(), '发成后小框收起');
  assert.deepEqual(service.refreshPosts, [{ review_id: R6.id, note: typed }]);
});
