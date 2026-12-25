// 合并闸的自测。跑法：node --test scripts/gate/gate.selftest.mjs
// （文件名故意不叫 *.test.mjs：那样会被各仓库的 vitest 当成自己的测试捡走。）
//
// 前半是纯函数的单测；后半起一个假的 GitHub 接口，把 gate.mjs 当命令行真跑一遍（decide / audit / receipt）。
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, symlinkSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  globToRegExp,
  matchAny,
  parseReceipts,
  classifyFiles,
  evaluateChecks,
  evaluateReceipt,
  decide,
  auditVerdict,
  renderReceipt,
  DEFAULT_CONFIG,
  AUDIT_ISSUE_PREFIX,
} from "./gate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, "gate.mjs");
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

const cfg = (over = {}) => ({ ...DEFAULT_CONFIG, requiredChecks: ["tests"], ...over });

const comment = (body, over = {}) => ({
  id: 1,
  body,
  author_association: "OWNER",
  created_at: "2026-12-24T10:00:00Z",
  updated_at: "2026-12-24T10:00:00Z",
  user: { login: "charliezong18" },
  ...over,
});

const reviewBody = (over = {}) =>
  renderReceipt("review", {
    head_sha: SHA_A,
    base: "main",
    verdict: "pass",
    reviewer: "独立评审子代理（全新上下文）",
    author: "写代码的云端会话",
    must_fix_open: "0",
    tests_not_weakened: "yes",
    ...over,
  });

const macBody = (over = {}) =>
  renderReceipt("mac-tests", { head_sha: SHA_A, result: "pass", ran: "MenxiaTests 404/404", machine: "Mac mini", ...over });

const run = (name, conclusion, over = {}) => ({
  id: 1,
  name,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  app: { slug: "github-actions" },
  started_at: "2026-12-24T10:00:00Z",
  ...over,
});

const pr = (over = {}) => ({
  number: 7,
  state: "open",
  draft: false,
  merged: false,
  mergeable: true,
  author_association: "OWNER",
  head: { sha: SHA_A, repo: { full_name: "o/r" } },
  base: { ref: "main", repo: { full_name: "o/r", default_branch: "main" } },
  ...over,
});

// ── glob ──────────────────────────────────────────────────────────────

test("glob：** 跨目录，* 不跨目录", () => {
  assert.ok(globToRegExp("**/*.md").test("docs/a/b.md"));
  assert.ok(globToRegExp("**/*.md").test("README.md"));
  assert.ok(!globToRegExp("**/*.md").test("src/a.ts"));
  assert.ok(globToRegExp("docs/**/*.md").test("docs/a.md"));
  assert.ok(globToRegExp("docs/**/*.md").test("docs/x/y/a.md"));
  assert.ok(!globToRegExp("docs/**/*.md").test("scripts/docs/a.md"));
  assert.ok(globToRegExp("scripts/gate/**").test("scripts/gate/gate.mjs"));
  assert.ok(!globToRegExp("scripts/gate/**").test("scripts/gateway/x.mjs"));
  assert.ok(globToRegExp("*.md").test("README.md"));
  assert.ok(!globToRegExp("*.md").test("docs/README.md"));
  assert.ok(globToRegExp(".github/**").test(".github/workflows/tests.yml"));
});

test("glob：正则元字符按字面匹配", () => {
  assert.ok(globToRegExp("a+b(1).md").test("a+b(1).md"));
  assert.ok(!globToRegExp("a.md").test("axmd"));
  assert.ok(matchAny("AGENTS.md", ["CLAUDE.md", "AGENTS.md"]));
  assert.ok(!matchAny("src/x.ts", []));
});

// ── 回执解析 ───────────────────────────────────────────────────────────

test("回执：renderReceipt 的产物能被 parseReceipts 读回", () => {
  const got = parseReceipts([comment(reviewBody())], "review");
  assert.equal(got.length, 1);
  assert.equal(got[0].fields.head_sha, SHA_A);
  assert.equal(got[0].fields.verdict, "pass");
  assert.equal(got[0].fields.must_fix_open, "0");
  assert.equal(got[0].fields.base, "main");
});

test("回执：没有标记行的评论不算，哪怕字段齐全", () => {
  const body = reviewBody().replace(/<!--.*?-->/, "");
  assert.equal(parseReceipts([comment(body)], "review").length, 0);
});

test("回执：只认仓库主人 / 协作者发的评论（公开仓任何人都能留言）", () => {
  for (const a of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", undefined]) {
    assert.equal(parseReceipts([comment(reviewBody(), { author_association: a })], "review").length, 0, String(a));
  }
  for (const a of ["OWNER", "MEMBER", "COLLABORATOR"]) {
    assert.equal(parseReceipts([comment(reviewBody(), { author_association: a })], "review").length, 1, a);
  }
});

test("回执：两种回执互不串（评审回执不当 Mac 测试回执用）", () => {
  const cs = [comment(reviewBody()), comment(macBody(), { id: 2 })];
  assert.equal(parseReceipts(cs, "review").length, 1);
  assert.equal(parseReceipts(cs, "mac-tests").length, 1);
  assert.equal(parseReceipts(cs, "mac-tests")[0].fields.result, "pass");
});

test("回执：容忍全角冒号、反引号、大小写和多余空白", () => {
  const body = `<!-- merge-gate:review v1 -->\n- head_sha：\`${SHA_A.toUpperCase()}\`\n-  verdict :  PASS \n- reviewer: 甲\n- author: 乙\n- must_fix_open: 0\n- tests_not_weakened: yes`;
  const [r] = parseReceipts([comment(body)], "review");
  assert.equal(r.fields.head_sha, SHA_A);
  assert.equal(r.fields.verdict, "pass");
});

test("回执：引用、代码块、缩进里的标记都不算回执", () => {
  const quoted = "> " + reviewBody().split("\n").join("\n> ");
  assert.equal(parseReceipts([comment(quoted)], "review").length, 0, "引用");
  assert.equal(parseReceipts([comment("示例：\n```\n" + reviewBody() + "\n```")], "review").length, 0, "三个反引号");
  // 四个反引号的代码块里套着三个反引号：里面那行不能把代码块提前关掉
  assert.equal(parseReceipts([comment("````md\n```\n" + reviewBody() + "\n```\n````")], "review").length, 0, "嵌套代码块");
  assert.equal(parseReceipts([comment("~~~\n```\n" + reviewBody() + "\n~~~")], "review").length, 0, "~~~ 里的反引号");
  assert.equal(parseReceipts([comment("    " + reviewBody().split("\n").join("\n    "))], "review").length, 0, "缩进");
  // 代码块正常关上之后的回执照常算
  assert.equal(parseReceipts([comment("```\n例子\n```\n\n" + reviewBody())], "review").length, 1, "代码块之后");
  // 一行开头是行内的三个反引号（```x``` 这样）不是代码块开头，不能把后面的回执吞掉
  assert.equal(parseReceipts([comment("```npm test``` 跑过了\n\n" + reviewBody())], "review").length, 1, "行内反引号");
});

