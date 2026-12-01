// 记忆提案审阅（F1，menxia-service D-30）：owner 在网页里逐条「采纳」或「驳回（可填理由）」。
//
// 只在数据源 = 门下服务且已登录时有入口；非 owner 服务端 403，这里显示文案不重试。
// 提案内容是 AI 交来的**不可信文本**：一律走 htm 的文本插值（等价 textContent），
// 不进 Markdown / HTML 渲染，也不生成任何可点击的链接。
// 幂等交给服务端（重复点 → replayed）；这里只在请求进行中禁用本条按钮，防手抖连发。
import { html, useState, useEffect, useCallback } from '../../vendor/preact-standalone.mjs';
import { listMemoryProposals, reviewMemoryProposal } from '../service-api.js';
import { summarize } from '../memory-review.js';
import { S } from '../strings.js';

function Row({ item, onDone }) {
  const s = summarize(item);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const act = async (decision) => {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const r = await reviewMemoryProposal(s.id, decision, decision === 'rejected' ? reason : '');
      setAsking(false);
      onDone(s.id, r);
    } catch (e) {
      setErr(e?.message || String(e));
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
      <p class="mem-statement">${s.statement}</p>
      ${s.previous && html`<p class="mem-meta">${S.memReview.previous}${s.previous}</p>`}
      <p class="mem-meta">${S.memReview.meta(s.source, s.receivedAt)}</p>
      ${s.target && html`<p class="mem-meta">${S.memReview.target}${s.target}</p>`}
      ${s.decision && html`<p class="mem-meta mem-accepted">${s.decision}</p>`}
      <div class="mem-actions">
        ${!s.decision && html`<button class="btn" disabled=${busy} onClick=${() => act('accepted')}>${S.memReview.accept}</button>`}
        ${!asking && html`<button class="btn-ghost" disabled=${busy} onClick=${() => setAsking(true)}>${S.memReview.reject}</button>`}
        ${asking && html`
          <input class="mem-reason" maxlength="500" placeholder=${S.memReview.reasonPh} value=${reason}
            onInput=${(e) => setReason(e.currentTarget.value)} />
          <button class="btn" disabled=${busy} onClick=${() => act('rejected')}>${S.memReview.confirmReject}</button>
          <button class="btn-ghost" disabled=${busy} onClick=${() => setAsking(false)}>${S.memReview.cancel}</button>`}
      </div>
      ${err && html`<p class="mem-err" role="alert">${err}</p>`}
    </li>`;
}

export function MemoryReview({ onClose }) {
  const [state, setState] = useState({ loading: true, items: [], gate: 'off', error: '' });
  const load = useCallback(async () => {
    setState((x) => ({ ...x, loading: true, error: '' }));
    try {
      const r = await listMemoryProposals();
      setState({ loading: false, items: Array.isArray(r?.items) ? r.items : [], gate: r?.gate === 'on' ? 'on' : 'off', error: '' });
    } catch (e) {
      setState((x) => ({ ...x, loading: false, error: e?.message || String(e) }));
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  // 驳回 → 从列表摘掉；采纳 → 原地标「已采纳」（仍在 queued，等合并 agent）
  const onDone = (id, r) => setState((x) => ({
    ...x,
    items: r?.status === 'rejected'
      ? x.items.filter((it) => it.id !== id)
      : x.items.map((it) => (it.id === id ? { ...it, owner_decision: r?.owner_decision || it.owner_decision } : it)),
  }));
  return html`
    <div class="dash mem-review">
      <div class="dash-top">
        <h2 class="dash-h">${S.memReview.title(state.items.length)}</h2>
        <span>
          <button class="btn-ghost" disabled=${state.loading} onClick=${load}>${S.memReview.reload}</button>
          <button class="btn-ghost" onClick=${onClose}>${S.memReview.close}</button>
        </span>
      </div>
      <p class="mem-meta">${state.gate === 'on' ? S.memReview.gateOn : S.memReview.gateOff}</p>
      ${state.error && html`<p class="mem-err" role="alert">${state.error}</p>`}
      ${state.loading && html`<p class="mem-meta">${S.memReview.loading}</p>`}
      ${!state.loading && !state.error && !state.items.length && html`<p class="mem-meta">${S.memReview.empty}</p>`}
      <ul class="mem-list">
        ${state.items.map((it) => html`<${Row} key=${it.id} item=${it} onDone=${onDone} />`)}
      </ul>
    </div>`;
}
