// 记忆提案审阅（F1，menxia-service D-32）：owner 在网页里逐条「采纳」或「驳回（可填理由）」。
//
// 入口只给 owner（/me 的 is_admin，见 memory-review.js 的 memoryEntryVisible；demo 永不显示）；服务端仍兜底 403。
// 提案内容是 AI 交来的**不可信文本**：一律走 htm 的文本插值（等价 textContent），
// 不进 Markdown / HTML 渲染，也不生成任何可点击的链接。
// 幂等交给服务端（重复点 → replayed）；这里只在请求进行中禁用本条按钮，防手抖连发。
import { html, useState, useEffect, useCallback, useRef } from '../../vendor/preact-standalone.mjs';
import { listMemoryProposals, reviewMemoryProposal } from '../service-api.js';
import { summarize, folded, staysPending, headerCounts } from '../memory-review.js';
import { S } from '../strings.js';

function Row({ item, onDone, onTokenDead }) {
  const s = summarize(item);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);   // 长正文「展开全文」
  const [closed, setClosed] = useState(false); // 409：已结案 / 合并方在处理，本行不再给按钮
  const body = folded(s.statement, open);
  const act = async (decision) => {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const r = await reviewMemoryProposal(s.id, decision, decision === 'rejected' ? reason : '');
      setAsking(false);
      onDone(s.id, r);
    } catch (e) {
      if (e?.tokenDead && onTokenDead) { onTokenDead(); return; }
      setErr(e?.message || String(e));
      if (e?.status === 409) setClosed(true);
    } finally {
      setBusy(false);
    }
  };
  return html`
    <li class="mem-row">
      <div class="dash-row-head">
        <span class="mem-op">${s.op}</span>
        <span class="dash-title">${s.title}</span>
        ${s.sensitive && html`<span class="mem-tag">${S.memReview.sensitive}</span>`}
      </div>
      <p class="mem-statement">${body.text}</p>
      ${body.long && html`<button class="btn-ghost mem-more" aria-expanded=${open} onClick=${() => setOpen((o) => !o)}>${open ? S.memReview.collapse : S.memReview.expand}</button>`}
      ${s.previous && html`<p class="mem-meta mem-pre">${S.memReview.previous}${s.previous}</p>`}
      ${s.rationale && html`<p class="mem-meta mem-pre">${S.memReview.rationale}${s.rationale}</p>`}
      ${s.context && html`<p class="mem-meta mem-pre">${S.memReview.context}${s.context}</p>`}
      ${s.hasEvidence && html`<p class="mem-meta mem-pre">${S.memReview.evidence(s.evidenceKind)}${s.evidenceQuote}${s.evidenceRef && html`${s.evidenceQuote ? '\n' : ''}${S.memReview.evidenceRef}${s.evidenceRef}`}</p>`}
      <p class="mem-meta">${S.memReview.meta(s.source, s.receivedAt)}</p>
      ${s.target && html`<p class="mem-meta">${S.memReview.target}${s.target}</p>`}
      ${s.existingText && html`<p class="mem-meta mem-pre">${S.memReview.existingText}${s.existingText}</p>`}
      ${s.decision && html`<p class="mem-meta mem-accepted">${s.decision}</p>`}
      ${!closed && html`<div class="mem-actions">
        ${!s.decision && html`<button class="btn" disabled=${busy} onClick=${() => act('accepted')}>${S.memReview.accept}</button>`}
        ${!asking && html`<button class="btn-ghost" disabled=${busy} onClick=${() => setAsking(true)}>${S.memReview.reject}</button>`}
        ${asking && html`
          <input class="mem-reason" maxlength="500" placeholder=${S.memReview.reasonPh} value=${reason}
            onInput=${(e) => setReason(e.currentTarget.value)} />
          <button class="btn" disabled=${busy} onClick=${() => act('rejected')}>${S.memReview.confirmReject}</button>
          <button class="btn-ghost" disabled=${busy} onClick=${() => setAsking(false)}>${S.memReview.cancel}</button>`}
      </div>`}
      ${err && html`<p class="mem-err" role="alert">${err}</p>`}
    </li>`;
}

export function MemoryReview({ onClose, onTokenDead }) {
  const [state, setState] = useState({ loading: true, items: [], gate: 'off', error: '' });
  // 父组件每次渲染都给新的 onTokenDead；放 ref 里，load 不随之变、不反复重取
  const deadRef = useRef(onTokenDead);
  deadRef.current = onTokenDead;
  const load = useCallback(async () => {
    setState((x) => ({ ...x, loading: true, error: '' }));
    try {
      const r = await listMemoryProposals();
      setState({ loading: false, items: Array.isArray(r?.items) ? r.items : [], total: r?.total, hasMore: r?.has_more, gate: r?.gate === 'on' ? 'on' : 'off', error: '' });
    } catch (e) {
      if (e?.tokenDead && deadRef.current) { deadRef.current(); return; } // 401：交给 ui.js 走登录引导
      setState((x) => ({ ...x, loading: false, error: e?.message || String(e) }));
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  // 回执仍是 queued（采纳）→ 原地标「已采纳」；其余（驳回 / 已被合并方推进）→ 从待审列表摘掉
  const onDone = (id, r) => setState((x) => ({
    ...x,
    ...(!staysPending(r) && Number.isInteger(x.total) ? { total: x.total - 1 } : {}),
    items: !staysPending(r)
      ? x.items.filter((it) => it.id !== id)
      : x.items.map((it) => (it.id === id ? { ...it, owner_decision: r?.owner_decision || it.owner_decision } : it)),
  }));
  const head = headerCounts({ total: state.total, has_more: state.hasMore }, state.items.length);
  return html`
    <div class="dash mem-review">
      <div class="dash-top">
        <h2 class="dash-h">${S.memReview.title(head.total)}</h2>
        <span>
          <button class="btn-ghost" disabled=${state.loading} onClick=${load}>${S.memReview.reload}</button>
          <button class="btn-ghost" onClick=${onClose}>${S.memReview.close}</button>
        </span>
      </div>
      <p class="mem-meta">${state.gate === 'on' ? S.memReview.gateOn : S.memReview.gateOff}</p>
      ${head.more && html`<p class="mem-meta">${S.memReview.more(state.items.length, head.total)}</p>`}
      ${state.error && html`<p class="mem-err" role="alert">${state.error}</p>`}
      ${state.loading && html`<p class="mem-meta">${S.memReview.loading}</p>`}
      ${!state.loading && !state.error && !state.items.length && html`<p class="mem-meta">${S.memReview.empty}</p>`}
      <ul class="mem-list">
        ${state.items.map((it) => html`<${Row} key=${it.id} item=${it} onDone=${onDone} onTokenDead=${onTokenDead} />`)}
      </ul>
    </div>`;
}