test("回执：同名字段以第一次出现的为准；一条评论只读第一张回执", () => {
  const dup = reviewBody() + "\n- verdict: changes_required";
  assert.equal(parseReceipts([comment(dup)], "review")[0].fields.verdict, "pass");
  const two = reviewBody({ verdict: "changes_required" }) + "\n\n" + reviewBody();
  const got = parseReceipts([comment(two)], "review");
  assert.equal(got.length, 1);
  assert.equal(got[0].fields.verdict, "changes_required");
});

// ── 文件分类 ───────────────────────────────────────────────────────────

test("分类：只改 docs/ 下或根目录的 md → 不要评审", () => {
  const c = classifyFiles(["docs/a.md", "docs/design/b.md", "README.md"], cfg());
  assert.equal(c.needsReview, false);
  assert.equal(c.needsMacTests, false);
  assert.equal(c.touchesGate, false);
});

test("分类：改了任何代码 → 要评审", () => {
  assert.equal(classifyFiles(["docs/a.md", "src/x.ts"], cfg()).needsReview, true);
  assert.equal(classifyFiles(["docs/assets/a.png"], cfg()).needsReview, true);
});

test("分类：别处的 md 不算文档（可能是运行时读的提示词、技能）→ 要评审", () => {
  for (const f of ["scripts/memory-merge/merge-plan-prompt.md", "src/prompts/a.md", ".claude/skills/a/SKILL.md", "scripts/x/README.md"]) {
    assert.equal(classifyFiles([f], cfg()).needsReview, true, f);
  }
});

test("分类：AGENTS.md / CLAUDE.md / 合并闸说明是规矩不是普通文档 → 要评审", () => {
  for (const f of ["AGENTS.md", "CLAUDE.md", "docs/MERGE-GATE.md", "docs/CLAUDE.md", "docs/x/AGENTS.md"]) {
    assert.equal(classifyFiles([f], cfg()).needsReview, true, f);
  }
});

test("分类：动了闸门自己 → touchesGate 且要评审", () => {
  for (const f of [".github/workflows/tests.yml", "scripts/gate/gate.mjs", "scripts/gate/gate.config.json", "scripts/gate/README.md"]) {
    const c = classifyFiles([f], cfg());
    assert.equal(c.touchesGate, true, f);
    assert.equal(c.needsReview, true, f);
  }
});

test("分类：Mac 才能测的路径被碰到 → 要 Mac 测试回执", () => {
  const c = cfg({ macTestsWhenTouched: ["scripts/task-runner/**"] });
  assert.equal(classifyFiles(["scripts/task-runner/runner.py"], c).needsMacTests, true);
  assert.equal(classifyFiles(["src/x.ts"], c).needsMacTests, false);
  // 没配这一项的仓库永远不要
  assert.equal(classifyFiles(["scripts/task-runner/runner.py"], cfg()).needsMacTests, false);
});

test("分类：空文件列表（拿不到改动）按最严的来", () => {
  const c = classifyFiles([], cfg({ macTestsWhenTouched: ["src/**"] }));
  assert.equal(c.needsReview, true);
  assert.equal(c.needsMacTests, true);
  assert.equal(c.touchesGate, true);
});

// ── 测试结果 ───────────────────────────────────────────────────────────

test("测试：要求的检查全绿 → success", () => {
  assert.equal(evaluateChecks([run("tests", "success")], ["tests"]).state, "success");
});

test("测试：还没出现 / 还在跑 → pending", () => {
  assert.equal(evaluateChecks([], ["tests"]).state, "pending");
  assert.equal(evaluateChecks([run("tests", null)], ["tests"]).state, "pending");
});

test("测试：失败、取消、超时、被跳过都不算过", () => {
  for (const c of ["failure", "cancelled", "timed_out", "action_required", "skipped", "neutral", "stale"]) {
    assert.equal(evaluateChecks([run("tests", c)], ["tests"]).state, "failure", c);
  }
});

test("测试：同名检查重跑过，以最新一次为准", () => {
  const runs = [
    run("tests", "failure", { id: 1, started_at: "2026-12-24T10:00:00Z" }),
    run("tests", "success", { id: 2, started_at: "2026-12-24T11:00:00Z" }),
  ];
  assert.equal(evaluateChecks(runs, ["tests"]).state, "success");
  assert.equal(evaluateChecks([...runs].reverse(), ["tests"]).state, "success");
});

test("测试：重跑还在排队（没有开始时间）时，不能拿上一次的绿当结果", () => {
  const runs = [
    run("tests", "success", { id: 1, started_at: "2026-12-24T10:00:00Z" }),
    run("tests", null, { id: 2, status: "queued", started_at: null }),
  ];
  assert.equal(evaluateChecks(runs, ["tests"]).state, "pending");
  assert.equal(evaluateChecks([...runs].reverse(), ["tests"]).state, "pending");
});

test("测试：只认 GitHub Actions 跑出来的检查（别的来源同名不算）", () => {
  assert.equal(evaluateChecks([run("tests", "success", { app: { slug: "some-app" } })], ["tests"]).state, "pending");
});

test("测试：多个要求的检查，一个没过就不过；没配任何检查视为配置错误", () => {
  const runs = [run("tests", "success"), run("gate-selftest", "failure", { id: 2 })];
  const r = evaluateChecks(runs, ["tests", "gate-selftest"]);
  assert.equal(r.state, "failure");
  assert.match(r.detail, /gate-selftest/);
  assert.equal(evaluateChecks(runs, []).state, "failure");
});

// ── 评审回执 ───────────────────────────────────────────────────────────

const rv = (over = {}, cover = {}) => parseReceipts([comment(reviewBody(over), cover)], "review");
const opts = (over = {}) => ({ baseRef: "main", ...over });

test("评审：对着当前提交、通过、零必改 → ok", () => {
  assert.equal(evaluateReceipt("review", rv(), SHA_A, opts()).ok, true);
});

test("评审：没有回执 → 缺", () => {
  const r = evaluateReceipt("review", [], SHA_A, opts());
  assert.equal(r.ok, false);
  assert.equal(r.state, "pending");
});

test("评审：回执是旧提交的 → 要重评（改动后评审作废）", () => {
  const r = evaluateReceipt("review", rv(), SHA_B, opts());
  assert.equal(r.ok, false);
  assert.equal(r.state, "pending");
  assert.match(r.reason, /旧提交/);
});

test("评审：结论不是通过 / 还有必改 → 不过", () => {
  assert.equal(evaluateReceipt("review", rv({ verdict: "changes_required" }), SHA_A, opts()).state, "failure");
  assert.equal(evaluateReceipt("review", rv({ must_fix_open: "2" }), SHA_A, opts()).state, "failure");
  assert.equal(evaluateReceipt("review", rv({ must_fix_open: "" }), SHA_A, opts()).ok, false);
});

test("评审：评审人和写的人是同一个 → 不算独立", () => {
  const r = evaluateReceipt("review", rv({ reviewer: "写代码的云端会话" }), SHA_A, opts());
  assert.equal(r.ok, false);
  assert.match(r.reason, /独立/);
  assert.equal(evaluateReceipt("review", rv({ reviewer: "" }), SHA_A, opts()).ok, false);
  assert.equal(evaluateReceipt("review", rv({ author: "" }), SHA_A, opts()).ok, false);
});

