# 读毕书架：分组规则与 opt-in（2026-12-02）

## 现行规则

书架（侧栏第三个 tab「读毕书架」）分两组：

| 组 | 放什么 | 判据（代码） |
|---|---|---|
| 未画可 | 还开着的闲读物（`kind:读物` 且不是 `wait:你拍` / `wait:你读`） | `track.js` `isShelved` / `splitShelf`，两种数据源一致，**本次未改** |
| 读毕 | **门下服务**：已画可 **且** 阅读状态 = `shelved` 的折（不论 kind）<br>**GitHub 数据源**：已画可的 `kind:读物`（旧规则不变） | `track.js` `isReadDone`：折带 `svc`（门下）走 `isOnShelf`，否则走旧标签规则 |

「已画可」栏仍是全部已画可折的全量归档；书架只是其中「他显式留下」的切面。

## 2026-12-02 改为 opt-in：为什么

Charlie 原话：「我很久没打开书架了，有些东西画可了为什么要在书架里，在已画可不就行，可以多添加一个选择，画可的时候可以 also 添加到书架」。

旧规则（2026-09-21）把每一份画可的读物自动上架，书架变成「已画可」的重复视图，信息量为零，于是没人打开。改成 opt-in 后，书架只装他**主动**想留着再看的东西。

## 入口

1. **画可时**：顶栏「可」方印旁有复选框「同时加入书架」，默认关，换折复位。
   勾上 → 画可成功后调用 `PUT /reviews/{id}/read-state {state:"shelved"}`（`service-api.js` `markShelved`）。
   - 画可失败：不标。
   - 画可成功但标书架失败：不回滚画可，提示失败，可事后在已画可折里补。
   - 编排在 `track.js` `approveWithShelf`（纯函数，单测覆盖）；带题的折走判框画可，同样读这个勾。
   - 读物画可时 `mergePR` 会先把阅读状态写成 `done`，勾了再覆盖为 `shelved`。
2. **事后**：打开已画可的折，⋯ 菜单「加入书架 / 移出书架」。
   移出 = 阅读状态改回 `done`（读完），折仍在「已画可」栏。

## 不改的部分

- **GitHub 数据源**没有 read-state：复选框和加入/移出按钮都不显示（`can('markShelved')` 为假），书架仍按旧标签规则推。
- **服务端**不改：`state=shelved` 已在 menxia-service `protocol/openapi.yaml` 的 ReadState 枚举里，列表项（ReviewListItem）带 `read_state`。
- **搜索「住在哪栏」**（`search.js` `homeTabOf`）：已画可的折一律报「已画可」，因为已画可栏全量列出、点过去一定看得见；已画可但未 shelved 的读物也因此报「已画可」，不再暗示在书架。
- 「未画可」组判据不变。

## 系列合并（2026-12-02）

Charlie 原话：「怎么书架里只剩下书了，能不能一个入口，这些分章呢」。当时「未画可」里有 16 折同一套书（《末日重启》大纲 + 第 1–15 章，都是 `proj:doomsday-textbook` + `kind:读物` + `wait:闲`），把别的读物挤没了。

规则（Hermes 定）：

1. 书架两组（未画可、读毕）里，同一 `proj:`（取第一个，即主项目）下的 `kind:读物` **≥3 折**合成一个「系列」入口；<3 折照旧单列。
2. 系列条目：标题 = 各折标题共同前缀里「 · 」之前的部分（如「末日重启」），取不到用 proj 名（去掉 `proj:`）；副标题「N 章 · 已读 k」，更新时间取组内最新 `updated_at`。
   - 「已读」= 读完才计：阅读状态为 `done` 或 `shelved`；只打开过（`read`）、`unread`、未标记都不计。
3. 点开（原生 `<details>`）按章节序列出各折：大纲/目录/导读最前 → 标题里「第 N 章」（阿拉伯或中文数字）按 N → 其余按创建时间。点某章 = 打开那一折，和单折卡完全一样（同一个 `folderCard`）。
4. 系列条目占它第一个成员在原清单里的位置（清单按更新倒序 → 即组内最新那折的位置）。
5. 当前打开的折在某系列里 → 该系列默认展开，免得开着的章在侧栏「看不见」。
6. **只在门下服务数据源下生效**（判据：折带 `svc`，与 `isReadDone` 同一口径）；GitHub 模式原样逐折列。
7. 不改的：分组判据、组标题与 tab 上的计数（仍按折数）、待审/已画可/已关栏、搜索（过滤后命中 <3 折自然单列，单章可直接搜到）。

代码：`track.js` `groupSeries` / `chapterOrder` / `seriesTitle` / `chapterNo`（纯函数）；`components/sidebar.js` `shelfEntries`；文案 `strings.js` `S.shelf.series*`；样式 `.shelf-series` / `.series-item` / `.series-chapters`。
demo：`src/demo.js` `SERIES_OPEN`（「长夜行」大纲 + 3 章，挂最小 `svc` 冒充门下折）。

## 测试

- 系列：`test/shelf-series.test.js`（分组、排序、命名、门槛、仅门下）；`test/components.test.js`「系列：…」六条（两组都合并、<3/GitHub/已画可栏不合并、点章开折、默认展开、搜索单章）；浏览器冒烟 `shelf-series-*` 五条（`src/demo.js`）。
- 单元：`test/components.test.js`「opt-in」「画可勾同时加入书架」「withReadState」「顶栏：…书架」几条；`test/search.test.js` homeTabOf opt-in 一条。
- 浏览器（门下 demo 自检 `src/demo-service.js`）：`svc-also-shelf-default-off` / `svc-also-shelf-put` / `svc-shelf-toggle-shown` / `svc-shelf-remove-put`。
