# 宽表格横滑提示

需求（Charlie 2026-11-28）：「我不知道这个表后面还有那一栏，最后一列是链接……如果这个表可以左右滑，UI 给它显示出来」。

## 行为

- 正文里每张 markdown 表格外包 `.tbl-wrap > .tbl-scroll`，由 `.tbl-scroll` 负责横向滚动。
- 表格宽于可视宽度时：右侧渐隐（`mask-image`），表下右角出现朱砂色小标「→ 还有 N 列」。
  N 是首行里右缘超出可视区的单元格数，只露出一部分的列也算在内，2px 以内的误差不算。
- 滑离最左后左侧也渐隐。滑到最右后，右侧渐隐和小标都消失。
- 首次进入视口（IntersectionObserver，可见 60%）时表格向左轻移 32px 再回弹一次，露出右边还有内容；`prefers-reduced-motion: reduce` 时不动。
- 表格不宽时什么提示都不出。
- 宽度变化（转屏、A⁻/A⁺ 改字号、拖栏宽）由 ResizeObserver 重算。

## 为什么不影响涂归锚点和正文链接

- 包装层只加元素，不加文本节点。小标是 `::after { content: attr(data-more) }`，不进 `textContent`，也不进划选或 quote。
- `data-line` 仍挂在 `<table>`/`<tr>` 上，`anchor.js` 的 `closest('[data-line]')` 落点不变。
- 链接还是原来的 `<a>`。遮罩只影响绘制，小标设了 `pointer-events: none`，所以 [DOC-LINKS](DOC-LINKS.md) 的点击委托照常命中。
- 以上都有浏览器断言（见下）。

## 代码与测试

- `src/tablescroll.js`：`scrollState()` 是纯计算，算是否溢出、是否贴左/贴右、右侧还有几列；`decorateTables()` 负责 DOM。
- `src/ui.js`：单篇和通读两条渲染路径都在 `decorateVerifyMarkers` 之后调用 `decorateTables`，effect 清理时解绑观察者。
- `src/style.css`：`article .tbl-wrap …` 一组规则。手机档原来的 `article table { display:block; overflow-x:auto }` 对未包装的表照旧生效；包装后由 `.tbl-scroll > table { display: table }` 覆盖，滚动交给外层。
- `test/tablescroll.test.js`：node 单测，覆盖溢出判定、列数计算和边界。
- `test/tablescroll.test.html`：真 Chrome、390px 窗宽，走 `bash test/run-browser.sh tbl`，`dom` 档和全量也会跑。共 16 条断言：溢出出提示、滑到中间两侧渐隐、滑到底右侧消失、窄表无提示、包装不改文字、锚点不变、最后一列链接可命中、只露边一次。
- `test/tablescroll-shot.mjs`：手动截图取证（`node test/tablescroll-shot.mjs [目录]`），不进 CI。

## 没做的

- 小标的出现和消失没有过渡动画：headless 虚拟时钟下 opacity 过渡量不到终值，断言会不稳，所以直接切换。
- 表头不吸顶，也不加左右按钮。