test("评审：模板占位没填（<谁评的>）等于没写", () => {
  assert.equal(evaluateReceipt("review", rv({ reviewer: "<谁评的>" }), SHA_A, opts()).ok, false);
  assert.equal(evaluateReceipt("review", rv({ author: "＜谁写的＞" }), SHA_A, opts()).ok, false);
  assert.equal(evaluateReceipt("review", rv({ reviewer: "（谁评的，例如：独立评审子代理，全新上下文）" }), SHA_A, opts()).ok, false);
  // 正常的名字里带括号不受影响
  assert.equal(evaluateReceipt("review", rv({ reviewer: "评审子代理（全新上下文）" }), SHA_A, opts()).ok, true);
  assert.equal(evaluateReceipt("review", rv({ reviewer: "(评审) 子代理 (全新)" }), SHA_A, opts()).ok, true);
});

test("评审：必须声明查过「测试没被删、没被关」", () => {
  assert.equal(evaluateReceipt("review", rv({ tests_not_weakened: "no" }), SHA_A, opts()).ok, false);
  assert.equal(evaluateReceipt("review", rv({ tests_not_weakened: "" }), SHA_A, opts()).ok, false);
});

test("评审：回执写的目标分支和 PR 现在要合进的不一样 → 要重评（PR 改过目标分支）", () => {
  const r = evaluateReceipt("review", rv({ base: "feat-a" }), SHA_A, opts());
  assert.equal(r.ok, false);
  assert.match(r.reason, /main/);
  assert.equal(evaluateReceipt("review", rv({ base: "" }), SHA_A, opts()).ok, false);
});

test("评审：动了闸门自己，回执要多一行 gate_change_reviewed: yes", () => {
  assert.equal(evaluateReceipt("review", rv(), SHA_A, opts({ touchesGate: true })).ok, false);
  assert.equal(evaluateReceipt("review", rv({ gate_change_reviewed: "yes" }), SHA_A, opts({ touchesGate: true })).ok, true);
});

test("评审：同一提交有多张回执，以最后发的那张为准；回头编辑旧回执盖不过新的", () => {
  const cs = [
    comment(reviewBody(), { id: 1, created_at: "2026-12-24T10:00:00Z", updated_at: "2026-12-24T12:00:00Z" }),
    comment(reviewBody({ verdict: "changes_required", must_fix_open: "1" }), { id: 2, created_at: "2026-12-24T11:00:00Z", updated_at: "2026-12-24T11:00:00Z" }),
  ];
  assert.equal(evaluateReceipt("review", parseReceipts(cs, "review"), SHA_A, opts()).ok, false);
  assert.equal(evaluateReceipt("review", parseReceipts([...cs].reverse(), "review"), SHA_A, opts()).ok, false);
});

test("评审：后来那张「没通过」把提交号写短了，也照样算数（不能被悄悄忽略）", () => {
  const cs = [
    comment(reviewBody(), { id: 1, created_at: "2026-12-24T10:00:00Z" }),
    comment(reviewBody({ head_sha: SHA_A.slice(0, 7), verdict: "changes_required", must_fix_open: "1" }), { id: 2, created_at: "2026-12-24T11:00:00Z" }),
  ];
  assert.equal(evaluateReceipt("review", parseReceipts(cs, "review"), SHA_A, opts()).ok, false);
  // 太短、或者根本不是提交号的，不算对着这个提交
  assert.equal(evaluateReceipt("review", rv({ head_sha: SHA_A.slice(0, 6) }), SHA_A, opts()).ok, false);
  assert.equal(evaluateReceipt("review", rv({ head_sha: "" }), SHA_A, opts()).ok, false);
});

test("Mac 测试回执：对着当前提交且 result: pass 才算", () => {
  const ok = parseReceipts([comment(macBody())], "mac-tests");
  assert.equal(evaluateReceipt("mac-tests", ok, SHA_A, {}).ok, true);
  assert.equal(evaluateReceipt("mac-tests", ok, SHA_B, {}).ok, false);
  const bad = parseReceipts([comment(macBody({ result: "fail" }))], "mac-tests");
  assert.equal(evaluateReceipt("mac-tests", bad, SHA_A, {}).state, "failure");
  const empty = parseReceipts([comment(macBody({ ran: "" }))], "mac-tests");
  assert.equal(evaluateReceipt("mac-tests", empty, SHA_A, {}).ok, false);
});

// ── 总判定 ─────────────────────────────────────────────────────────────

const input = (over = {}) => ({
  pr: pr(),
  files: ["src/x.ts"],
  comments: [comment(reviewBody())],
  checkRuns: [run("tests", "success")],
  config: cfg(),
  ...over,
});

test("判定：测试过 + 评审过 + 不是草稿 → success 并合并", () => {
  const d = decide(input());
  assert.equal(d.state, "success");
  assert.equal(d.merge, true);
});

test("判定：草稿 → success 但不合并", () => {
  const d = decide(input({ pr: pr({ draft: true }) }));
  assert.equal(d.state, "success");
  assert.equal(d.merge, false);
  assert.match(d.description, /草稿/);
});

test("判定：测试没过 → failure，不合并，哪怕评审过了", () => {
  const d = decide(input({ checkRuns: [run("tests", "failure")] }));
  assert.equal(d.state, "failure");
  assert.equal(d.merge, false);
  assert.match(d.description, /测试/);
});

test("判定：测试还在跑 → pending，不合并", () => {
  const d = decide(input({ checkRuns: [] }));
  assert.equal(d.state, "pending");
  assert.equal(d.merge, false);
});

test("判定：测试过了但没有评审回执 → 不合并，说明里点名缺什么", () => {
  const d = decide(input({ comments: [] }));
  assert.equal(d.state, "pending");
  assert.equal(d.merge, false);
  assert.match(d.description, /评审/);
});

test("判定：评审后又推了新提交 → 旧回执作废，不合并", () => {
  const d = decide(input({ pr: pr({ head: { sha: SHA_B, repo: { full_name: "o/r" } } }) }));
  assert.equal(d.merge, false);
  assert.notEqual(d.state, "success");
});

test("判定：只改文档 → 测试过了就合，不要评审回执", () => {
  const d = decide(input({ files: ["docs/x.md"], comments: [] }));
  assert.equal(d.state, "success");
  assert.equal(d.merge, true);
});

test("判定：要 Mac 测试回执的改动，缺回执不合并；补上才合", () => {
  const c = cfg({ macTestsWhenTouched: ["src/**"] });
  const miss = decide(input({ config: c }));
  assert.equal(miss.merge, false);
  assert.match(miss.description, /Mac/);
  const ok = decide(input({ config: c, comments: [comment(reviewBody()), comment(macBody(), { id: 2 })] }));
  assert.equal(ok.state, "success");
  assert.equal(ok.merge, true);
});

