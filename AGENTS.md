# AGENTS.md — menxia（阅读台网页）

门下的网页阅读台，GitHub Pages 直接从 `main` 发布：**`main` 就是线上。** 它是什么、怎么用、架构，看 [README.zh-CN.md](README.zh-CN.md) 和 [SPEC.zh-CN.md](SPEC.zh-CN.md)。这一页只写在这个仓库里干活的规矩。

## 测试命令

```bash
test/run.sh            # 全跑：单元 + 浏览器（要本机有 Chrome；要完整的 git 历史，浅克隆会红三条）
test/run.sh unit       # 只跑纯逻辑
node --test scripts/gate/gate.selftest.mjs   # 合并闸自测
```

零依赖，不用 `npm install`。CI（`.github/workflows/test.yml`）在每个 PR 上跑以上全部。**加了新的测试套件，记得让 `test/run.sh` 和 `test.yml` 都跑到它。**

## 合并：先过闸，再自己合，合完看线上

完整说明和回执格式在 [docs/MERGE-GATE.md](docs/MERGE-GATE.md)，动手开 PR 前读一遍。最短版本：

1. 开 PR（没准备好就开草稿），等三个检查变绿。
2. 让一个没参与编写的独立评审 agent 评，改完「必须改」。
3. 对着最终提交贴评审回执（`node scripts/gate/gate.mjs receipt review …` 生成）。回执后再推提交，回执作废。
4. 状态 `merge-gate` 变成 `success` 后自己合并（带 `sha`，自己写合并说明）。**这里机器不替你合**，和另外几个仓库不一样。
5. 跑 `./deploy-check.sh`，以 0 退出才算完；没过先查是哪一种，别急着 revert（见 MERGE-GATE.md「怎么合并」）。

**外来 PR（不是自己人开的）绿了也不要合**，由仓库主人定。只改文档的外来 PR 没人评审过也会是绿的。

**状态没绿不要合，不要把代码直接推 `main`。** 现在还没有 GitHub 的硬锁，技术上推得进去，但会当场上线，并被事后核对抓到、开告警 issue。

提交说明里不要出现跳过 CI 的标记，提到它也不行（GitHub 会照办，这个提交就没有测试了）。

## 规矩

- **`scripts/gate/gate.mjs` 和 `gate.selftest.mjs` 是从 menxia-service 原样拷来的。** 要改判定逻辑先在那边改，评审合并后拷过来，不要在这里单独改。
- **Markdown 里不要写两个连着的花括号，也不要写花括号加百分号。** Pages 用 Jekyll 构建，会当成模板语法，写错了整站停更。也不要提交符号链接。网页文件第一行也不要是 `---`。都有测试拦（`test/pages-safe.test.js`）。
- **这是公开仓库**：不要写进任何令牌、私人信息或私有仓库里的内容。也不要给它接自己的机器跑 Actions，陌生人的 PR 会在上面跑代码。
- 用词守 `.githooks/pre-push` 的旧词闸门（启用：`git config core.hooksPath .githooks`）。hook 跑的测试测的是当前检出的代码，不是要推的那个分支：推哪个分支，就在检出它的目录（或 worktree）里推。测试里要用 git 建临时仓库的，先清掉 `GIT_*` 环境变量，不然会落到真仓库上（见 `test/deploy-check.test.js`）。
- 面向读者的文档成对：`X.md`（英文）+ `X.zh-CN.md`。这一页和 `docs/` 下的设计说明是写给干活的 agent 的，只有中文。
