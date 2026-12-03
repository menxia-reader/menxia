// 书架系列合并（2026-12-02，docs/SHELF.md「系列」）：同一 proj: 下 ≥3 折读物在书架里合成一个入口。
// 纯函数层（track.js），不碰 DOM。侧栏渲染的断言在 components.test.js「系列」几条。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupSeries, seriesTitle, chapterOrder, chapterNo, SERIES_MIN } from '../src/track.js';

let seq = 0;
const reading = (number, title, { proj = 'doomsday-textbook', state = 'unread', h = 0, svc = true, kind = '读物', created } = {}) => ({
  number, title,
  labels: [`proj:${proj}`, `kind:${kind}`, 'wait:闲'].map((name) => ({ name })),
  created_at: created || new Date(Date.UTC(2026, 10, 1) + (seq++) * 6e4).toISOString(),
  updated_at: new Date(Date.UTC(2026, 11, 1) - h * 36e5).toISOString(),
  ...(svc ? { svc: { status: 'open', read_state: state ? { state } : null } } : {}),
});

test('系列门槛是 3', () => assert.equal(SERIES_MIN, 3));

test('chapterNo：阿拉伯数字与中文数字的「第 N 章」都认；认不出返回 null', () => {
  assert.equal(chapterNo('末日重启 · 第 1 章 苏醒'), 1);
  assert.equal(chapterNo('末日重启 · 第12章'), 12);
  assert.equal(chapterNo('末日重启 · 第十五章'), 15);
  assert.equal(chapterNo('末日重启 · 第二十一章'), 21);
  assert.equal(chapterNo('末日重启 · 大纲'), null);
});

test('同一 proj 下 ≥3 折读物合成一个系列；<3 照旧单列', () => {
  const prs = [
    reading(1, '末日重启 · 第 1 章'), reading(2, '末日重启 · 第 2 章'), reading(3, '末日重启 · 大纲'),
    reading(4, '别的书 · 上', { proj: 'other' }), reading(5, '别的书 · 下', { proj: 'other' }),
  ];
  const out = groupSeries(prs);
  const series = out.filter((e) => e.series);
  assert.equal(series.length, 1, '只有 3 折那组合并');
  assert.deepEqual(series[0].series.items.map((p) => p.number), [3, 1, 2]);
  assert.deepEqual(out.filter((e) => e.pr).map((e) => e.pr.number), [4, 5], '2 折的 proj 照旧单列');
});

test('系列条目占第一个成员原本的位置（清单本按更新倒序 → 即组内最新那折的位置）', () => {
  const prs = [
    reading(9, '散篇', { proj: 'solo' }),
    reading(1, '末日重启 · 第 3 章'), reading(10, '散篇二', { proj: 'solo2' }),
    reading(2, '末日重启 · 第 1 章'), reading(3, '末日重启 · 第 2 章'),
  ];
  const out = groupSeries(prs);
  assert.deepEqual(out.map((e) => (e.pr ? e.pr.number : 'S')), [9, 'S', 10]);
});

test('排序：大纲/目录/导读最前，第 N 章按 N，其余按创建时间', () => {
  const t0 = Date.UTC(2026, 0, 1);
  const at = (m) => new Date(t0 + m * 6e4).toISOString();
  const prs = [
    reading(1, '末日重启 · 第 10 章', { created: at(1) }),
    reading(2, '末日重启 · 后记', { created: at(9) }),
    reading(3, '末日重启 · 第 2 章', { created: at(2) }),
    reading(4, '末日重启 · 番外', { created: at(5) }),
    reading(5, '末日重启 · 目录', { created: at(7) }),
    reading(6, '末日重启 · 第 1 章', { created: at(3) }),
  ];
  assert.deepEqual(chapterOrder(prs).map((p) => p.number), [5, 6, 3, 1, 4, 2]);
});

test('系列名：取标题共同前缀里「 · 」之前；取不到用 proj 去掉 proj: 前缀', () => {
  const a = [reading(1, '末日重启 · 大纲'), reading(2, '末日重启 · 第 1 章'), reading(3, '末日重启 · 第 2 章')];
  assert.equal(seriesTitle(a, 'doomsday-textbook'), '末日重启');
  const b = [reading(1, '大纲'), reading(2, '第一章 苏醒'), reading(3, '第二章 出城')];
  assert.equal(seriesTitle(b, 'doomsday-textbook'), 'doomsday-textbook');
  const c = [reading(1, '末日重启第一章'), reading(2, '末日重启第二章'), reading(3, '末日重启大纲')];
  assert.equal(seriesTitle(c, 'doomsday-textbook'), 'doomsday-textbook', '共同前缀里没有「 · 」也算取不到');
});

test('系列条目：章数、已读数（只有读完 done/shelved 才算，opened/read 不计）、更新时间取组内最新', () => {
  const prs = [
    reading(1, '末日重启 · 第 1 章', { state: 'read', h: 30 }),
    reading(2, '末日重启 · 第 2 章', { state: 'done', h: 2 }),
    reading(3, '末日重启 · 第 3 章', { state: 'unread', h: 10 }),
    reading(4, '末日重启 · 第 4 章', { state: null, h: 50 }),
    reading(5, '末日重启 · 第 5 章', { state: 'shelved', h: 60 }),
  ];
  const [{ series }] = groupSeries(prs);
  assert.equal(series.title, '末日重启');
  assert.equal(series.proj, 'doomsday-textbook');
  assert.equal(series.items.length, 5);
  assert.equal(series.read, 2, 'read 不计；done、shelved 计');
  assert.equal(series.updatedAt, prs[1].updated_at);
  assert.equal(series.key, 'series:doomsday-textbook');
});

test('只在门下服务数据源下合并：GitHub 折（无 svc）原样单列', () => {
  const prs = [1, 2, 3, 4].map((n) => reading(n, `末日重启 · 第 ${n} 章`, { svc: false }));
  assert.deepEqual(groupSeries(prs).map((e) => e.pr?.number), [1, 2, 3, 4]);
});

test('不是读物、或没标 proj 的折不参与合并', () => {
  const prs = [
    reading(1, 'a · 1', { kind: '拍板' }), reading(2, 'a · 2', { kind: '拍板' }), reading(3, 'a · 3', { kind: '拍板' }),
  ];
  assert.equal(groupSeries(prs).filter((e) => e.series).length, 0);
  const noProj = [1, 2, 3].map((n) => ({ ...reading(n, `x · ${n}`), labels: [{ name: 'kind:读物' }] }));
  assert.equal(groupSeries(noProj).filter((e) => e.series).length, 0);
  assert.deepEqual(groupSeries(undefined), [], '空输入不炸');
});
