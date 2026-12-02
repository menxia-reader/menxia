// 记忆提案审阅（F1，menxia-service D-32）：把服务端列表项转成**纯字符串**的摘要。
//
// 写入方（AI）交来的字段都是不可信文本：类型可能不对、可能夹带 HTML / Markdown / 链接。
// 这里只做「取字符串、去掉双向控制符」，不做任何解析；渲染端（components/memory-review.js）只当文本节点插。
// 不截断丢字：审阅要看全文（理由、背景、证据、目标原文），过长的正文由渲染端折叠 + 「展开全文」。
// 去掉 Unicode 双向控制符（U+202A–202E、U+2066–2069、U+200E/200F），防 RLO 之类把显示顺序倒过来骗人
const BIDI = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g; // 写成转义，源码里不留裸控制符（Trojan Source，复审 agy R2-F1-3）
const str = (v) => (typeof v === 'string' ? v.replace(BIDI, '') : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** 正文超过这个长度时默认折叠，给「展开全文」 */
export const FOLD_AT = 400;

const OP = { add: '新增', correct: '更正', retract: '撤回' };
const EVIDENCE = { user_quote: '用户原话', observed: '观察', inferred: '推断' };

export function summarize(item) {
  const u = obj(item?.untrusted);
  const purged = Boolean(item?.purged);
  const target = obj(u.target);
  const evidence = obj(u.evidence);
  const source = [str(obj(u.source).agent), str(item?.client?.name) || str(item?.client?.id), str(item?.writer_id)]
    .filter(Boolean).join(' · ');
  const evKind = str(evidence.kind);
  return {
    id: str(item?.id),
    status: str(item?.status),
    op: OP[item?.op] || str(item?.op),
    sensitive: item?.sensitivity === 'sensitive',
    purged,
    title: str(u.title),
    statement: purged ? '（正文已按保留期清除）' : str(u.statement),
    previous: str(u.previous),
    rationale: str(u.rationale),
    context: str(u.context),
    evidenceKind: EVIDENCE[evKind] || evKind,
    evidenceQuote: str(evidence.quote),
    // observed 只有 ref、inferred 常常没有 quote：有种类 / 原话 / 出处任一项就显示证据行（复审 agy R2-F1-2）
    evidenceRef: str(evidence.ref),
    hasEvidence: Boolean(evKind || str(evidence.quote) || str(evidence.ref)),
    target: str(target.file),
    existingText: str(target.existing_text),
    source,
    receivedAt: str(item?.received_at),
    decision: item?.owner_decision === 'accepted' ? '已采纳，等合并 agent 领取' : null,
  };
}

/** 折叠显示：超过 FOLD_AT 且未展开时只露前 FOLD_AT 字 */
export function folded(text, expanded) {
  const s = str(text);
  return { text: !expanded && s.length > FOLD_AT ? s.slice(0, FOLD_AT) + '…' : s, long: s.length > FOLD_AT };
}

/**
 * 「记忆提案」入口显不显示：只给门下 owner。优先读 /me.capabilities.can_review_memory（svc D-33，与审提案接口同口径）；
 * 旧服务端没有这一项时退回 is_admin === true；拿不到 /me = 不显示。
 * demo 模式一律不显示：组件直连 service-api，demo 下点进去会打到正式服务。
 */
export function memoryEntryVisible({ demo, backend, token, me }) {
  if (demo || backend !== 'service' || !token || !me) return false;
  const cap = me.capabilities && typeof me.capabilities === 'object' && Object.hasOwn(me.capabilities, 'can_review_memory') ? me.capabilities.can_review_memory : undefined;
  return cap === undefined ? me.is_admin === true : cap === true;
}

/**
 * 标题计数（复审 Fable R2-F1-4）：用服务端的 total（列表最多 200 条），has_more 时提示只显示了前若干条。
 * total 缺失、不是整数、或比已显示的还少（本地已摘掉 / 旧服务端）时退回已显示条数。
 */
export function headerCounts(r, shown) {
  const t = r?.total;
  const total = Number.isInteger(t) && t >= shown ? t : shown;
  return { total, more: r?.has_more === true && total > shown };
}

/** 审阅回执之后这一行还留不留在待审列表：只有仍是 queued 的留下（已采纳等领取） */
export const staysPending = (r) => r?.status === 'queued';
