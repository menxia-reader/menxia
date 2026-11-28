// 宽表格横滑提示（2026-11-28 Charlie：「我不知道这个表后面还有那一栏，最后一列是链接……
// 如果这个表可以左右滑，UI 给它显示出来」）。设计与取舍见 docs/TABLE-SCROLL.md。
//
// 做法：正文里的 <table> 外包两层 div——`.tbl-wrap`（定位、挂小标）> `.tbl-scroll`（横向滚动）。
// 左右渐隐用 CSS mask-image，「→ 还有 N 列」用 `.tbl-wrap::after { content: attr(data-more) }`。
//
// **涂归锚点不受影响的理由**（别改成往 DOM 里塞文字节点）：
// - 包装层只加元素、不加任何文本节点；小标是伪元素，不进 textContent，不进划选、不进 quote。
// - data-line 仍在 <table>/<tr> 上，anchor.js 的 closest('[data-line]') 落点不变。
// - 链接仍是原来那个 <a>，DOC-LINKS 的点击委托照常命中（遮罩/小标 pointer-events 不拦）。

// ── 纯计算（node 单测覆盖）─────────────────────────────────────────────
const EPS = 2;   // 亚像素取整 / 边框半像素，2px 内算「贴边」

// box：滚动容器的 { scrollLeft, clientWidth, scrollWidth }
// colRights：首行每个单元格右缘相对表格左缘的 x（升序）；空数组＝量不到列
// 返回 { overflow, atStart, atEnd, hidden }：hidden＝右侧未完整露出的列数
export function scrollState(box, colRights = []) {
  const sl = Math.max(0, Number(box.scrollLeft) || 0);
  const cw = Number(box.clientWidth) || 0;
  const sw = Number(box.scrollWidth) || 0;
  const overflow = sw - cw > EPS;
  if (!overflow) return { overflow: false, atStart: true, atEnd: true, hidden: 0 };
  const atStart = sl <= EPS;
  const atEnd = sl + cw >= sw - EPS;
  const viewRight = sl + cw;
  const hidden = atEnd ? 0 : colRights.filter((r) => r > viewRight + EPS).length;
  return { overflow, atStart, atEnd, hidden };
}

// ── DOM ───────────────────────────────────────────────────────────────
function colRightsOf(table) {
  const row = table.rows && table.rows[0];
  if (!row) return [];
  return [...row.cells].map((c) => c.offsetLeft + c.offsetWidth);
}

function apply(wrap, sc, label) {
  const table = sc.firstElementChild;
  if (!table) return;
  const st = scrollState(sc, colRightsOf(table));
  wrap.classList.toggle('is-overflow', st.overflow);
  wrap.classList.toggle('more-left', st.overflow && !st.atStart);
  wrap.classList.toggle('more-right', st.overflow && !st.atEnd);
  if (st.overflow && !st.atEnd) wrap.dataset.more = label(st.hidden);
  else delete wrap.dataset.more;
}

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// 给 root 下所有 table 包滚动层并挂上状态。返回 dispose（解绑观察者）。
// label(n)：n>0 → 「→ 还有 n 列」；n=0（量不到列但确实溢出）→ 兜底文案
export function decorateTables(root, { more, moreUnknown } = {}) {
  const label = (n) => (n > 0 ? more(n) : moreUnknown);
  const cleanups = [];
  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => entries.forEach((e) => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      const wrap = e.target;
      const sc = wrap.firstElementChild;
      // 只露一次边：已经被读者滑过、或系统要求少动效时不动
      if (!wrap.classList.contains('more-right') || !sc || sc.scrollLeft > EPS || reducedMotion()) return;
      wrap.classList.add('tbl-peek');
      const done = () => wrap.classList.remove('tbl-peek');
      sc.firstElementChild?.addEventListener('animationend', done, { once: true });
      setTimeout(done, 1500);   // animationend 没来（被其它样式盖掉动画）也要收掉
    }), { threshold: 0.6 })
    : null;

  root.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('tbl-scroll')) return;
    const wrap = document.createElement('div');
    wrap.className = 'tbl-wrap';
    const sc = document.createElement('div');
    sc.className = 'tbl-scroll';
    table.replaceWith(wrap);
    wrap.appendChild(sc);
    sc.appendChild(table);

    let raf = 0;
    const update = () => { raf = 0; apply(wrap, sc, label); };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    sc.addEventListener('scroll', onScroll, { passive: true });
    update();
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => update());
      ro.observe(sc);
      ro.observe(table);
    }
    io?.observe(wrap);
    cleanups.push(() => {
      sc.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      if (raf) cancelAnimationFrame(raf);
    });
  });

  return () => { cleanups.forEach((f) => f()); io?.disconnect(); };
}