test("判定：改了 workflow 文件 → 条件齐了也不自动合并（GitHub 不让机器合这种 PR），状态仍是 success", () => {
  const files = [".github/workflows/tests.yml"];
  const comments = [comment(reviewBody({ gate_change_reviewed: "yes" }))];
  const d = decide(input({ files, comments }));
  assert.equal(d.state, "success");
  assert.equal(d.merge, false);
  assert.match(d.description, /手动合并/);
  // 没写 gate_change_reviewed 的话根本到不了 success
  assert.notEqual(decide(input({ files })).state, "success");
  // 只动闸门脚本（不是 workflow）照常自动合并
  assert.equal(decide(input({ files: ["scripts/gate/gate.mjs"], comments })).merge, true);
});

test("判定：autoMerge 关掉的仓库 → 照样判，条件齐了是 success，但机器不代合；条件不齐照样拦", () => {
  const c = cfg({ autoMerge: false });
  const d = decide(input({ config: c }));
  assert.equal(d.state, "success");
  assert.equal(d.merge, false);
  assert.match(d.description, /不自动合.*手动合并/);
  // 只改文档的也一样不代合
  const docs = decide(input({ config: c, files: ["docs/x.md"], comments: [] }));
  assert.equal(docs.state, "success");
  assert.equal(docs.merge, false);
  // 关的只是「代合」，不是闸门：缺评审、测试红都到不了 success
  assert.equal(decide(input({ config: c, comments: [] })).state, "pending");
  assert.equal(decide(input({ config: c, checkRuns: [run("tests", "failure")] })).state, "failure");
  assert.equal(decide(input({ config: c, checkRuns: [] })).state, "pending");
  assert.equal(decide(input({ config: cfg({ autoMerge: false, macTestsWhenTouched: ["**"] }) })).state, "pending");
  assert.notEqual(decide(input({ config: c, files: ["scripts/gate/gate.mjs"] })).state, "success");
  // 冲突、刚改目标分支、回执对着别的分支，照样拦
  assert.equal(decide(input({ config: c, pr: pr({ mergeable: false }) })).state, "failure");
  assert.equal(decide(input({ config: c, baseJustChanged: true })).state, "pending");
  assert.notEqual(decide(input({ config: c, comments: [comment(reviewBody({ base: "dev" }))] })).state, "success");
  // 草稿先说草稿
  assert.match(decide(input({ config: c, pr: pr({ draft: true }) })).description, /草稿/);
  // 没写这一项的仓库照旧自动合
  assert.equal(decide(input()).merge, true);
});

test("判定：autoMerge 只有明确写 true（或不写）才代合，写错的值一律不代合", () => {
  assert.equal(DEFAULT_CONFIG.autoMerge, true);
  assert.equal(decide(input({ config: cfg({ autoMerge: true }) })).merge, true);
  for (const bad of ["false", "true", null, 0, 1, "", undefined]) {
    const d = decide(input({ config: cfg({ autoMerge: bad }) }));
    assert.equal(d.merge, false, `autoMerge: ${JSON.stringify(bad)}`);
    assert.equal(d.state, "success");
  }
});

test("判定：和主干有冲突 → 先报冲突（有冲突时测试根本不会跑，不能一直显示等测试）", () => {
  const d = decide(input({ pr: pr({ mergeable: false }), checkRuns: [] }));
  assert.equal(d.state, "failure");
  assert.equal(d.merge, false);
  assert.match(d.description, /冲突/);
  // GitHub 还没算出来（null）不算冲突
  assert.equal(decide(input({ pr: pr({ mergeable: null }) })).merge, true);
});

test("判定：PR 刚改了目标分支 → 手头的测试结果不算，等重跑，不合并", () => {
  const d = decide(input({ baseJustChanged: true }));
  assert.equal(d.state, "pending");
  assert.equal(d.merge, false);
  assert.match(d.description, /目标分支/);
});

// mac-tests 这类带 needs 的检查，要等前面的 job 跑完才出现；这段时间里旧一轮的绿不能拿来顶替
test("判定：重跑了一轮，新一轮里还没出现的检查算等待，不认旧一轮的绿", () => {
  const c = cfg({ requiredChecks: ["tests", "mac-tests"] });
  const suite = (id) => ({ check_suite: { id } });
  const old = [run("tests", "success", { id: 1, ...suite(10) }), run("mac-tests", "success", { id: 2, ...suite(10) })];
  assert.equal(decide(input({ config: c, checkRuns: old })).merge, true);
  const again = [...old, run("tests", "success", { id: 3, ...suite(11) })];
  const d = decide(input({ config: c, checkRuns: again }));
  assert.equal(d.state, "pending");
  assert.match(d.description, /等测试：mac-tests/);
  assert.equal(decide(input({ config: c, checkRuns: [...again, run("mac-tests", "success", { id: 4, ...suite(11) })] })).merge, true);
  // 同一轮里只重跑失败的那个：还是同一个 suite，别的检查照旧有效
  const rerun = [...old.slice(0, 1), run("mac-tests", "failure", { id: 2, ...suite(10) }), run("mac-tests", "success", { id: 9, ...suite(10) })];
  assert.equal(decide(input({ config: c, checkRuns: rerun })).merge, true);
  // 别的 App、别的名字的 suite 不影响
  const other = [...old, { ...run("tests", "success", { id: 5, ...suite(99) }), app: { slug: "x" } }, run("lint", "success", { id: 6, ...suite(98) })];
  assert.equal(decide(input({ config: c, checkRuns: other })).merge, true);
});

test("判定：失败优先于等待（测试红 + 缺评审 → failure）", () => {
  const d = decide(input({ checkRuns: [run("tests", "failure")], comments: [] }));
  assert.equal(d.state, "failure");
});

test("判定：别人 fork 来的 PR、非主人开的 PR，条件齐了也不自动合并", () => {
  const fork = decide(input({ pr: pr({ head: { sha: SHA_A, repo: { full_name: "x/r" } } }) }));
  assert.equal(fork.merge, false);
  const stranger = decide(input({ pr: pr({ author_association: "CONTRIBUTOR" }) }));
  assert.equal(stranger.merge, false);
  const gone = decide(input({ pr: pr({ head: { sha: SHA_A, repo: null } }) }));
  assert.equal(gone.merge, false);
});

test("判定：不是合进主干的 PR、已关闭的 PR → 不管（skip）", () => {
  assert.equal(decide(input({ pr: pr({ base: { ref: "dev", repo: { full_name: "o/r", default_branch: "main" } } }) })).skip, true);
  assert.equal(decide(input({ pr: pr({ state: "closed" }) })).skip, true);
});

test("判定：状态说明不超过 GitHub 的 140 字限制", () => {
  const d = decide(input({ checkRuns: [], comments: [], config: cfg({ macTestsWhenTouched: ["**"], requiredChecks: ["a".repeat(80), "b".repeat(80)] }) }));
  assert.ok(d.description.length <= 140, String(d.description.length));
});

// ── 事后核对（audit）的判定 ──────────────────────────────────────────────

test("核对：经闸门放行的 PR 合进来的提交 → 没问题", () => {
  const v = auditVerdict({ sha: SHA_B, prs: [{ number: 7, merged_at: "x", head: { sha: SHA_A } }], gateStates: { [SHA_A]: "success" }, files: ["src/x.ts"], config: cfg() });
  assert.equal(v.ok, true);
});

