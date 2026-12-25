# 合并闸：测试没过、或没有独立评审，闸门就不合并

> 这个仓库的开发规矩：先写测试，跑仓库的全套测试，提 PR 前过一个没参与编写的独立评审；合并由 agent 完成，仓库主人不逐个看 PR，自己用线上的成品。
>
> 这几条以前只靠 agent 记得，漏过几回（漏了先写测试、漏了独立评审、评审完又改了代码没重评）。
> 2026-12-24 起做成机器检查的一道关。同一套东西也装在 menxia-service、menxia-ios 和 menxia-mcp 上；设计取舍记在 menxia-service 仓的 `docs/DECISIONS.md` D-44、D-46（那是私有仓库）。

## 一句话

开 PR → GitHub 自动跑全套测试 → 你贴一张「独立评审回执」→ 两样都对着**当前这个提交**且都通过，状态 `merge-gate` 变绿 → **你来合并**，合完当场跑 `./deploy-check.sh` 看线上。

**和另外几个仓库不一样的地方：这里机器只判，不替你合。** `main` 就是线上，一进主干 GitHub Pages 就发布。GitHub 的文档写明，Actions 自带的令牌推的提交不会触发 Pages 构建；让机器合的话，代码进了主干、网站却还是旧的，没有任何提示。而且上线那一刻应该有人看着。

**状态没绿不要合，也不要把代码直接推 `main`**：会被事后核对抓到并开告警 issue。

## 你（agent）要做的

1. 照常开发：先写测试，本地能跑的测试先跑。
2. 推分支、开 PR。还没准备好合并就开成**草稿**；草稿的状态也会变绿，但说明里会写「还是草稿」，转成正式再合。
3. 等 `单元（纯逻辑）`、`浏览器（DOM 单元 + 端到端冒烟）`、`gate-selftest` 三个检查变绿（PR 页面上能看到，或读提交状态，见下）。
4. 找一个**没参与编写**的独立评审来评这次改动（另开一个全新上下文的 agent，最好换一个模型）。把它提的「必须改」改完。
5. 改完后的那个提交就是最终提交。针对它贴一张评审回执（PR 评论，格式见下）。**回执之后再推任何提交，回执就作废，要重新评、重新贴。**
6. 把 PR 从草稿转成正式，读到 `merge-gate` 是 `success` 后自己合并（做法见「怎么合并」），然后跑 `./deploy-check.sh`，看到「真上线了」才算完。

两个容易踩的坑：

- **提交说明里不要出现跳过 CI 的标记**（方括号里写 `skip ci`、`ci skip`、`no ci`、`skip actions`、`actions skip` 这几种）。哪怕只是在说明里提到它，GitHub 也会照办：这个提交不跑任何测试，PR 会一直停在「等测试」。menxia-service 装闸门的那个 PR 自己就踩过一次。
- **状态看着不对、又没有新事件会触发重判时，在 PR 上随便发一条评论**（比如「重判」），闸门就会重新判一次。不要为了触发重判去推空提交——提交一变，评审回执就作废了。

只改文档的 PR 不要评审回执，测试过了就可以合。「文档」的范围故意收得很窄：**`docs/` 下的 `.md` 和仓库根目录的 `.md`**。下面这些不算，照样要评审：

- `AGENTS.md`、`CLAUDE.md`、`docs/MERGE-GATE.md`（它们是给 agent 的规矩）；
- 别处的 `.md`（比如 `test/golden/` 下的语料，改它等于改测试）；
- 闸门自己的文件（`.github/`、`scripts/gate/`）。

## 评审回执怎么写

贴成 PR 的一条评论。第一行的标记必须顶格、独占一行、不要放进代码块或引用里：

```
<!-- merge-gate:review v1 -->
**独立评审回执**

- head_sha: （被评审的那个提交，40 位完整提交号）
- base: main
- verdict: pass
- reviewer: （谁评的，例如：独立评审子代理，全新上下文）
- author: （谁写的，例如：写代码的云端会话）
- must_fix_open: 0
- tests_not_weakened: yes

（下面随便写：看了哪些文件、提了什么、怎么处理的）
```

让脚本替你生成更稳（每一项都要你明确给出，脚本不替你默认「通过」；它会顺手检查格式过不过得了闸）：

```bash
node scripts/gate/gate.mjs receipt review --base main --verdict pass \
  --reviewer "独立评审子代理，全新上下文" --author "写代码的云端会话" \
  --must-fix-open 0 --tests-not-weakened yes \
  --notes "看了 src/…；提了 2 条必须改，已在 abc1234 修掉"
```

