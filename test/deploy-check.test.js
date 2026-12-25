// deploy-check.sh 说「上线了」必须是真的。用假的 gh / curl 跑，不碰网络。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// 必须去掉 GIT_*：在 worktree 里 git push 时，git 会给 pre-push hook 设好 GIT_DIR，hook 再跑到这里，
// 下面的 git init / commit 就会落到真仓库上，把当前分支改坏（独立评审实测复现）。顺便不读本机的 git 配置
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};

/** 一个小仓库：第二个提交改了 src/a.js。served = 线上给出的内容。 */
function setup(t, served) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'deploy-check.sh'), join(repo, 'deploy-check.sh'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, encoding: 'utf8', env: ENV }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'src/a.js'), 'old');
  git('add', '-A'); git('commit', '-qm', '1');
  writeFileSync(join(repo, 'src/a.js'), 'new');
  git('add', '-A'); git('commit', '-qm', '2');
  const sha = git('rev-parse', 'HEAD');
  const fake = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  fake('curl', `printf %s '${served}'`);
  const run = (arg, cwd = repo) => {
    fake('gh', `echo '{"commit":"${arg}","status":"built","duration":40000}'`);
    return spawnSync('bash', ['deploy-check.sh', arg], {
      cwd, encoding: 'utf8', env: { ...ENV, PATH: `${bin}:${process.env.PATH}`, TIMEOUT: '1' },
    });
  };
  return { dir, repo, sha, run };
}

test('deploy-check：线上字节对得上才说上线了，对不上退出码 2', (t) => {
  const ok = setup(t, 'new');
  const r = ok.run(ok.sha);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /真上线了/);
  const bad = setup(t, 'old');
  assert.equal(bad.run(bad.sha).status, 2);
});

test('deploy-check：本地没有这个提交 → 报错，不能说「没动前端文件」就算过', (t) => {
  const s = setup(t, 'new');
  const r = s.run('0123456789012345678901234567890123456789');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /git fetch/);
});

test('deploy-check：工作树里少了那个文件也照样比（比的是提交里的，不是工作树）', (t) => {
  const s = setup(t, 'old');
  rmSync(join(s.repo, 'src/a.js'));
  assert.equal(s.run(s.sha).status, 2);
});

test('deploy-check：浅克隆里看不到上一个提交 → 全部文件都比，不说「没动前端文件」', (t) => {
  const s = setup(t, 'old');
  const shallow = join(s.dir, 'shallow');
  execFileSync('git', ['add', 'deploy-check.sh'], { cwd: s.repo, env: ENV });
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${s.repo}`, shallow], { env: ENV });
  assert.equal(s.run(s.sha, shallow).status, 2);
});

test('这里的 git 命令碰不到真仓库，哪怕外面设了 GIT_DIR', (t) => {
  const real = setup(t, 'new');
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: real.repo, encoding: 'utf8', env: ENV });
  const before = head();
  const r = spawnSync(process.execPath, ['--test', '--test-name-pattern', '线上字节对得上', fileURLToPath(import.meta.url)], {
    encoding: 'utf8', env: { ...ENV, NODE_TEST_CONTEXT: undefined, GIT_DIR: join(real.repo, '.git') },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(head(), before);
});