test("核对：PR 合进来了但闸门没放行过 → 报", () => {
  for (const s of ["pending", "failure", undefined]) {
    const v = auditVerdict({ sha: SHA_B, prs: [{ number: 7, merged_at: "x", head: { sha: SHA_A } }], gateStates: { [SHA_A]: s }, files: ["src/x.ts"], config: cfg() });
    assert.equal(v.ok, false, String(s));
    assert.match(v.reason, /#7/);
  }
});

test("核对：没走 PR 直接推进主干的代码 → 报；只推文档 → 不报", () => {
  assert.equal(auditVerdict({ sha: SHA_B, prs: [], gateStates: {}, files: ["src/x.ts"], config: cfg() }).ok, false);
  assert.equal(auditVerdict({ sha: SHA_B, prs: [], gateStates: {}, files: ["docs/x.md"], config: cfg() }).ok, true);
  // 拿不全文件列表（null）按最严的来；真的一个文件都没动的空提交不报
  assert.equal(auditVerdict({ sha: SHA_B, prs: [], gateStates: {}, files: null, config: cfg() }).ok, false);
  assert.equal(auditVerdict({ sha: SHA_B, prs: [], gateStates: {}, files: [], config: cfg() }).ok, true);
});

// ── 配置和 workflow 对得上 ─────────────────────────────────────────────

// 组织里的仓库：成员身份设成不公开时，Actions 的令牌看到的可能是 CONTRIBUTOR 而不是 MEMBER
test("trustedLogins：点了名的人发的回执和 PR 算数；没点名、或名单为空，还是只看身份", () => {
  const who = (login) => ({ author_association: "CONTRIBUTOR", user: { login } });
  const named = cfg({ trustedLogins: ["CharlieZong18"] });
  const ask = (config, login) => decide(input({ config, comments: [comment(reviewBody(), who(login))] })).state;
  assert.equal(ask(named, "charliezong18"), "success");
  assert.equal(ask(named, "someone-else"), "pending");
  assert.equal(ask(named, undefined), "pending");
  assert.equal(ask(cfg(), "charliezong18"), "pending");
  // 名单里混进空值，不能变成谁都信
  for (const l of [[""], [null], [undefined]]) for (const who2 of ["", null, undefined, "x"]) {
    assert.equal(ask(cfg({ trustedLogins: l }), who2), "pending", `${JSON.stringify(l)} / ${who2}`);
  }
  assert.deepEqual(DEFAULT_CONFIG.trustedLogins, []);
  // Mac 回执同一条规矩
  const mac = cfg({ trustedLogins: ["charliezong18"], macTestsWhenTouched: ["**"] });
  const both = [comment(reviewBody(), who("charliezong18")), comment(macBody(), { id: 2, ...who("charliezong18") })];
  assert.equal(decide(input({ config: mac, comments: both })).state, "success");
  // PR 作者：点了名且分支在本仓库才算自己人；同名的人从 fork 来的不算
  assert.equal(decide(input({ config: named, pr: pr(who("charliezong18")) })).merge, true);
  assert.equal(decide(input({ config: named, pr: pr(who("x")) })).merge, false);
  const fork = pr({ ...who("charliezong18"), head: { sha: SHA_A, repo: { full_name: "x/r" } } });
  assert.equal(decide(input({ config: named, pr: fork })).merge, false);
});

test("配置：gate.config.json 里没有拼错的键，autoMerge 写了就得是布尔值", () => {
  const conf = JSON.parse(readFileSync(join(HERE, "gate.config.json"), "utf8"));
  for (const k of Object.keys(conf)) assert.ok(k in DEFAULT_CONFIG, `不认识的配置项：${k}`);
  if ("autoMerge" in conf) assert.equal(typeof conf.autoMerge, "boolean");
  const logins = conf.trustedLogins ?? [];
  assert.ok(Array.isArray(logins) && logins.every((l) => typeof l === "string" && l), "trustedLogins 要写成账号名的数组");
});

test("配置：requiredChecks 里的每个名字，跑测试的 workflow 里都有同名的 job", () => {
  const root = join(HERE, "..", "..");
  const conf = JSON.parse(readFileSync(join(HERE, "gate.config.json"), "utf8"));
  const file = conf.testsWorkflow ?? DEFAULT_CONFIG.testsWorkflow;
  const wf = join(root, ".github", "workflows", file);
  assert.ok(existsSync(wf), `找不到 .github/workflows/${file}`);
  const names = [...readFileSync(wf, "utf8").matchAll(/^\s+name:\s*(.+?)\s*$/gm)].map((m) => m[1].replace(/^['"]|['"]$/g, ""));
  assert.ok(conf.requiredChecks?.length > 0, "gate.config.json 没配 requiredChecks");
  for (const n of conf.requiredChecks) assert.ok(names.includes(n), `${file} 里没有叫 ${n} 的 job`);
});

// ── 把 gate.mjs 当命令行真跑（假的 GitHub 接口）──────────────────────────

/** 起一个假的 GitHub API。routes(call) 返回 {status?, json} 或数组（自动按 page 分页）；没匹配到回 404。 */
async function withGithub(routes, fn) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, "http://x");
    const call = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: raw ? JSON.parse(raw) : null };
    calls.push(call);
    let r = routes(call);
    if (Array.isArray(r)) {
      const page = Number(call.query.page ?? 1);
      const per = Number(call.query.per_page ?? 30);
      r = { json: r.slice((page - 1) * per, page * per) };
    }
    r ??= { status: 404, json: { message: `mock: no route for ${call.method} ${call.path}` } };
    res.writeHead(r.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(r.json ?? null));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, calls);
  } finally {
    server.close();
  }
}

function gate(args, { api, config, script = GATE } = {}) {
  const extra = [];
  if (config) {
    const p = join(mkdtempSync(join(tmpdir(), "gate-cfg-")), "gate.config.json");
    writeFileSync(p, JSON.stringify(config));
    extra.push("--config", p);
  }
  const env = { PATH: process.env.PATH, GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "test-token", MERGE_GATE_RETRY_MS: "1" };
  if (api) env.GITHUB_API_URL = api;
  return new Promise((ok) => {
    execFile(process.execPath, [script, ...args, ...extra], { env, timeout: 20_000 }, (err, stdout, stderr) => {
      ok({ code: err ? (err.code ?? 1) : 0, stdout, stderr });
    });
  });
}