它把回执打印出来，提交号取当前目录的 `HEAD`（也可以用 `--sha` 指定）。再用你手头的 GitHub 工具把它贴成评论，例如 `gh api repos/menxia-reader/menxia/issues/<PR号>/comments -F body=@回执文件`。

每个字段的意思，闸门逐条检查：

| 字段 | 要求 | 为什么 |
|---|---|---|
| `head_sha` | 等于 PR 当前的头提交（写完整的 40 位） | 评审完又改了代码，旧评审不算数 |
| `base` | 等于 PR 要合进的分支（`main`） | 评审看的是「合进哪个分支」的差异。PR 改过目标分支，同一个提交带进去的改动就不一样了 |
| `verdict` | `pass` | 评审没通过就写 `changes_required`，闸门会拦住 |
| `reviewer` / `author` | 都要写，而且不能是同一个 | 自己评自己不算独立评审 |
| `must_fix_open` | `0` | 还有必须改的没改完，不能合 |
| `tests_not_weakened` | `yes` | 评审人确认过：这次改动没有删测试、跳过测试、把断言改松 |
| `gate_change_reviewed` | 只有改了 `.github/` 或 `scripts/gate/` 时要写 `yes` | 改闸门自己的规则，评审人必须明确看过 |

同一个提交贴了多张回执时，以**最后发的那张**为准（所以评审人后来发现问题，再贴一张 `changes_required` 就能拦住）。

回执是写给机器看的凭据，也是留给以后查账的记录。**不要替评审人编回执**：没评过就写评过，比漏评更糟。

## 机器跑不了的测试

全套测试（`test/run.sh`）GitHub 的 Linux 机器都能跑，不需要 Mac。不在里面的只有 `test/run-e2e.sh`：它打真实的测试环境，要在本机跑（见 [E2E.md](E2E.md)），不是合并的条件。跑了就把结果写进评审回执的说明里。

## 怎么看现在卡在哪

闸门把结论写在 PR 头提交的状态 `merge-gate` 上，说明是中文的一句话，直接告诉你缺什么：

```bash
gh api repos/menxia-reader/menxia/commits/<头提交>/status \
  --jq '.statuses[] | select(.context=="merge-gate") | "\(.state)  \(.description)"'
```

| 你看到 | 意思 |
|---|---|
| `pending  等测试：…` | 测试还在跑，浏览器那一套要几分钟 |
| `pending  头提交的说明里有跳过 CI 的标记…` | GitHub 不会给这个提交跑测试。再推一个说明里不带标记的提交 |
| `pending  PR 刚改了目标分支，等测试对着新目标重跑` | 测试重跑完会自动再判 |
| `pending  缺独立评审回执` | 测试过了，等回执 |
| `pending  独立评审回执是旧提交的，改动后要重做` | 评审之后又推了提交 |
| `failure  和主干有冲突，先解决冲突` | 有冲突时 GitHub 连测试都不跑。把主干合进分支、解决冲突再推（推完要重新评审，因为提交变了） |
| `failure  测试没过：…` | 修测试 |
| `failure  独立评审还有 N 条必须改的没改` 等 | 回执内容不合格，说明里写了是哪一项 |
| `success  …；还是草稿，转成正式 PR 后再合并` | 就差转正 |
| `success  …；这个仓库设成不自动合，请手动合并` | 条件齐了，可以合了。见下一节 |
| `success  …；改了 workflow 文件，机器合不了，请手动合并` | 同上 |
| `success  …；外来 PR 不自动合并` | 不是自己人开的 PR。要不要合由仓库主人定 |

## 怎么合并

只在 `merge-gate` 已经是 `success` 时合。`success` 挂了一阵、主干又有了新提交的话，先把主干合进分支（提交变了，要重新评审、重贴回执），等它重判，再合。

```bash
gh api -X PUT repos/menxia-reader/menxia/pulls/<PR号>/merge \
  -f merge_method=squash -f sha=<头提交> \
  -f commit_title="<标题> (#<PR号>)" -f commit_message="<自己写的说明>"
git fetch origin main && ./deploy-check.sh
```

- **带上 `sha`**：万一刚好有人又推了提交，GitHub 会拒绝，而不是把没评审过的东西合进去。
- **自己写标题和说明**，不要用默认的：默认会把分支上每个提交的说明都拼进去，其中任何一个带了跳过 CI 的标记，合进主干的那个提交就也带上了，GitHub 会跳过它的测试和核对。
- **`deploy-check.sh` 没过，或线上看着不对**：先开一个 revert 的 PR。真着火就直接推 revert，再在告警 issue 里写清楚为什么。

