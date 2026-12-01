import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const webRoot = path.join(root, 'design', 'design5');
const playwrightPath = process.env.PLAYWRIGHT_MODULE || 'C:/Users/XJRL/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(root, '.browsers');

function startServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if(url.pathname.startsWith('/api/')){
      response.writeHead(404);
      response.end('not found');
      return;
    }
    const relative = url.pathname === '/' || url.pathname === '/app-v4' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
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

async function waitForImageRequestsToSettle(page, requests, quietMs = 2000, maxMs = 10000){
  const started = Date.now();
  let lastCount = -1;
  let lastChange = Date.now();
  while(Date.now() - started < maxMs){
    await page.waitForTimeout(100);
    if(requests.length !== lastCount){
      lastCount = requests.length;
      lastChange = Date.now();
    }else if(Date.now() - lastChange >= quietMs){
      return;
    }
  }
}

test('R2 version entry remains stable across repeated navigation and responsive layouts', { timeout: 120000 }, async () => {
  const server = await startServer();
  const base = 'http://127.0.0.1:' + server.address().port;
  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const imageRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if(message.type() === 'error'){ errors.push(message.text()); } });
  page.on('request', request => { const requestPath = new URL(request.url()).pathname.toLowerCase(); if(requestPath.endsWith('.jpg') || requestPath.endsWith('.jpeg')){ imageRequests.push(request.url()); } });

  async function assertFocusState(label){
    await page.locator('.compare-body').waitFor();
    assert.equal(await page.locator('.focus-tab').count(), 2, label + ' 应显示两张重点卡片');
    if(await page.locator('.focus-tabs').count()){ assert.equal(await page.locator('.focus-tab').count(), 2, label + ' 应只显示两项重点'); }
    assert.equal(await page.locator('.focus-tab[aria-selected=true]').count(), 1, label + ' 只能有一个激活重点');
    const active = await page.locator('.focus-tab[aria-selected=true]').innerText();
    assert.ok(active.includes('房间名称') && active.includes('卧室') && active.includes('书房'), label + ' 默认应激活卧室到书房');
    const cardsText = (await page.locator('.focus-tab').allInnerTexts()).join(' ');
    assert.ok(cardsText.includes('平面图名称') && cardsText.includes('底层平面图') && cardsText.includes('一层平面图'), label + ' 应始终显示平面图名称变化');
    const evidence = (await page.locator('#inspectionBench').innerText()).replace(/\s+/g,'');
    assert.ok(evidence.includes('卧室') && evidence.includes('书房'), label + ' 证据应显示房间变化');
    assert.ok(!evidence.includes('LC1') && !evidence.includes('LCI'), label + ' 证据不得残留原始 OCR 候选');
  }

  try {
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await assertFocusState('冷启动');
    assert.equal(await page.locator('#inspectionBench').isVisible(), true);
    await waitForImageRequestsToSettle(page, imageRequests);
    const initialNodes = await page.locator('body *').count();
    let initialImages = imageRequests.length;
    assert.ok(initialImages >= 2);
    for(let warmup = 0; warmup < 5; warmup++){
      await page.locator('[data-action=start]').click();
      await page.locator('[data-action=recent]').click();
      await page.locator('#inspectionBench').waitFor();
    }
    await waitForImageRequestsToSettle(page, imageRequests);
    initialImages = imageRequests.length;
    await page.locator('.focus-tab').nth(0).click();
    let evidenceText = (await page.locator('#inspectionBench').innerText()).replace(/\s+/g,'');
    assert.ok(evidenceText.includes('底层平面图') && evidenceText.includes('一层平面图'));
    assert.equal(await page.locator('.pane-body g.hl rect').count(), 2);
    await page.locator('.focus-tab').nth(1).click();
    evidenceText = (await page.locator('#inspectionBench').innerText()).replace(/\s+/g,'');
    assert.ok(evidenceText.includes('卧室') && evidenceText.includes('书房'));
    assert.equal(imageRequests.length, initialImages, '切换重点不得重新请求页面图片');

    for(let index = 0; index < 30; index++){
      await page.locator('[data-action=start]').click();
      await page.getByRole('heading', { name: '图纸交付预检' }).waitFor();
      await page.locator('[data-action=recent]').click();
      await assertFocusState('第 ' + (index + 1) + ' 次重新进入');
    }
    assert.equal(imageRequests.length, initialImages, '重复进入不得重复请求页面图片');
    const repeatedNodes = await page.locator('body *').count();
    assert.ok(Math.abs(repeatedNodes - initialNodes) <= 5, '重复进入后 DOM 节点不得持续增长');

    await assertFocusState('重复进入后保持重点');

    for(let index = 0; index < 10; index++){
      await page.locator('[data-action=report]').click();
      await page.locator('[data-action=back-workspace]').click();
      await assertFocusState('第 ' + (index + 1) + ' 次报告返回');
    }

    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await assertFocusState('pageshow 恢复');

    for(let index = 0; index < 3; index++){
      await page.reload({ waitUntil: 'networkidle' });
      await assertFocusState('第 ' + (index + 1) + ' 次刷新');
    }

    for(const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 1024, height: 768 }]){
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await assertFocusState(viewport.width + 'px 响应式');
      const metrics = await page.evaluate(() => ({
        width: window.innerWidth,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        cards: Array.from(document.querySelectorAll('.focus-tab')).map(card => {
          const rect = card.getBoundingClientRect();
          const values = card.querySelector('.focus-tab-values');
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, clipped: values.scrollWidth > values.clientWidth + 1 };
        })
      }));
      assert.ok(metrics.overflow <= 1, viewport.width + 'px 不得出现页面级横向滚动');
      assert.equal(metrics.cards.length, 2);
      for(const card of metrics.cards){
        assert.ok(card.left >= 0 && card.right <= metrics.width + 1, viewport.width + 'px 重点卡片不得越界');
        assert.ok(card.bottom - card.top >= 30, viewport.width + 'px 重点卡片不得被压扁');
        assert.equal(card.clipped, false, viewport.width + 'px 重点文字不得截断');
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(80);
    await waitForImageRequestsToSettle(page, imageRequests);
    const imagesBeforeToggle = imageRequests.length;
    for(let index = 0; index < 50; index++){
      await page.locator('.focus-tab').nth(index % 2).click();
    }
    assert.equal(imageRequests.length, imagesBeforeToggle, '切换重点不得重复请求页面图片');
    const transitionMs = await page.evaluate(async () => {
      const cards = Array.from(document.querySelectorAll('.focus-tab'));
      const start = performance.now();
      cards[0].click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => requestAnimationFrame(resolve));
      return performance.now() - start;
    });
    assert.ok(transitionMs < 100, '重点切换两个动画帧内应完成，实际 ' + transitionMs + 'ms');

    const beforeKeyboard = await page.locator('.focus-tab[aria-selected=true]').innerText();
    await page.keyboard.press('j');
    const afterJ = await page.locator('.focus-tab[aria-selected=true]').innerText();
    await page.keyboard.press('k');
    const afterK = await page.locator('.focus-tab[aria-selected=true]').innerText();
    assert.notEqual(afterJ, beforeKeyboard);
    assert.equal(afterK, beforeKeyboard);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const transitionDuration = await page.locator('.focus-tab').first().evaluate(node => getComputedStyle(node).transitionDuration);
    assert.ok(transitionDuration === '0s' || transitionDuration === '0.01ms', '减少动态效果时不得播放过渡动画');
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    const heapBefore = await page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0);
    const nodesBefore = await page.locator('body *').count();
    await waitForImageRequestsToSettle(page, imageRequests);
    for(let index = 0; index < 30; index++){
      await page.locator('[data-action=start]').click();
      await page.locator('[data-action=recent]').click();
      await page.locator('.compare-body').waitFor();
    }
    await assertFocusState('内存稳定性循环');
    const heapAfter = await page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0);
    const nodesAfter = await page.locator('body *').count();
    assert.ok(Math.abs(nodesAfter - nodesBefore) <= 5, '连续返回不得造成 DOM 节点持续增长');
    if(heapBefore && heapAfter){ assert.ok(heapAfter - heapBefore < 10 * 1024 * 1024, '连续返回内存增长不得超过 10MB'); }

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
