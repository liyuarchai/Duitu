import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const webRoot = path.join(root, 'design', 'design5');
const snapshotDir = path.join(root, 'tests', 'snapshots', 'r3');
const playwrightPath = process.env.PLAYWRIGHT_MODULE || 'C:/Users/XJRL/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(root, '.browsers');

function startServer(){
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if(url.pathname.startsWith('/api/')){
      response.writeHead(404);
      response.end('not found');
      return;
    }
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const target = path.resolve(webRoot, relative);
    if(target !== webRoot && !target.startsWith(webRoot + path.sep)){
      response.writeHead(403);
      response.end('forbidden');
      return;
    }
    try{
      const data = fs.readFileSync(target);
      const type = target.endsWith('.html') ? 'text/html; charset=utf-8' : target.endsWith('.js') ? 'text/javascript; charset=utf-8' : target.endsWith('.jpg') ? 'image/jpeg' : 'application/octet-stream';
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      response.end(data);
    }catch{
      response.writeHead(404);
      response.end('not found');
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function watchPage(page, state){
  page.on('pageerror', error => state.errors.push(error.message));
  page.on('console', message => { if(message.type() === 'error'){ state.errors.push(message.text()); } });
  page.on('requestfailed', request => state.failedRequests.push(request.url()));
  page.on('response', response => { if(response.status() >= 400){ state.badResponses.push(response.status()+' '+response.url()); } });
  page.on('request', request => {
    const requestPath = new URL(request.url()).pathname.toLowerCase();
    if(requestPath.endsWith('.jpg') || requestPath.endsWith('.jpeg')){ state.imageRequests.push(request.url()); }
  });
}

async function nextFrames(page, count = 2){
  await page.evaluate(async frames => {
    for(let index = 0; index < frames; index++){
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }, count);
}

async function waitForImageRequestsToSettle(page, state, quietMs = 500, maxMs = 5000){
  const started = Date.now();
  let lastCount = -1;
  let lastChange = Date.now();
  while(Date.now() - started < maxMs){
    await page.waitForTimeout(100);
    if(state.imageRequests.length !== lastCount){
      lastCount = state.imageRequests.length;
      lastChange = Date.now();
    }else if(Date.now() - lastChange >= quietMs){
      return;
    }
  }
}

test('R3 统一检查台满足结构、复核、持久化、诊断与响应式验收', { timeout: 180000 }, async () => {
  const server = await startServer();
  const base = 'http://127.0.0.1:' + server.address().port;
  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  const browser = await chromium.launch({ headless: true, args: ['--enable-precise-memory-info'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const observed = { errors: [], failedRequests: [], badResponses: [], imageRequests: [] };
  watchPage(page, observed);
  await page.addInitScript(() => {
    window.__r3Cls = 0;
    try{
      new PerformanceObserver(list => {
        for(const entry of list.getEntries()){
          if(!entry.hadRecentInput){ window.__r3Cls += entry.value; }
        }
      }).observe({ type: 'layout-shift', buffered: true });
    }catch(error){}
  });

  async function waitCompare(){
    await page.locator('.workbench').waitFor();
    await page.locator('#inspectionBench').waitFor();
    await nextFrames(page);
  }
  async function benchStatus(){
    return page.locator('.bench-status .status').innerText();
  }
  async function storedStatus(id){
    return page.evaluate(changeId => {
      const data = JSON.parse(localStorage.getItem('drawcheck.tengqiao.v1') || '{}');
      return data.changes && data.changes[changeId] ? data.changes[changeId].status : null;
    }, id);
  }
  async function openMore(){
    await page.locator('.bench-actions [data-action=toggle-more]').click();
    await page.locator('.bench-more-menu').waitFor();
  }
  try{
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await waitCompare();
    assert.equal(await page.locator('#focusStrip').count(), 0, '顶部独立重点变化条必须移除');
    assert.equal(await page.locator('.rail, #changeList, #evidenceWrap').count(), 0, '右侧常驻变化栏及旧证据区必须移除');
    assert.equal(await page.locator('.focus-tab').count(), 2, '两项重点必须始终同时在检查台');
    assert.equal(await page.locator('.focus-tab:visible').count(), 2);
    assert.deepEqual(await page.locator('.bench-actions > .btn, .bench-more-wrap > .btn').allInnerTexts(), ['确认差异','备注','更多']);
    assert.equal(await page.locator('.bench-actions [data-status=false_positive]').count(), 0);
    assert.equal(await page.locator('.bench-actions [data-status=ignored]').count(), 0);
    assert.equal(await page.locator('.bench-actions [data-status=pending]').count(), 0);
    assert.equal(await page.locator('.bench-status').evaluate(node => node.tagName), 'SPAN');
    assert.match(await page.locator('.bench-meta').innerText(), /待复核\s*2\s*\/\s*2/);
    const benchBox = await page.locator('#inspectionBench').boundingBox();
    const panesBox = await page.locator('#panes').boundingBox();
    assert.ok(benchBox.y >= panesBox.y + panesBox.height - 1, '检查台必须位于图纸下方');
    const crops = await page.locator('.bench-evidence .crop-frame').evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }));
    assert.equal(crops.length, 2);
    for(const crop of crops){ assert.ok(crop.width >= 220 && crop.height >= 130); }
    const stablePaneTop = (await page.locator('#panes').boundingBox()).y;
    const stableBenchHeight = (await page.locator('#inspectionBench').boundingBox()).height;
    await page.locator('.focus-tab').first().click();
    await nextFrames(page);
    assert.match(await page.locator('#inspectionBench').innerText(), /底层平面图[\s\S]*一层平面图/);
    await page.locator('.focus-tab').nth(1).click();
    await nextFrames(page);
    assert.match(await page.locator('#inspectionBench').innerText(), /卧室[\s\S]*书房/);
    assert.ok(Math.abs((await page.locator('#panes').boundingBox()).y - stablePaneTop) <= 1);
    assert.ok(Math.abs((await page.locator('#inspectionBench').boundingBox()).height - stableBenchHeight) <= 2);
    const activeId = await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id');
    await page.locator('.bench-actions [data-status=confirmed]').click();
    await nextFrames(page);
    assert.equal(await benchStatus(), '已确认');
    assert.match(await page.locator('.bench-meta').innerText(), /待复核\s*1\s*\/\s*2/);
    assert.equal(await storedStatus(activeId), 'confirmed');
    assert.match(await page.locator('.undo-toast').innerText(), /撤销/);
    await page.locator('.undo-toast [data-action=undo-review]').click();
    await nextFrames(page);
    assert.equal(await benchStatus(), '待复核');
    assert.match(await page.locator('.bench-meta').innerText(), /待复核\s*2\s*\/\s*2/);
    assert.equal(await storedStatus(activeId), 'pending');
    await page.locator('.bench-actions [data-status=confirmed]').click();
    await nextFrames(page);
    await openMore();
    assert.deepEqual(await page.locator('.bench-more-menu button').allInnerTexts(), ['恢复待复核']);
    await page.locator('.bench-more-menu [data-status=pending]').click();
    await nextFrames(page);
    await openMore();
    assert.deepEqual(await page.locator('.bench-more-menu button').allInnerTexts(), ['误报','忽略']);
    await page.locator('.bench-more-menu [data-status=false_positive]').click();
    await nextFrames(page);
    assert.equal(await benchStatus(), '已误报');
    assert.equal(await storedStatus(activeId), 'false_positive');
    await openMore();
    await page.locator('.bench-more-menu [data-status=pending]').click();
    await nextFrames(page);
    await openMore();
    await page.locator('.bench-more-menu [data-status=ignored]').click();
    await nextFrames(page);
    assert.equal(await benchStatus(), '已忽略');
    assert.equal(await storedStatus(activeId), 'ignored');
    await openMore();
    await page.locator('.bench-more-menu [data-status=pending]').click();
    await nextFrames(page);
    await page.locator('.bench-actions [data-action=toggle-note]').click();
    await page.locator('#noteField').fill('已人工核对文字变化');
    await page.locator('[data-action=save-note]').click();
    await nextFrames(page);
    const storedNote = await page.evaluate(changeId => {
      const data = JSON.parse(localStorage.getItem('drawcheck.tengqiao.v1') || '{}');
      return data.changes[changeId].note;
    }, activeId);
    assert.equal(storedNote, '已人工核对文字变化');
    await page.locator('.bench-actions [data-status=confirmed]').click();
    await nextFrames(page);
    await page.locator('[data-action=report]').click();
    assert.match(await page.locator('.review-grid').innerText(), /确认\s*1[\s\S]*待复核\s*1/);
    await page.locator('[data-action=back-workspace]').click();
    await waitCompare();
    assert.equal(await benchStatus(), '已确认');
    await page.reload({ waitUntil: 'networkidle' });
    await waitCompare();
    assert.equal(await benchStatus(), '已确认');
    assert.match(await page.locator('.bench-meta').innerText(), /待复核\s*1\s*\/\s*2/);
    const selectedBeforeDrawer = await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id');
    const pendingBeforeDrawer = (await page.locator('.bench-meta').innerText()).replace(/\s+/g,'');
    const paneBoxBeforeDrawer = await page.locator('#panes').boundingBox();
    const rawTriggerText = await page.locator('[data-action=open-diagnostics]').innerText();
    assert.match(rawTriggerText, /原始候选\s*\d+/);
    await page.locator('[data-action=open-diagnostics]').click();
    await page.locator('#diagnosticDrawer').waitFor();
    assert.equal(await page.locator('#diagnosticDrawer').getAttribute('role'), 'dialog');
    assert.match(await page.locator('.diagnostic-copy').innerText(), /识别候选，不属于业务结论/);
    assert.match(await page.locator('.diagnostic-copy').innerText(), /不计入待复核/);
    assert.ok(await page.locator('.diagnostic-item').count() > 0);
    assert.equal(await page.locator('#diagnosticDrawer [data-action=review]').count(), 0);
    assert.equal(await page.locator('#diagnosticDrawer [data-action=save-note]').count(), 0);
    assert.equal(await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id'), selectedBeforeDrawer);
    assert.equal((await page.locator('.bench-meta').innerText()).replace(/\s+/g,''), pendingBeforeDrawer);
    const paneBoxDuringDrawer = await page.locator('#panes').boundingBox();
    assert.ok(Math.abs(paneBoxDuringDrawer.width - paneBoxBeforeDrawer.width) < 0.5);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'open-diagnostics');

    for(const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 1024, height: 768 }]){
      await page.setViewportSize(viewport);
      await nextFrames(page);
      const layout = await page.evaluate(() => {
        const within = node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= -1 && rect.right <= window.innerWidth + 1 && rect.top >= -1 && rect.bottom <= window.innerHeight + 1;
        };
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          tabs: Array.from(document.querySelectorAll('.focus-tab')).map(within),
          actions: Array.from(document.querySelectorAll('.bench-actions button')).map(within),
          statusVisible: within(document.querySelector('.bench-status')),
          benchVisible: within(document.querySelector('#inspectionBench'))
        };
      });
      assert.ok(layout.overflow <= 1, viewport.width + 'px 不得出现页面级横向滚动');
      assert.ok(layout.tabs.every(Boolean), viewport.width + 'px 两项重点不得越界');
      assert.ok(layout.actions.every(Boolean), viewport.width + 'px 操作不得越界');
      assert.equal(layout.statusVisible, true);
      assert.equal(layout.benchVisible, true);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-action=start]').click();
    await page.getByRole('heading', { name: '图纸交付预检' }).waitFor();
    const entryStarted = Date.now();
    await page.locator('[data-action=recent]').click();
    await page.locator('#inspectionBench').waitFor();
    const entryElapsed = Date.now() - entryStarted;
    assert.ok(entryElapsed <= 300, '已加载页面进入检查台耗时 '+entryElapsed+'ms');
    const imagesBeforeSwitch = observed.imageRequests.length;
    const startedSwitch = Date.now();
    for(let index = 0; index < 50; index++){
      await page.locator('.focus-tab').nth(index % 2).click();
    }
    assert.equal(observed.imageRequests.length, imagesBeforeSwitch, '连续切换重点不得重复请求图片');
    assert.ok(Date.now() - startedSwitch < 5000);
    const frameTiming = await page.evaluate(async () => {
      const tabs = Array.from(document.querySelectorAll('.focus-tab'));
      const started = performance.now();
      tabs[0].click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => requestAnimationFrame(resolve));
      return performance.now() - started;
    });
    assert.ok(frameTiming < 100, '点击重点两个动画帧内应完成，实际 '+frameTiming+'ms');
    await page.locator('.focus-tab[aria-selected=true]').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'review');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('focus-tab')), true);
    const beforeJ = await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id');
    await page.keyboard.press('j');
    const afterJ = await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id');
    await page.keyboard.press('k');
    assert.notEqual(afterJ, beforeJ);
    assert.equal(await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id'), beforeJ);
    await page.locator('.focus-tab').nth(1).focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id'), await page.locator('.focus-tab').nth(1).getAttribute('data-change-id'));
    await page.locator('.focus-tab').nth(0).focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('.focus-tab[aria-selected=true]').getAttribute('data-change-id'), await page.locator('.focus-tab').nth(0).getAttribute('data-change-id'));
    await openMore();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.bench-more-menu').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'toggle-more');
    assert.equal(await page.locator('[role=tab]').count(), 2);
    assert.equal(await page.locator('[role=tabpanel]').count(), 1);
    assert.equal(await page.locator('.bench-status [role=status]').count(), 1);
    const normalDuration = await page.locator('.focus-tab').first().evaluate(node => getComputedStyle(node).transitionDuration);
    assert.ok(normalDuration.split(',').every(value => value.trim() === '0.14s'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reducedDuration = await page.locator('.focus-tab').first().evaluate(node => getComputedStyle(node).transitionDuration);
    assert.ok(reducedDuration.split(',').every(value => value.trim() === '0s'));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await waitForImageRequestsToSettle(page, observed);
    const heapBefore = await page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0);
    const nodesBefore = await page.locator('body *').count();
    const imagesBeforeMemory = observed.imageRequests.length;
    for(let index = 0; index < 30; index++){
      await page.locator('[data-action=start]').click();
      await page.locator('[data-action=recent]').click();
      await page.locator('#inspectionBench').waitFor();
    }
    const heapAfter = await page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0);
    const nodesAfter = await page.locator('body *').count();
    assert.ok(heapBefore > 0 && heapAfter > 0);
    assert.ok(heapAfter - heapBefore < 10 * 1024 * 1024, '连续进入返回内存净增长不得超过 10MB');
    assert.ok(Math.abs(nodesAfter - nodesBefore) <= 5, 'DOM 节点不得随重复操作增长');
    assert.equal(observed.imageRequests.length, imagesBeforeMemory, '重复进入不得新增图片请求');
    const cls = await page.evaluate(() => window.__r3Cls || 0);
    assert.ok(cls < 0.01, 'CLS 必须小于 0.01，实际 '+cls);
    assert.deepEqual(observed.errors, [], '不得出现控制台错误或页面异常');
    assert.deepEqual(observed.failedRequests, [], '不得出现失败请求');
    assert.deepEqual(observed.badResponses, [], '不得出现 404 或其他错误响应');
    const snapshots = [
      { name: 'r3-1440x900.png', viewport: { width: 1440, height: 900 }, scale: 1 },
      { name: 'r3-1280x800.png', viewport: { width: 1280, height: 800 }, scale: 1 },
      { name: 'r3-1024x768.png', viewport: { width: 1024, height: 768 }, scale: 1 },
      { name: 'r3-1024css-125pct.png', viewport: { width: 1024, height: 640 }, scale: 1.25 }
    ];
    for(const shot of snapshots){
      const shotPage = await browser.newPage({ viewport: shot.viewport, deviceScaleFactor: shot.scale });
      const shotObserved = { errors: [], failedRequests: [], badResponses: [], imageRequests: [] };
      watchPage(shotPage, shotObserved);
      await shotPage.goto(base + '/', { waitUntil: 'networkidle' });
      await shotPage.locator('#inspectionBench').waitFor();
      await shotPage.evaluate(async () => { await document.fonts.ready; });
      await nextFrames(shotPage, 3);
      const actual = await shotPage.screenshot({ animations: 'disabled' });
      const expectedPath = path.join(snapshotDir, shot.name);
      if(process.env.R3_UPDATE_SNAPSHOTS === '1'){
        fs.mkdirSync(snapshotDir, { recursive: true });
        fs.writeFileSync(expectedPath, actual);
      }else{
        assert.ok(fs.existsSync(expectedPath), '缺少视觉快照：'+shot.name);
        assert.equal(actual.equals(fs.readFileSync(expectedPath)), true, '视觉快照不一致：'+shot.name);
      }
      assert.deepEqual(shotObserved.errors, []);
      assert.deepEqual(shotObserved.failedRequests, []);
      assert.deepEqual(shotObserved.badResponses, []);
      await shotPage.close();
    }
  }finally{
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('藤桥别墅真实交包示例可在纯静态服务器完成完整对账', { timeout: 30000 }, async () => {
  const server = await startServer();
  const base = 'http://127.0.0.1:' + server.address().port;
  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const badResponses = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if(message.type() === 'error'){ errors.push(message.text()); } });
  page.on('response', response => { if(response.status() >= 400){ badResponses.push(response.status()+' '+response.url()); } });
  try{
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.locator('[data-action=start]').click();
    await page.locator('[data-action=start-package]').click();
    await page.locator('[data-action=use-package-demo]').click();
    assert.match(await page.locator('.pkg-files').innerText(), /图纸目录-藤桥别墅\.xlsx[\s\S]*建筑施工图\.pdf/);
    assert.match(await page.locator('.pkg-demo-note').innerText(), /静态示例已内置/);
    assert.equal(await page.locator('[data-action=begin-package]').isDisabled(), false);
    await page.locator('[data-action=begin-package]').click();
    await page.locator('.pkg').waitFor({ timeout: 5000 });
    assert.match(await page.locator('.summary').innerText(), /应有\s*9[\s\S]*实收\s*9[\s\S]*匹配\s*9[\s\S]*异常\s*0[\s\S]*待复核\s*0/);
    assert.equal(await page.locator('.viewer-body image').count(), 1);
    await page.locator('[data-action=start]').click();
    await page.locator('[data-action=start-package]').click();
    await page.locator('[data-action=set-mode][data-mode=self]').click();
    await page.locator('[data-action=begin-package]').click();
    await page.locator('.pkg').waitFor({ timeout: 5000 });
    assert.match(await page.locator('.summary').innerText(), /目录\s*未使用[\s\S]*实收\s*9[\s\S]*异常\s*0[\s\S]*待复核\s*0/);
    assert.deepEqual(badResponses, []);
    assert.deepEqual(errors, []);
  }finally{
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('交包问题复核会更新状态、待复核数量和持久化数据', { timeout: 30000 }, async () => {
  const server = await startServer();
  const base = 'http://127.0.0.1:' + server.address().port;
  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if(message.type() === 'error'){ errors.push(message.text()); } });
  try{
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.evaluate(() => openPackage());
    await page.locator('.pkg').waitFor();
    const pending = page.locator('.summary .stat').nth(4).locator('.stat-value');
    const initialPending = Number(await pending.innerText());
    const issueId = await page.evaluate(() => selectedIssue().id);
    await page.locator('.pkg-ev [data-scope=issue][data-status=confirmed]').click();
    assert.equal(Number(await pending.innerText()), initialPending - 1);
    assert.match(await page.locator('.pkg-review-current').innerText(), /已确认/);
    assert.equal(await page.locator('.pkg-ev [data-scope=issue][data-status=confirmed]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(id => {
      const data = JSON.parse(localStorage.getItem('drawcheck.tengqiao.v1') || '{}');
      return data.issues[id].status;
    }, issueId), 'confirmed');
    await page.locator('.pkg-ev [data-scope=issue][data-status=ignored]').click();
    assert.match(await page.locator('.pkg-review-current').innerText(), /已忽略/);
    await page.locator('.pkg-ev [data-scope=issue][data-status=pending]').click();
    assert.equal(Number(await pending.innerText()), initialPending);
    assert.deepEqual(errors, []);
  }finally{
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
