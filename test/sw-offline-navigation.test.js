// 断网时刷新，不管地址栏带着什么查询串，都拿得到应用壳。
//
// App 会把地址栏改写成 ?repo=…&pr=…&path=…（history.replaceState，为了能分享、刷新回到原处）。
// 那个带查询串的地址浏览器从没真的请求过。规矩：
//   - 开页面（导航）的壳缓存按「去掉查询串和 # 的地址」存取：同一路径只有一张、永远是最近一次取到的那张；
//   - 别的路径的页面不混用；脚本 / 样式等资源照旧按完整地址；
//   - network-first 不变：有网永远用网络上那份。
//
// 把 sw.js 的事件装配在 node 里原样跑起来：给它一个最小的 SW 全局（self / caches / fetch），再派发 fetch 事件。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ORIGIN = 'https://menxia-reader.github.io';
const APP = `${ORIGIN}/menxia/`;

// Cache Storage 的最小替身：按请求地址（不含 #）精确匹配，与真的 Cache.match 默认行为一致
const noHash = (u) => { const x = new URL(u, ORIGIN); x.hash = ''; return x.href; };
const urlOf = (req) => noHash(typeof req === 'string' ? req : req.url);
class FakeCache {
  rows = new Map();
  async put(req, res) { this.rows.set(urlOf(req), res); }
  async match(req) { return this.rows.get(urlOf(req)); }
}
const shell = new FakeCache();
const handlers = {};
const net = { online: true, served: 0 };
globalThis.self = {
  addEventListener: (type, fn) => { handlers[type] = fn; },
  registration: { unregister: async () => true },
  location: { origin: ORIGIN },
  clients: { claim: async () => {} },
  skipWaiting: () => {},
};
globalThis.caches = { open: async () => shell, keys: async () => [], delete: async () => true };
globalThis.fetch = async (req) => {
  if (!net.online) throw new TypeError('Failed to fetch');
  net.served += 1;
  const res = { ok: true, type: 'basic', url: req.url, body: `第 ${net.served} 次从网络取到的 ${new URL(req.url).pathname}` };
  res.clone = () => res;
  return res;
};
const { shellKey } = await import('../sw.js?as-worker');

const page = (url) => ({ url, method: 'GET', mode: 'navigate', destination: 'document', cache: 'default' });
const script = (url) => ({ url, method: 'GET', mode: 'cors', destination: 'script', cache: 'default' });
/** 派发一个 fetch 事件，返回 SW 给出的应答（没接管返回 undefined；接管了但失败则抛）。 */
const request = async (req) => {
  let answer;
  handlers.fetch({ request: req, respondWith: (p) => { answer = p; } });
  const res = await answer;
  await new Promise((r) => setTimeout(r, 0));   // 让顺手写缓存的那一下落定
  return res;
};

test('在线开过首页；断网后带着 app 改写过的查询串刷新：拿得到壳', async () => {
  net.online = true;
  const first = await request(page(APP));
  net.online = false;
  const offline = await request(page(`${APP}?repo=owner%2Frepo&pr=12&path=docs%2Fa.md#sec-3`));
  assert.equal(offline?.body, first.body, '断网刷新应落到缓存里的那张首页');
});

test('同一路径只留最近取到的那一张：之后带查询串在线开过，断网时不带查询串也拿到这张新的', async () => {
  net.online = true;
  const newer = await request(page(`${APP}?pr=rv_01M8D6VDTCFQMR76J0SP1J94S1`));
  net.online = false;
  assert.equal((await request(page(APP)))?.body, newer.body);
  assert.equal((await request(page(`${APP}?demo=1`)))?.body, newer.body);
});

test('别的路径的页面不混用；脚本照旧按完整地址', async () => {
  net.online = false;
  await assert.rejects(request(page(`${APP}oauth.html?code=x&state=y`)), /Failed to fetch/, '没缓存过的另一张页面不该拿首页顶替');
  net.online = true;
  await request(script(`${APP}src/ui.js`));
  net.online = false;
  assert.ok(await request(script(`${APP}src/ui.js`)));
  await assert.rejects(request(script(`${APP}src/ui.js?other=1`)), /Failed to fetch/);
});

test('network-first 不变：有网时永远用网络上那份，不拿缓存顶', async () => {
  net.online = true;
  const before = net.served;
  const res = await request(page(`${APP}?pr=12`));
  assert.equal(net.served, before + 1);
  assert.match(res.body, new RegExp(`第 ${before + 1} 次`));
});

test('shellKey：导航去掉查询串和 #；其余请求原样；算不出来退回原样而不是抛错', () => {
  assert.equal(shellKey(page(`${APP}?repo=a%2Fb&pr=3#x`)), APP);
  assert.equal(shellKey(page(`${APP}index.html?pr=3`)), `${APP}index.html`);
  const s = script(`${APP}src/ui.js?v=1`);
  assert.equal(shellKey(s), s);
  const odd = { url: 'not a url', mode: 'navigate', destination: 'document' };
  assert.equal(shellKey(odd), odd);
});
