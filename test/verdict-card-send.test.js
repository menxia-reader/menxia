// 画可 / 关 的答题卡：发出去的，必须是读者在**眼前这一版**上亲手按的那一种；没发成的，一个字不丢。
//
// 带题的折，画可与关要先在判框里答题（卡上的标题和按钮写着这次是画可还是关）。规矩：
//   - 卡开着时读者点「刷新看新版」切到新版：卡和里面的字、作答都留着，但用途回到「判」——
//     要画可 / 关新版，得在新版上再按一次画可 / 关。新版的详情还没到（或取不到）时，卡上的题照样在、必答照样拦。
//   - 新版把题换了：新版里已经没有的选项不算作答，这题要重新答。
//   - 画可 / 关没发成（比如这折已经出了新版，被服务端拦下）：卡不收，字和作答原样留着；发成了才收卡。
//   - 「更新」小框同理：没发成不收、说明还在；发成了才收。
//   - 一次发送回来时，只收发出它的那一张卡：这期间在别的折上、或在同一折上收了又开的卡是另一张，
//     它和里面的字原样留着。判 / 画可 / 关 同一条规矩。
//   - 发送在路上时，卡上的发送钮（和「更新」小框的确认钮）按不动，同一件事不会发两遍。
//   - 先前没送达、被退回的判，打开那一折时会带着原文填回判框。改过再发、发成了，这条就算送达：
//     这期间又带着它的原文重开的卡（离开这一折又回来、或把卡收了又开）一并收起，不留一张还能再发一遍的卡；
//     已经送达的那条也不会再被填回判框。
//     别的折上那张填回了**另一条**退回的判、正在改的卡，不归它管。
//   - 「更新」小框同一条规矩：请求在路上时取消了又打开的小框是另一个，先前那条发成后它和新写的说明都留着；
//     没取消过的小框（哪怕这期间又点了一次「更新」）还是原来那个，发成了照常收。
//
// 整个 App 真跑起来测（test/app-harness.mjs）：点按钮、打字，看假服务收到的请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review, question, dispatch, returnedRuling } from './app-harness.mjs';

// 每条用例用自己的一折，互不牵连
const R = (n, title) => ({ id: `rv_01AAAAAAAAAAAAAAAAAAAAAAA${n}`, title });
const R1 = R(1, '切版后马上呈的那一折');
const R2 = R(2, '新版取不到的那一折');
const R3 = R(3, '画可被拦下的那一折');
const R4 = R(4, '关被拦下的那一折');
const R5 = R(5, '新版换了题的那一折');
const R6 = R(6, '写更新说明的那一折');
const R7 = R(7, '判还在路上的那一折');
const R8 = R(8, '接着去写判的另一折');
const R9 = R(9, '判在路上、判框收了又开的那一折');
const RB = R('B', '画可在路上、判框收了又开的那一折');
const RC = R('C', '判在路上再按发送的那一折');
const RD = R('D', '画可在路上再按发送的那一折');
const RE = R('E', '关在路上再按发送的那一折');
const RF = R('F', '更新在路上再按确认的那一折');
const RG = R('G', '退回的判在路上、离开又回来的那一折');
const RH = R('H', '退回的判在路上、判框收了又开的那一折');
const RI = R('I', '退回的判先发出去的那一折');
const RJ = R('J', '另一条退回的判正在改的那一折');
const RK = R('K', '更新在路上、小框取消了又开的那一折');
const RL = R('L', '中途去看一眼的那一折');
const RM = R('M', '退回的判发成时、正好回到的那一折');
const RN = R('N', '更新在路上、又点了一次更新的那一折');
const RP = R('P', '带着退回的判、改用这张卡画可的那一折');
const RQ = R('Q', '带着退回的判、改用这张卡关的那一折');
// 开机前就留在本机、先前没送达被退回的判：每折一条，原文各不相同
const RETURNED = { [RG.id]: '第一节的口径要改', [RH.id]: '第二节的图要换', [RI.id]: '结论先别下', [RJ.id]: '附录的数字对不上', [RM.id]: '摘要太长', [RP.id]: '第三节的表要重排', [RQ.id]: '这一折的范围太大' };
const optional = (q) => ({ ...q, required: false });
const app = await bootApp({
  width: 1440,
  reviews: [
    ...[R1, R2, R3, R4].map((r) => review(r.id, r.title, { questions: [question('q1', '选 A 还是 B？')] })),
    review(R5.id, R5.title, { questions: [question('q1', '保留还是删除？'), optional(question('q2', '顺手改标题吗？'))] }),
    review(R6.id, R6.title),
    ...[R7, R8, R9, RC, RF].map((r) => review(r.id, r.title)),
    ...[RB, RD, RE].map((r) => review(r.id, r.title, { questions: [question('q1', '选 A 还是 B？')] })),
    ...[RG, RH, RI, RJ, RK, RL, RM, RN].map((r) => review(r.id, r.title)),
    ...[RP, RQ].map((r) => review(r.id, r.title, { questions: [question('q1', '选 A 还是 B？')] })),
  ],
  outbox: Object.entries(RETURNED).map(([id, text]) => returnedRuling(id, `returned-${id.slice(-1)}`, text)),
});
const { $, $$, until, service } = app;
const sendButton = () => $$('.zongpi-card .anno-save').pop();
const approveButton = () => $('.btn-qinci');
const rejectButton = () => $('.reject-btn');
const judgeButton = () => $$('.actions .btn-ghost').find((b) => b.textContent.trim() === '判');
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
    assert.match(app.notice(), /现在是「判」.*再按一次「画可」/, '提示里应说明：卡现在是判，画可要在新版上再按一次');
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

