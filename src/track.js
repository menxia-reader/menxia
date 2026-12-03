// 折务追踪的**读侧**（词表由 review #61 批定 2026-07-31，写侧在 menxia-mcp/src/track.ts）：
// 从折上已有的 labels 与 body 解析出项目归属、等谁、主题签、折间关系，供总览、清单分组与
// 读毕书架分流用。
//
// **零新增请求**：`labels` 与 `body` 本来就在 `listOpenPRs` / `listMergedPRs` 的响应里
// （此前一直被扔掉）。这一层是纯函数，不碰 fetch、不碰 DOM。
//
// ── 与写入侧的契约 ──
// 词表由 `menxia-mcp/src/track.ts` 单点定义。**这边只认前缀，不认取值全集**——
// 改名的教训（review #54）：跨系统契约是裸字符串，两头都写死一份取值表，
// 写入侧加一个新 kind、这边就静默把那折漏掉，而且不报错。
// 所以：认不出的取值一律**照常显示、排到已知值后面**，绝不丢弃。
// 下面几张已知表只用来定**顺序与颜色**，不用来判「算不算数」；唯一自觉的例外是书架
// 分流那三个字符串（见 isShelved / isReadDone），分组总得有个判据。

export const PROJ_PREFIX = 'proj:';
export const KIND_PREFIX = 'kind:';
export const WAIT_PREFIX = 'wait:';
// 签：按主题归堆，**跨状态**（在读的与已画可的同架）。前缀是协议常量，逐字对齐写侧
// menxia-mcp/src/track.ts，改一头必静默失效。取值全集不硬编码——签集以仓里实际出现的
// `签:*` label 为准（见 sidebar 的动态并集），初始那七个词（旅行/开发/身份/工作/健康/钱/文史）
// 只是写侧的种子，读侧一个都不写死。
export const QIAN_PREFIX = '签:';

/** 只定顺序：等你拍最急，闲最不急。表外的值排在最后，但照样显示。 */
const WAIT_ORDER = ['你拍', '你读', 'agent', '闲'];
/** 只定配色的 class 后缀（css 里 `.wait-you-decide` 等）。表外的落 `.wait-other`。 */
const WAIT_CLASS = { 你拍: 'you-decide', 你读: 'you-read', agent: 'agent', 闲: 'idle' };

const valuesWithPrefix = (pr, prefix) =>
  (pr?.labels || [])
    .map((l) => (typeof l === 'string' ? l : l?.name))
    .filter((n) => typeof n === 'string' && n.startsWith(prefix))
    .map((n) => n.slice(prefix.length));

/** 项目。多项目折按第一个分组（写入侧约定：第一个是主项目）。没有就是「未标注」。 */
export const projsOf = (pr) => valuesWithPrefix(pr, PROJ_PREFIX);

/** 主用途（拍板/评审/设计/读物/交付/参考）。没标返回 null——老折全是这种，不是错误。 */
export const kindOf = (pr) => valuesWithPrefix(pr, KIND_PREFIX)[0] || null;

/** 等谁（你拍/你读/agent/闲）。没标返回 null。 */
export const waitOf = (pr) => valuesWithPrefix(pr, WAIT_PREFIX)[0] || null;

/** 主题签（一折可多签）。没标返回空数组。 */
export const qianOf = (pr) => valuesWithPrefix(pr, QIAN_PREFIX);

export const waitRank = (w) => {
  const i = WAIT_ORDER.indexOf(w);
  return i < 0 ? WAIT_ORDER.length : i;      // 认不出的排最后，但**不丢**
};
export const waitClass = (w) => (w ? `wait-${WAIT_CLASS[w] || 'other'}` : '');

/**
 * 「未画可」遗留闲折的判据（原弘文馆判据）：**`kind:读物`，但等你的不藏**（review #69 批定 2026-08-05）。
 * 2026-09-21 起书架主体改为读毕（见 isReadDone / shelfOf）；这条只剩存量分流之用。
 *
 * 呈折时提的推荐是 `wait:闲`，他选了 `kind:读物`——书架是按「这是什么」分的，
 * 不是按「等谁」。当时 20 折里两个判据 100% 重合，换过来零行为差异。
 *
 * 加 `NEEDS_YOU` 这道阀是因为 kind 单独用有个静默失效面：#7「读物：两份待发的
 * 对外草稿（发出去代表你，先过目）」这种折——kind 是读物，却卡着你签字才能发出去。
 * 纯按 kind 分，它会进书架再没人想起来。**宁可多催，不可静默隐藏**，所以
 * `wait:你拍` / `wait:你读` 一律留在待审，不管 kind 是什么。
 *
 * 这里硬编码取值（与文件顶上「只认前缀」的规矩相反）是自觉的例外：分组总得有个判据。
 * 写侧词表在 menxia-mcp/src/track.ts，改那边的取值要回来同步这三个字符串。
 */
