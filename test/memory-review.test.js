// F1：门下网页里审记忆提案（采纳 / 驳回）。服务端接口见 menxia-service docs/DECISIONS.md D-32。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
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

test('summarize：来源、时间、摘要、目标都转成纯字符串；正文不截断（折叠交给 folded）', () => {
  const s = mr.summarize(item({ untrusted: { ...item().untrusted, statement: '长'.repeat(1000) } }));
  assert.equal(s.title, 'T');
  assert.equal(s.statement.length, 1000);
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

test('summarize：完整展示理由、背景、证据、目标原文（复审 agy F1-02），过长不丢字', () => {
  const long = '尾'.repeat(600) + '藏在最后的关键句';
  const s = mr.summarize(item({ untrusted: { ...item().untrusted, statement: long, previous: long,
    rationale: 'Charlie 明确要求', context: '2026-11-10 晚的会话',
    evidence: { kind: 'user_quote', quote: '以后都这样' }, target: { file: 'p.md', existing_text: '旧：按日期命名' } } }));
  assert.equal(s.statement, long);
  assert.equal(s.previous, long);
  assert.equal(s.rationale, 'Charlie 明确要求');
  assert.equal(s.context, '2026-11-10 晚的会话');
  assert.equal(s.evidenceKind, '用户原话');
  assert.equal(s.evidenceQuote, '以后都这样');
  assert.equal(s.existingText, '旧：按日期命名');
  assert.equal(mr.summarize(item({ untrusted: { evidence: { kind: 'inferred', quote: 'q' } } })).evidenceKind, '推断');
  assert.equal(mr.summarize(item({ untrusted: { evidence: 'x', target: [1] } })).evidenceQuote, '');
});

test('folded：超过 FOLD_AT 默认折叠、展开后给全文；短文不折叠', () => {
  const long = '字'.repeat(mr.FOLD_AT + 50) + '末尾';
  const f = mr.folded(long, false);
  assert.equal(f.long, true);
  assert.equal(f.text.length, mr.FOLD_AT + 1);
  assert.equal(mr.folded(long, true).text, long);
  assert.deepEqual(mr.folded('短', false), { text: '短', long: false });
});

test('summarize：去掉双向控制符（RLO 等）', () => {
  const s = mr.summarize(item({ untrusted: { title: 'a\u202Eb\u2066c', statement: 'x\u200Fy' } }));
  assert.equal(s.title, 'abc');
  assert.equal(s.statement, 'xy');
});

test('memoryEntryVisible：只给 owner（/me is_admin===true）；拿不到 / 非 owner / demo / GitHub 源 / 未登录都不显示', () => {
  const base = { demo: false, backend: 'service', token: 'A1', me: { is_admin: true } };
  assert.equal(mr.memoryEntryVisible(base), true);
  assert.equal(mr.memoryEntryVisible({ ...base, me: null }), false);
  assert.equal(mr.memoryEntryVisible({ ...base, me: { is_admin: false } }), false);
  assert.equal(mr.memoryEntryVisible({ ...base, me: { is_admin: 1 } }), false);
  assert.equal(mr.memoryEntryVisible({ ...base, demo: true }), false, 'demo 永不打正式服务');
  assert.equal(mr.memoryEntryVisible({ ...base, backend: 'github' }), false);
  assert.equal(mr.memoryEntryVisible({ ...base, token: '' }), false);
});

test('memoryEntryVisible（D-33）：优先读 /me.capabilities.can_review_memory，字段缺失才退回 is_admin', () => {
  const base = { demo: false, backend: 'service', token: 'A1' };
  assert.equal(mr.memoryEntryVisible({ ...base, me: { is_admin: true, capabilities: { can_review_memory: false } } }), false, 'is_admin 但服务端说不能审 → 不显示');
  assert.equal(mr.memoryEntryVisible({ ...base, me: { is_admin: false, capabilities: { can_review_memory: true } } }), true);
  assert.equal(mr.memoryEntryVisible({ ...base, me: { is_admin: true } }), true, '旧服务端退回 is_admin');
  assert.equal(mr.memoryEntryVisible({ ...base, me: { is_admin: true, capabilities: {} } }), true, 'capabilities 里缺这一项也退回');
  assert.equal(mr.memoryEntryVisible({ ...base, me: { is_admin: true, capabilities: { can_review_memory: 'yes' } } }), false, '非布尔不算');
  assert.equal(mr.memoryEntryVisible({ ...base, demo: true, me: { capabilities: { can_review_memory: true } } }), false);
});

test('staysPending：只有回执仍 queued 的留在待审列表', () => {
  assert.equal(mr.staysPending({ status: 'queued' }), true);
  for (const st of ['rejected', 'merged', 'claimed', 'expired', undefined]) assert.equal(mr.staysPending({ status: st }), false, String(st));
});

test('getMe：GET /me，带第一方 bearer', async () => {
  stubFetch(() => res(200, { id: 'u1', is_admin: true }));
  const me = await svc.getMe();
  assert.equal(calls[0].url, `${svc.API_BASE}/me`);
  assert.equal(me.is_admin, true);
});

test('ui.js 接线：入口与直开都走 memoryEntryVisible；DiffView 不与审阅页重叠；返回清单 / 可能过时会关掉审阅页', () => {
  const ui = readFileSync(join(ROOT, 'src/ui.js'), 'utf8');
  assert.match(ui, /const memEntry = memoryEntryVisible\(\{ demo: DEMO, backend: BACKEND, token: gh\.getToken\(\), me \}\)/);
  assert.match(ui, /const memShown = mem && !dash && memEntry;/);
  assert.match(ui, /onMemory=\$\{memEntry \?/);
  assert.match(ui, /\$\{diff && cur && !dash && !memShown && html`/);
  assert.match(ui, /const backToList = \(\) => \{(?:\n[^\n]*){0,2}setDash\(false\); setMem\(false\)/);
  assert.match(ui, /onStale=\$\{can\('requestRefresh'\) \? \(pr\) => \{\n\s*setDash\(false\); setMem\(false\);/);
});

test('401（tokenDead）走登录引导：组件把 tokenDead 交给 ui.js，ui.js 清 token 回 setup（复审 agy F1-07）', () => {
  const comp = readFileSync(join(ROOT, 'src/components/memory-review.js'), 'utf8');
  assert.match(comp, /export function MemoryReview\(\{ onClose, onTokenDead \}\)/);
  assert.match(comp, /if \(e\?\.tokenDead && onTokenDead\) \{ onTokenDead\(\); return; \}/);     // Row（按钮）
  assert.match(comp, /if \(e\?\.tokenDead && deadRef\.current\) \{ deadRef\.current\(\); return; \}/); // 列表加载
  assert.match(comp, /const load = useCallback\([\s\S]*?\n  \}, \[\]\);/, 'load 不依赖每次渲染都变的回调（否则父组件一渲染就重取）');
  const ui = readFileSync(join(ROOT, 'src/ui.js'), 'utf8');
  assert.match(ui, /<\$\{MemoryReview\} onClose=\$\{\(\) => setMem\(false\)\}\s+onTokenDead=\$\{\(\) => \{ setMem\(false\); gh\.clearToken\(\); setPhase\('setup'\); setSetupMsg\(S\.setup\.tokenDead\); \}\}/);
});

// 复审 agy R2-F1-2：observed（只有 ref）和无 quote 的 inferred 也要显示证据行
test('summarize：observed / 无 quote 的 inferred 也给证据（种类 + 出处 ref）', () => {
  const ob = mr.summarize(item({ untrusted: { evidence: { kind: 'observed', ref: 'session 2026-11-10 #42' } } }));
  assert.equal(ob.evidenceKind, '观察');
  assert.equal(ob.evidenceRef, 'session 2026-11-10 #42');
  assert.equal(ob.hasEvidence, true);
  const inf = mr.summarize(item({ untrusted: { evidence: { kind: 'inferred' } } }));
  assert.equal(inf.evidenceKind, '推断');
  assert.equal(inf.hasEvidence, true);
  assert.equal(mr.summarize(item({ untrusted: { evidence: { kind: 'user_quote', quote: 'q', ref: 'r\u202E' } } })).evidenceRef, 'r');
  assert.equal(mr.summarize(item({ untrusted: {} })).hasEvidence, false);
  const comp = readFileSync(join(ROOT, 'src/components/memory-review.js'), 'utf8');
  assert.match(comp, /\$\{s\.hasEvidence && html`/, '证据行按 hasEvidence 渲染，不再只看 quote');
  assert.match(comp, /\$\{S\.memReview\.evidenceRef\}\$\{s\.evidenceRef\}/, '证据行要显示 ref（「出处：」+ ref）');
});

// 复审 agy R2-F1-3：源码里不留裸双向控制符（Trojan Source），需要时写 \uXXXX 转义
test('src/ 下的源码不含裸 Unicode 双向控制符', () => {
  const re = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/;
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((f) => {
    const p = join(d, f.name);
    if (f.isDirectory()) return walk(p);
    return /\.(m?js|html|css)$/.test(f.name) ? [p] : [];
  });
  const bad = walk(join(ROOT, 'src')).filter((p) => re.test(readFileSync(p, 'utf8')));
  assert.deepEqual(bad, []);
  // 转义后仍然剥得掉
  assert.equal(mr.summarize(item({ untrusted: { title: 'a\u202Ab\u202Bc\u202Cd\u202De\u202Ef\u2066g\u2067h\u2068i\u2069j\u200Ek\u200Fl' } })).title, 'abcdefghijkl');
});

// 复审 Fable R2-F1-4：标题用服务端 total；has_more 时提示只显示了前若干条
test('headerCounts：标题用 total；has_more 时提示；total 缺失 / 异常时退回已显示条数', () => {
  assert.deepEqual(mr.headerCounts({ total: 230, has_more: true }, 200), { total: 230, more: true });
  assert.deepEqual(mr.headerCounts({ total: 3, has_more: false }, 3), { total: 3, more: false });
  assert.deepEqual(mr.headerCounts({}, 5), { total: 5, more: false });
  assert.deepEqual(mr.headerCounts({ total: 'x', has_more: true }, 5), { total: 5, more: false });
  assert.deepEqual(mr.headerCounts({ total: 2, has_more: false }, 5), { total: 5, more: false });
  const comp = readFileSync(join(ROOT, 'src/components/memory-review.js'), 'utf8');
  assert.match(comp, /total: r\?\.total, hasMore: r\?\.has_more/, '列表加载要留下 total / has_more');
  assert.match(comp, /headerCounts\(/);
  assert.match(comp, /S\.memReview\.more\(/);
  assert.match(comp, /total: x\.total - 1/, '摘掉一条时 total 跟着减');
});