// ── 发送在路上时 ──
const recordedFor = ({ id }) => service.decisions.filter((d) => d.review_id === id);
/** 打开「判」的判框，写几句。 */
const writeJudge = async (note) => {
  app.click(judgeButton());
  await until(() => app.card()?.verdict === 'request_changes', '判框打开');
  app.type(noteBox(), note);
};
/** 把判框收起再打开（题签上的「判」按两次），在新开的这张卡里写字。 */
const reopenCardAndType = async (text) => {
  app.click(judgeButton());
  await until(() => !app.card(), '判框收起');
  app.click(judgeButton());
  await until(() => app.card(), '判框再打开');
  app.type(noteBox(), text);
};

test('判还在路上时去另一折写判：先前那条发成后，另一折的卡不收，写的字都在', async () => {
  await openReview(R7);
  const sent = '第三节的结论我不同意';
  const typing = '这一折的图 2 标错了';
  await writeJudge(sent);
  const release = service.holdDecisions();              // 回信还在路上
  try {
    app.click(sendButton());
    await until(() => postsFor(R7).length === 1, '判发到服务端');
    app.click(app.listItem(R8.title));
    await until(() => app.openId() === R8.id && $('#doc [data-line]'), '打开另一折');
    await writeJudge(typing);
  } finally {
    release();
  }
  await until(() => /判已呈/.test(app.notice()), '先前那条判发成并提示');
  assert.deepEqual(recordedFor(R7).map((d) => [d.verdict, d.note]), [['request_changes', sent]], '先前那条判应落库');
  assert.equal(app.openId(), R8.id);
  assert.equal(app.card()?.note, typing, '另一折上正在写的卡不该被收，字应留着');
  assert.deepEqual(postsFor(R8), [], '另一折上没人按过发送');
});

test('判还在路上时把判框收了又开、接着写：先前那条发成后，新开的卡不收，写的字都在', async () => {
  await openReview(R9);
  const sent = '先按这版改';
  const typing = '补一句：附录也要更新';
  await writeJudge(sent);
  const release = service.holdDecisions();
  try {
    app.click(sendButton());
    await until(() => postsFor(R9).length === 1, '判发到服务端');
    await reopenCardAndType(typing);
  } finally {
    release();
  }
  await until(() => /判已呈/.test(app.notice()), '先前那条判发成并提示');
  assert.equal(app.card()?.note, typing, '新开的卡不该被收，字应留着');
  assert.equal(app.card().verdict, 'request_changes');

  app.click(sendButton());                              // 新开的这张卡照常能发
  await until(() => recordedFor(R9).length === 2, '第二条判落库');
  await until(() => !app.card(), '发成后这张卡收起');
  assert.deepEqual(recordedFor(R9).map((d) => d.note), [sent, typing]);
});

