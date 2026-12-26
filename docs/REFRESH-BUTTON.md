# 「更新」按钮（门下服务 D-19）

来由：Charlie——「有个按钮『更新』，派个任务去更新这个折子，因为可能过了几周就不新鲜了」。
服务端：menxia-service #41（D-19）。契约以 `menxia-service/protocol/openapi.yaml`（tag `refresh`）
和 `docs/CLIENT-MAPPING.md`「更新」一行为准。

## 接口（service-api.js）

| 函数 | 请求 | 说明 |
|---|---|---|
| `requestRefresh(id, note?)` | `POST /reviews/{id}/refresh-requests {note?}` | note 去首尾空白、截 1000；空就发 `{}`。201 新建 / 200 已有 queued·running 那条，都原样返回。409 `review_closed` →「这折已撤回，不能更新」；403 →「只有拍板人能发起更新」 |
| `latestRefresh(id)` | `GET /reviews/{id}/refresh-requests` | 取 `items[0]`（服务端按 created_at 倒序），没有就 null |
| `toPR(detail).svc.refresh` | 详情 `refresh` 字段 | 最新一条或 null；清单项没这字段时是 `undefined`（＝不知道，别覆盖） |

store.js 转发这两个函数；GitHub driver 没有 → `has('requestRefresh')` 为 false → 按钮不出现。

## 界面决定

- **位置：「⋯」菜单第一项。** 题签行约定只露 判 / 呈 / 可 / ⋯（topbar.js 头注），再加一颗会挤，手机档尤甚；
  放菜单第一项是打开菜单第一眼看到的。真正需要「显眼」的是**结果**——状态条直接挂在题签下方，不藏。
- **何时显示按钮**：只在门下服务数据源（能力探测，不看 BACKEND 字符串）；`status === 'withdrawn'` 隐藏（服务端也会 409）；
  `is_decider === false && is_owner === false` 隐藏（服务端 403）。已画可 / 已关的折**照样显示**——放了几周的正是这些，
  done 后服务端把它们拉回 open。
- **小框**：点「更新」弹一个纸色小框，一行可选的「要更新什么」（占位：比如价格再核一遍），确认 / 取消；Esc 取消。
  不用 `prompt()`：要能放占位提示和中文按钮，且冒烟里可控。请求发成了才收小框；没发成小框留着，写的说明还在。
  请求在路上时确认钮按不动，同一条不发两遍。发成后只收发出它的那一个小框：这期间取消了又打开的是另一个，
  它和里面新写的说明原样留着。
- **状态条**（题签下方，`.refresh-bar`）：
  - queued →「更新：排队中」；running →「更新：更新中…」；这两态按钮禁用、写「更新中…」。
  - done →「已更新到第 N 版」。正在读的版本比 N 旧时带「刷新看新版」（重拉清单、重开这折到 head）；
    已在新版时带「知道了」。
  - failed：按观看者分两种（menxia-service D-33，2026-12-02），见下节。
- **done 不常驻**：详情的 `refresh` 永远是最新一条，几周前的 done 若每次开折都挂一条就成噪音。规则（`refreshBarState`）：
  done 只在「本次会话亲眼看着它变的」（live：自己刚点的，或事件推来的）或「正在读的版本 < N」时显示。
  failed 一直显示（是没解决的事，可重试）。
- **不新增轮询**：状态随现有事件刷新（`pollEvents` 那一轮）走——本折收到 `refresh.requested` / `refresh.updated`
  就 `latestRefresh` 一次。done 时同一轮还会有 `revision.created`，原逻辑已经会把当前折切到新 head 并提示。
  同一折重开时保留 live（换折清空），所以切到新版后条子仍在。
  例外：读者正在写（判框 / 涂归编辑 / 「更新」小框开着）时这一轮**不切**——一切，没发出去的字就没了。
  只挂「有新版」提示（题签下一条 + 临时提示里一颗钮），等他自己点「刷新看新版」；这样切过去，正在写的原样留着
  （判框连同里面的字不收，编辑中的涂归先存成草稿）。没切之前发出去的判 / 画可带的仍是他读的那一版，版本校验照旧。
  判框的用途不跟着留：画可 / 关的答题卡切过去后回到「判」，要画可 / 关新版，得在新版上再按一次（切过去的提示里会说这一句）；
  卡上的题一直在（新版详情没到时沿用这折原来的题），新版里已经没有的选项不算作答。
  画可 / 关没发成（比如被版本校验拦下）时卡不收，字和作答都留着；发成了才收。
  发成后只收发出它的那一张卡（判 / 画可 / 关 一样）：这期间在别的折上、或在同一折上收了又开的卡是另一张，
  它和里面的字原样留着。发送在路上时卡上的发送钮按不动。
  退回判框的那条（见 CLOSED-AND-OUTBOX.md）多一句：它发成就算送达，这一折上带着它的原文重开的卡一并收起。
  这一句只说「判」：画可 / 关 发成不算把退回的那条判送达（它还在 outbox），带着它重开的卡是另一张，照上一句不收。
- 重复点：按钮在 queued/running 时禁用；即便两台设备同时点，服务端幂等回同一条。

## 失败条按 `is_owner` 分两种显示（menxia-service D-33）

服务端只对折主返回 `error` 原文，所有人都有 `error_category`；执行器也只跑折主发起的请求。所以：

| 观看者 | 文案 | 重试 |
|---|---|---|
| 折主（详情 `is_owner === true`） | `没更新成：<error 原文>`；没有原文时用分类文案 | 有（用上次 note 一键重发） |
| 其他成员（含非折主的拍板人）、`is_owner` 缺失 | `没更新成（<分类文案>）` | 无 |

分类文案在 `S.refreshReq.category`（`api_refusal` 被模型安全策略拦下、`api_error` 模型服务出错、`error_max_turns` 回合用完、
`error_during_execution` 执行中出错、`worker_error` 执行器异常结束、`superseded_by_owner` 已被折主的新请求取代），
其余 / 缺失 / 原型键 →「原因未公开」（`refreshCategoryText` 用 `Object.hasOwn` 取）。非折主分支**不读** `req.error`，
即使状态里混进了原文也不显示（`test/components.test.js` 锁住）。重试按钮两道闸：`ui.js` 只对折主传 `onRefreshRetry`，
`RefreshBar` 只在 `st.retry` 为真时画。

## 演示 / 测试

- `src/demo-service.js`：假服务端实现 GET/POST `refresh-requests`（幂等、withdrawn 409、非拍板人 403、
  note ≤1000），详情带 `refresh`；`advanceRefresh(status)` 模拟画可执行器 PATCH（done 先推新 revision，
  approved/rejected 回到 open，发 `refresh.updated` 等事件）。
- svc 冒烟 ⑥a（+9 条，SVC_EXPECT 45→54）：已画可的折 → ⋯「更新」→ 小框填一句 → 排队中、按钮禁用 →
  再请求一次回同一条 → running → done → 「已更新到第 4 版」、折回到 open 且重开到 v4。
  ⑥b 因此多等一步「已关 1」计数再找卡（否则会误抓待审清单里的同名卡）。
- 单测：service-api.test.js +6（请求装配 / 错误文案 / latest / toPR / store 转发），components.test.js +3（状态条与按钮）。
