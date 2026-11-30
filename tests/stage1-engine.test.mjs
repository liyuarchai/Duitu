import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEngine, makePdf, textPdfAsset } from './helpers/load-engine.mjs';

const engine = loadEngine();

test('图号、版本与日期按产品规则归一化且保留日期精度', () => {
  const values = engine.eval(`({
    n1: normalizeDrawingNo('建施 1'),
    n2: normalizeDrawingNo('建施01'),
    n3: normalizeDrawingNo('建 施 ０４'),
    r1: normalizeRevision('Rev.A'),
    r2: normalizeRevision('第1版'),
    d1: normalizeDate('2024.5'),
    d2: normalizeDate('2024/05/01'),
    d3: normalizeDate('2024年')
  })`);
  assert.equal(values.n1, '建施-01');
  assert.equal(values.n2, '建施-01');
  assert.equal(values.n3, '建施-04');
  assert.equal(values.r1, 'A');
  assert.equal(values.r2, '1');
  assert.deepEqual(JSON.parse(JSON.stringify(values.d1)), { value: '2024-05-01', precision: 'month', raw: '2024.5' });
  assert.deepEqual(JSON.parse(JSON.stringify(values.d2)), { value: '2024-05-01', precision: 'day', raw: '2024/05/01' });
  assert.equal(values.d3.precision, 'year');
});

test('稳定 ID 不依赖运行次数且输入变化会产生新 ID', () => {
  const result = engine.eval(`({
    a: stableId('finding', ['PKG-001', '建施-07', 'missing']),
    b: stableId('finding', ['PKG-001', '建施-07', 'missing']),
    c: stableId('finding', ['PKG-001', '建施-08', 'missing'])
  })`);
  assert.match(result.a, /^finding_[0-9a-f]{16}$/);
  assert.equal(result.a, result.b);
  assert.notEqual(result.a, result.c);
});

test('SHA-256 使用文件实际字节计算', async () => {
  const hash = await engine.eval(`sha256Hex(new TextEncoder().encode('abc'))`);
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('文件校验拒绝空文件、伪造 PDF 和加密 PDF', async () => {
  const empty = await engine.eval(`validateLocalFile({name:'empty.pdf',bytes:new Uint8Array()}, 'pdf')`);
  assert.equal(empty.code, 'empty');
  assert.equal(empty.message, '文件内容为空。');

  const forged = await engine.eval(`validateLocalFile({name:'fake.pdf',bytes:new TextEncoder().encode('not a pdf')}, 'pdf')`);
  assert.equal(forged.code, 'format');
  assert.equal(forged.message, '当前仅支持 PDF。');

  const encrypted = await engine.eval(`validateLocalFile({
    name:'locked.pdf',
    bytes:new TextEncoder().encode('%PDF-1.7\\n1 0 obj << /Encrypt 5 0 R >> endobj')
  }, 'pdf')`);
  assert.equal(encrypted.code, 'encrypted');
  assert.equal(encrypted.message, '文件已加密，请解除密码后重试。');
});

test('PDF 文字层提取页码、bbox 和图签字段', async () => {
  const asset = textPdfAsset('云栖里二期住宅\n建施 03\n二层平面图\nB\n2026.10');
  engine.context.__asset = asset;
  const result = await engine.eval(`extractPdf(globalThis.__asset)`);
  assert.equal(result.page_count, 1);
  assert.equal(result.pages[0].read_status, 'readable');
  assert.equal(result.pages[0].source, 'text');
  assert.ok(result.pages[0].text_blocks.length >= 5);
  assert.ok(result.pages[0].text_blocks.every(block => block.bbox.length === 4));
  const title = result.pages[0].title_block;
  assert.equal(title.drawing_no_normalized, '建施-03');
  assert.equal(title.revision_normalized, 'B');
  assert.equal(title.date_normalized, '2026-10-01');
  assert.equal(title.date_precision, 'month');
  assert.ok(title.bbox_map.drawing_no);
});

test('无文字层页面明确标为无法读取而不伪造字段', async () => {
  const bytes = makePdf({ pageTexts: ['ignored'], noText: true });
  engine.context.__emptyPdf = { name: 'scan.pdf', bytes };
  const result = await engine.eval(`extractPdf(globalThis.__emptyPdf)`);
  assert.equal(result.pages[0].read_status, 'unreadable');
  assert.equal(result.pages[0].source, 'none');
  assert.equal(result.pages[0].title_block.drawing_no_raw, null);
  assert.equal(result.pages[0].title_block.date_normalized, null);
});
