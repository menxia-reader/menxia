// 宽表格横滑提示（2026-11-28）：纯逻辑——「是否溢出 / 贴左贴右 / 右边还有几列」。
// 浏览器里的真几何（390px 视口、滚到底提示消失、窄表无提示）见 test/tablescroll.test.html。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrollState } from '../src/tablescroll.js';

// 6 列各 120px 宽的表，右缘依次 120..720
const COLS = [120, 240, 360, 480, 600, 720];

test('不溢出：零提示（窄表）', () => {
  assert.deepEqual(scrollState({ scrollLeft: 0, clientWidth: 358, scrollWidth: 358 }, [180, 358]),
    { overflow: false, atStart: true, atEnd: true, hidden: 0 });
});

test('亚像素差（≤2px）不算溢出', () => {
  assert.equal(scrollState({ scrollLeft: 0, clientWidth: 358, scrollWidth: 360 }, COLS).overflow, false);
  assert.equal(scrollState({ scrollLeft: 0, clientWidth: 358, scrollWidth: 361 }, COLS).overflow, true);
});

test('溢出且在最左：右边还有 N 列（含只露一半的那列）', () => {
  const s = scrollState({ scrollLeft: 0, clientWidth: 350, scrollWidth: 720 }, COLS);
  assert.deepEqual(s, { overflow: true, atStart: true, atEnd: false, hidden: 4 });   // 360,480,600,720 > 350+2
});

test('滑到中间：两侧都有，剩余列数随之减少', () => {
  const s = scrollState({ scrollLeft: 200, clientWidth: 358, scrollWidth: 720 }, COLS);
  assert.deepEqual(s, { overflow: true, atStart: false, atEnd: false, hidden: 2 });   // 600,720 > 558
});

test('列右缘恰好贴视口右缘（2px 内）算已露全', () => {
  assert.equal(scrollState({ scrollLeft: 2, clientWidth: 358, scrollWidth: 720 }, COLS).hidden, 3);   // 360 ≤ 360+2
});

test('滑到最右：右侧提示消失（hidden=0，atEnd）', () => {
  const s = scrollState({ scrollLeft: 362, clientWidth: 358, scrollWidth: 720 }, COLS);
  assert.deepEqual(s, { overflow: true, atStart: false, atEnd: true, hidden: 0 });
  // 差 1px 到底（取整误差）也算到底
  assert.equal(scrollState({ scrollLeft: 361, clientWidth: 358, scrollWidth: 720 }, COLS).atEnd, true);
});

test('量不到列（空表头）：溢出照判，hidden=0 交给兜底文案', () => {
  assert.deepEqual(scrollState({ scrollLeft: 0, clientWidth: 300, scrollWidth: 900 }, []),
    { overflow: true, atStart: true, atEnd: false, hidden: 0 });
});

test('坏输入不抛：缺字段按 0 处理', () => {
  assert.deepEqual(scrollState({}), { overflow: false, atStart: true, atEnd: true, hidden: 0 });
});
