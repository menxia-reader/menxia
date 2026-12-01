// F1：门下网页里审记忆提案（采纳 / 驳回）。服务端接口见 menxia-service docs/DECISIONS.md D-30。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const kv = new Map();
globalThis.localStorage = { getItem: (k) => (kv.has(k) ? kv.get(k) : null), setItem: (k, v) => kv.set(k, String(v)), removeItem: (k) => kv.delete(k) };
const session = new Map();
globalThis.sessionStorage = { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => session.set(k, String(v)), removeItem: (k) => session.delete(k) };

const svc = await import('../src/service-api.js');
const mr = await import('../src/memory-review.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let calls;
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, statusText: 'S', headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
function stubFetch(responder) {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => { calls.push({ url, opts }); return responder(url, opts, calls.length); };
}
beforeEach(() => { kv.clear(); session.clear(); svc.setAuthStorage(svc.memoryAuthStorage({ access_token: 'A1', refresh_token: 'R1', expires_at: Date.now() + 3600e3 })); });

test('listMemoryProposals：GET /me/memory-proposals，带第一方 bearer，返回 {gate, items}', async () => {
  stubFetch(() => res(200, { gate: 'off', items: [{ id: 'mp_1' }] }));
  const r = await svc.listMemoryProposals();
  assert.equal(calls[0].url, `${svc.API_BASE}/me/memory-proposals`);
  assert.equal(calls[0].opts.method ?? 'GET', 'GET');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer A1');
  assert.deepEqual(r, { gate: 'off', items: [{ id: 'mp_1' }] });
});

test('reviewMemoryProposal：POST /me/memory-proposals/:id/review；理由去空白、空理由不发；id 编码', async () => {
  stubFetch(() => res(200, { proposal_id: 'mp_1', status: 'rejected', owner_decision: 'rejected', replayed: false }));
  await svc.reviewMemoryProposal('mp_1', 'rejected', '  临时安排  ');
  assert.equal(calls[0].url, `${svc.API_BASE}/me/memory-proposals/mp_1/review`);
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { decision: 'rejected', reason: '临时安排' });
  await svc.reviewMemoryProposal('mp_1', 'accepted', '   ');
  assert.deepEqual(JSON.parse(calls[1].opts.body), { decision: 'accepted' });
  await svc.reviewMemoryProposal('a/b?c', 'accepted');
  assert.equal(calls[2].url, `${svc.API_BASE}/me/memory-proposals/a%2Fb%3Fc/review`);
  await assert.rejects(() => svc.reviewMemoryProposal('mp_1', 'merged'), /decision/);
  assert.equal(calls.length, 3, '非法 decision 不发请求');
});

test('reviewMemoryProposal：理由截到 500 字（与服务端上限一致）', async () => {
  stubFetch(() => res(200, {}));
  await svc.reviewMemoryProposal('mp_1', 'rejected', 'x'.repeat(800));
  assert.equal(JSON.parse(calls[0].opts.body).reason.length, 500);
});

test('错误文案：403 非 owner、409 已结案、409 合并方处理中', async () => {
  stubFetch(() => res(403, { error: { code: 'permission_denied', message: 'x' } }));
  await assert.rejects(() => svc.listMemoryProposals(), (e) => e.status === 403 && e.message === '只有门下 owner 能审记忆提案');
  await assert.rejects(() => svc.reviewMemoryProposal('mp_1', 'accepted'), (e) => e.message === '只有门下 owner 能审记忆提案');
  stubFetch(() => res(409, { error: { code: 'proposal_closed', message: 'x' } }));
  await assert.rejects(() => svc.reviewMemoryProposal('mp_1', 'accepted'), (e) => e.message === '这条提案已经结案，不能再改');
  stubFetch(() => res(409, { error: { code: 'conflict', message: 'x', details: { reason: 'in_progress' } } }));
  await assert.rejects(() => svc.reviewMemoryProposal('mp_1', 'rejected'), (e) => e.message === '合并 agent 已经在处理这条，网页上不能再改');
});

const item = (over = {}) => ({
  id: 'mp_1', status: 'queued', op: 'add', sensitivity: 'normal', writer_id: 'grant-abc',
  client: { id: 'mxc_1', name: 'Claude' }, received_at: '2026-12-01T08:00:00Z', owner_decision: null, purged: false,
  untrusted: { trust: 'untrusted_reference', title: 'T', statement: 'S', previous: null, rationale: null, target: { file: 'projects/wren.md' }, source: { agent: 'duet', session_ref: 's1' } },
  ...over,
});

test('summarize：来源、时间、摘要、目标都转成纯字符串；正文过长截断', () => {
  const s = mr.summarize(item({ untrusted: { ...item().untrusted, statement: '长'.repeat(1000) } }));
  assert.equal(s.title, 'T');
  assert.equal(s.statement.length <= 401, true);
  assert.equal(s.statement.endsWith('…'), true);
  assert.equal(s.target, 'projects/wren.md');
  assert.equal(s.source, 'duet · Claude · grant-abc');
  assert.equal(s.receivedAt, '2026-12-01T08:00:00Z');
  assert.equal(s.op, '新增');
  assert.equal(s.decision, null);
});

test('summarize：不可信字段类型不对也不崩、不吐对象；正文清除后给占位', () => {
  const s = mr.summarize(item({ client: { id: 'mxc_1', name: null }, untrusted: { title: { evil: 1 }, statement: 42, target: 'x', source: null } }));
  assert.equal(typeof s.title, 'string');
  assert.equal(s.title, '');
  assert.equal(s.statement, '');
  assert.equal(s.target, '');
  assert.equal(s.source, 'mxc_1 · grant-abc');
  const p = mr.summarize(item({ purged: true, untrusted: { title: null, statement: null } }));
  assert.equal(p.statement, '（正文已按保留期清除）');
  assert.equal(mr.summarize(item({ owner_decision: 'accepted' })).decision, '已采纳，等合并 agent 领取');
  assert.equal(mr.summarize(item({ op: 'retract' })).op, '撤回');
});

test('渲染安全：审阅组件不走 HTML / Markdown sink，不生成链接', () => {
  const src = readFileSync(join(ROOT, 'src/components/memory-review.js'), 'utf8');
  for (const bad of ['innerHTML', 'dangerouslySetInnerHTML', 'renderMarkdown', 'CommentBody', 'href=', 'insertAdjacentHTML']) {
    assert.equal(src.includes(bad), false, `memory-review.js 不该出现 ${bad}`);
  }
});