export const READING = '读物';
const NEEDS_YOU = new Set(['你拍', '你读']);

export const isShelved = (pr) => kindOf(pr) === READING && !NEEDS_YOU.has(waitOf(pr));

/**
 * 把待审清单劈成「待审」与「未画可的遗留闲折」两摊。
 *
 * **没标 label 的折一律留在待审**（`waitOf` 返 null ≠ 闲）：漏标一次就把折藏进书架
 * 是这个功能唯一的危险动作——藏起来的东西没人会想起去找。宁可多催，不可静默隐藏。
 * 老折（#61 之前开的）全是没标的，所以这条同时保证了「上线当天清单不变样」。
 */
export function splitShelf(prs) {
  const desk = [], shelf = [];
  for (const pr of prs || []) (isShelved(pr) ? shelf : desk).push(pr);
  return { desk, shelf };
}

/**
 * 读毕书架（2026-09-21 拍板，取代「弘文馆 = open 且不等你的读物」）。
 *
 * 弘文馆的漏洞：agent 把东西标 `wait:闲` 直接塞进去，不进待审、不催办，他永远看不到。
 * 所以书架改按**画可**分：架上是已画可的 `kind:读物`——读过、点过头的才算读毕。
 * 写侧同步改了默认（读物默认 `wait:你读`，进待审），`wait:闲` 只在他明说「放着不催」时才用。
 *
 * 存量的 open 闲折（`isShelved`）不丢也不混：仍在书架显示、仍不进待审计数，但单独成
 * 「未画可」一组带角标，读完画可即归位到读毕。分两摊而不是一摊，就是为了让「还没看」的
 * 一眼能认出来。
 *
 * 零新增请求：merged 清单（`listMergedPRs`）本来就带 labels。
 *
 * 2026-12-02 门下模式再收窄为 opt-in（见下方 isOnShelf）；GitHub 模式仍是本段规则。
 */
/**
 * 书架改 opt-in（2026-12-02，docs/SHELF.md）：门下服务模式（折带 `svc`）下，已画可的折**不再自动上架**，
 * 只有阅读状态显式为 `shelved` 的才进读毕组——他原话「画可了为什么要在书架里，在已画可不就行」。
 * 上架入口：画可时勾「同时加入书架」，或事后在已画可折的 ⋯ 菜单「加入书架」。
 * GitHub 数据源没有 read-state，仍按上面那条旧标签规则推（已画可的 `kind:读物`）。
 */
export const isOnShelf = (pr) => pr?.svc?.read_state?.state === 'shelved';

export const isReadDone = (pr) => Boolean(pr?.merged_at)
  && (pr?.svc ? isOnShelf(pr) : kindOf(pr) === READING);

/**
 * 画可 +（可选）上架的编排。画可失败直接抛、不标；画可成功后才标 shelved。
 * 标书架失败不回滚画可（画可是主动作），把错误交回去让 UI 提示、事后在已画可栏补。
 * `markShelved` 为空（GitHub 源没这个口）时勾了也不调。
 */
export async function approveWithShelf(pr, { merge, markShelved, alsoShelf }) {
  await merge();
  if (!alsoShelf || !markShelved) return { shelved: false };
  try {
    await markShelved(pr.number);
    return { shelved: true };
  } catch (shelfError) {
    return { shelved: false, shelfError };
  }
}

/** 本地同步阅读状态（加入 / 移出书架后不等清单回来）。不改原对象；没有 svc 的折原样返回。 */
export const withReadState = (pr, state) => (pr?.svc
  ? { ...pr, svc: { ...pr.svc, read_state: { ...(pr.svc.read_state || {}), state } } }
  : pr);

export function shelfOf(prs, donePrs) {
  return {
    unread: splitShelf(prs).shelf,
    done: (donePrs || []).filter(isReadDone),
  };
}

