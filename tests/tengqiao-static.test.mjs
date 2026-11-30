import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadEngine } from './helpers/load-engine.mjs';

const root = path.resolve(import.meta.dirname, '..');
const casePath = path.join(root, 'design', 'design5', 'demo', 'tengqiao', 'case.js');
const source = fs.readFileSync(casePath, 'utf8');
const payloadText = source.slice(source.indexOf('=') + 1).trim();
const payload = JSON.parse(payloadText.endsWith(';') ? payloadText.slice(0, -1) : payloadText);
const engine = loadEngine();

function pageFromData(pageData) {
  const page = {
    page_id: 'static-page-1',
    page_number: 1,
    width: pageData.width,
    height: pageData.height,
    rotation: 0,
    read_status: 'unreadable',
    text_blocks: []
  };
  engine.context.__staticPage = page;
  engine.context.__staticOcr = {
    width: pageData.ocr_width,
    height: pageData.ocr_height,
    rotation: 0,
    lines: pageData.lines
  };
  engine.eval('applyServiceOcrPage(globalThis.__staticPage,globalThis.__staticOcr)');
  return JSON.parse(JSON.stringify(page));
}

function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

test('藤桥别墅静态案例保留真实 PDF 哈希和横向 OCR 页面', () => {
  assert.equal(payload.project_name, '藤桥别墅');
  assert.equal(payload.ocr.engine, 'Windows.Media.Ocr');
  assert.equal(payload.ocr.dpi, 300);
  for (const key of ['v1', 'v2']) {
    const file = payload.files[key];
    assert.equal(file.sha256, digest(path.join(root, 'design', 'design5', 'demo', 'tengqiao', key + '.pdf')));
    assert.equal(file.pages.length, 1);
    assert.ok(file.pages[0].width > file.pages[0].height);
    assert.ok(file.pages[0].lines.length > 0);
  }
});

test('藤桥别墅静态 OCR 包含两项重点文字变化', () => {
  const v1 = payload.files.v1.pages[0].lines.map(line => line.text).join('').replaceAll(' ','');
  const v2 = payload.files.v2.pages[0].lines.map(line => line.text).join('').replaceAll(' ','');
  assert.match(v1, /底层平面图/);
  assert.match(v1, /卧室/);
  assert.match(v2, /一层平面图/);
  assert.match(v2, /书房/);
  assert.deepEqual(payload.focus_rules, [
    { old_text: '底层平面图', new_text: '一层平面图' },
    { old_text: '卧室', new_text: '书房' }
  ]);
});
