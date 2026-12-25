#!/usr/bin/env node
// 合并闸（merge gate）。说明见 docs/MERGE-GATE.md；这份文件零依赖，Node ≥ 20 直接跑。
//
//   node scripts/gate/gate.mjs decide --pr <N> [--dry-run]     判一个 PR：写状态 merge-gate，条件齐了就合并（autoMerge 关掉的仓库不合）
//   node scripts/gate/gate.mjs decide --sha <SHA> [--dry-run]  同上，按提交找 PR（测试跑完时用）
//   node scripts/gate/gate.mjs audit --before <A> --after <B>  核对刚进主干的提交是不是都过了闸，没过就开 issue
//   node scripts/gate/gate.mjs audit --recent <N>              核对主干最新的 N 个提交（每天定时跑，兜住漏掉的）
//   node scripts/gate/gate.mjs alarm --title <T> --body <B>    开一条告警 issue（同名的已开着就不重复开）
//   node scripts/gate/gate.mjs receipt review|mac-tests ...    打印一张回执（贴成 PR 评论）
//
// decide / audit / alarm 只在 GitHub Actions 里跑（要 GITHUB_TOKEN 和 GITHUB_REPOSITORY）。
// decide 永远从主干签出的这份脚本运行，不执行 PR 里的任何代码——所以 PR 改不了判自己的规则。
import { readFileSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const STATUS_CONTEXT = "merge-gate";
// 标记行必须顶格、独占一行
export const MARKER_RE = /^<!--\s*merge-gate:(review|mac-tests)\s+v1\s*-->\s*$/;
export const AUDIT_ISSUE_PREFIX = "合并闸告警：有改动没过闸就进了主干";
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const GATE_BOT = "github-actions[bot]";
// GitHub 一次最多返回一个提交的 300 个文件；到了上限就当「拿不全」，按最严的来
const COMMIT_FILES_CAP = 300;

export const DEFAULT_CONFIG = {
  // 必须全绿的检查名（= tests.yml 里的 job 名），只认 GitHub Actions 跑出来的
  requiredChecks: [],
  // 只改这些文件的 PR 不要评审回执。故意收得很窄：别处的 .md 可能是运行时会读的提示词
  docsOnly: ["docs/**/*.md", "*.md"],
  // 虽然落在上面的范围里，但它们是给 agent 的规矩，改了要评审
  alwaysReview: ["AGENTS.md", "CLAUDE.md", "**/AGENTS.md", "**/CLAUDE.md", "docs/MERGE-GATE.md"],
  // 闸门自己。改这些要评审，且回执要多一行 gate_change_reviewed: yes
  gatePaths: [".github/**", "scripts/gate/**"],
  // 碰到这些路径的 PR 还要一张 Mac 测试回执（Linux 上跑不了的测试）
  macTestsWhenTouched: [],
  // GitHub 不允许 Actions 自带的令牌合并改了 workflow 文件的 PR：这种 PR 闸门只判不合
  workflowPaths: [".github/workflows/**"],
  // false = 只判、写状态，条件齐了也不代合（给「一进主干就上线」的仓库用：合并要有人当场做、当场看线上）。
  // 只有 true 才代合；写成 "false"、null 之类的一律当关
  autoMerge: true,
  // 除了主人 / 成员 / 协作者，还认这些 GitHub 账号发的回执和开的 PR。组织里的仓库用：成员身份设成不公开时，
  // Actions 的令牌可能只看到 CONTRIBUTOR。个人仓库不用填
  trustedLogins: [],
  mergeMethod: "squash",
  testsWorkflow: "tests.yml",
  // 定时核对往回看到这个提交为止（不含它）：闸门装上之前就在主干上的不算漏网
  auditBaseline: "",
};

// ── 纯函数 ─────────────────────────────────────────────────────────────

export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

export function matchAny(path, globs) {
  return (globs ?? []).some((g) => globToRegExp(g).test(path));
}

const LOWER_FIELDS = new Set(["head_sha", "verdict", "result", "tests_not_weakened", "gate_change_reviewed"]);

/** 是不是自己人：看 GitHub 给的身份，或配置里点了名的账号。item = 评论或 PR。 */
const isTrusted = (item, logins) =>
  TRUSTED.has(item.author_association) ||
  (logins ?? []).some((l) => l && l.toLowerCase() === item.user?.login?.toLowerCase());

/** 从 PR 评论里读出某一种回执。只认自己人发的、标记行顶格独占一行且不在代码块里的。 */
export function parseReceipts(comments, kind, trustedLogins = []) {
  const out = [];
  for (const c of comments ?? []) {
    if (!isTrusted(c, trustedLogins)) continue;
    const lines = String(c.body ?? "").split(/\r?\n/);
    let fence = null; // 开着的代码块：{ch, len}
    let fields = null;
    for (const line of lines) {
      const fm = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fm && !(fm[1][0] === "`" && fm[2].includes("`"))) {
        const ch = fm[1][0];
        const len = fm[1].length;
        if (!fence) fence = { ch, len };
        // 只有同一种符号、不短于开头、后面没有别的字，才算收尾
        else if (fence.ch === ch && len >= fence.len && fm[2].trim() === "") fence = null;
        continue;
      }
      if (fence) continue;
      const m = MARKER_RE.exec(line);
      if (m) {
        if (fields) break; // 一条评论只读第一张回执
        if (m[1] === kind) fields = {};
        continue;
      }
      if (!fields) continue;
      const f = /^\s*[-*]\s*([a-z_]+)\s*[:：]\s*(.*)$/.exec(line);
      if (!f || f[1] in fields) continue; // 同名字段第一次出现的算数
      let v = f[2].replace(/`/g, "").trim();
      if (LOWER_FIELDS.has(f[1])) v = v.toLowerCase();
      fields[f[1]] = v;
    }
    if (fields) {
      out.push({ kind, fields, id: c.id, createdAt: c.created_at ?? "", by: c.user?.login ?? "" });
    }
  }
  return out;
}

const RECEIPT_TITLE = { review: "独立评审回执", "mac-tests": "Mac 测试回执" };

export function renderReceipt(kind, fields, notes = "") {
  const lines = [`<!-- merge-gate:${kind} v1 -->`, `**${RECEIPT_TITLE[kind]}**`, ""];
  for (const [k, v] of Object.entries(fields)) lines.push(`- ${k}: ${v}`);
  if (notes.trim()) lines.push("", notes.trim());
  return lines.join("\n");
}

export function classifyFiles(files, config) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  if (!files || files.length === 0) {
    // 拿不到改动就按最严的来：闸门只许往严的方向倒
    return { needsReview: true, needsMacTests: cfg.macTestsWhenTouched.length > 0, touchesGate: true, touchesWorkflows: false };
  }
  const touchesGate = files.some((f) => matchAny(f, cfg.gatePaths));
  const docsOnly = files.every((f) => matchAny(f, cfg.docsOnly) && !matchAny(f, cfg.alwaysReview) && !matchAny(f, cfg.gatePaths));
  return {
    needsReview: !docsOnly,
    needsMacTests: files.some((f) => matchAny(f, cfg.macTestsWhenTouched)),
    touchesGate,
    touchesWorkflows: files.some((f) => matchAny(f, cfg.workflowPaths)),
  };
}

/** 要求的检查是不是全绿。只认 GitHub Actions 的检查；同名重跑取最新一次。 */
export function evaluateChecks(checkRuns, required) {
  if (!required || required.length === 0) {
    return { state: "failure", detail: "gate.config.json 没配 requiredChecks" };
  }
  const failed = [];
  const waiting = [];
  // 只认最新一轮（一次 workflow 运行 = 一个 check suite）。带 needs 的检查要等前面的 job 跑完才出现，
  // 这中间旧一轮的绿还挂在同一个提交上，不能拿来顶替
  const ours = (checkRuns ?? []).filter((r) => required.includes(r.name) && r.app?.slug === "github-actions");
  const round = Math.max(0, ...ours.map((r) => r.check_suite?.id ?? 0));
  for (const name of required) {
    const runs = ours.filter((r) => r.name === name && (r.check_suite?.id ?? 0) === round);
    if (runs.length === 0) {
      waiting.push(name);
      continue;
    }
    // 检查的 id 是递增的：id 最大的就是最新一次（排队中的重跑还没有开始时间，不能按时间排）
    runs.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
    const last = runs[runs.length - 1];
    if (last.status !== "completed") waiting.push(name);
    else if (last.conclusion !== "success") failed.push(name);
  }
  if (failed.length) return { state: "failure", detail: `测试没过：${failed.join("、")}` };
  if (waiting.length) return { state: "pending", detail: `等测试：${waiting.join("、")}` };
  return { state: "success", detail: "测试全过" };
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, "");
// 没填的模板占位（整个值包在一对尖括号或括号里，如 <谁评的>、（谁评的，例如……））不算填了
const blank = (s) => !s || /^[<＜(（][^>＞)）]*[>＞)）]$/.test(String(s).trim());

/**
 * 一种回执够不够格。回执必须对着当前提交；同一提交多张时以最后发的那张为准
 * （按发出时间，不按编辑时间：回头去编辑一张旧的「通过」，盖不过后来的「没通过」）。
 */
export function evaluateReceipt(kind, receipts, headSha, { touchesGate = false, baseRef = "" } = {}) {
  const title = RECEIPT_TITLE[kind];
  if (!receipts || receipts.length === 0) return { ok: false, state: "pending", reason: `缺${title}` };
  // 提交号写短了（至少 7 位）也认：否则一张写了短提交号的「没通过」会被悄悄忽略，前面那张「通过」继续生效
  const mine = receipts.filter((r) => /^[0-9a-f]{7,40}$/.test(r.fields.head_sha ?? "") && headSha.startsWith(r.fields.head_sha));
  if (mine.length === 0) {
    return { ok: false, state: "pending", reason: `${title}是旧提交的，改动后要重做` };
  }
  mine.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || (a.id ?? 0) - (b.id ?? 0));
  const f = mine[mine.length - 1].fields;
  const bad = (reason) => ({ ok: false, state: "failure", reason });
  if (kind === "mac-tests") {
    if (f.result !== "pass") return bad("Mac 测试回执的结果不是 pass");
    if (blank(f.ran)) return bad("Mac 测试回执没写跑了什么（ran）");
    return { ok: true, state: "success", reason: "Mac 测试回执有效" };
  }
  if (f.verdict !== "pass") return bad("独立评审结论不是通过");
  if (!/^\d+$/.test(f.must_fix_open ?? "")) return bad("评审回执没写 must_fix_open");
  if (f.must_fix_open !== "0") return bad(`独立评审还有 ${f.must_fix_open} 条必须改的没改`);
  if (blank(f.reviewer)) return bad("评审回执没写 reviewer（谁评的）");
  if (blank(f.author)) return bad("评审回执没写 author（谁写的）");
  if (norm(f.reviewer) === norm(f.author)) return bad("评审人和写的人是同一个，不算独立评审");
  if (f.tests_not_weakened !== "yes") return bad("评审回执没确认 tests_not_weakened: yes");
  if (baseRef && f.base !== baseRef) {
    // 评审是对着「合进哪个分支」的差异做的；PR 改了目标分支，同一个提交带进去的改动就不一样了
    return bad(`评审回执的 base 是「${f.base ?? ""}」，PR 现在要合进 ${baseRef}，要对着它重新评审`);
  }
  if (touchesGate && f.gate_change_reviewed !== "yes") {
    return bad("这次改了闸门自己，评审回执要写 gate_change_reviewed: yes");
  }
  return { ok: true, state: "success", reason: "独立评审通过" };
}

const clip = (s, n = 140) => (s.length <= n ? s : s.slice(0, n - 1) + "…");

/** 总判定。返回 {skip} 或 {state, description, merge}。 */
export function decide({ pr, files, comments, checkRuns, config, baseJustChanged = false }) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  if (pr.state !== "open" || pr.merged) return { skip: true, why: "PR 已关闭" };
  if (pr.base.ref !== pr.base.repo.default_branch) return { skip: true, why: "不是合进主干的 PR" };
  if (pr.mergeable === false) {
    // 先报冲突：有冲突时 GitHub 根本不跑 PR 的测试，否则会一直显示「等测试」
    return { state: "failure", description: "和主干有冲突，先解决冲突（有冲突时测试不会跑）", merge: false };
  }

  if (baseJustChanged) {
    // PR 刚改了「要合进哪个分支」：手头的测试结果是对着旧目标跑的，不能用。测试会被重新触发，跑完再判
    return { state: "pending", description: "PR 刚改了目标分支，等测试对着新目标重跑", merge: false };
  }

  const cls = classifyFiles(files, cfg);
  const parts = [evaluateChecks(checkRuns, cfg.requiredChecks)].map((c) => ({ state: c.state, reason: c.detail }));
  if (cls.needsReview) {
    parts.push(
      evaluateReceipt("review", parseReceipts(comments, "review", cfg.trustedLogins), pr.head.sha, { touchesGate: cls.touchesGate, baseRef: pr.base.ref }),
    );
  }
  if (cls.needsMacTests) {
    parts.push(evaluateReceipt("mac-tests", parseReceipts(comments, "mac-tests", cfg.trustedLogins), pr.head.sha));
  }

  const failures = parts.filter((p) => p.state === "failure");
  const pendings = parts.filter((p) => p.state === "pending");
  if (failures.length || pendings.length) {
    const state = failures.length ? "failure" : "pending";
    const reasons = [...failures, ...pendings].map((p) => p.reason);
    return { state, description: clip(reasons.join("；")), merge: false, reasons };
  }

  const ownPr = isTrusted(pr, cfg.trustedLogins) && pr.head.repo?.full_name === pr.base.repo.full_name;
  const what = cls.needsReview ? "测试和独立评审都过了" : "测试过了（只改文档，不用评审）";
  if (!ownPr) return { state: "success", description: clip(`${what}；外来 PR 不自动合并`), merge: false };
  if (pr.draft) return { state: "success", description: clip(`${what}；还是草稿，转成正式 PR 后再合并`), merge: false };
  if (cls.touchesWorkflows) {
    return { state: "success", description: clip(`${what}；改了 workflow 文件，机器合不了，请手动合并`), merge: false };
  }
  if (cfg.autoMerge !== true) {
    return { state: "success", description: clip(`${what}；这个仓库设成不自动合，请手动合并`), merge: false };
  }
  return { state: "success", description: clip(`${what}，自动合并`), merge: true };
}

/** 事后核对一个已经在主干上的提交。prs = 关联的已合并 PR；gateStates = {PR 头提交: 闸门状态}。 */
export function auditVerdict({ sha, prs, gateStates, files, config }) {
  const merged = (prs ?? []).filter((p) => p.merged_at);
  if (merged.length > 0) {
    if (merged.some((p) => gateStates?.[p.head.sha] === "success")) return { ok: true };
    const p = merged[0];
    const st = gateStates?.[p.head.sha] ?? "没有记录";
    return { ok: false, reason: `PR #${p.number} 合进了主干，但合并闸没有放行过（当时的状态：${st}）` };
  }
  // files: null = 拿不全（按最严的来）；[] = 这个提交真的什么文件都没动（空提交），不用报
  if (Array.isArray(files) && (files.length === 0 || !classifyFiles(files, config).needsReview)) return { ok: true };
  return { ok: false, reason: `提交 ${String(sha).slice(0, 7)} 没走 PR，直接推进了主干` };
}

// ── GitHub API（薄薄一层）──────────────────────────────────────────────

const API = process.env.GITHUB_API_URL || "https://api.github.com";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 读接口遇到网络错误或 5xx 重试两次；写接口不自动重试（合并的重试在调用处单独处理）。 */
async function gh(path, opts = {}) {
  const tries = (opts.method ?? "GET") === "GET" ? 3 : 1;
  for (let i = 1; ; i++) {
    try {
      return await ghOnce(path, opts);
    } catch (e) {
      if (i >= tries || (e.status && e.status < 500)) throw e;
      await sleep(Number(process.env.MERGE_GATE_RETRY_MS ?? 6000) / 3);
    }
  }
}

async function ghOnce(path, { method = "GET", body } = {}) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) throw new Error("缺 GITHUB_TOKEN");
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "merge-gate",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应，下面按状态码处理 */
  }
  if (!res.ok) {
    const err = new Error(`${method} ${path} → ${res.status} ${json?.message ?? text.slice(0, 200)}`);
    err.status = res.status;
    err.ghMessage = json?.message ?? "";
    throw err;
  }
  return json;
}

