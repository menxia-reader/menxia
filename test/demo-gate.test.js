// 演示模式闸门：冒烟 / 演示用的地址栏参数（svc / fail / deep / mobile / mm / rail / norev）只在 demo=1 下生效。
// 没有 demo=1 时，加载 src/demo.js 必须什么都不做：不排定时器、不换 confirm / fetch、不写不删存储、
// 不碰页面、不动历史。带 demo=1 时各支照旧挂上（对照组，防闸门把演示模式本身也关掉）。
//
// ui.js 在每次开页时都静态 import demo.js，所以这里测的就是「模块求值期」：每个用例换一个 query 重新 import
// （ESM 按 URL 缓存，见 refresh-race.test.js 的同款做法），求值期间把 setTimeout / setInterval 换成只记账的替身。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const DEMO_JS = new URL('../src/demo.js', import.meta.url);

// 只记账的假浏览器环境：任何写入 / 调用都留痕，断言时看痕迹是不是空的
const rec = { timers: [], storage: [], dom: [], history: [] };
const fakeStorage = (name) => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { rec.storage.push(`${name}.setItem ${k}`); m.set(k, String(v)); },
    removeItem: (k) => { rec.storage.push(`${name}.removeItem ${k}`); m.delete(k); },
    clear: () => { rec.storage.push(`${name}.clear`); m.clear(); },
  };
};
const pageConfirm = () => false;
const pageFetch = async () => { throw new Error('测试里不该真的发请求'); };
globalThis.localStorage = fakeStorage('localStorage');
globalThis.sessionStorage = fakeStorage('sessionStorage');
globalThis.window = { confirm: pageConfirm, fetch: pageFetch };
globalThis.document = {
  querySelector: (s) => { rec.dom.push(`querySelector ${s}`); return null; },
  querySelectorAll: (s) => { rec.dom.push(`querySelectorAll ${s}`); return []; },
  getElementById: (id) => { rec.dom.push(`getElementById ${id}`); return null; },
};
globalThis.history = {
  state: null,
  back: () => rec.history.push('back'),
  pushState: () => rec.history.push('pushState'),
  replaceState: () => rec.history.push('replaceState'),
};
const setSearch = (search) => {
  globalThis.location = { search, href: `https://reader.test/menxia/${search}`, origin: 'https://reader.test', pathname: '/menxia/', hash: '' };
};

let seq = 0;
/** 以给定的地址栏参数重新求值一遍 demo.js，返回求值期间留下的全部痕迹。 */
async function loadDemo(search) {
  for (const k of Object.keys(rec)) rec[k].length = 0;
  window.confirm = pageConfirm;
  window.fetch = pageFetch;
  setSearch(search);
  const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
  globalThis.setTimeout = (fn, ms) => { rec.timers.push(`setTimeout ${ms}`); return 0; };
  globalThis.setInterval = (fn, ms) => { rec.timers.push(`setInterval ${ms}`); return 0; };
  let mod;
  try {
    mod = await import(`${DEMO_JS.href}?gate=${seq++}`);
  } finally {
    Object.assign(globalThis, real);
  }
  return {
    mod,
    timers: [...rec.timers], storage: [...rec.storage], dom: [...rec.dom], history: [...rec.history],
    confirmKept: window.confirm === pageConfirm,
    fetchKept: window.fetch === pageFetch,
  };
}

const assertInert = (r, search) => {
  assert.deepEqual(r.timers, [], `${search}：不该排定时器`);
  assert.deepEqual(r.storage, [], `${search}：不该写或删存储`);
  assert.deepEqual(r.dom, [], `${search}：不该碰页面`);
  assert.deepEqual(r.history, [], `${search}：不该动历史`);
  assert.equal(r.confirmKept, true, `${search}：window.confirm 应保持原样`);
  assert.equal(r.fetchKept, true, `${search}：window.fetch 应保持原样`);
};

// 先以最普通的真实模式地址加载一次：demo.js 依赖的模块（demo-service / service-api）只求值这一回，
// 之后每个用例量到的都只是 demo.js 自己的求值期行为。
test('真实模式、不带任何参数：加载 demo.js 没有任何副作用，导出仍在', async () => {
  const r = await loadDemo('');
  assertInert(r, '(无参数)');
  assert.equal(typeof r.mod.demoApi.listOpenPRs, 'function');
  assert.equal(typeof r.mod.autoAnnotate, 'function');
});