const R = "/repos/o/r";
const prRoutes = ({ prOver = {}, files = [{ filename: "src/x.ts" }], comments = [comment(reviewBody())], checkRuns = [run("tests", "success")], merge, headMessage = "feat: x", flakyPr = 0 } = {}) => {
  let mergeCalls = 0;
  let prCalls = 0;
  return (c) => {
    if (c.method === "GET" && c.path === `${R}/pulls/7`) {
      if (++prCalls <= flakyPr) return { status: 502, json: { message: "Bad Gateway" } };
      return { json: pr({ changed_files: files.length, ...prOver }) };
    }
    if (c.method === "GET" && c.path === `${R}/commits/${SHA_A}`) return { json: { sha: SHA_A, commit: { message: headMessage } } };
    if (c.method === "GET" && c.path === `${R}/pulls/7/files`) return files;
    if (c.method === "GET" && c.path === `${R}/issues/7/comments`) return comments;
    if (c.method === "GET" && c.path === `${R}/commits/${SHA_A}/check-runs`) return { json: { check_runs: Number(c.query.page ?? 1) === 1 ? checkRuns : [] } };
    if (c.method === "GET" && c.path === `${R}/commits/${SHA_A}/pulls`) return { json: [pr()] };
    if (c.method === "POST" && c.path === `${R}/statuses/${SHA_A}`) return { status: 201, json: {} };
    if (c.method === "PUT" && c.path === `${R}/pulls/7/merge`) return merge ? merge(++mergeCalls) : { json: { merged: true } };
    if (c.method === "POST" && c.path === `${R}/actions/workflows/tests.yml/dispatches`) return { status: 204 };
    return undefined;
  };
};
const statuses = (calls) => calls.filter((c) => c.method === "POST" && c.path.startsWith(`${R}/statuses/`)).map((c) => c.body);
const merges = (calls) => calls.filter((c) => c.method === "PUT" && c.path === `${R}/pulls/7/merge`);

test("命令行 decide：条件齐了 → 写 success、带着头提交号合并、让测试在主干上再跑", async () => {
  await withGithub(prRoutes(), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(statuses(calls).map((s) => [s.state, s.context]), [["success", "merge-gate"]]);
    assert.deepEqual(merges(calls).map((m) => m.body), [{ merge_method: "squash", sha: SHA_A }]);
    const d = calls.find((c) => c.path.endsWith("/dispatches"));
    assert.deepEqual(d?.body, { ref: "main" });
  });
});

test("命令行 decide：按提交号找 PR（测试跑完时走这条路）", async () => {
  await withGithub(prRoutes(), async (api, calls) => {
    const r = await gate(["decide", "--sha", SHA_A], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(merges(calls).length, 1);
  });
});

test("命令行 decide：缺评审回执 → 写 pending，不碰合并接口", async () => {
  await withGithub(prRoutes({ comments: [] }), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(statuses(calls)[0].state, "pending");
    assert.match(statuses(calls)[0].description, /评审/);
    assert.equal(merges(calls).length, 0);
  });
});

test("命令行 decide：--base-changed（PR 刚改了目标分支）→ 写 pending，不合并", async () => {
  await withGithub(prRoutes(), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7", "--base-changed"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(statuses(calls)[0].state, "pending");
    assert.equal(merges(calls).length, 0);
  });
});

test("命令行 decide：测试一个都没出现、头提交说明里带跳过 CI 的标记 → 状态里点明原因", async () => {
  await withGithub(prRoutes({ checkRuns: [], headMessage: "fix: x\n\n兜住 [skip ci] 的情况" }), async (api, calls) => {
    await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(statuses(calls)[0].state, "pending");
    assert.match(statuses(calls)[0].description, /跳过 CI/);
  });
  await withGithub(prRoutes({ checkRuns: [] }), async (api, calls) => {
    await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.doesNotMatch(statuses(calls)[0].description, /跳过 CI/);
  });
  // 同时还有一张没通过的回执（状态是 failure）时，这句提示也不能丢
  const bad = [comment(reviewBody({ verdict: "changes_required", must_fix_open: "1" }))];
  await withGithub(prRoutes({ checkRuns: [], comments: bad, headMessage: "x [ci skip]" }), async (api, calls) => {
    await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(statuses(calls)[0].state, "failure");
    assert.match(statuses(calls)[0].description, /跳过 CI/);
  });
});

test("命令行 decide：读接口偶尔 502 → 自动重试，照常判完", async () => {
  await withGithub(prRoutes({ flakyPr: 2 }), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(merges(calls).length, 1);
  });
});

test("命令行 decide：--dry-run 什么都不写", async () => {
  await withGithub(prRoutes(), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7", "--dry-run"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(calls.filter((c) => c.method !== "GET").length, 0);
  });
});

test("命令行 decide：文件列表和 PR 自报的改动数对不上 → 当成拿不到，要评审", async () => {
  const routes = prRoutes({ prOver: { changed_files: 5000 }, files: [{ filename: "docs/a.md" }], comments: [] });
  await withGithub(routes, async (api, calls) => {
    await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(statuses(calls)[0].state, "pending");
    assert.equal(merges(calls).length, 0);
  });
});

test("命令行 decide：改名的文件，旧路径也算被碰到（把代码改名成 md 混不过去）", async () => {
  const routes = prRoutes({ files: [{ filename: "docs/x.md", previous_filename: "src/x.ts" }], comments: [] });
  await withGithub(routes, async (api, calls) => {
    await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(statuses(calls)[0].state, "pending");
  });
});

test("命令行 decide：GitHub 暂时说合不了（405）→ 等一下重试，成功就算合了", async () => {
  const merge = (n) => (n < 3 ? { status: 405, json: { message: "Base branch was modified. Review and try the merge again." } } : { json: { merged: true } });
  await withGithub(prRoutes({ merge }), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(merges(calls).length, 3);
    assert.deepEqual(statuses(calls).map((s) => s.state), ["success"]);
  });
});

test("命令行 decide：一直合不了（405）→ 写 failure 并以非零退出", async () => {
  const merge = () => ({ status: 405, json: { message: "Pull Request is not mergeable" } });
  await withGithub(prRoutes({ merge }), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(merges(calls).length, 4);
    assert.equal(statuses(calls).at(-1).state, "failure");
  });
});

test("命令行 decide：一直 405，但其实 PR 已经被别处合掉了 → 不留 failure", async () => {
  let prGets = 0;
  const base = prRoutes({ merge: () => ({ status: 405, json: { message: "Pull Request is not mergeable" } }) });
  const routes = (c) => {
    if (c.method === "GET" && c.path === `${R}/pulls/7` && ++prGets > 1) return { json: pr({ state: "closed", merged: true }) };
    return base(c);
  };
  await withGithub(routes, async (api, calls) => {
    await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.deepEqual(statuses(calls).map((s) => s.state), ["success"]);
  });
});

test("命令行 decide：合并请求报错（502）但其实合成了 → 照样让测试在主干上再跑一遍", async () => {
  // 闸门自己的合并不会触发 push 事件；这时要是不主动触发，主干上就没有任何一次测试
  let prGets = 0;
  const base = prRoutes({ merge: () => ({ status: 502, json: { message: "Bad Gateway" } }) });
  const routes = (c) => {
    if (c.method === "GET" && c.path === `${R}/pulls/7` && ++prGets > 1) return { json: pr({ state: "closed", merged: true }) };
    return base(c);
  };
  await withGithub(routes, async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(statuses(calls).map((s) => s.state), ["success"]);
    assert.deepEqual(calls.find((c) => c.path.endsWith("/dispatches"))?.body, { ref: "main" });
  });
});