## 绕过去会怎样

**现状：主干上还没有硬锁。** 这个仓库是公开的，GitHub 免费就能加一条规则把主干锁住，但那是改仓库设置，要仓库主人自己做，做法在本节末尾。

在加上之前，技术上仍然可以用令牌直接合并或直接推主干。靠的是**事后核对**（`audit`）：

- 每次有人用自己的令牌推了 / 合了主干，立刻核对这些提交：对应的 PR 有没有被闸门放行过；没走 PR 的，是不是只动了文档。
- 每天再定时把主干最新的 100 个提交核对一遍（往回看到装闸门的那个提交为止），兜住当时没核对成的（比如提交说明里带跳过 CI 的标记，GitHub 就不会触发任何检查）。
- 发现没过闸的，开一条 issue「合并闸告警：有改动没过闸就进了主干」，GitHub 会发邮件给仓库主人；同一个提交只报一次。

也就是说：**代码没走闸门进了主干，一般当场、通常一天内会被看见。**主要的例外写在文末「已知的不足」里：没核对成的提交上面又压了 100 个以上的提交；没过闸的推送把两道核对一起改坏了；每日核对被 GitHub 停用了；有人存心造一个放行的状态。真有不得不绕的时候，绕完在那条告警 issue 里写清楚为什么、之后补了什么，再关掉。

两点老实话：

- **只改文档（上面说的那个窄范围）直接推主干，核对不会报**——这是故意放行的，和「只改文档的 PR 不要评审」一致。
- 核对是事后的：它保证「看得见」，不保证「进不来」。

合并后测试会在主干上再跑一遍；红了同样开告警 issue（「main 上的测试红了」）。它跑完的时候代码已经上线了，所以这是告警，不是闸门。

### 加硬锁的做法（仓库主人做一次）

GitHub 上打开本仓库 → Settings → Rules → Rulesets → New ruleset → New branch ruleset：

- Ruleset name：`merge-gate`；Enforcement status：Active；Bypass list：留空。
- Target branches：Include default branch。
- 勾上 Restrict deletions、Block force pushes。
- 勾上 Require status checks to pass，Add checks 里填 `merge-gate`，来源选 GitHub Actions（选不到的话，先让任意一个 PR 跑出一次 `merge-gate` 状态再来加）。Require branches to be up to date before merging 不建议勾：勾了之后主干每动一次就要把主干合进分支，产生新提交，评审回执跟着作废。

加上之后：

- 直接推主干会被拒（除非推的那个提交本来就带着闸门放行的状态），只改文档也要走 PR（测试过了就能合，不用评审）。
- 状态不是 `success` 就调合并接口会被拒。
- 自己用令牌给提交写一个 `merge-gate: success` 不算，规则只认 GitHub Actions 写的。
- 它拦不住的是存心造假：有推送权限的人可以在分支里放一个自己的 workflow，让 GitHub Actions 替他写出一个 `merge-gate: success`。这和编一张评审回执是一回事——这套东西防的是忘，不是防存心骗。外来的人做不到：fork 来的 PR 拿到的令牌是只读的。

加完请把本节开头的「现状」改掉，并用一个真实的 PR 试一次：没有回执时合并接口应当被拒，贴了回执、状态变绿后应当能合。试的那个 PR 要选一个无关紧要的小改动（万一规则没配对，它会真的合进去），而且不能是只改文档的（只改文档本来就不需要回执，试不出来）。

万一以后主干上的闸门自己坏了：名单是空的，谁都合不进去，修闸门的那个 PR 也合不进去。这时由仓库主人把这条规则暂时改成 Disabled，修好闸门再改回 Active。这是仓库主人的决定，agent 不要去动。

## 这套东西由什么组成

| 文件 | 干什么 |
|---|---|
| `.github/workflows/test.yml` | 全套测试（`单元（纯逻辑）`、`浏览器（DOM 单元 + 端到端冒烟）`）和闸门自测（`gate-selftest`）；主干红了开告警 |
| `.github/workflows/merge-gate.yml` | `decide`：判 PR、写状态（不合并，令牌也没有合并的权限）；`audit`：推主干时的事后核对 |
| `.github/workflows/merge-gate-daily.yml` | 每天定时的事后核对 |
| `scripts/gate/gate.config.json` 里的 `auditBaseline` | 装闸门时主干的那个提交。定时核对不看它和它之前的（那时还没有闸门） |
| `scripts/gate/gate.mjs` | 全部判定逻辑，零依赖。`decide` 永远跑主干上的这一份，不执行 PR 里的代码 |
| `scripts/gate/gate.selftest.mjs` | 自测：`node --test scripts/gate/gate.selftest.mjs`（纯函数单测 + 对着假的 GitHub 接口把命令行真跑一遍） |
| `scripts/gate/gate.config.json` | 本仓库的配置：哪些检查必须绿；`autoMerge: false`（只判不代合）；`trustedLogins`（认谁的回执：仓库在组织名下，成员身份不公开时 GitHub 给的身份可能认不出来，所以点名） |
| `deploy-check.sh` | 合并后核对线上是不是真的更新了 |

