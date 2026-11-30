import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEngine, makePdf } from './helpers/load-engine.mjs';

const engine = loadEngine();

function pageText(no, name, room = '书房', date = '2026.10') {
  return `云栖里二期住宅\n${no}\n${name}\n${room}\n${date}`;
}

async function compare(textsV1, textsV2) {
  engine.context.__v1 = { name: 'v1.pdf', bytes: makePdf({ pageTexts: textsV1 }) };
  engine.context.__v2 = { name: 'v2.pdf', bytes: makePdf({ pageTexts: textsV2 }) };
  return JSON.parse(JSON.stringify(await engine.eval(`(async function(){
    const a = await extractPdf(globalThis.__v1);
    const b = await extractPdf(globalThis.__v2);
    return compareVersionDocuments(a,b,{});
  })()`)));
}

test('页面重排后仍按图号匹配，而不是按页码硬配', async () => {
  const result = await compare(
    [
      pageText('建施-01', '总平面图'),
      pageText('建施-02', '一层平面图'),
      pageText('建施-03', '二层平面图')
    ],
    [
      pageText('建施-03', '二层平面图'),
      pageText('建施-01', '总平面图'),
      pageText('建施-02', '一层平面图')
    ]
  );
  assert.equal(result.counts.matched, 3);
  assert.ok(result.pairs.every(pair => pair.method === 'exact_drawing_no'));
  assert.equal(result.changes.length, 0);
});

test('生成文字修改并保留旧值、新值和两侧 bbox 证据', async () => {
  const result = await compare(
    [pageText('建施-03', '二层平面图', '书房')],
    [pageText('建施-03', '二层平面图', '老人房')]
  );
  assert.equal(result.changes.length, 1);
  const change = result.changes[0];
  assert.equal(change.type, 'modified');
  assert.equal(change.oldText, '书房');
  assert.equal(change.newText, '老人房');
  assert.ok(change.oldBox && change.newBox);
  assert.match(change.id, /^change_[0-9a-f]{16}$/);
});

test('纯图形变化不产生文字变化，无差异结果可明确表达', async () => {
  const pages = [pageText('建施-01', '总平面图')];
  const result = await compare(pages, pages);
  assert.equal(result.counts.matched, 1);
  assert.deepEqual(result.changes, []);
});

test('单侧页面记录为页面新增或删除，未匹配图号不改按页码确认', async () => {
  const result = await compare(
    [pageText('建施-01', '总平面图')],
    [pageText('建施-01', '总平面图'), pageText('建施-02', '一层平面图')]
  );
  assert.equal(result.counts.matched, 1);
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].type, 'page_added');

  const different = await compare(
    [pageText('建施-01', '总平面图')],
    [pageText('建施-09', '楼梯详图')]
  );
  assert.equal(different.counts.matched, 0);
  assert.deepEqual(different.changes.map(change => change.type).sort(), ['page_added', 'page_removed']);
});

test('两侧页面均无法读取时只记录无法读取，不伪造文字差异或页面缺失', async () => {
  engine.context.__v1 = { name: 'v1.pdf', bytes: makePdf({ pageTexts: ['ignored'], noText: true }) };
  engine.context.__v2 = { name: 'v2.pdf', bytes: makePdf({ pageTexts: ['ignored'], noText: true }) };
  const result = JSON.parse(JSON.stringify(await engine.eval(`(async function(){
    const a = await extractPdf(globalThis.__v1);
    const b = await extractPdf(globalThis.__v2);
    return compareVersionDocuments(a,b,{});
  })()`)));
  assert.equal(result.counts.unreadable, 2);
  assert.equal(result.changes.length, 0);
  assert.equal(result.pairs[0].status, 'unmatched');
});

test('报告标题、当前时间和页面匹配数由任务结果生成', () => {
  engine.eval(`
    state.files.v1 = {name:'旧版.pdf',demo:false,valid:true};
    state.files.v2 = {name:'新版.pdf',demo:false,valid:true};
    state.changes = [{
      id:'change_test',page:0,sheet:'建施-01',type:'modified',field:'文字',
      oldText:'甲',newText:'乙',oldBox:{x:1,y:1,w:10,h:10},newBox:{x:1,y:1,w:10,h:10},
      conf:0.9,rule:'TXT-02',ruleName:'文字修改',status:'pending',note:'',low:false,explain:'test'
    }];
    state.versionResult = {counts:{matched:3,unmatched:0,unreadable:0},pairs:[]};
    state.task = {completed_at:'2026-11-28T08:09:00.000Z',rule_version:'test-rules'};
    VPAGES = [{status:'matched',a:{read_status:'readable'},b:{read_status:'readable'}}];
  `);
  const html = engine.eval(`versionReportHTML()`);
  assert.match(html, /《图纸文本变更清单》/);
  assert.match(html, /3 \/ 1/);
  assert.match(html, /test-rules/);
  assert.doesNotMatch(html, /2026-11-26 16:30/);
});