// ── 书架系列合并（2026-12-02，docs/SHELF.md「系列」）──
// 他原话：「怎么书架里只剩下书了，能不能一个入口，这些分章呢」——一套书 16 折（大纲 + 15 章）把
// 别的读物挤没了。规则（Hermes 定）：书架两组里，同一 `proj:`（第一个，即主项目）下的读物 ≥3 折
// 合成一个系列入口；<3 照旧单列。**只在门下服务数据源（折带 svc）下生效**，GitHub 模式原样。
// 只改书架的呈现，不改分组判据、不改计数；搜索与其他栏不受影响。
export const SERIES_MIN = 3;
const PREFACE_RE = /大纲|目录|导读/;
const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 中文数字（到「百」）转整数；认不出返回 null。 */
function cnNumber(s) {
  let total = 0, cur = 0;
  for (const c of s) {
    if (c in CN_DIGIT) cur = CN_DIGIT[c];
    else if (c === '十') { total += (cur || 1) * 10; cur = 0; }
    else if (c === '百') { total += (cur || 1) * 100; cur = 0; }
    else return null;
  }
  return total + cur;
}

/** 标题里的「第 N 章」（阿拉伯或中文数字）；没有返回 null。 */
export function chapterNo(title) {
  const m = /第\s*([0-9]+|[零〇一二两三四五六七八九十百]+)\s*章/.exec(String(title || ''));
  if (!m) return null;
  return /^[0-9]+$/.test(m[1]) ? Number(m[1]) : cnNumber(m[1]);
}

const createdMs = (pr) => Date.parse(pr?.created_at || '') || 0;

/** 章节序：大纲/目录/导读最前 → 第 N 章按 N → 其余按创建时间；同级按折号兜底稳定。不改原数组。 */
export function chapterOrder(prs) {
  const rank = (pr) => {
    const n = chapterNo(pr.title);
    if (n == null && PREFACE_RE.test(pr.title || '')) return [0, createdMs(pr)];
    if (n != null) return [1, n];
    return [2, createdMs(pr)];
  };
  return [...(prs || [])].map((pr) => ({ pr, r: rank(pr) }))
    .sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1] || String(a.pr.number).localeCompare(String(b.pr.number), undefined, { numeric: true }))
    .map((x) => x.pr);
}

/** 系列名：各折标题共同前缀里「 · 」之前的部分；取不到用 proj 名（已去掉 proj: 前缀）。 */
export function seriesTitle(prs, proj) {
  const titles = (prs || []).map((p) => String(p.title || ''));
  let prefix = titles[0] || '';
  for (const t of titles.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < t.length && prefix[i] === t[i]) i++;
    prefix = prefix.slice(0, i);
  }
  const cut = prefix.indexOf(' · ');
  const name = cut >= 0 ? prefix.slice(0, cut).trim() : '';
  return name || proj;
}

/** 系列里「已读」：阅读状态存在且不是 unread（打开过就记 read，读完 done，上架 shelved）。 */
const isChapterRead = (pr) => {
  const st = pr?.svc?.read_state?.state;
  return Boolean(st) && st !== 'unread';
};

/**
 * 把书架某一组的折清单变成条目序列：`{ pr }`（单折）或 `{ series }`（合并入口）。
 * 系列条目占它第一个成员原本的位置（清单本按更新倒序 → 即组内最新那折的位置），其余成员不再单列。
 * series = { key, proj, title, items（章节序）, read, updatedAt }。
 */
export function groupSeries(prs) {
  const list = prs || [];
  const keyOf = (pr) => (pr?.svc && kindOf(pr) === READING ? projsOf(pr)[0] || null : null);
  const byProj = new Map();
  for (const pr of list) {
    const k = keyOf(pr);
    if (!k) continue;
    if (!byProj.has(k)) byProj.set(k, []);
    byProj.get(k).push(pr);
  }
  const out = [];
  const placed = new Set();
  for (const pr of list) {
    const k = keyOf(pr);
    const members = k && byProj.get(k);
    if (!members || members.length < SERIES_MIN) { out.push({ pr }); continue; }
    if (placed.has(k)) continue;
    placed.add(k);
    const updatedAt = members.map((p) => p.updated_at).filter(Boolean)
      .reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a), members[0].updated_at || null);
    out.push({ series: {
      key: `series:${k}`, proj: k, title: seriesTitle(members, k), items: chapterOrder(members),
      read: members.filter(isChapterRead).length, updatedAt,
    } });
  }
  return out;
}

