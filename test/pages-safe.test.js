// main 就是线上，Pages 用 Jekyll 从 main 构建。这里拦两种写错了就整站停更、别的测试又看不出来的东西：
// 1. Markdown 里的模板语法（Jekyll 会当真去执行）；2. 符号链接（2026-07-31 静默停更 13 小时就是它）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIQUID = /\{\{|\{%/;
// git ls-files -s：<模式> <对象> <序号>\t<路径>；-z 免得中文路径被改写
const files = execFileSync('git', ['ls-files', '-s', '-z'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0').filter(Boolean)
  .map((l) => ({ mode: l.slice(0, 6), path: l.slice(l.indexOf('\t') + 1) }));

test('Pages：仓库里没有符号链接', () => {
  assert.ok(files.length > 50, '没列到文件，这条测试等于没跑');
  assert.deepEqual(files.filter((f) => f.mode === '120000').map((f) => f.path), []);
});

test('Pages：Markdown 里没有 Jekyll 会执行的模板语法', () => {
  const md = files.filter((f) => /\.(md|markdown|mkd|mkdn|mkdown)$/i.test(f.path) && f.mode !== '120000');
  assert.ok(md.length > 10, '没列到 Markdown，这条测试等于没跑');
  assert.deepEqual(md.filter((f) => LIQUID.test(readFileSync(join(ROOT, f.path), 'utf8'))).map((f) => f.path), []);
});

// 开头有 front matter（第一行是 ---）的文件，不管什么类型 Jekyll 都会当模板执行
test('Pages：网页和脚本没有带 front matter 的', () => {
  const web = files.filter((f) => /\.(html?|js|mjs|css|json|xml|svg|txt)$/i.test(f.path) && f.mode !== '120000');
  assert.ok(web.length > 20, '没列到网页文件，这条测试等于没跑');
  assert.deepEqual(web.filter((f) => /^\uFEFF?---\s*\r?\n/.test(readFileSync(join(ROOT, f.path), 'utf8'))).map((f) => f.path), []);
});