async function ghAll(path, pick = (x) => x) {
  const out = [];
  for (let page = 1; page <= 30; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const batch = pick(await gh(`${path}${sep}per_page=100&page=${page}`));
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

function loadConfig(args) {
  const here = dirname(fileURLToPath(import.meta.url));
  const raw = JSON.parse(readFileSync(args?.config || join(here, "gate.config.json"), "utf8"));
  return { ...DEFAULT_CONFIG, ...raw };
}

function repoPath() {
  const r = process.env.GITHUB_REPOSITORY;
  if (!r || !/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error("缺 GITHUB_REPOSITORY（owner/repo）");
  return `/repos/${r}`;
}

const namesOf = (files) => files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));

const SKIP_CI_RE = /\[(skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks:\s*true\s*$/im;

async function decideOne(number, { dryRun, config, baseJustChanged = false }) {
  const R = repoPath();
  const pr = await gh(`${R}/pulls/${number}`);
  const [rawFiles, comments, checkRuns] = await Promise.all([
    ghAll(`${R}/pulls/${number}/files`),
    ghAll(`${R}/issues/${number}/comments`),
    ghAll(`${R}/commits/${pr.head.sha}/check-runs`, (x) => x.check_runs),
  ]);
  // 文件列表和 PR 自报的改动数对不上（超过接口上限），就当拿不到，按最严的来
  const files = typeof pr.changed_files === "number" && rawFiles.length !== pr.changed_files ? [] : namesOf(rawFiles);
  const d = decide({ pr, files, comments, checkRuns, config, baseJustChanged });
  if (!d.skip && d.state !== "success" && checkRuns.length === 0) {
    // 一个检查都没出现：常见原因是头提交的说明里带了跳过 CI 的标记，GitHub 根本不会跑测试。点明它，免得干等
    try {
      const head = await gh(`${R}/commits/${pr.head.sha}`);
      if (SKIP_CI_RE.test(head.commit?.message ?? "")) {
        d.description = clip(`头提交的说明里有跳过 CI 的标记，GitHub 不会跑测试：再推一个说明里不带它的提交。${d.description}`);
      }
    } catch {
      /* 读不到提交说明就不加这句提示 */
    }
  }
  if (d.skip) {
    console.log(`#${number}：跳过（${d.why}）`);
    return d;
  }
  console.log(`#${number} @ ${pr.head.sha.slice(0, 7)}：${d.state}｜${d.description}`);
  if (dryRun) return d;

  const server = process.env.GITHUB_SERVER_URL || "https://github.com";
  const postStatus = (state, description) =>
    gh(`${R}/statuses/${pr.head.sha}`, {
      method: "POST",
      body: {
        state,
        context: STATUS_CONTEXT,
        description: clip(description),
        target_url: `${server}/${process.env.GITHUB_REPOSITORY}/blob/${pr.base.repo.default_branch}/docs/MERGE-GATE.md`,
      },
    });
  await postStatus(d.state, d.description);
  if (!d.merge) return d;

  const retryMs = Number(process.env.MERGE_GATE_RETRY_MS ?? 6000);
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      // 带上 sha：这一刻头提交要是变了，GitHub 会拒绝，不会把没判过的提交合进去
      await gh(`${R}/pulls/${number}/merge`, { method: "PUT", body: { merge_method: config.mergeMethod, sha: pr.head.sha } });
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      // 405 常常是暂时的（主干刚动过，GitHub 还在重算能不能合）：等几秒再试
      if (e.status !== 405 || attempt === 4) break;
      console.log(`#${number}：GitHub 说现在合不了（${e.ghMessage}），${retryMs / 1000} 秒后重试（第 ${attempt} 次）`);
      await sleep(retryMs);
    }
  }
  if (lastErr) {
    console.log(`#${number}：合并被拒（${lastErr.message}）`);
    // 这时 PR 可能其实已经合并了（请求报了错但 GitHub 合成了，或重试期间被别处合掉）：那就不是失败，
    // 别在已合并的提交上留一个 failure（事后核对会误报），并且照常往下走，让测试在主干上再跑一遍
    const now = await gh(`${R}/pulls/${number}`).catch(() => null);
    if (now?.merged) lastErr = null;
  }
  if (lastErr) {
    if (lastErr.status === 405) {
      await postStatus("failure", `条件都齐了，但 GitHub 说现在合不了：${lastErr.ghMessage || 405}。没有冲突的话，在 PR 上发一条评论就会重新判`);
    } else if (lastErr.status === 409) {
      console.log("头提交在这一瞬间变了，新提交会重新触发判定");
    } else {
      await postStatus("success", `${d.description.replace(/，自动合并$/, "")}；机器没合成（${lastErr.status}），请手动合并`);
    }
    process.exitCode = 1;
    return d;
  }
  console.log(`#${number}：已合并`);
  try {
    // 用 GITHUB_TOKEN 合并不会触发 push 事件，所以手动让测试在主干上再跑一遍（红了会开告警 issue）
    await gh(`${R}/actions/workflows/${config.testsWorkflow}/dispatches`, {
      method: "POST",
      body: { ref: pr.base.repo.default_branch },
    });
  } catch (e) {
    console.log(`合并后在主干上重跑测试没触发成（${e.message}），不影响这次合并`);
  }
  return d;
}

async function cmdDecide(args) {
  const dryRun = "dry-run" in args;
  const baseJustChanged = "base-changed" in args;
  const config = loadConfig(args);
  if (args.pr) {
    await decideOne(Number(args.pr), { dryRun, config, baseJustChanged });
    return;
  }
  if (!args.sha) throw new Error("decide 要 --pr 或 --sha");
  const prs = (await gh(`${repoPath()}/commits/${args.sha}/pulls`)).filter((p) => p.state === "open" && p.head.sha === args.sha);
  if (prs.length === 0) console.log(`提交 ${args.sha.slice(0, 7)} 没有对应的开着的 PR，什么都不做`);
  for (const p of prs) await decideOne(p.number, { dryRun, config });
}

async function gateStateOf(sha) {
  const statuses = await ghAll(`${repoPath()}/commits/${sha}/statuses`);
  // 只认闸门自己（GitHub Actions）写的状态；GitHub 按时间倒序返回，第一条就是最新的
  const mine = statuses.filter((s) => s.context === STATUS_CONTEXT && s.creator?.login === GATE_BOT);
  return mine[0]?.state;
}

async function ensureIssue(title, body) {
  const R = repoPath();
  const open = await ghAll(`${R}/issues?state=open`);
  // 只认闸门自己开的：公开仓里谁都能开一条同名 issue，不能让它把告警压掉
  if (open.some((i) => !i.pull_request && i.title === title && i.user?.login === GATE_BOT)) {
    console.log(`告警 issue 已经开着：${title}`);
    return false;
  }
  const made = await gh(`${R}/issues`, { method: "POST", body: { title, body } });
  console.log(`已开告警 issue #${made.number}：${title}`);
  return true;
}

/** 这次要核对哪些提交。返回 {shas, notes}；notes 是「没能核对全」之类必须报出来的话。 */
async function commitsToAudit(args, config, defaultBranch) {
  const R = repoPath();
  const notes = [];
  if (args.recent) {
    // 按「主干上最新的 N 个提交」取，不按日期：提交日期是写代码那天，不是进主干那天，
    // 几天前写好、今天才推上来的提交按日期筛会漏掉
    const n = Math.min(Math.max(Number(args.recent) || 0, 1), 100);
    const page = await gh(`${R}/commits?sha=${encodeURIComponent(defaultBranch)}&per_page=${n}`);
    const shas = [];
    for (const c of page) {
      if (config.auditBaseline && c.sha === config.auditBaseline) break;
      shas.push(c.sha);
    }
    return { shas: shas.reverse(), notes };
  }
  const { before, after } = args;
  if (!after) throw new Error("audit 要 --after，或 --recent");
  if (!before || /^0+$/.test(before)) return { shas: [after], notes };
  const shas = [];
  let total = 0;
  try {
    for (let page = 1; page <= 10; page++) {
      const cmp = await gh(`${R}/compare/${before}...${after}?per_page=100&page=${page}`);
      total = cmp.total_commits ?? 0;
      shas.push(...(cmp.commits ?? []).map((c) => c.sha));
      if ((cmp.commits ?? []).length < 100) break;
    }
  } catch (e) {
    notes.push(`比不出这次推了哪些提交（${e.message}），只核对了最新一个`);
    return { shas: [after], notes };
  }
  if (shas.length === 0) return { shas: [after], notes };
  if (total > shas.length) notes.push(`这次推送有 ${total} 个提交，只核对了其中 ${shas.length} 个，其余的要人工看`);
  return { shas, notes };
}

async function cmdAudit(args) {
  const R = repoPath();
  const config = loadConfig(args);
  const repo = await gh(R);
  const { shas, notes } = await commitsToAudit(args, config, repo.default_branch);
  if (shas.length === 0) {
    console.log("这段时间主干没有新提交");
    return;
  }
  const problems = notes.map((n) => ({ sha: "", line: `- ${n}` }));
  for (const sha of shas) {
    let v;
    try {
      const prs = (await gh(`${R}/commits/${sha}/pulls`)).filter((p) => p.base.ref === repo.default_branch);
      const gateStates = {};
      for (const p of prs) gateStates[p.head.sha] = await gateStateOf(p.head.sha);
      let files = null;
      if (!prs.some((p) => p.merged_at)) {
        // 没走 PR 的提交（包括本地 merge 出来的合并提交）：看它自己带了哪些文件。到了接口上限就当拿不全
        const c = await gh(`${R}/commits/${sha}`);
        // 接口没给文件列表、或给到了上限：都当拿不全（null）。只有明确给了一个空列表才算空提交
        files = Array.isArray(c.files) && c.files.length < COMMIT_FILES_CAP ? namesOf(c.files) : null;
      }
      v = auditVerdict({ sha, prs, gateStates, files, config });
    } catch (e) {
      // 一个提交核对出错，不能把已经发现的问题一起丢掉：把「没核对成」本身报出来。
      // 但它不进去重名单（sha 留空、提交号不加反引号）：下次接口好了要重新核对它，不能当成「报过了」
      console.log(`${sha.slice(0, 7)}：核对出错（${e.message}）`);
      problems.push({ sha: "", line: `- ${sha.slice(0, 7)}（没核对成）：核对这个提交时接口出错，下次定时核对会重试（${e.message}）` });
      continue;
    }
    console.log(`${sha.slice(0, 7)}：${v.ok ? "没问题" : v.reason}`);
    if (!v.ok) problems.push({ sha: sha.slice(0, 7), line: `- \`${sha.slice(0, 7)}\`：${v.reason}` });
  }
  if (problems.length === 0) return;

  // 同一个提交只报一次：以前的告警（不管关没关）里提过的不再报
  // （只认闸门自己开的 issue，理由同 ensureIssue）
  const earlier = (await ghAll(`${R}/issues?state=all`)).filter(
    (i) => !i.pull_request && i.user?.login === GATE_BOT && String(i.title).startsWith(AUDIT_ISSUE_PREFIX),
  );
  const known = new Set(earlier.flatMap((i) => [...String(i.body ?? "").matchAll(/`([0-9a-f]{7})`/g)].map((m) => m[1])));
  const fresh = problems.filter((p) => !p.sha || !known.has(p.sha));
  if (fresh.length === 0) {
    console.log("这些问题以前都报过了，不重复开 issue");
    return;
  }
  // 标题用第一个没报过的提交：用最新提交的话，会撞上已经为它开着的那条 issue，新发现的反而报不出去
  const tag = fresh.find((p) => p.sha)?.sha ?? shas[shas.length - 1].slice(0, 7);
  const made = await gh(`${R}/issues`, {
    method: "POST",
    body: {
      title: `${AUDIT_ISSUE_PREFIX}（${tag}）`,
      body: [
        "下面这些改动进了主干，但没有经过合并闸（全套测试 + 独立评审）：",
        "",
        ...fresh.map((p) => p.line),
        "",
        "该怎么办：补一次独立评审和全套测试；有问题就修或回退。处理完把这条 issue 关掉，并写一句是怎么处理的。",
        "规则见 docs/MERGE-GATE.md。",
      ].join("\n"),
    },
  });
  console.log(`已开告警 issue #${made.number}`);
  process.exitCode = 1;
}

async function cmdAlarm(args) {
  if (!args.title) throw new Error("alarm 要 --title");
  await ensureIssue(args.title, args.body ?? "");
}

function need(args, names) {
  const missing = names.filter((n) => !args[n]);
  if (missing.length) {
    throw new Error(`缺参数：${missing.map((n) => `--${n}`).join(" ")}（回执的每一项都要明确给出，脚本不替你默认）`);
  }
}

function cmdReceipt(kind, args) {
  if (!(kind in RECEIPT_TITLE)) throw new Error("receipt 后面跟 review 或 mac-tests");
  const sha = args.sha || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("--sha 要 40 位完整提交号");
  let fields;
  if (kind === "review") {
    need(args, ["base", "verdict", "reviewer", "author", "must-fix-open", "tests-not-weakened"]);
    fields = {
      head_sha: sha,
      base: args.base,
      verdict: args.verdict,
      reviewer: args.reviewer,
      author: args.author,
      must_fix_open: args["must-fix-open"],
      tests_not_weakened: args["tests-not-weakened"],
      ...(args["gate-change-reviewed"] ? { gate_change_reviewed: args["gate-change-reviewed"] } : {}),
    };
  } else {
    need(args, ["result", "ran"]);
    fields = { head_sha: sha, result: args.result, ran: args.ran, machine: args.machine ?? "" };
  }
  const body = renderReceipt(kind, fields, args.notes ?? "");
  // 只检查格式和字段。「改了闸门要多写一行」这一条脚本在这里看不出来，由闸门在 PR 上判
  const check = evaluateReceipt(kind, parseReceipts([{ body, author_association: "OWNER" }], kind), sha, { baseRef: args.base });
  if (!check.ok && (fields.verdict ?? fields.result) === "pass") {
    throw new Error(`这张回执过不了闸：${check.reason}`);
  }
  console.log(body);
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[a.slice(2)] = "";
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (cmd === "decide") return cmdDecide(args);
  if (cmd === "audit") return cmdAudit(args);
  if (cmd === "alarm") return cmdAlarm(args);
  if (cmd === "receipt") return cmdReceipt(args._[0], args);
  console.error("用法见本文件开头，或 docs/MERGE-GATE.md");
  process.exitCode = 2;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    // 经符号链接调用（macOS 的 /tmp 就是链接）时两边路径字面不同，要比真实路径
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((e) => {
    console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  });
}
