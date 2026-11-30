import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEngine, makePdf } from './helpers/load-engine.mjs';

const engine = loadEngine();

function pageText(lines) {
  return lines.join('\n');
}

test('忽略区域会过滤区域内文字，区域外变化仍保留', async () => {
  engine.context.__v1 = {
    name: 'v1.pdf',
    bytes: makePdf({ pageTexts: [pageText(['建施-03', '二层平面图', '书房', 'B', '2026.10', '区域外甲'])] })
  };
  engine.context.__v2 = {
    name: 'v2.pdf',
    bytes: makePdf({ pageTexts: [pageText(['建施-03', '二层平面图', '老人房', 'B', '2026.10', '区域外乙'])] })
  };
  const result = JSON.parse(JSON.stringify(await engine.eval(`(async function(){
    const a = await extractPdf(globalThis.__v1);
    const b = await extractPdf(globalThis.__v2);
    return compareVersionDocuments(a,b,{excludedRegions:{0:[{x:80,y:0,w:300,h:120}]}});
  })()`)));
  assert.equal(result.changes.some(change => change.oldText === '书房'), false);
  assert.ok(result.changes.some(change => change.oldText === '区域外甲' && change.newText === '区域外乙'));
});

test('项目规则模板校验阈值、必填字段并参与持久化', () => {
  assert.throws(
    () => engine.eval(`validateRuleTemplate({template_id:'x',fuzzy_threshold:2})`),
    /0 到 1/
  );
  assert.throws(
    () => engine.eval(`validateRuleTemplate({template_id:'x',required_fields:['unknown']})`),
    /不支持的字段/
  );
  const template = JSON.parse(JSON.stringify(engine.eval(`validateRuleTemplate({
    template_id:'residential-custom',
    display_name:'住宅项目自定义规则',
    fuzzy_threshold:0.9,
    required_fields:['drawing_no','drawing_name']
  })`)));
  assert.equal(template.template_id, 'residential-custom');
  assert.equal(template.fuzzy_threshold, 0.9);
});

test('PDF 交图单可提取图号、图名、版次与日期成为清单', async () => {
  engine.context.__delivery = {
    name: '交图单.pdf',
    bytes: makePdf({ pageTexts: [pageText([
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
    ])] })
  };
  const result = JSON.parse(JSON.stringify(await engine.eval(`parseManifest(globalThis.__delivery)`)));
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].drawing_no_normalized, '建施-01');
  assert.equal(result.rows[0].drawing_name, '总平面图');
  assert.equal(result.rows[1].drawing_no_normalized, '建施-02');
  assert.equal(result.source.type, 'pdf_delivery_sheet');
});

test('本地 OCR 适配器保留来源和置信度；低置信度进入部分可读', async () => {
  engine.context.__scan = {
    name: 'scan.pdf',
    bytes: makePdf({ pageTexts: ['ignored'], noText: true })
  };
  engine.context.__ocrProvider = {
    async recognizePage() {
      return {
        blocks: [
          { text: '建施-05', bbox: [100, 680, 80, 14], confidence: 0.92 },
          { text: '立面图', bbox: [100, 700, 80, 14], confidence: 0.92 },
          { text: 'B', bbox: [320, 760, 10, 14], confidence: 0.55 },
          { text: '2026.10', bbox: [320, 780, 60, 14], confidence: 0.92 }
        ]
      };
    }
  };
  const result = JSON.parse(JSON.stringify(await engine.eval(`(async function(){
    const parsed = await extractPdf(globalThis.__scan);
    await applyLocalOcr(parsed.pages,globalThis.__ocrProvider);
    return parsed.pages[0];
  })()`)));
  assert.equal(result.read_status, 'partial');
  assert.equal(result.source, 'ocr');
  assert.equal(result.text_blocks.some(block => block.confidence === 0.55), true);
  assert.equal(result.title_block.drawing_no_normalized, '建施-05');
});

test('无法读取问题提供页面重试入口，重试不会把不确定项包装成缺失', () => {
  const html = engine.eval(`issuePanelHTML({
    id:'finding_retry',category:'无法读取',tone:'warn',title:'图签无法读取',
    actual:'无法读取',expected:'可读取图签',status:'pending',note:''
  })`);
  assert.match(html, /重试读取/);
  assert.match(html, /data-action="retry-pages"/);
  assert.doesNotMatch(html, /缺失/);
});

test('指标未载入时保持未评测，交图单/模板识别不产生写死准确率', () => {
  engine.eval(`state.metrics = null; state.metricError = '';`);
  const html = engine.eval(`metricsOverlayHTML()`);
  assert.match(html, /未评测/);
  assert.match(html, /无 metrics.json/);

  engine.eval(`state.metrics = {module:'version_compare',eval_scope:'pilot_fixture',eval_samples:8,eval_date:'2026-11-28'};`);
  const loaded = engine.eval(`metricsOverlayHTML()`);
  assert.match(loaded, /pilot_fixture/);
  assert.match(loaded, /8/);
});

test('忽略区域和规则模板写入本地复核存储', () => {
  engine.eval(`
    state.excludedRegions = {0:[{x:10,y:20,w:30,h:40}]};
    state.ruleTemplate = Object.assign({},DEFAULT_RULE_TEMPLATE,{template_id:'saved-template'});
    persist();
  `);
  const stored = JSON.parse(engine.context.localStorage.getItem(engine.eval('STORAGE_KEY')));
  assert.equal(stored.excludedRegions['0'][0].w, 30);
  assert.equal(stored.ruleTemplate.template_id, 'saved-template');
});
