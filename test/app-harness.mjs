// 在 node 里把整个 App（原样的 src/ui.js）跑起来的台子：一张最小的假页面 + 一个假的门下服务。
//
// 为什么要它：有些规矩横跨好几个组件和状态（判框的用途、后台刷新、换折），拆不成纯函数；
// 只读源码文本的「接线」测试又看不出行为。这里让测试像读者一样点按钮、打字，再看发出去的请求。
//
// 它不模拟的东西（只有真浏览器那一层测得到，见 test/run-browser.sh）：CSS（显隐、断点）、
// 真实的版面尺寸、滚动、焦点、网络时序。所以这里只断言「状态与请求」，不断言长相。
//
// 用法：一个测试文件 = 一个进程 = 开一次 App（node --test 按文件分进程）。
//   const app = await bootApp({ reviews: [review('rv_…', '标题', { questions })] });
//   app.click(el); app.type(el, '字'); await app.until(() => …); app.service.decisions …
// 要测「没送达、被退回的判」那条路，开机时给 outbox（见 returnedRuling），台子才装一个内存里的假 IndexedDB。
import { createRequire } from 'node:module';

// ───────────────────────── 假页面 ─────────────────────────
const listenersOf = (t) => (t.__l ||= []);
class Target {
  addEventListener(type, fn, opts) { listenersOf(this).push({ type, fn, capture: opts === true || Boolean(opts?.capture) }); }
  removeEventListener(type, fn, opts) {
    const capture = opts === true || Boolean(opts?.capture);
    const l = listenersOf(this);
    const i = l.findIndex((x) => x.type === type && x.fn === fn && x.capture === capture);
    if (i >= 0) l.splice(i, 1);
  }
}
/** 派发一个事件：捕获 → 目标 → 冒泡，与浏览器同序。 */
export function dispatch(target, ev) {
  ev.target = target; ev.defaultPrevented = false; ev._stop = false;
  ev.preventDefault = () => { ev.defaultPrevented = true; };
  ev.stopPropagation = () => { ev._stop = true; };
  const path = [];
  for (let n = target; n; n = n.parentNode) path.push(n);
  if (path.at(-1) === globalThis.document.documentElement) path.push(globalThis.document);
  if (path.at(-1) === globalThis.document) path.push(globalThis.window);
  const run = (node, capture) => {
    for (const l of [...listenersOf(node)]) {
      if (l.type !== ev.type || l.capture !== capture) continue;
      ev.currentTarget = node; l.fn.call(node, ev);
    }
  };
  for (let i = path.length - 1; i >= 1 && !ev._stop; i--) run(path[i], true);
  if (!ev._stop) { run(target, true); run(target, false); }
  if (ev.bubbles !== false) for (let i = 1; i < path.length && !ev._stop; i++) run(path[i], false);
  return !ev.defaultPrevented;
}