test('画可还在路上时把判框收了又开、接着写：画可发成后，新开的卡不收，写的字都在', async () => {
  await openReview(RB);
  const note = '可以，就按这版';
  const typing = '另外提醒一句：下次附上数据来源';
  await fillCard(approveButton, 'approve', { note });
  const release = service.holdDecisions();
  try {
    app.click(sendButton());
    await until(() => postsFor(RB).length === 1, '画可发到服务端');
    await reopenCardAndType(typing);
    assert.equal(app.card().verdict, 'request_changes', '用「判」重新打开的卡是判');
  } finally {
    release();
  }
  await until(() => statusOf(RB) === 'approved', '画可落库');
  await until(() => /已画可/.test(app.notice()), '画可发成并提示');
  assert.equal(app.card()?.note, typing, '新开的卡不该被收，字应留着');
  assert.equal(app.card().verdict, 'request_changes');
  assert.deepEqual(postsFor(RB).map((p) => p.verdict), ['approve'], '只发过那一次画可');
});

test('发送在路上时，卡上的发送钮按不动，再按不会发第二遍（判 / 画可 / 关）', async () => {
  const cases = [
    [RC, 'request_changes', () => writeJudge('先别动第二节')],
    [RD, 'approve', () => fillCard(approveButton, 'approve', { note: '可以' })],
    [RE, 'reject', () => fillCard(rejectButton, 'reject', { choose: ['q1', 'b'], note: '不做了' })],
  ];
  for (const [r, verdict, open] of cases) {
    await openReview(r);
    await open();
    assert.equal(sendButton().disabled, false, `${verdict}：没在发的时候发送钮可按`);
    const release = service.holdDecisions();
    try {
      app.click(sendButton());
      await until(() => postsFor(r).length === 1, `${verdict} 发到服务端`);
      await app.sleep(20);
      assert.equal(sendButton()?.disabled, true, `${verdict}：发送在路上时发送钮应按不动`);
      app.click(sendButton());
      await app.sleep(50);
      assert.equal(postsFor(r).length, 1, `${verdict}：在路上时再按，不该发第二遍`);
    } finally {
      release();
    }
    await until(() => !app.card(), `${verdict} 发成后卡收起`);
    assert.deepEqual(postsFor(r).map((p) => p.verdict), [verdict]);
  }
});

test('「更新」在路上时，小框的确认钮按不动，再确认不会发第二遍', async () => {
  await openReview(RF);
  app.click($('.refresh-req-btn'));
  const box = () => $('.refresh-ask textarea');
  await until(box, '「更新」小框打开');
  const typed = '汇率换成这周的';
  app.type(box(), typed);
  const submit = () => dispatch($('.refresh-ask'), { type: 'submit', bubbles: true });
  const posts = () => service.refreshPosts.filter((p) => p.review_id === RF.id);
  assert.equal($('.refresh-ok').disabled, false, '没在发的时候确认钮可按');

  const release = service.holdRefresh();
  try {
    submit();
    await until(() => posts().length === 1, '「更新」请求发到服务端');
    await app.sleep(20);
    assert.equal($('.refresh-ok')?.disabled, true, '请求在路上时确认钮应按不动');
    submit();
    await app.sleep(50);
    assert.equal(posts().length, 1, '在路上时再确认，不该发第二遍');
  } finally {
    release();
  }
  await until(() => !box(), '发成后小框收起');
  assert.deepEqual(posts(), [{ review_id: RF.id, note: typed }]);
});

// ── 退回的判：改过再发，发送在路上时 ──
const outboxFor = ({ id }) => app.outbox().filter((it) => it.pr === id).map((it) => it.body);
/** 直接点清单换折（不经 openReview：它会先按「作罢」把眼前的卡收掉，那是另一个动作）。 */
const goTo = async ({ id, title }) => {
  app.click(app.listItem(title));
  await until(() => app.openId() === id && $('#doc [data-line]'), `打开 ${title}`);
};
/** 打开带着一条退回的判的折：等判框带着原文打开，把它改成 fixed。 */
const openReturnedAndFix = async (r, fixed) => {
  await openReview(r);
  await until(() => app.card()?.note === RETURNED[r.id], '退回的判带着原文填回判框');
  assert.deepEqual(outboxFor(r), [RETURNED[r.id]]);
  app.type(noteBox(), fixed);
};
/** 先前那条判发成、退回的那条出库之后：卡已收起，只落了一条，再按「判」是一张空卡。settle：断言之前还要等的事。 */
const assertDeliveredOnce = async (r, fixed, settle = async () => {}) => {
  await until(() => recordedFor(r).length > 0, '改过的判落库');
  await until(() => outboxFor(r).length === 0, '退回的那条出库');
  await settle();
  await app.sleep(50);
  assert.equal(app.card(), null, '这条已经送达：带着它的原文重开的卡应一并收起');
  assert.deepEqual(recordedFor(r).map((d) => [d.verdict, d.note]), [['request_changes', fixed]], '只落一条判');
  assert.deepEqual(postsFor(r).map((p) => p.note), [fixed], '只发过一次');
  app.click(judgeButton());
  await until(() => app.card(), '再按「判」');
  assert.equal(app.card().note, '', '再开的是一张空卡，不再带着已送达的那条');
};