`gate.mjs` 和 `gate.selftest.mjs` 是从 menxia-service 原样拷来的（逐字相同），配置、workflow 和说明各仓库不同。**改判定逻辑先在 menxia-service 改，评审合并后原样拷过来，不要在这里单独改。**

## 改闸门自己

- 改 `scripts/gate/**` 或 `.github/**` 的 PR：回执要多写一行 `gate_change_reviewed: yes`。
- PR 里对 `gate.mjs` 的改动不会用来判这个 PR 自己（判它的是主干上的旧版本），合并后才生效。所以新规则要靠自测证明它是对的。
- 给测试加一个新的 job、或改 job 的名字：`test.yml` 里的 `name` 和 `gate.config.json` 的 `requiredChecks` 要一起改，否则闸门会一直等一个不存在的检查（自测里有一条专门对这个）。
- 仓库里加了新的测试套件，要在 `test.yml` 里加一步，否则「全套测试」就不全了。

## 已知的不足

- **回执靠诚实。** 仓库主人和所有 agent 在 GitHub 上是同一个账号，机器分不出「独立评审人」和「写代码的人」，只能要求有这张对着当前提交的回执。它拦得住「忘了」，拦不住「故意编」。
- **主干还没有硬锁**，见上面「绕过去会怎样」。等仓库主人加上规则之后才是「进不来」。
- **事后核对（以及将来的硬锁）认的是「GitHub Actions 写的状态」，不是「闸门写的状态」。** 有推送权限的人能用自己分支里的 workflow 造一个出来，核对分不出来。同上：防忘，不防骗。
- **两道核对一起被改坏，就没有自动的兜底了。** 推主干那一刻的核对，用的 workflow 是刚推上来的那份（GitHub 的机制，改不了），脚本和配置用的是推送之前主干上的；每日核对用的是主干上当前的 `merge-gate-daily.yml`、脚本和配置。只坏其中一道时，另一道还能发现：只把 `merge-gate.yml` 改坏，每日核对会报；只把每日那份、脚本或配置改坏改松，推主干那次用的是推送之前的脚本，当场会报。但没过闸的推送如果把 `merge-gate.yml` 和每日核对用的东西（`merge-gate-daily.yml`、脚本或配置）一起改坏或改松，或者推主干那次根本没跑（比如提交说明里带了跳过 CI 的标记）而每日那边又被同一次推送改坏，就没有东西会报了，只能靠人从提交历史里看见。
- **每日核对只看主干最新的 100 个提交。** 推主干那次没核对成的提交，如果在下一次每日核对之前上面又压了 100 个以上的提交，就不会再被核对到。
- **每日核对会被 GitHub 停用。** 公开仓库 60 天没有任何活动，GitHub 会停用带定时任务的 workflow，而且不会自己恢复。所以每日核对单独放在 `merge-gate-daily.yml` 里，停也只停它，判 PR 和推主干时的核对不受牵连。仓库闲置很久后再开工，先到 Actions 页面看 `merge-gate-daily` 是不是被停了，停了就手动打开。
- **测试由 PR 自己的 `test.yml` 和 `test/` 定义。** PR 可以把测试改松；防线是评审回执里的 `tests_not_weakened` 和 `gate_change_reviewed`。
- 测试结果是按提交号认的，不分「是对着哪个目标分支跑的」。PR 改目标分支时闸门会先停下等重跑，但改完的头几秒里如果正好有人在这个 PR 上发评论，可能读到旧结果。实际很难碰到，记在这里。
- 测试是在「PR 分支 + 当时的主干」上跑的。测试跑完之后主干又进了别的改动，两边合起来才坏的情况，要靠合并后在主干上的那次重跑来发现（那时已经上线了）。
- **`success` 不会自己过期。** 主干后来变了，旧的 `success` 还挂着，事后核对也照样算过。所以合之前先看主干动没动，见「怎么合并」。
- **「机器令牌合并不触发 Pages 构建」是按 GitHub 文档写的**，没有在这个仓库实测。