const REAL_MODE = [
  '?svc=1', '?fail=401', '?fail=403', '?deep=1', '?deep=miss&pr=9999', '?mobile=1', '?mm=1', '?rail=1', '?norev=1',
  '?auto=1&norev=1',
  '?svc=1&fail=401&deep=1&mobile=1&mm=1&rail=1&norev=1&auto=1',
  '?demo=0&svc=1&fail=401&deep=1&mobile=1&mm=1&rail=1',
  '?demo=&mobile=1',
];
for (const search of REAL_MODE) {
  test(`只有演示模式才认冒烟参数：真实模式下 ${search} 不产生任何副作用`, async () => {
    assertInert(await loadDemo(search), search);
  });
}

test('真实模式下带 fail 参数：演示数据源本身也不改行为（清单照常返回）', async () => {
  const { mod } = await loadDemo('?fail=401');
  const list = await mod.demoApi.listOpenPRs();
  assert.ok(Array.isArray(list) && list.length > 0);
});

// ── 对照组：demo=1 下各支照旧挂上 ──
test('演示模式、不带冒烟参数：不排定时器、不换 fetch（对照组的基线）', async () => {
  assertInert(await loadDemo('?demo=1'), '?demo=1');
});

for (const search of ['?demo=1&deep=1&pr=998', '?demo=1&deep=miss&pr=9999', '?demo=1&mobile=1', '?demo=1&mm=1', '?demo=1&rail=1']) {
  test(`演示模式下 ${search} 照旧挂上冒烟（排了一个定时器）`, async () => {
    const r = await loadDemo(search);
    assert.equal(r.timers.length, 1, `timers=${JSON.stringify(r.timers)}`);
    assert.equal(r.fetchKept, true);
  });
}

for (const mode of ['401', '403']) {
  test(`演示模式下 ?demo=1&fail=${mode} 照旧挂上冒烟（备好演示钥匙、排定时器、清单接口按该状态码报错）`, async () => {
    const r = await loadDemo(`?demo=1&fail=${mode}`);
    assert.equal(r.timers.length, 1, `timers=${JSON.stringify(r.timers)}`);
    assert.deepEqual(r.storage, ['localStorage.setItem zhupi.token', 'localStorage.setItem zhupi.repo']);
    await assert.rejects(r.mod.demoApi.listOpenPRs(), (err) => err.status === +mode);
  });
}

test('演示模式下 ?demo=1&svc=1 照旧换上内存版假服务端（fetch 被接管）', async () => {
  const r = await loadDemo('?demo=1&svc=1');
  assert.equal(r.fetchKept, false);
  assert.equal(typeof window.fetch, 'function');
  assert.deepEqual(r.timers, []);
});

// norev 在冒烟脚本内部才读，求值期量不到；用源码形状兜住：demo.js 读地址栏只有一处（带闸门的那个入口），
// 以后新加的冒烟支只能经它取参数，忘不了闸门。
test('demo.js 只在带闸门的那一处读地址栏参数', () => {
  const src = readFileSync(DEMO_JS, 'utf8');
  const reads = src.split('\n').filter((l) => !l.trim().startsWith('//') && /location\.search|location\.href\)\.searchParams|URLSearchParams\(/.test(l));
  assert.equal(reads.length, 1, `读地址栏的行：\n${reads.join('\n')}`);
});

// 数据源开关（backend.js）里的 svc 同属演示参数：真实模式下不该因为地址栏而换数据源
test('只有演示模式才认 svc：真实模式下数据源只听存下来的选择', async () => {
  const backend = await import('../src/backend.js');
  setSearch('?svc=1');
  assert.equal(backend.getBackend(), 'github');
  localStorage.setItem('menxia.backend', 'service');
  assert.equal(backend.getBackend(), 'service');
  localStorage.setItem('menxia.backend', 'github');
  assert.equal(backend.getBackend(), 'github');
  setSearch('?demo=1&svc=1');
  assert.equal(backend.getBackend(), 'service', '演示模式下照旧切到门下服务');
  setSearch('?demo=1');
  assert.equal(backend.getBackend(), 'github');
});
