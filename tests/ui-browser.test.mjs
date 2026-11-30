import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { makePdf, makeZip } from './helpers/load-engine.mjs';

const root = path.resolve(import.meta.dirname, '..');
const htmlPath = path.join(root, 'design', 'design5', 'index.html');
const playwrightPath = process.env.PLAYWRIGHT_MODULE ||
  'C:/Users/XJRL/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(root, '.browsers');

function pdfAsset(lines) {
  return makePdf({ pageTexts: [lines.join('\n')] });
}

test('自包含原型完成首页、真实版本对照、交包核验、指标和导出交互', { timeout: 120000 }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    if(pathname === '/api/health'){
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok:false, ocr:null, pdfRenderer:null }));
      return;
    }
    if(pathname.indexOf('/api/') === 0){
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok:false, error:'offline' }));
      return;
    }
    const relative = pathname === '/' || pathname === '/app-v4' ? 'index.html' : pathname.replace(/^\/+/, '');
    const base = path.dirname(htmlPath);
    const target = path.resolve(base, relative);
    if(target !== htmlPath && !target.startsWith(base + path.sep)){
      response.writeHead(403);
      response.end('forbidden');
      return;
    }
    try{
      const data = fs.readFileSync(target);
      const type = target.endsWith('.html') ? 'text/html; charset=utf-8' : (target.endsWith('.js') ? 'text/javascript; charset=utf-8' : (target.endsWith('.jpg') ? 'image/jpeg' : 'application/octet-stream'));
      response.writeHead(200, { 'Content-Type': type });
      response.end(data);
    }catch(error){
      response.writeHead(404);
      response.end('not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  const apiRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { const pathname = new URL(request.url()).pathname; if(pathname.startsWith('/api/')) apiRequests.push(pathname); });
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });

  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator('.compare-body').waitFor();
    assert.deepEqual(apiRequests, []);
    assert.match(await page.locator('.crumb').innerText(), /藤桥别墅/);
    assert.match(await page.locator('.offline-pill').innerText(), /静态演示 - OCR 300 DPI/);
    assert.equal(await page.locator('.change').count(), 2);
    assert.match(await page.locator('#changeList').innerText(), /底\s*层\s*平\s*面\s*图[\s\S]*一\s*层\s*平\s*面\s*图/);
    assert.match(await page.locator('#changeList').innerText(), /卧\s*室[\s\S]*书\s*房/);
    const viewBoxes = await page.locator('.pane-body svg').evaluateAll(nodes => nodes.map(node => node.getAttribute('viewBox')));
    for(const box of viewBoxes){
      const parts = box.split(' ').map(Number);
      assert.ok(parts[2] > parts[3], '图纸应为横向: ' + box);
    }
    await page.locator('[data-filter="all"]').click();
    assert.ok(await page.locator('.change').count() > 2);
    await page.locator('.change').last().click();
    await page.locator('[data-filter="focus"]').click();
    assert.equal(await page.locator('.change').count(), 2);
    assert.doesNotMatch(await page.locator('#evidenceWrap').innerText(), /LC\s*1[\s\S]*LCI/);
    await page.locator('[data-filter="all"]').click();
    await page.locator('.change').last().click();
    await page.locator('[data-action="report"]').click();
    assert.match(await page.locator('.report-body').innerText(), /藤桥别墅/);
    assert.match(await page.locator('.report-body').innerText(), /Windows\.Media\.Ocr/);
    assert.doesNotMatch(await page.locator('.report-body').innerText(), /云栖里/);
    await page.locator('[data-action="back-workspace"]').click();
    await page.locator('.compare-body').waitFor();
    assert.equal(await page.locator('.change').count(), 2);
    assert.equal(await page.locator('[data-filter="focus"]').getAttribute('aria-pressed'), 'true');
    await page.context().setOffline(true);
    assert.equal(await page.locator('.change').count(), 2);
    await page.locator('.change').nth(1).click();
    await page.context().setOffline(false);
    const staticChangeId = await page.locator('.change').first().getAttribute('data-change-id');
    await page.locator('.change').first().click();
    assert.equal(await page.locator('.pane-body g.hl rect').count(), 2);
    await page.keyboard.press('c');
    assert.match(await page.locator('.change').first().locator('.change-status').innerText(), /确认/);
    await page.locator('[data-action="start"]').click();
    await page.getByRole('heading', { name: '图纸交付预检' }).waitFor();
    assert.match(await page.locator('body').innerText(), /对照版本[\s\S]*核验图纸包/);
    assert.match(await page.locator('body').innerText(), /静态演示/);

    await page.locator('[data-action="start-version"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="v1"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="v2"]').click();
    assert.equal(await page.locator('[data-action="begin-version"]').isDisabled(), true);
    await page.locator('[data-action="use-demo"][data-slot="v1"]').last().click();
    await page.locator('[data-action="use-demo"][data-slot="v2"]').last().click();
    assert.equal(await page.locator('[data-action="begin-version"]').isEnabled(), true);
    await page.locator('[data-action="begin-version"]').click();
    await page.locator('.compare-body').waitFor({ timeout: 8000 });
    assert.match(await page.locator('.scope').innerText(), /仅检查文字，不检查图形/);
    assert.equal(await page.locator('.change').count(), 6);
    await page.locator('.change[data-change-id="c1"]').click();
    await page.keyboard.press('c');
    assert.match(await page.locator('.change[data-change-id="c1"] .change-status').innerText(), /确认/);

    await page.locator('[data-action="report"]').click();
    assert.match(await page.locator('.report-title').innerText(), /图纸文本变更清单/);
    const versionDownload = page.waitForEvent('download');
    await page.locator('[data-action="export"]').click();
    const download = await versionDownload;
    assert.match(download.suggestedFilename(), /\.xlsx$/);
    const downloadPath = await download.path();
    const bytes = fs.readFileSync(downloadPath);
    assert.equal(bytes.subarray(0, 4).toString('hex'), '504b0304');

    await page.reload();
    await page.locator('.compare-body').waitFor();
    const persistedChange = page.locator('.change[data-change-id="'+staticChangeId+'"]');
    await persistedChange.click();
    assert.match(await persistedChange.locator('.change-status').innerText(), /确认/);

    await page.locator('[data-action="start"]').click();
    await page.locator('[data-action="metrics"]').click();
    assert.match(await page.locator('.metric-big').innerText(), /未评测/);
    await page.locator('#metricsPicker').setInputFiles({
      name: 'metrics.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        module: 'version_compare',
        eval_samples: 8,
        eval_scope: 'pilot_fixture',
        eval_date: '2026-11-28'
      }))
    });
    await page.waitForFunction(() => document.querySelector('.metric-big')?.textContent.includes('已载入'));
    assert.match(await page.locator('.metric-big').innerText(), /已载入/);
    assert.match(await page.locator('.metric-table').innerText(), /pilot_fixture/);
    await page.locator('#overlayClose').click();

    await page.locator('[data-action="start-version"]').click();
    await page.locator('[data-action="begin-version"]').click();
    await page.locator('.compare-body').waitFor({ timeout: 8000 });
    await page.locator('[data-action="menu"]').click();
    await page.locator('[data-action="overlay-settings"]').click();
    await page.locator('#ignorePage').fill('2');
    await page.locator('#ignoreX').fill('80');
    await page.locator('#ignoreY').fill('0');
    await page.locator('#ignoreW').fill('300');
    await page.locator('#ignoreH').fill('120');
    await page.locator('[data-action="add-ignore-region"]').click();
    assert.match(await page.locator('.settings-stack').innerText(), /P2 · 80,0 · 300×120/);
    await page.locator('#rulePicker').setInputFiles({
      name: 'rules.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        template_id: 'pilot-template',
        display_name: '试点规则模板',
        fuzzy_threshold: 0.9,
        required_fields: ['drawing_no', 'drawing_name']
      }))
    });
    await page.waitForFunction(() => document.querySelector('.settings-stack')?.textContent.includes('试点规则模板'));
    await page.locator('#overlayClose').click();
    await page.locator('[data-action="start"]').click();

    await page.locator('[data-action="start-version"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="v1"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="v2"]').click();
    let chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.vfile-actions [data-action="pick"][data-slot="v1"]').click();
    let chooser = await chooserPromise;
    await chooser.setFiles({ name: '旧版.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdfAsset(['建施-03', '二层平面图', '书房', 'B', '2026.10'])) });
    chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.vfile-actions [data-action="pick"][data-slot="v2"]').click();
    chooser = await chooserPromise;
    await chooser.setFiles({ name: '新版.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdfAsset(['建施-03', '二层平面图', '老人房', 'B', '2026.10'])) });
    await page.locator('[data-action="begin-version"]').click();
    await page.locator('.compare-body').waitFor();
    assert.match(await page.locator('.change').first().innerText(), /书房[\s\S]*老人房/);

    await page.locator('[data-action="start"]').click();
    await page.locator('[data-action="start-package"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="expected"]').click();
    await page.locator('[data-action="clear-slot"][data-slot="pkg"]').click();
    chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.pkg-drop-actions [data-action="pick-manifest-pdf"]').click();
    chooser = await chooserPromise;
    await chooser.setFiles({
      name: '云栖里二期_交图单.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(pdfAsset([
        '云栖里二期住宅 · 交图单',
        '图纸目录',
        '建施-01',
        '总平面图',
        'B',
        '2026.10',
        '建施-02',
        '一层平面图',
        'B',
        '2026.10'
      ]))
    });
    await page.waitForFunction(() => document.querySelector('[data-action="preview-manifest"]'));
    assert.match(await page.locator('.pkg-file').first().innerText(), /PDF 交图单 · 2 行已识别/);
    await page.locator('[data-action="preview-manifest"]').click();
    assert.match(await page.locator('.overlay-sheet').innerText(), /建施-02[\s\S]*一层平面图/);
    await page.locator('#overlayClose').click();
    chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.pkg-drop-actions [data-action="pick"][data-slot="pkg"]').click();
    chooser = await chooserPromise;
    await chooser.setFiles({
      name: '图纸包.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(makeZip([
        { name: '建施-01.pdf', bytes: pdfAsset(['建施-01', '总平面图', 'B', '2026.10']) },
        { name: '建施-02.pdf', bytes: pdfAsset(['建施-02', '一层平面图', 'B', '2026.10']) }
      ]))
    });
    await page.locator('[data-action="begin-package"]').click();
    await page.locator('.pkg').waitFor();
    assert.match(await page.locator('.pkg-boundary').first().innerText(), /缺失依据清单/);
    assert.match(await page.locator('.summary').innerText(), /应有\s*2[\s\S]*实收\s*2[\s\S]*匹配\s*2/);

    await page.locator('[data-action="report"]').click();
    assert.match(await page.locator('.report-title').innerText(), /图纸包交包核验报告/);
    assert.match(await page.locator('.scope-copy').innerText(), /仅核对清单、图纸与图签/);

    await page.locator('[data-action="back-workspace"]').click();
    await page.locator('[data-action="start"]').click();
    await page.locator('[data-action="start-package"]').click();
    await page.locator('[data-action="set-mode"][data-mode="self"]').click();
    assert.equal(await page.locator('[data-action="begin-package"]').isEnabled(), true);
    await page.locator('[data-action="begin-package"]').click();
    await page.locator('.pkg').waitFor();
    assert.match(await page.locator('.pkg-boundary').first().innerText(), /未提供清单，不判缺图/);

    const failurePage = await browser.newPage();
    await failurePage.route('**/demo/tengqiao/case.js', route => route.abort());
    await failurePage.goto('http://127.0.0.1:'+port+'/');
    await failurePage.getByText('静态案例无法加载', { exact: true }).waitFor();
    await failurePage.close();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