test('退回的判改过再发，发送在路上时离开这一折又回来：发成后带着原文重开的卡一并收起，只落一条判，outbox 清空', async () => {
  const fixed = '第一节的口径要改（已补上依据）';
  await openReturnedAndFix(RG, fixed);
  const release = service.holdDecisions();
  try {
    app.click(sendButton());
    await until(() => postsFor(RG).length === 1, '判发到服务端');
    await goTo(RL);
    await goTo(RG);
    await until(() => app.card()?.note === RETURNED[RG.id], '发送还在路上：退回的那条又带着原文填回判框');
  } finally {
    release();
  }
  await assertDeliveredOnce(RG, fixed);
});

test('退回的判改过再发，发送在路上时把判框收了又开：发成后带着原文重开的卡一并收起，只落一条判，outbox 清空', async () => {
  const fixed = '第二节的图要换（换成今年的）';
  await openReturnedAndFix(RH, fixed);
  const release = service.holdDecisions();
  try {
    app.click(sendButton());
    await until(() => postsFor(RH).length === 1, '判发到服务端');
    app.click(judgeButton());
    await until(() => !app.card(), '判框收起');
    app.click(judgeButton());
    await until(() => app.card()?.note === RETURNED[RH.id], '发送还在路上：重开的卡带着退回的原文');
  } finally {
    release();
  }
  await assertDeliveredOnce(RH, fixed);
});

test('退回的判改过再发，发成的那一刻正好回到这一折：已经送达的那条不再填回判框，只落一条判', async () => {
  const fixed = '摘要太长（压到三行）';
  await openReturnedAndFix(RM, fixed);
  const release = service.holdDecisions();
  let answerRead = () => {};
  try {
    app.click(sendButton());
    await until(() => postsFor(RM).length === 1, '判发到服务端');
    await goTo(RL);
    await until(() => app.outboxReadsWaiting() === 0, '库里没有在路上的读');
    answerRead = app.holdOutboxReads();                 // 库慢：回到这一折时读 outbox 的那一次，回信晚于判发成
    await goTo(RM);
    await until(() => app.outboxReadsWaiting() > 0, '回到这一折，正在读 outbox（读到的清单里还有那条）');
    assert.equal(app.card(), null);
  } finally {
    release();
  }
  await assertDeliveredOnce(RM, fixed, async () => { answerRead(); await until(() => app.outboxReadsWaiting() === 0, '读 outbox 的回信到了'); });
});

test('一条退回的判发成时，另一折上填回了另一条退回的判、正在改的卡不收，改的字都在，它那条还在 outbox', async () => {
  const fixed = '结论先别下（等对照组）';
  const editing = '附录的数字对不上：表 3 第二行';
  await openReturnedAndFix(RI, fixed);
  const release = service.holdDecisions();
  try {
    app.click(sendButton());
    await until(() => postsFor(RI).length === 1, '判发到服务端');
    await goTo(RJ);
    await until(() => app.card()?.note === RETURNED[RJ.id], '另一折自己那条退回的判填回判框');
    app.type(noteBox(), editing);
  } finally {
    release();
  }
  await until(() => recordedFor(RI).length === 1, '先前那条判落库');
  await until(() => outboxFor(RI).length === 0, '先前那条出库');
  await app.sleep(50);
  assert.equal(app.openId(), RJ.id);
  assert.equal(app.card()?.note, editing, '另一折上正在改的卡不该被收，字应留着');
  assert.deepEqual(outboxFor(RJ), [RETURNED[RJ.id]], '另一折那条退回的判还没发，应还在 outbox');
  assert.deepEqual(postsFor(RJ), [], '另一折上没人按过发送');

  app.click(sendButton());                              // 这张卡照常能发，发成后它那条才出库
  await until(() => recordedFor(RJ).length === 1, '另一折的判落库');
  await until(() => !app.card() && outboxFor(RJ).length === 0, '发成后卡收起、那条出库');
  assert.deepEqual(recordedFor(RJ).map((d) => d.note), [editing]);
  assert.deepEqual(recordedFor(RI).map((d) => d.note), [fixed]);
});