test("命令行 decide：GitHub 不让机器合（403）→ 状态保持 success 并提示手动合并", async () => {
  const merge = () => ({ status: 403, json: { message: "Resource not accessible by integration" } });
  await withGithub(prRoutes({ merge }), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(merges(calls).length, 1);
    assert.equal(statuses(calls).at(-1).state, "success");
    assert.match(statuses(calls).at(-1).description, /手动合并/);
  });
});

test("命令行 decide：autoMerge 关掉 → 写 success，但一次合并请求都不发", async () => {
  await withGithub(prRoutes(), async (api, calls) => {
    const r = await gate(["decide", "--pr", "7"], { api, config: cfg({ autoMerge: false }) });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(statuses(calls).at(-1).state, "success");
    assert.equal(merges(calls).length, 0);
  });
});

/** audit 用的假仓库。commits = {sha: {prs, files, parents, statuses}} */
const auditRoutes = ({ commits, compare, issues = [], recent }) => (c) => {
  if (c.method === "GET" && c.path === R) return { json: { default_branch: "main" } };
  if (c.method === "GET" && c.path.startsWith(`${R}/compare/`)) {
    const all = compare ?? Object.keys(commits).map((sha) => ({ sha }));
    const list = Array.isArray(all) ? all : all.commits;
    const page = Number(c.query.page ?? 1);
    const per = Number(c.query.per_page ?? 100);
    return { json: { total_commits: all.total_commits ?? list.length, commits: list.slice((page - 1) * per, page * per) } };
  }
  if (c.method === "GET" && c.path === `${R}/commits`) return { json: (recent ?? []).slice(0, Number(c.query.per_page ?? 30)).map((sha) => ({ sha })) };
  const m = /^\/repos\/o\/r\/commits\/([0-9a-f]{40})(\/pulls|\/statuses)?$/.exec(c.path);
  if (c.method === "GET" && m) {
    const k = commits[m[1]] ?? {};
    if (k.broken) return { status: 500, json: { message: "Server Error" } };
    if (m[2] === "/pulls") return { json: k.prs ?? [] };
    if (m[2] === "/statuses") return k.statuses ?? [];
    return { json: { sha: m[1], parents: k.parents ?? [{}], ...(k.files === null ? {} : { files: k.files ?? [] }) } };
  }
  if (c.method === "GET" && c.path === `${R}/issues`) return issues;
  if (c.method === "POST" && c.path === `${R}/issues`) return { status: 201, json: { number: 99 } };
  return undefined;
};
const newIssues = (calls) => calls.filter((c) => c.method === "POST" && c.path === `${R}/issues`).map((c) => c.body);
const mergedPr = (headSha) => ({ number: 7, merged_at: "2026-12-24T10:00:00Z", head: { sha: headSha }, base: { ref: "main" } });
const gateStatus = (state, login = "github-actions[bot]") => ({ context: "merge-gate", state, creator: { login } });
const BOT = { login: "github-actions[bot]" };

test("命令行 audit：闸门放行过的 PR 被人用自己的令牌合进主干 → 不报", async () => {
  const commits = { [SHA_B]: { prs: [mergedPr(SHA_A)] }, [SHA_A]: { statuses: [gateStatus("success"), gateStatus("pending")] } };
  await withGithub(auditRoutes({ commits, compare: [{ sha: SHA_B }] }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(newIssues(calls).length, 0);
  });
});