// ── 关系标记 `<!-- menxia-rel: needs=#49; supersedes=#48,#50; unblocks=… -->` ──
// 形状照抄写入侧 `menxia-mcp/src/track.ts` 的 REL_MARKER_RE，与 `happy-session` 同族。
const REL_RE = /<!--\s*menxia-rel:\s*([^>]*?)\s*-->/i;

/**
 * 解析要**宽容**：这行会被人手写、会被从旧折模板复制。认不出的键跳过，
 * 整行认不出就返回空集——总览的职责是把存量说清楚，不是拒收存量。
 */
export function parseRel(body) {
  const out = { needs: [], supersedes: [], unblocks: null };
  const m = REL_RE.exec(String(body ?? ''));
  if (!m) return out;
  for (const part of (m[1] || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === 'needs' || key === 'supersedes') {
      out[key] = [...new Set([...val.matchAll(/\d+/g)].map((x) => Number(x[0])))];
    } else if (key === 'unblocks' && val) {
      out.unblocks = val;
    }
  }
  return out;
}

/**
 * 全局关系分析。**这是他那两个问题的正面答案**：
 *   「这个 block 哪个」    → blockedBy（还在等哪折先定）/ unblocks（画可后解锁什么）
 *   「有没有被后来的盖了」 → coveredBy（已画可折声明盖掉它 = 僵尸折，不用读了）
 *
 * 入参是**已经在手的**两份清单，不发任何请求。
 * 返回 `Map(折号 → { blockedBy, unlocked, coveredBy, willCover, covers, unblocks })`。
 */
export function analyze(openPrs, mergedPrs) {
  const rel = new Map();
  const openNums = new Set(openPrs.map((p) => p.number));
  const mergedNums = new Set(mergedPrs.map((p) => p.number));
  const noteOf = (n) => {
    if (!rel.has(n)) rel.set(n, { blockedBy: [], unlocked: [], coveredBy: [], willCover: [], covers: [], unblocks: null });
    return rel.get(n);
  };

  // 已画可折声明盖掉的、却还开着 —— 僵尸折。#58 就是这么被埋了一整天的。
  for (const m of mergedPrs) {
    for (const t of parseRel(m.body).supersedes) {
      if (openNums.has(t)) noteOf(t).coveredBy.push(m.number);
    }
  }

  for (const p of openPrs) {
    const r = parseRel(p.body);
    const me = noteOf(p.number);
    me.unblocks = r.unblocks;
    for (const dep of r.needs) {
      if (mergedNums.has(dep)) me.unlocked.push(dep);       // 依赖已画可 → 可动手
      else if (openNums.has(dep)) me.blockedBy.push(dep);   // 依赖还开着 → 它先定
    }
    for (const t of r.supersedes) {
      me.covers.push(t);
      if (openNums.has(t)) noteOf(t).willCover.push(p.number);
    }
  }
  return rel;
}

/** 僵尸 = 已被画可折盖掉。单独拎出来：这类折**不用读**，是清单里最该先摘掉的噪音。 */
export const isZombie = (note) => Boolean(note && note.coveredBy.length);

/**
 * 按项目分组，组内按「等谁」的急迫度排，同级按折号倒序（新的在前）。
 * 未标注 `proj:` 的折落进一个尾部分组——**不隐藏**，否则漏标一次就等于把折藏了。
 */
export function groupByProject(prs, { unlabeled = '未标注' } = {}) {
  const groups = new Map();
  for (const pr of prs) {
    const key = projsOf(pr)[0] || unlabeled;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pr);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => waitRank(waitOf(a)) - waitRank(waitOf(b)) || b.number - a.number);
  }
  // 组间也按「最急的那折有多急」排；未标注组恒在最后（它是待办不是项目）。
  return [...groups.entries()]
    .map(([proj, list]) => ({ proj, list }))
    .sort((a, b) => {
      if (a.proj === unlabeled) return 1;
      if (b.proj === unlabeled) return -1;
      return waitRank(waitOf(a.list[0])) - waitRank(waitOf(b.list[0])) || a.proj.localeCompare(b.proj);
    });
}

/** 全局「等谁」计数，顺序同 WAIT_ORDER；认不出的取值也各占一格排在后面。 */
export function waitTally(prs) {
  const counts = new Map();
  for (const pr of prs) {
    const w = waitOf(pr);
    if (!w) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([wait, n]) => ({ wait, n }))
    .sort((a, b) => waitRank(a.wait) - waitRank(b.wait));
}