test('判框里填着退回的判时改用这张卡画可 / 关，发送在路上把判框收了又开、接着写：发成后新开的卡不收，写的字都在，退回的那条还在 outbox', async () => {
  // 画可 / 关 发成不算把退回的那条判送达：它还在 outbox，带着它重开的卡是读者正在写的另一张卡，照「只收发出它的那张卡」办
  const typing = '重开以后接着写的这几句';
  for (const [r, button, verdict] of [[RP, approveButton, 'approve'], [RQ, rejectButton, 'reject']]) {
    await openReview(r);
    await until(() => app.card()?.note === RETURNED[r.id], `${verdict}：退回的判带着原文填回判框`);
    await fillCard(button, verdict, { note: '就这样定' });
    const release = service.holdDecisions();
    try {
      app.click(sendButton());
      await until(() => postsFor(r).length === 1, `${verdict} 发到服务端`);
      await reopenCardAndType(typing);
    } finally {
      release();
    }
    await until(() => recordedFor(r).length === 1, `${verdict} 落库`);
    await app.sleep(50);
    assert.equal(app.card()?.note, typing, `${verdict}：新开的卡不该被收，字应留着`);
    assert.deepEqual(outboxFor(r), [RETURNED[r.id]], `${verdict}：退回的那条判没发过，应还在 outbox`);
    assert.deepEqual(postsFor(r).map((p) => p.verdict), [verdict], `只发过那一次 ${verdict}`);
  }
});

test('「更新」在路上时把小框取消了又打开、接着写：先前那条发成后，重开的小框不收，新写的说明还在', async () => {
  await openReview(RK);
  const box = () => $('.refresh-ask textarea');
  const openBox = async (what) => { app.click($('.refresh-req-btn')); await until(box, what); };
  const posts = () => service.refreshPosts.filter((p) => p.review_id === RK.id);
  const first = '第一节的引用补全';
  const second = '另外：把图 1 换成新版';
  await openBox('「更新」小框打开');
  app.type(box(), first);

  const release = service.holdRefresh();
  try {
    dispatch($('.refresh-ask'), { type: 'submit', bubbles: true });
    await until(() => posts().length === 1, '「更新」请求发到服务端');
    app.click($('.refresh-ask .refresh-cancel'));
    await until(() => !box(), '小框收起');
    await openBox('小框再打开');
    app.type(box(), second);
  } finally {
    release();
  }
  await until(() => $('.refresh-req-btn')?.disabled, '先前那条「更新」发成');
  await app.sleep(50);
  assert.equal(box()?.value, second, '重开的小框不该被收，新写的说明应留着');
  assert.deepEqual(posts(), [{ review_id: RK.id, note: first }], '只发过先前那一条');
  app.click($('.refresh-ask .refresh-cancel'));
});

test('「更新」在路上时又点了一次「更新」（小框一直开着）：还是原来那个小框，发成后照常收起，只发一条', async () => {
  await openReview(RN);
  const box = () => $('.refresh-ask textarea');
  const posts = () => service.refreshPosts.filter((p) => p.review_id === RN.id);
  const typed = '表 2 的单位统一一下';
  app.click($('.refresh-req-btn'));
  await until(box, '「更新」小框打开');
  app.type(box(), typed);

  const release = service.holdRefresh();
  try {
    dispatch($('.refresh-ask'), { type: 'submit', bubbles: true });
    await until(() => posts().length === 1, '「更新」请求发到服务端');
    app.click($('.refresh-req-btn'));
    await app.sleep(20);
    assert.equal(box()?.value, typed, '小框没被取消过，字还在');
  } finally {
    release();
  }
  await until(() => !box(), '发成后小框收起');
  assert.deepEqual(posts(), [{ review_id: RN.id, note: typed }]);
});
