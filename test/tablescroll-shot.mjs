// 宽表格横滑提示的截图取证（不进 CI、不进 test/run.sh；手动跑）：
//   node test/tablescroll-shot.mjs [输出目录]
// 390×780 手机视口，截三张：初始（右渐隐 + 还有 N 列）/ 滑到中间（两侧渐隐）/ 滑到底（右侧提示消失）。
// 另开 index.html?demo=1 读 demo 折，确认真 app 路径里正文表格也被包装、窄表零提示。
// 零依赖：node 内置 http 起静态服务 + test/e2e/cdp.mjs 驱动系统 Chrome。
if (process.env.NODE_TEST_CONTEXT) process.exit(0);   // node --test 默认匹配会扫到 .mjs

import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './e2e/cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] || '/tmp/tblhint-shots';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const server = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(ROOT, p.endsWith('/') ? `${p}index.html` : p));
    res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(OUT, { recursive: true });

const browser = await launch({ chrome: CHROME });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const page = await browser.newPage();
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
  const shot = async (name) => {
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    const f = join(OUT, name);
    await writeFile(f, Buffer.from(data, 'base64'));
    console.log(`[shot] ${f}`);
  };
  const state = () => page.eval(`(() => { const w = document.querySelector('.tbl-wrap'); const s = w.firstElementChild;
    return { cls: w.className, more: w.dataset.more || null, sl: Math.round(s.scrollLeft), cw: s.clientWidth, sw: s.scrollWidth }; })()`);

  await page.goto(`${base}/test/tablescroll.test.html`);
  await page.waitFor('window.__tblDone === true', 15000, '测试页跑完');
  console.log('[shot] result', await page.eval(`document.title`), '(断言见 run-browser.sh tbl)');
  await sleep(1200);   // 等露边动画结束
  console.log('[shot] start', JSON.stringify(await state()));
  await shot('1-start.png');
  await page.eval(`document.querySelector('.tbl-scroll').scrollLeft = 80`);
  await sleep(300);
  console.log('[shot] mid', JSON.stringify(await state()));
  await shot('2-mid.png');
  await page.eval(`(() => { const s = document.querySelector('.tbl-scroll'); s.scrollLeft = s.scrollWidth; })()`);
  await sleep(300);
  console.log('[shot] end', JSON.stringify(await state()));
  await shot('3-end.png');

  // 真 app：demo 折里的表（窄表）应被包装且零提示
  await page.goto(`${base}/index.html?demo=1`);
  const found = await page.waitFor(`document.querySelectorAll('article .tbl-wrap').length`, 15000, 'demo 正文表格被包装')
    .catch((e) => { console.log('[shot] FAIL', e.message); return 0; });
  if (found) {
    const info = await page.eval(`[...document.querySelectorAll('article .tbl-wrap')].map((w) => ({
      cls: w.className, more: w.dataset.more || null, inScroll: w.firstElementChild?.classList.contains('tbl-scroll'),
      dataLine: w.querySelector('table')?.dataset.line }))`);
    console.log('[shot] demo-app tables', JSON.stringify(info));
    await page.eval(`document.querySelector('article .tbl-wrap').scrollIntoView({ block: 'center' })`);
    await sleep(300);
    await shot('4-demo-app-narrow.png');
  }
} finally {
  await browser.close();
  server.close();
}
