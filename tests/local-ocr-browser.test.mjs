import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const fixtureRoot = path.join(root, '测试图纸', '三层12.9×11.6欧式PDF格式1');
const catalog = path.join(fixtureRoot, '目录.pdf');
const packagePath = path.join(fixtureRoot, '施工图.zip');
const architectureDrawing = path.join(fixtureRoot, '建筑施工图.pdf');
const playwrightPath = process.env.PLAYWRIGHT_MODULE ||
  'C:/Users/XJRL/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(root, '.browsers');

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('本地 OCR 服务启动超时');
}

test('真实扫描目录与 ZIP 图纸包可完成本地 OCR 完整对账', { timeout: 240000 }, async () => {
  assert.equal(fs.existsSync(catalog), true, '缺少真实目录测试文件');
  assert.equal(fs.existsSync(packagePath), true, '缺少真实图纸包测试文件');
  assert.equal(fs.existsSync(architectureDrawing), true, '缺少真实扫描图纸文件');
  const port = 8771;
  const server = spawn('D:/python/python.exe', [
    path.join(root, 'tools', 'duitu_server.py'),
    '--host', '127.0.0.1',
    '--port', String(port)
  ], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverError = '';
  server.stderr.on('data', chunk => { serverError += chunk.toString(); });

  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  let browser;
  try {
    await waitForServer(`http://127.0.0.1:${port}`);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });

    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator('[data-action="start"]').click();
    await page.locator('[data-action="start-package"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="expected"]').click();
    let chooserPromise = page.waitForEvent('filechooser');
    await page.locator('[data-action="pick-manifest-pdf"]').click();
    let chooser = await chooserPromise;
    await chooser.setFiles(catalog);
    await page.locator('[data-action="preview-manifest"]').waitFor({ timeout: 120000 });
    await page.locator('[data-action="preview-manifest"]').click();
    const preview = await page.locator('.overlay-sheet').innerText();
    assert.match(preview, /本地 OCR/);
    assert.match(preview, /识别 25 行/);
    assert.match(preview, /建施-01/);
    assert.match(preview, /结施-01/);
    await page.locator('#overlayClose').click();

    await page.locator('[data-action="clear-slot"][data-slot="pkg"]').click();
    chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.pkg-drop-actions [data-action="pick"][data-slot="pkg"]').click();
    chooser = await chooserPromise;
    await chooser.setFiles(packagePath);
    await page.locator('[data-action="begin-package"]').click();
    await page.locator('.pkg').waitFor({ timeout: 240000 });

    const summary = await page.locator('.summary').innerText();
    assert.match(summary, /应有\s*25/);
    assert.match(summary, /实收\s*25/);
    assert.match(summary, /匹配\s*25/);
    assert.doesNotMatch(await page.locator('.pkg-list-body').innerText(), /缺失/);
    assert.equal(await page.locator('.viewer-body image').count(), 1, '工作区应显示真实 PDF 页面图像');

    await page.locator('[data-action="start"]').click();
    await page.locator('[data-action="start-version"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="v1"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="v2"]').click();
    const drawingBytes = fs.readFileSync(architectureDrawing);
    const drawingV2 = Buffer.concat([drawingBytes, Buffer.from('\n%OCR-V2-TEST\n')]);
    chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.vfile-actions [data-action="pick"][data-slot="v1"]').click();
    chooser = await chooserPromise;
    await chooser.setFiles({ name: '旧版-建筑施工图.pdf', mimeType: 'application/pdf', buffer: drawingBytes });
    chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.vfile-actions [data-action="pick"][data-slot="v2"]').click();
    chooser = await chooserPromise;
    await chooser.setFiles({ name: '新版-建筑施工图.pdf', mimeType: 'application/pdf', buffer: drawingV2 });
    await page.waitForFunction(() => !document.querySelector('[data-action="begin-version"]').disabled);
    assert.match(await page.locator('.vfile').first().innerText(), /9 页[\s\S]*待 OCR/);
    await page.locator('[data-action="begin-version"]').click();
    await page.locator('.compare-body').waitFor({ timeout: 240000 });
    assert.equal(await page.locator('.pane-body image').count(), 2, '版本对照两侧都应显示真实 PDF 页面');
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    server.kill();
    if (serverError && !server.killed) {
      console.error(serverError);
    }
  }
});
