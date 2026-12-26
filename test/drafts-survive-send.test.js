// 没呈上去的涂归草稿不许丢。
//
// 草稿存在本机（localStorage，按折），是这里唯一不可再生的东西。规矩：
//   - 一批呈成之后，只清**这一批呈上去的那几条**。呈递在路上时新写下的、或者改过的，原样留着。
//   - 同一个浏览器的两个标签页共用一份草稿：别的标签页存下的，这一页跟着看得到，
//     这一页下一次保存也不会把那边写的盖掉。
//
// 整个 App 真跑起来测（test/app-harness.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootApp, review, draft, dispatch } from './app-harness.mjs';

const R1 = { id: 'rv_01CCCCCCCCCCCCCCCCCCCCCCC1', title: '途中新写一条的那一折' };
const R2 = { id: 'rv_01CCCCCCCCCCCCCCCCCCCCCCC2', title: '途中改了一条的那一折' };
const R3 = { id: 'rv_01CCCCCCCCCCCCCCCCCCCCCCC3', title: '两个标签页都开着的那一折' };
const app = await bootApp({
  width: 1440,
  reviews: [R1, R2, R3].map((r) => review(r.id, r.title)),
  drafts: {
    [R1.id]: [draft(R1.id, 'd1', '先写好的批注')],
    [R2.id]: [draft(R2.id, 'd1', '原来的批注')],
    [R3.id]: [draft(R3.id, 'd1', '这一页写的')],
  },
});
const { $, $$, until, service } = app;
const openReview = async ({ id, title }) => {
  if (app.openId() !== id) app.click(app.listItem(title));
  await until(() => app.openId() === id && $('#doc [data-line]') && $('#margin-col .anno-card'), `打开 ${title}`);
};
const draftCards = () => $$('#margin-col .anno-card').filter((c) => !c.classList.contains('anno-shown'));
const notes = (id) => app.savedDrafts(id).map((d) => d.note);
/** 点「呈」，等这一批到了服务端（回信先压着）。返回放行回信的函数。 */
const submitAndHold = async () => {
  const before = service.batchPosts.length;
  const release = service.holdBatch();
  app.click($('.btn-submit'));
  await until(() => service.batchPosts.length === before + 1, '这一批涂归到了服务端');
  return release;
};
/** 像读者一样在正文里划一句、点浮出来的钮、写批注、存。 */
const annotate = async (quote, note) => {
  const block = $$('#doc [data-line]').find((el) => el.textContent.includes(quote));
  const text = block.childNodes.find((n) => n.nodeType === 3);
  globalThis.getSelection = () => ({
    isCollapsed: false, rangeCount: 1, toString: () => quote, removeAllRanges() {},
    getRangeAt: () => ({ commonAncestorContainer: text, startContainer: text, startOffset: 0,
      getBoundingClientRect: () => ({ left: 0, right: 40, top: 0, bottom: 20 }) }),
  });
  dispatch(block, { type: 'mouseup', bubbles: true });
  app.click(await until(() => $('.zhupi-float'), '划句后浮出批注钮'));
  const editor = await until(() => $('#margin-col .anno-card textarea'), '新草稿进入编辑');
  app.type(editor, note);
  app.click($('#margin-col .anno-card .anno-save'));
  await until(() => !$('#margin-col .anno-card textarea'), '新草稿存下');
};

test('呈递在路上时新写下的草稿：这一批呈成之后它还在', async () => {
  await openReview(R1);
  const release = await submitAndHold();
  await annotate('内容一', '呈递途中新写的');
  assert.deepEqual(notes(R1.id), ['先写好的批注', '呈递途中新写的'], '前提：新草稿已存到本机');

  release();
  await until(() => /已呈回/.test(app.notice()), '这一批呈成');
  assert.equal(service.batchPosts.at(-1).comments.length, 1, '呈上去的只有点「呈」时的那一条');
  assert.deepEqual(notes(R1.id), ['呈递途中新写的'], '呈成后只清呈上去的那一条，途中新写的留着');
  assert.equal(draftCards().length, 1, '页面上也还挂着它');
});

test('呈递在路上时改过的草稿：这一批呈成之后留着改过的字', async () => {
  await openReview(R2);
  const release = await submitAndHold();
  app.click(await until(() => $('#margin-col .anno-note'), '草稿卡'));
  const editor = await until(() => $('#margin-col .anno-card textarea'), '草稿进入编辑');
  app.type(editor, '呈出去之后又补了一句');
  app.click($('#margin-col .anno-card .anno-save'));
  await until(() => notes(R2.id)[0] === '呈出去之后又补了一句', '改过的字存到本机');

  release();
  await until(() => /已呈回/.test(app.notice()), '这一批呈成');
  assert.equal(service.batchPosts.at(-1).comments[0].body, '原来的批注', '呈上去的是点「呈」时的那一版');
  assert.deepEqual(notes(R2.id), ['呈出去之后又补了一句'], '改过的字没呈上去，就不该被清掉');
});

test('别的标签页存下的草稿：这一页跟着看得到，这一页再保存也不把它盖掉', async () => {
  await openReview(R3);
  assert.equal(draftCards().length, 1);
  // 另一个标签页在同一折上存了一条（同一份 localStorage，这一页收到 storage 事件）
  const key = `zhupi.drafts.${R3.id}`;
  const items = [...app.savedDrafts(R3.id), { ...draft(R3.id, 'd2', '另一个标签页写的'), blockLine: 7, line: 7, quote: '内容一。', quoteRaw: '内容一。' }];
  localStorage.setItem(key, JSON.stringify({ items }));
  dispatch(globalThis, { type: 'storage', key, newValue: localStorage.getItem(key), bubbles: false });
  await until(() => draftCards().length === 2, '这一页也显示出那一条');

  // 这一页接着改自己的那条并保存
  app.click($$('#margin-col .anno-note').find((n) => n.textContent.includes('这一页写的')));
  const editor = await until(() => $('#margin-col .anno-card textarea'), '草稿进入编辑');
  app.type(editor, '这一页改过的');
  app.click($('#margin-col .anno-card .anno-save'));
  await until(() => notes(R3.id).includes('这一页改过的'), '这一页的改动存到本机');
  assert.deepEqual(notes(R3.id).sort(), ['另一个标签页写的', '这一页改过的'].sort(), '那边写的不该被这一页的保存盖掉');
});