class Node extends Target {
  parentNode = null; childNodes = [];
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) + 1] || null : null; }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { for (let n = this; n; n = n.parentNode) if (n === globalThis.document.documentElement) return true; return false; }
  get ownerDocument() { return globalThis.document; }
  contains(o) { for (let n = o; n; n = n.parentNode) if (n === this) return true; return false; }
  insertBefore(n, ref) {
    if (n.nodeType === 11) { [...n.childNodes].forEach((c) => this.insertBefore(c, ref)); return n; }
    if (n.parentNode) n.parentNode.removeChild(n);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
    n.parentNode = this; return n;
  }
  appendChild(n) { return this.insertBefore(n, null); }
  append(...ns) { ns.forEach((n) => this.appendChild(typeof n === 'string' ? new Text(n) : n)); }
  removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = null; } return n; }
  replaceChild(n, old) { this.insertBefore(n, old); this.removeChild(old); return old; }
  remove() { this.parentNode?.removeChild(this); }
  replaceWith(n) { this.parentNode?.replaceChild(n, this); }
  replaceChildren(...ns) { [...this.childNodes].forEach((c) => this.removeChild(c)); this.append(...ns); }
}
class Text extends Node {
  nodeType = 3; nodeName = '#text';
  constructor(d) { super(); this.data = String(d); }
  get nodeValue() { return this.data; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}
class Fragment extends Node { nodeType = 11; nodeName = '#document-fragment'; }

// 选择器：逗号并列；后代与 > 子代；tag .class #id [attr] [attr=v] :not(.class)。写不出来的一律不匹配。
const parseCompound = (s) => {
  const c = { tag: null, id: null, classes: [], attrs: [], nots: [] };
  let m; let rest = s;
  if ((m = /^[a-zA-Z][\w-]*|^\*/.exec(rest))) { c.tag = m[0] === '*' ? null : m[0].toLowerCase(); rest = rest.slice(m[0].length); }
  while (rest) {
    if ((m = /^\.([\w-]+)/.exec(rest))) c.classes.push(m[1]);
    else if ((m = /^#([\w-]+)/.exec(rest))) c.id = m[1];
    else if ((m = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest))) c.attrs.push([m[1], m[2] ?? m[3] ?? m[4]]);
    else if ((m = /^:not\(\.([\w-]+)\)/.exec(rest))) c.nots.push(m[1]);
    else return null;
    rest = rest.slice(m[0].length);
  }
  return c;
};
const parseSel = (sel) => sel.split(',').map((part) => {
  const toks = part.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
  const out = []; let comb = ' ';
  for (const t of toks) { if (t === '>') { comb = '>'; continue; } out.push({ comb, c: parseCompound(t) }); comb = ' '; }
  return out;
});
const matchC = (el, c) => c && el.nodeType === 1 && (!c.tag || el.localName === c.tag) && (c.id == null || el.id === c.id)
  && c.classes.every((k) => el.classList.contains(k)) && c.nots.every((k) => !el.classList.contains(k))
  && c.attrs.every(([k, v]) => el.hasAttribute(k) && (v === undefined || String(el.getAttribute(k)) === v));
const matchChain = (el, chain, i) => {
  if (!matchC(el, chain[i].c)) return false;
  if (i === 0) return true;
  if (chain[i].comb === '>') return Boolean(el.parentElement) && matchChain(el.parentElement, chain, i - 1);
  for (let p = el.parentElement; p; p = p.parentElement) if (matchChain(p, chain, i - 1)) return true;
  return false;
};
const matches = (el, sel) => parseSel(sel).some((chain) => matchChain(el, chain, chain.length - 1));
const walk = (root, fn) => { for (const c of root.childNodes) { if (c.nodeType === 1) { fn(c); walk(c, fn); } } };

const RECT = { top: 0, left: 0, right: 320, bottom: 48, width: 320, height: 48, x: 0, y: 0 };
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

class Element extends Node {
  nodeType = 1; _attrs = new Map(); scrollTop = 0; scrollLeft = 0;
  constructor(name) {
    super();
    this.localName = String(name).toLowerCase();
    this.tagName = this.nodeName = this.localName.toUpperCase();
    const st = { cssText: '' };
    Object.defineProperty(st, 'setProperty', { value(k, v) { st[k] = v; } });
    Object.defineProperty(st, 'removeProperty', { value(k) { delete st[k]; } });
    this.style = st;
    const self = this;
    this.classList = {
      contains: (k) => (self.getAttribute('class') || '').split(/\s+/).includes(k),
      add: (k) => { if (!self.classList.contains(k)) self.setAttribute('class', `${self.getAttribute('class') || ''} ${k}`.trim()); },
      remove: (k) => self.setAttribute('class', (self.getAttribute('class') || '').split(/\s+/).filter((x) => x && x !== k).join(' ')),
    };
    const dataKey = (k) => `data-${String(k).replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
    this.dataset = new Proxy({}, {
      get: (_, k) => self._attrs.get(dataKey(k)),
      set: (_, k, v) => { self._attrs.set(dataKey(k), String(v)); return true; },
    });
  }
  get attributes() { return [...this._attrs].map(([name, value]) => ({ name, value })); }
  setAttribute(k, v) { this._attrs.set(k, String(v)); }
  removeAttribute(k) { this._attrs.delete(k); }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  hasAttribute(k) { return this._attrs.has(k); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  // 和真的表单控件一样：disabled 是活属性，禁用的控件不理 click()
  get disabled() { return this._attrs.has('disabled'); }
  set disabled(v) { if (v) this._attrs.set('disabled', ''); else this._attrs.delete('disabled'); }
  // 输入框的 value 是「当前内容」，与 value 属性各管各的（不受控的 textarea 靠它留住打的字）；
  // 没人动过时显示 defaultValue（preact 的 defaultValue=… 就落在这儿）
  get value() { return this._value ?? this._default ?? this.getAttribute('value') ?? ''; }
  set value(v) { this._value = String(v ?? ''); }
  get defaultValue() { return this._default ?? ''; }
  set defaultValue(v) { this._default = String(v ?? ''); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(); if (v !== '' && v != null) this.appendChild(new Text(v)); }
  set innerHTML(html) {                                  // 够解析 markdown-it 的输出，别的不保证
    this.replaceChildren();
    let cur = this; let m;
    const re = /<(\/)?([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/)?>|([^<]+)/g;
    while ((m = re.exec(String(html)))) {
      if (m[5] != null) { cur.appendChild(new Text(unesc(m[5]))); continue; }
      if (m[1]) { if (cur !== this) cur = cur.parentNode; continue; }
      const el = new Element(m[2]);
      for (const a of (m[3] || '').matchAll(/([\w-]+)(?:="([^"]*)")?/g)) el.setAttribute(a[1], unesc(a[2] ?? ''));
      cur.appendChild(el);
      if (!m[4] && !VOID.has(el.localName)) cur = el;
    }
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstElementChild() { return this.children[0] || null; }
  matches(sel) { return matches(this, sel); }
  closest(sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (matches(n, sel)) return n; return null; }
  querySelectorAll(sel) { const out = []; walk(this, (e) => { if (matches(e, sel)) out.push(e); }); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() { return RECT; }
  get offsetWidth() { return 320; }
  get offsetHeight() { return 48; }
  get clientHeight() { return 700; }
  get scrollHeight() { return 3000; }
  focus() { globalThis.document.activeElement = this; }
  blur() {} select() {} scrollIntoView() {} scrollTo() {}
  dispatchEvent(ev) { return dispatch(this, ev); }
  click() { if (!this.disabled) dispatch(this, { type: 'click', bubbles: true, button: 0 }); }
}
// preact 看 `'onclick' in 节点` 决定事件名要不要转小写；浏览器里这些属性都在
for (const k of ['onclick', 'oninput', 'onkeydown', 'onchange', 'onblur', 'onmousedown', 'onpointerdown', 'ondblclick', 'onsubmit', 'onfocus'])
  Element.prototype[k] = null;

function installPage({ width }) {
  const g = globalThis;
  const html = new Element('html'); const body = new Element('body'); const root = new Element('div');
  root.id = 'root'; html.appendChild(body); body.appendChild(root);
  const doc = new Target();
  Object.assign(doc, {
    documentElement: html, body, activeElement: body, visibilityState: 'visible', scrollingElement: html,
    createElement: (n) => new Element(n), createElementNS: (_ns, n) => new Element(n), createTextNode: (d) => new Text(d),
    createDocumentFragment: () => new Fragment(),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (s) => (matches(html, s) ? html : html.querySelector(s)),
    querySelectorAll: (s) => html.querySelectorAll(s),
    createTreeWalker: (rootEl, _what, filter) => {
      const texts = [];
      const rec = (n) => n.childNodes.forEach((c) => { if (c.nodeType === 3) texts.push(c); else rec(c); });
      rec(rootEl);
      let i = 0;
      return { nextNode() { while (i < texts.length) { const t = texts[i++]; if (!filter || filter.acceptNode(t) === 1) return t; } return null; } };
    },
  });
  g.document = doc; g.window = g; g.self = g;
  g.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
  const winT = new Target();
  g.addEventListener = (...a) => winT.addEventListener(...a);
  g.removeEventListener = (...a) => winT.removeEventListener(...a);
  Object.defineProperty(g, '__l', { get: () => listenersOf(winT), configurable: true });
  g.innerWidth = width; g.innerHeight = 800; g.scrollY = 0;
  g.scrollTo = () => {};
  g.matchMedia = (q) => { const m = /max-width:\s*(\d+)px/.exec(q); return { matches: m ? width <= +m[1] : false, addEventListener() {}, removeEventListener() {} }; };
  g.getComputedStyle = () => ({ display: 'block', position: 'fixed', fontSize: '16px', getPropertyValue: () => '' });
  g.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 4);
  g.cancelAnimationFrame = (id) => clearTimeout(id);
  g.CSS = { escape: (s) => String(s) };
  g.confirm = () => false;                               // 测试里没人去点确认框：要它的路一律当「取消」
  const store = () => { const m = new Map(); return {
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
  g.localStorage = store(); g.sessionStorage = store();
  const loc = { origin: 'https://reader.test', pathname: '/menxia/', search: '', hash: '', reload() {}, replace() {} };
  Object.defineProperty(loc, 'href', { get: () => `${loc.origin}${loc.pathname}${loc.search}${loc.hash}`, set() {} });
  g.location = loc;
  const stack = [{ state: null }]; let idx = 0;
  const setUrl = (u) => { if (!u) return; const x = new URL(u, loc.href); loc.pathname = x.pathname; loc.search = x.search; loc.hash = x.hash; };
  g.history = {
    get state() { return stack[idx].state; }, scrollRestoration: 'auto',
    replaceState(s, _t, u) { stack[idx] = { state: s }; setUrl(u); },
    pushState(s, _t, u) { stack.length = idx + 1; stack.push({ state: s }); idx++; setUrl(u); },
    back() {},
  };
  g.open = () => null;
  // 60 秒一轮的后台轮询不许把测试进程吊着不退；要它跑一轮时用 app.pollNow()
  const realInterval = g.setInterval;
  g.setInterval = (...a) => { const t = realInterval(...a); t.unref?.(); return t; };
}

// ───────────────────────── 假 IndexedDB ─────────────────────────
// 内存里的一个最小的库，只够 src/offline.js 用：open → 各 store 的 put / get / getAll / delete，每个请求下一拍回信。
// 只有 bootApp 给了 outbox 才装；不装时 offline.js 当作「没有离线能力」，和原来一样。
function installIndexedDB(outboxItems) {
  const stores = new Map([['outbox', { keyPath: 'id', rows: new Map(outboxItems.map((it) => [it.id, structuredClone(it)])) }]]);
  const copy = (s) => [...s.rows.values()].map((v) => structuredClone(v));
  // read.gate：压住「读整张清单」的回信（库慢）。读到的是发请求那一刻的清单，之后才出库的项它照样带着，放行了才回。
  const read = { gate: null, waiting: 0 };
  // write.full：本机存不下了（配额满）——写请求出错、事务中止，库里什么都没多。
  const write = { full: false };
  // 和真库一样：请求回信之后，事务下一拍才提交（oncomplete）；请求出错则事务中止（onabort）。t＝这次请求所在的事务。
  const request = (fn, gate = null, t = null) => {
    const r = {};
    const answer = () => {
      try { r.result = fn(); r.onsuccess?.(); setTimeout(() => t?.oncomplete?.(), 0); }
      catch (e) { r.error = e; r.onerror?.(); if (t) { t.error = e; setTimeout(() => t.onabort?.(), 0); } }
    };
    setTimeout(() => (gate ? gate.then(answer) : answer()), 0);
    return r;
  };
  const handle = (s, t = null) => ({
    put: (v) => request(() => {
      if (write.full) throw new Error('QuotaExceededError');
      s.rows.set(v[s.keyPath], structuredClone(v)); return v[s.keyPath];
    }, null, t),
    get: (k) => request(() => structuredClone(s.rows.get(k)), null, t),
    getAll: () => {
      if (!read.gate) return request(() => copy(s), null, t);
      const rows = copy(s); read.waiting += 1;
      return request(() => { read.waiting -= 1; return rows; }, read.gate, t);
    },
    delete: (k) => request(() => { s.rows.delete(k); }, null, t),
  });
  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
    createObjectStore: (n, { keyPath }) => { stores.set(n, { keyPath, rows: new Map() }); return handle(stores.get(n)); },
    transaction: (n) => { const t = {}; t.objectStore = () => handle(stores.get(n), t); return t; },
  };
  globalThis.indexedDB = { open: () => { const r = {}; setTimeout(() => { r.result = db; r.onupgradeneeded?.(); r.onsuccess?.(); }, 0); return r; } };
  return {
    items: () => copy(stores.get('outbox')),
    holdReads: () => { let open; read.gate = new Promise((r) => { open = r; }); return () => { read.gate = null; open(); }; },
    readsWaiting: () => read.waiting,
    setFull: (v) => { write.full = Boolean(v); },
  };
}

// ───────────────────────── 假门下服务 ─────────────────────────
const DOC = '# 标题\n\n第一段正文。\n\n## 第一节\n\n内容一。\n\n## 第二节\n\n内容二。\n';
const DOC_PATH = 'docs/doc1.md';
const stamp = () => new Date().toISOString();
const revision = (no) => ({ revision_no: no, created_at: stamp(), documents: [{ path: DOC_PATH, sha256: `sha-${no}` }], attachments: [] });

/** 一折（服务端 review 的形状）。questions 给了就是「带题的折」。 */
export function review(id, title, { questions = [] } = {}) {
  return { id, title, status: 'open', labels: ['kind:拍板', 'wait:你拍'], current_revision_no: 1, created_at: stamp(), updated_at: stamp(),
    is_decider: true, is_owner: true, read_state: { state: 'read' }, summary: '一句话。', questions,
    current_revision: revision(1), revisions: [revision(1)], refresh: null };
}
/** 一条已经存下、还没呈的涂归草稿（写在第 1 版的第一段上）。 */
export const draft = (reviewId, id, note) => ({ id, path: DOC_PATH, ref: `${reviewId}@1`, blockLine: 3, line: 3, offset: 0,
  quote: '第一段正文。', quoteRaw: '第一段正文。', prefix: '', suffix: '', note, ts: 1 });
/** 一道必答的单选题。 */
export const question = (id, prompt) => ({ id, prompt, kind: 'single_choice', required: true, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
/** 一条断网时写下、还在 outbox 里等着补发的判（没试过、没被拒）。 */
export const queuedRuling = (reviewId, id, body) => ({ id, kind: 'issueComment', pr: reviewId, body, repo: '', backend: 'service', ref: `${reviewId}@1`,
  answers: [], createdAt: stamp(), tries: 0 });
/** 一条先前没送达、被退回的判（留在 outbox 里的那种）：打开这一折时，判框会带着它的原文重新打开。 */
export const returnedRuling = (reviewId, id, body) => ({ id, kind: 'issueComment', pr: reviewId, body, repo: '', backend: 'service', ref: `${reviewId}@1`,
  answers: [], createdAt: stamp(), tries: 1, dead: { status: 400, message: '当时没被接受' } });

function fakeService(reviews) {
  // decisions：落了库的决定；decisionPosts：发来过的每一个决定请求（被拦下的也记）；contentHits：取过哪一折哪一版的正文；
  // refreshPosts：发来过的「更新」请求。batchPosts：呈上来的每一批涂归。
  // down：往里放 'detail' / 'refresh' / 'comments' / 'decisions' / 'approved' / 'decide'（发决定），这一类请求就当断网（fetch 直接 reject）。
  const s = { reviews, decisions: [], decisionPosts: [], events: [], contentHits: [], refreshPosts: [], batchPosts: [], down: new Set() };
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status, statusText: String(status), headers: { get: () => null },
    json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), blob: async () => body });
  const notFound = () => res(404, { error: { code: 'not_found' } });
  /** agent 给这折推了一版新的（和真服务一样记一条事件，下一轮轮询才看得到）。questions 给了＝同时把这折的题换掉。 */
  s.pushRevision = (id, { questions } = {}) => {
    const r = s.reviews.find((x) => x.id === id);
    const no = r.current_revision_no + 1;
    r.current_revision_no = no; r.current_revision = revision(no); r.revisions.push(revision(no)); r.updated_at = stamp();
    if (questions) r.questions = questions;
    s.events.push({ review_id: id, type: 'revision.created' });
    return no;
  };
  /** 把「取这折详情」的请求先压住不回（网慢）：返回的函数一调就放行。 */
  let detailGate = null;
  s.holdDetail = () => { let open; detailGate = new Promise((r) => { open = r; }); return () => { detailGate = null; open(); }; };
  /** 同样压住「决定」/「更新」请求的回信：请求照常到（decisionPosts / refreshPosts 里看得到），回信等放行才回。 */
  let decisionGate = null; let refreshGate = null; let batchGate = null;
  s.holdDecisions = () => { let open; decisionGate = new Promise((r) => { open = r; }); return () => { decisionGate = null; open(); }; };
  s.holdBatch = () => { let open; batchGate = new Promise((r) => { open = r; }); return () => { batchGate = null; open(); }; };
  s.holdRefresh = () => { let open; refreshGate = new Promise((r) => { open = r; }); return () => { refreshGate = null; open(); }; };
  // 和真服务一样校验作答（menxia-service createDecision）：必答没答、选了这题没有的选项、答了这折没有的题……一律 400
  const answersProblem = (questions, answers) => {
    for (const q of questions) {
      const a = answers.find((x) => x.question_id === q.id);
      const need = q.required ?? true;
      if (need && !a) return `question ${q.id} requires an answer`;
      if (a && q.kind === 'free_text' && (a.option_ids ?? []).length > 0) return `question ${q.id} is free_text and takes no option_ids`;
      if (a && q.kind !== 'free_text') {
        const ids = new Set((q.options ?? []).map((o) => o.id));
        for (const oid of a.option_ids ?? []) if (!ids.has(oid)) return `unknown option ${oid} for question ${q.id}`;
        if (need && (a.option_ids ?? []).length === 0) return `question ${q.id} requires option_ids`;
        if (q.kind === 'single_choice' && (a.option_ids ?? []).length > 1) return `question ${q.id} is single_choice`;
      }
    }
    for (const a of answers) if (!questions.some((q) => q.id === a.question_id)) return `unknown question ${a.question_id}`;
    return null;
  };
  s.fetch = async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const u = new URL(url, location.href);
    if (!u.pathname.startsWith('/api/v1/')) return res(200, '');               // 开机时探新版等同源请求：给空内容
    const p = u.pathname.replace('/api/v1', ''); const method = init.method || 'GET'; let m;
    if (p === '/reviews') {
      const want = (u.searchParams.get('status') || '').split(',');
      if (want.includes('approved') && s.down.has('approved')) throw new TypeError('Failed to fetch');
      return res(200, { items: s.reviews.filter((r) => want.includes(r.status)).map(({ questions, current_revision, revisions, summary, ...r }) => r) });
    }
    if (p === '/events') {
      const from = Number((u.searchParams.get('since') || 'c0').slice(1));
      return res(200, { items: s.events.slice(from), next_cursor: `c${s.events.length}`, has_more: false });
    }
    if (p === '/me') return res(200, { allowed: true, is_admin: false });
    if ((m = /^\/reviews\/(rv_\w+)\/decisions$/.exec(p))) {
      if (method !== 'POST' && s.down.has('decisions')) throw new TypeError('Failed to fetch');
      if (method !== 'POST') return res(200, { items: [] });
      const r = s.reviews.find((x) => x.id === m[1]);
      if (s.down.has('decide')) throw new TypeError('Failed to fetch');
      const body = JSON.parse(init.body);
      s.decisionPosts.push({ review_id: m[1], ...body });
      if (decisionGate) await decisionGate;
      // 和真服务一样：决定必须落在当前版本上，否则 409 stale_revision
      if (body.revision_no !== r.current_revision_no) {
        return res(409, { error: { code: 'stale_revision', message: 'stale', details: { current_revision_no: r.current_revision_no } } });
      }
      const problem = answersProblem(r.questions, body.answers ?? []);
      if (problem) return res(400, { error: { code: 'invalid_argument', message: problem, retryable: false, retry_after_seconds: null, details: { field: 'answers' } } });
      s.decisions.push({ review_id: m[1], ...body });
      if (body.verdict === 'approve') r.status = 'approved';
      if (body.verdict === 'reject') r.status = 'rejected';
      return res(201, { id: `dec_${s.decisions.length}` });
    }
    if ((m = /^\/reviews\/(rv_\w+)\/refresh-requests$/.exec(p)) && method === 'POST') {
      if (s.down.has('refresh')) throw new TypeError('Failed to fetch');
      const body = JSON.parse(init.body || '{}');
      s.refreshPosts.push({ review_id: m[1], ...body });
      if (refreshGate) await refreshGate;
      const req = { request_id: `rr_${s.refreshPosts.length}`, status: 'queued', note: body.note ?? null, created_at: stamp(), updated_at: stamp() };
      s.reviews.find((x) => x.id === m[1]).refresh = req;
      return res(201, req);
    }
    if ((m = /^\/reviews\/(rv_\w+)\/comments\/batch$/.exec(p)) && method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      s.batchPosts.push({ review_id: m[1], ...body });
      if (batchGate) await batchGate;
      return res(201, { items: (body.comments || []).map((_, i) => ({ id: `cm_${s.batchPosts.length}_${i}` })) });
    }
    if (/\/comments$/.test(p) && s.down.has('comments')) throw new TypeError('Failed to fetch');
    if (/\/comments$/.test(p) || /\/refresh-requests$/.test(p)) return res(200, { items: [] });
    if (/\/read-state$/.test(p)) return res(200, method === 'GET' ? { state: 'read' } : {});
    if ((m = /^\/reviews\/(rv_\w+)\/revisions\/(\d+)\/content\//.exec(p))) { s.contentHits.push({ id: m[1], no: Number(m[2]) }); return res(200, DOC); }
    if ((m = /^\/reviews\/(rv_\w+)$/.exec(p))) {
      if (s.down.has('detail')) throw new TypeError('Failed to fetch');
      if (detailGate) await detailGate;
      const r = s.reviews.find((x) => x.id === m[1]); return r ? res(200, r) : notFound();
    }
    return notFound();
  };
  return s;
}

// ───────────────────────── 开机 ─────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 以「门下服务数据源、已登录」的状态开一次 App。width ≤ 900 即手机档（底栏那一套按钮是手机档用的）。
 * 返回读者能做的几个动作 + 假服务的账本。
 */
export async function bootApp({ width = 390, reviews, drafts = {}, outbox = null, down = [] }) {
  installPage({ width });
  // outbox：[returnedRuling(…)…]，开机前就留在本机 outbox 里的项；给了才有 IndexedDB
  const idb = outbox ? installIndexedDB(outbox) : null;
  // drafts：{ 折号: [草稿…] }，开机前就在本机存着的涂归草稿
  for (const [id, items] of Object.entries(drafts)) localStorage.setItem(`zhupi.drafts.${id}`, JSON.stringify({ items }));
  const service = fakeService(reviews);
  for (const k of down) service.down.add(k);             // 开机那一刻就断着的那几类请求
  globalThis.fetch = service.fetch;
  localStorage.setItem('menxia.backend', 'service');
  localStorage.setItem('menxia.svc.auth', JSON.stringify({ access_token: 'test-access', refresh_token: 'test-refresh', expires_at: Date.now() + 86400e3 }));
  sessionStorage.setItem('menxia.svc.events', 'c0');     // 事件游标已对齐：之后推的事件都算「新的」
  const require = createRequire(import.meta.url);
  globalThis.markdownit = require('../vendor/markdown-it.min.js');
  await import('../src/ui.js');

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  /** 等到 fn() 为真（返回那个值）；等不到就抛，带上 what 方便看是卡在哪一步。 */
  const until = async (fn, what = '条件', ms = 5000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`等不到：${what}`);
      await sleep(10);
    }
  };
  const app = {
    service, $, $$, until, sleep,
    click: (el) => { if (!el) throw new Error('要点的元素不在页面上'); el.click(); },
    /** 往输入框里打字（不受控的 textarea：直接改当前内容，再补一个 input 事件）。 */
    type: (el, text) => { if (!el) throw new Error('要打字的输入框不在页面上'); el.value = text; dispatch(el, { type: 'input', bubbles: true }); },
    /** 单选 / 多选题点一个选项。选完等页面重渲一拍再回来（真人也不可能在同一拍里又选又点「呈」）。 */
    choose: async (input) => {
      if (!input) throw new Error('要选的选项不在页面上');
      dispatch(input, { type: 'change', bubbles: true });
      await sleep(0);
    },
    /** 让后台轮询立刻跑一轮（与 60 秒定时器、回到前台走的是同一条路）。 */
    pollNow: () => { dispatch(document, { type: 'visibilitychange', bubbles: false }); },
    /** 当前打开的是哪一折（题签上的折号，去掉 #）。 */
    openId: () => ($('.crumb-no')?.textContent || '').replace(/^#/, ''),
    /** 判框现在是哪一种：null=没开；否则 { verdict, header, sendLabel, note }。 */
    card: () => {
      const c = $('.zongpi-card');
      if (!c) return null;
      const verdict = c.classList.contains('verdict-approve') ? 'approve' : c.classList.contains('verdict-reject') ? 'reject' : 'request_changes';
      return { verdict, header: c.querySelector('.anno-src')?.textContent || '', sendLabel: c.querySelector('.anno-save')?.textContent || '',
        note: c.querySelector('textarea')?.value ?? '' };
    },
    /** 判框里的题：[{ id, prompt, chosen: [勾着的选项 id…], flagged: 是否被标成「先回答」 }]；自由作答题的 chosen 恒空。 */
    cardQuestions: () => $$('.zongpi-card .decision-q').map((fs) => ({
      id: fs.getAttribute('data-qid'), prompt: fs.querySelector('legend')?.textContent || '',
      chosen: fs.querySelectorAll('.decision-opt input').filter((i) => i.checked === true || i.hasAttribute('checked')).map((i) => i.value),
      flagged: fs.classList.contains('decision-q-missing'),
    })),
    /** 浮在正文上方的那条临时提示的字（没有就是空串）。 */
    notice: () => $('.notice-layer .notice')?.textContent || '',
    /** 本机 outbox 里眼下留着的项。 */
    outbox: () => (idb ? idb.items() : []),
    /** 把「读 outbox 清单」的回信先压住（要开机时给过 outbox）：返回的函数一调就放行；outboxReadsWaiting() 是压着几个。 */
    holdOutboxReads: () => idb.holdReads(),
    outboxReadsWaiting: () => (idb ? idb.readsWaiting() : 0),
    /** 本机存不下了（要开机时给过 outbox）：之后往 outbox 里写的都写不进。 */
    setStorageFull: (v) => idb.setFull(v),
    /** 这一折本机存着的涂归草稿。 */
    savedDrafts: (id) => JSON.parse(localStorage.getItem(`zhupi.drafts.${id}`) || '{}').items || [],
    /** 手机底栏上的某颗按钮（按字找）。 */
    barButton: (text) => $$('.mobile-bar .mobile-bar-btn').find((b) => b.textContent.trim() === text),
    /** 左栏清单里的某一折。 */
    listItem: (title) => $$('.pr-item').find((el) => el.textContent.includes(title)),
  };
  await until(() => $('.crumb-no') && $('#doc [data-line]'), '开机后第一折的正文渲出来');
  return app;
}
