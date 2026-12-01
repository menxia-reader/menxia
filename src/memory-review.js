// 记忆提案审阅（F1，menxia-service D-30）：把服务端列表项转成**纯字符串**的摘要。
//
// 写入方（AI）交来的字段都是不可信文本：类型可能不对、可能夹带 HTML / Markdown / 链接。
// 这里只做「取字符串、截断」，不做任何解析；渲染端（components/memory-review.js）只当文本节点插。
const str = (v) => (typeof v === 'string' ? v : '');
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

const OP = { add: '新增', correct: '更正', retract: '撤回' };

export function summarize(item) {
  const u = item?.untrusted || {};
  const purged = Boolean(item?.purged);
  const target = u.target && typeof u.target === 'object' ? str(u.target.file) : '';
  const source = [str(u.source && typeof u.source === 'object' ? u.source.agent : ''), str(item?.client?.name) || str(item?.client?.id), str(item?.writer_id)]
    .filter(Boolean).join(' · ');
  return {
    id: str(item?.id),
    op: OP[item?.op] || str(item?.op),
    sensitive: item?.sensitivity === 'sensitive',
    title: clip(str(u.title), 200),
    statement: purged ? '（正文已按保留期清除）' : clip(str(u.statement), 400),
    previous: clip(str(u.previous), 400),
    target,
    source,
    receivedAt: str(item?.received_at),
    decision: item?.owner_decision === 'accepted' ? '已采纳，等合并 agent 领取' : null,
  };
}