test("命令行 audit：PR 合进来了但闸门没放行 → 开 issue、非零退出；别人伪造的 success 状态不算", async () => {
  for (const st of [[], [gateStatus("pending")], [gateStatus("success", "charliezong18")]]) {
    const commits = { [SHA_B]: { prs: [mergedPr(SHA_A)] }, [SHA_A]: { statuses: st } };
    await withGithub(auditRoutes({ commits, compare: [{ sha: SHA_B }] }), async (api, calls) => {
      const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
      assert.notEqual(r.code, 0, JSON.stringify(st));
      assert.equal(newIssues(calls).length, 1);
      assert.ok(newIssues(calls)[0].title.startsWith(AUDIT_ISSUE_PREFIX));
      assert.match(newIssues(calls)[0].body, /#7/);
    });
  }
});

test("命令行 audit：本地 merge 出来的合并提交直接推主干（没有 PR）→ 报，不因为是合并提交就跳过", async () => {
  const commits = { [SHA_B]: { parents: [{}, {}], files: [{ filename: "src/evil.ts" }] } };
  await withGithub(auditRoutes({ commits }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.match(newIssues(calls)[0].body, new RegExp(SHA_B.slice(0, 7)));
  });
});

test("命令行 audit：直接推主干的只有文档 → 不报", async () => {
  const commits = { [SHA_B]: { files: [{ filename: "docs/a.md" }] } };
  await withGithub(auditRoutes({ commits }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(newIssues(calls).length, 0);
  });
});

test("命令行 audit：直接推了一个什么都没改的空提交 → 不报", async () => {
  await withGithub(auditRoutes({ commits: { [SHA_B]: { files: [] } } }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(newIssues(calls).length, 0);
  });
});

test("命令行 audit：核对某个提交时接口一直出错 → 把「没核对成」报出来，别的发现照样报", async () => {
  const commits = { [SHA_B]: { broken: true }, [SHA_A]: { files: [{ filename: "src/x.ts" }] } };
  await withGithub(auditRoutes({ commits, compare: [{ sha: SHA_A }, { sha: SHA_B }] }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(newIssues(calls).length, 1);
    assert.match(newIssues(calls)[0].body, /没核对成/);
    assert.match(newIssues(calls)[0].body, new RegExp(SHA_A.slice(0, 7)));
  });
});

test("命令行 audit：上次因为接口出错没核对成的提交，下次要重新核对，不能当成「报过了」", async () => {
  // 第一天：接口出错，开了一条「没核对成」的 issue
  let day1;
  await withGithub(auditRoutes({ commits: { [SHA_B]: { broken: true } }, recent: [SHA_B] }), async (api, calls) => {
    const r = await gate(["audit", "--recent", "100"], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    day1 = { ...newIssues(calls)[0], state: "closed", user: BOT };
    assert.match(day1.body, /没核对成/);
  });
  // 第二天：接口好了，这个提交其实是没走 PR 直接推的代码 → 必须报出来
  await withGithub(auditRoutes({ commits: { [SHA_B]: { files: [{ filename: "src/x.ts" }] } }, recent: [SHA_B], issues: [day1] }), async (api, calls) => {
    const r = await gate(["audit", "--recent", "100"], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(newIssues(calls).length, 1);
    assert.match(newIssues(calls)[0].body, /直接推进了主干/);
  });
});

test("命令行 audit：接口没给文件列表（不是空列表）→ 当成拿不全，报", async () => {
  await withGithub(auditRoutes({ commits: { [SHA_B]: { files: null } } }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(newIssues(calls).length, 1);
  });
});

test("命令行 audit：一个提交的文件多到接口给不全（300 个）→ 当成拿不到，报", async () => {
  const files = Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` }));
  await withGithub(auditRoutes({ commits: { [SHA_B]: { files } } }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(newIssues(calls).length, 1);
  });
});

test("命令行 audit：一次推了很多提交 → 翻页核对每一个，不只看最后几十个", async () => {
  const hex = (i) => i.toString(16).padStart(40, "0");
  const list = Array.from({ length: 130 }, (_, i) => ({ sha: hex(i + 1) }));
  const commits = Object.fromEntries(list.map(({ sha }, i) => [sha, { files: [{ filename: i === 3 ? "src/early.ts" : "docs/a.md" }] }]));
  await withGithub(auditRoutes({ commits, compare: list }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", list.at(-1).sha], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.match(newIssues(calls)[0].body, new RegExp(hex(4).slice(0, 7)));
  });
});

test("命令行 audit：提交多到核对不全 → 明说没核对全，不能当没事", async () => {
  const commits = { [SHA_B]: { files: [{ filename: "docs/a.md" }] } };
  const compare = { total_commits: 5000, commits: [{ sha: SHA_B }] };
  await withGithub(auditRoutes({ commits, compare }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.match(newIssues(calls)[0].body, /5000/);
  });
});

test("命令行 audit --recent：以前报过的提交（issue 关了也算）不重复报；新的才报", async () => {
  const commits = { [SHA_B]: { files: [{ filename: "src/x.ts" }] }, [SHA_C]: { files: [{ filename: "src/y.ts" }] } };
  const old = { title: `${AUDIT_ISSUE_PREFIX}（${SHA_B.slice(0, 7)}）`, state: "closed", user: BOT, body: `- \`${SHA_B.slice(0, 7)}\`：……` };
  await withGithub(auditRoutes({ commits, recent: [SHA_B], issues: [old] }), async (api, calls) => {
    const r = await gate(["audit", "--recent", "100"], { api, config: cfg() });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(newIssues(calls).length, 0);
  });
  await withGithub(auditRoutes({ commits, recent: [SHA_C, SHA_B], issues: [old] }), async (api, calls) => {
    const r = await gate(["audit", "--recent", "100"], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(newIssues(calls).length, 1);
    assert.match(newIssues(calls)[0].body, new RegExp(SHA_C.slice(0, 7)));
    assert.doesNotMatch(newIssues(calls)[0].body, new RegExp(SHA_B.slice(0, 7)));
  });
});

test("命令行 audit --recent：最新提交已经有一条开着的告警，更早的漏网提交照样能报出去", async () => {
  // 场景：A 先被悄悄推进主干（当时没核对成），B 后推、当场报了。定时核对发现 A 时，不能因为「B 的告警已经开着」就不报
  const commits = { [SHA_A]: { files: [{ filename: "src/a.ts" }] }, [SHA_B]: { files: [{ filename: "src/b.ts" }] } };
  const openForB = { title: `${AUDIT_ISSUE_PREFIX}（${SHA_B.slice(0, 7)}）`, state: "open", user: BOT, body: `- \`${SHA_B.slice(0, 7)}\`：……` };
  await withGithub(auditRoutes({ commits, recent: [SHA_B, SHA_A], issues: [openForB] }), async (api, calls) => {
    const r = await gate(["audit", "--recent", "100"], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(newIssues(calls).length, 1);
    assert.match(newIssues(calls)[0].title, new RegExp(SHA_A.slice(0, 7)));
    assert.match(newIssues(calls)[0].body, new RegExp(SHA_A.slice(0, 7)));
  });
});

test("命令行 audit：别人（不是闸门自己）开的同名 issue 压不掉告警", async () => {
  const commits = { [SHA_B]: { files: [{ filename: "src/x.ts" }] } };
  const fake = { title: `${AUDIT_ISSUE_PREFIX}（${SHA_B.slice(0, 7)}）`, state: "open", user: { login: "stranger" }, body: `- \`${SHA_B.slice(0, 7)}\`` };
  await withGithub(auditRoutes({ commits, issues: [fake] }), async (api, calls) => {
    const r = await gate(["audit", "--before", SHA_C, "--after", SHA_B], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.equal(newIssues(calls).length, 1);
  });
});

test("命令行 audit --recent：按最新的 N 个提交取（不按日期），往回只看到装闸门时的那个提交为止", async () => {
  const commits = { [SHA_A]: { files: [{ filename: "src/old.ts" }] }, [SHA_B]: { files: [{ filename: "docs/a.md" }] }, [SHA_C]: { files: [{ filename: "docs/b.md" }] } };
  await withGithub(auditRoutes({ commits, recent: [SHA_C, SHA_B, SHA_A] }), async (api, calls) => {
    const r = await gate(["audit", "--recent", "100"], { api, config: cfg({ auditBaseline: SHA_B }) });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const q = calls.find((c) => c.path === `${R}/commits`);
    assert.equal(q.query.since, undefined);
    assert.equal(q.query.per_page, "100");
    // 基线和它之前的提交不核对
    assert.equal(calls.some((c) => c.path.includes(SHA_A) || c.path.includes(SHA_B)), false);
    assert.equal(calls.some((c) => c.path.includes(SHA_C)), true);
  });
  // 没配基线：三个都核对，老的那个没走闸门的代码提交会被报
  await withGithub(auditRoutes({ commits, recent: [SHA_C, SHA_B, SHA_A] }), async (api, calls) => {
    const r = await gate(["audit", "--recent", "100"], { api, config: cfg() });
    assert.notEqual(r.code, 0);
    assert.match(newIssues(calls)[0].body, new RegExp(SHA_A.slice(0, 7)));
  });
});

test("命令行 receipt：每一项都要明确给出，不替人默认「通过」", async () => {
  const base = ["receipt", "review", "--sha", SHA_A];
  const full = [...base, "--base", "main", "--verdict", "pass", "--reviewer", "甲", "--author", "乙", "--must-fix-open", "0", "--tests-not-weakened", "yes"];
  const ok = await gate(full);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(evaluateReceipt("review", parseReceipts([comment(ok.stdout)], "review"), SHA_A, opts()).ok, true);
  for (const drop of ["--base", "--verdict", "--reviewer", "--author", "--must-fix-open", "--tests-not-weakened"]) {
    const i = full.indexOf(drop);
    const r = await gate([...full.slice(0, i), ...full.slice(i + 2)]);
    assert.notEqual(r.code, 0, drop);
  }
  // 自己评自己：脚本当场拒绝
  const self = await gate([...base, "--base", "main", "--verdict", "pass", "--reviewer", "甲", "--author", "甲", "--must-fix-open", "0", "--tests-not-weakened", "yes"]);
  assert.notEqual(self.code, 0);
  // 没通过的评审照样能出回执（闸门会拦）
  const fail = await gate([...base, "--base", "main", "--verdict", "changes_required", "--reviewer", "甲", "--author", "乙", "--must-fix-open", "2", "--tests-not-weakened", "yes"]);
  assert.equal(fail.code, 0, fail.stderr);
});

test("命令行：经符号链接调用也照常工作（macOS 的 /tmp 是链接）", async () => {
  const link = join(mkdtempSync(join(tmpdir(), "gate-link-")), "gate.mjs");
  symlinkSync(GATE, link);
  const r = await gate(["receipt", "mac-tests", "--sha", SHA_A, "--result", "pass", "--ran", "x"], { script: link });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /merge-gate:mac-tests/);
});
