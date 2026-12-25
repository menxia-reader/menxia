// deploy-check.sh 说「上线了」必须是真的。用假的 gh / curl 跑，不碰网络。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 一个小仓库：第二个提交改了 src/a.js。served = 线上给出的内容。 */
function setup(served) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-check-'));
  const bin = join(dir, 'bin');
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'deploy-check.sh'), join(repo, 'deploy-check.sh'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'src/a.js'), 'old');
  git('add', '-A'); git('commit', '-qm', '1');
  writeFileSync(join(repo, 'src/a.js'), 'new');
  git('add', '-A'); git('commit', '-qm', '2');
  const sha = git('rev-parse', 'HEAD');
  const fake = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  fake('curl', `printf %s '${served}'`);
  const run = (arg) => {
    fake('gh', `echo '{"commit":"${arg}","status":"built","duration":40000}'`);
    return spawnSync('bash', ['deploy-check.sh', arg], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TIMEOUT: '1' },
    });
  };
  return { repo, sha, run };
}

test('deploy-check：线上字节对得上才说上线了，对不上退出码 2', () => {
  const ok = setup('new');
  const r = ok.run(ok.sha);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /真上线了/);
  const bad = setup('old');
  assert.equal(bad.run(bad.sha).status, 2);
});

test('deploy-check：本地没有这个提交 → 报错，不能说「没动前端文件」就算过', () => {
  const s = setup('new');
  const r = s.run('0123456789012345678901234567890123456789');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /git fetch/);
});

test('deploy-check：工作树里少了那个文件也照样比（比的是提交里的，不是工作树）', () => {
  const s = setup('old');
  rmSync(join(s.repo, 'src/a.js'));
  assert.equal(s.run(s.sha).status, 2);
});
