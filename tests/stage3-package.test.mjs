import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEngine, makePdf, makeXlsx, makeZip } from './helpers/load-engine.mjs';

const engine = loadEngine();

function page(no, name, revision = 'B', date = '2026.10') {
  return `云栖里二期住宅\n${no}\n${name}\n${revision}\n${date}`;
}

function manifestAsset(csv) {
  return { name: '应有清单.csv', bytes: new TextEncoder().encode(csv) };
}

function zipPackage(entries) {
  return {
    name: '图纸包.zip',
    bytes: makeZip(entries.map(entry => ({
      name: entry.name,
      bytes: makePdf({ pageTexts: entry.noText ? ['ignored'] : [page(entry.no, entry.title, entry.rev, entry.date)], noText: !!entry.noText })
    })))
  };
}

async function inspect(manifestCsv, zip, mode = 'complete') {
  engine.context.__manifest = manifestAsset(manifestCsv);
  engine.context.__zip = zip;
  return JSON.parse(JSON.stringify(await engine.eval(`(async function(){
    const manifest = await parseManifest(globalThis.__manifest);
    const parsed = await parsePackage(globalThis.__zip);
    return comparePackageDocuments(manifest,parsed,'${mode}');
  })()`)));
}

test('CSV 表头自动映射并保留清单来源行', async () => {
  const csv = '图号,图名,专业,版本,日期\n建施-01,总平面图,建筑,B,2026.10\n建施 2,一层平面图,建筑,B,2026/10/01';
  engine.context.__csv = manifestAsset(csv);
  const result = JSON.parse(JSON.stringify(await engine.eval(`parseManifest(globalThis.__csv)`)));
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].drawing_no_normalized, '建施-01');
  assert.equal(result.rows[1].drawing_no_normalized, '建施-02');
  assert.equal(result.rows[1].date_normalized, '2026-10-01');
  assert.deepEqual(result.rows.map(row => row.row), [2, 3]);
});

test('XLSX 可读取内联字符串并映射图号列', async () => {
  engine.context.__xlsx = {
    name: '应有清单.xlsx',
    bytes: makeXlsx([
      ['图号', '图名', '版本', '日期'],
      ['建施-01', '总平面图', 'B', '2026.10']
    ])
  };
  const result = JSON.parse(JSON.stringify(await engine.eval(`parseManifest(globalThis.__xlsx)`)));
  assert.equal(result.rows[0].drawing_no_normalized, '建施-01');
  assert.equal(result.rows[0].drawing_name, '总平面图');
});

test('XLSX 可识别组合表头并保留真实行号', async () => {
  engine.context.__catalogXlsx = {
    name: '图纸目录.xlsx',
    bytes: makeXlsx([
      ['图纸目录'],
      ['工程名称', '藤桥别墅'],
      ['序号', '图别图号', '图 纸 名 称', '图幅'],
      ['1', '2', '3', '4'],
      ['01', '建施-01', '建筑设计总说明', 'A2'],
      ['02', '结施-01', '结构设计说明', 'A2']
    ])
  };
  const result = JSON.parse(JSON.stringify(await engine.eval(`parseManifest(globalThis.__catalogXlsx)`)));
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].drawing_no_normalized, '建施-01');
  assert.equal(result.rows[0].drawing_name, '建筑设计总说明');
  assert.deepEqual(result.rows.map(row => row.row), [5, 6]);
});

test('缺少图号列时拒绝静默跳过清单', async () => {
  engine.context.__bad = manifestAsset('图名,版本\n总平面图,B');
  await assert.rejects(
    engine.eval(`parseManifest(globalThis.__bad)`),
    /未识别图号列/
  );
});

test('完整对账发现缺失、未登记和图号重复', async () => {
  const result = await inspect(
    '图号,图名,版本,日期\n建施-01,总平面图,B,2026.10\n建施-02,一层平面图,B,2026.10\n建施-03,二层平面图,B,2026.10',
    zipPackage([
      { name: '建施-01.pdf', no: '建施-01', title: '总平面图' },
      { name: '建施-02.pdf', no: '建施-02', title: '一层平面图' },
      { name: '建施-02-再版.pdf', no: '建施-02', title: '一层平面图' },
      { name: '建施-09.pdf', no: '建施-09', title: '楼梯详图' }
    ])
  );
  const rules = new Set(result.issues.map(issue => issue.rule));
  assert.ok(rules.has('PKG-001'), '应发现清单缺失');
  assert.ok(rules.has('PKG-002'), '应发现未登记图纸');
  assert.ok(rules.has('PKG-003'), '应发现包内重复图号');
  assert.equal(result.summary.expected, 3);
  assert.equal(result.summary.actual, 4);
  assert.equal(result.summary.matched, 2);
  const missing = result.issues.find(issue => issue.rule === 'PKG-001');
  assert.match(missing.source, /应有图纸清单.*第 4 行/);
});

test('图签图名、版次和日期与清单不一致时分别输出可追溯问题', async () => {
  const result = await inspect(
    '图号,图名,版本,日期\n建施-06,剖面图,C,2026.11',
    zipPackage([{ name: '建施-06.pdf', no: '建施-06', title: '剖面详图', rev: 'B', date: '2026.10' }])
  );
  const rules = new Set(result.issues.map(issue => issue.rule));
  assert.ok(rules.has('PKG-009'));
  assert.ok(rules.has('PKG-010'));
  assert.ok(rules.has('PKG-011'));
  assert.ok(result.issues.every(issue => issue.page === 0));
});

test('存在无法读取页面时不得把未匹配清单项判为缺失', async () => {
  const result = await inspect(
    '图号,图名,版本,日期\n建施-01,总平面图,B,2026.10\n建施-03,二层平面图,B,2026.10',
    zipPackage([
      { name: '建施-01.pdf', no: '建施-01', title: '总平面图' },
      { name: '扫描页.pdf', noText: true }
    ])
  );
  assert.equal(result.issues.some(issue => issue.category === '缺失'), false);
  assert.ok(result.issues.some(issue => issue.category === '待确认'));
  assert.ok(result.issues.some(issue => issue.category === '无法读取'));
});

test('自洽检查只执行包内规则，不判缺图或未登记', async () => {
  const result = await inspect(
    '图号,图名,版本,日期\n建施-01,总平面图,B,2026.10',
    zipPackage([
      { name: '建施-01.pdf', no: '建施-01', title: '总平面图' },
      { name: '建施-01-副本.pdf', no: '建施-01', title: '总平面图' },
      { name: '建施-99.pdf', no: '建施-99', title: '临时图纸' }
    ]),
    'self'
  );
  assert.equal(result.summary.expected, null);
  assert.equal(result.summary.matched, null);
  assert.ok(result.issues.some(issue => issue.rule === 'PKG-003'));
  assert.equal(result.issues.some(issue => ['缺失','未登记','清单重复'].includes(issue.category)), false);
});

test('ZIP 路径穿越会在解析前被拒绝', async () => {
  const zip = {
    name: 'malicious.zip',
    bytes: makeZip([{
      name: '../逃逸.pdf',
      bytes: makePdf({ pageTexts: [page('建施-01', '总平面图')] })
    }])
  };
  engine.context.__malicious = zip;
  await assert.rejects(
    engine.eval(`parsePackage(globalThis.__malicious)`),
    /不安全路径/
  );
});

test('交包报告使用任务时间，导出工作簿包含标准目录和当前复核状态', async () => {
  engine.eval(`
    state.packageMode = 'reconcile';
    state.files.expected = {name:'应有清单.xlsx'};
    state.files.pkg = {name:'图纸包.zip'};
    state.task = {completed_at:'2026-11-28T09:15:00.000Z',rule_version:'package-test-rules'};
    EXPECTED = [{no:'建施-01',name:'总平面图',disc:'建筑',row:2}];
    PKG_PAGES = [{no:'建施-01',name:'总平面图',file:'建施.pdf',read_status:'readable'}];
    state.issues = [{
      id:'finding_test',rule:'PKG-009',category:'图名不一致',tone:'warn',certain:false,
      sheet:'建施-01',name:'总平面图',actual:'总图',expected:'总平面图',source:'第 1 页',
      page:0,status:'confirmed',note:'已核对',message:'test'
    }];
    state.packageResult = {summary:{expected:1,actual:1,matched:1,abnormal:0,uncertain:1}};
  `);
  const html = engine.eval(`packageReportHTML()`);
  assert.match(html, /《图纸包交包核验报告》/);
  assert.match(html, /package-test-rules/);
  assert.doesNotMatch(html, /2026-11-26 16:36/);
  const workbook = engine.eval(`buildReportWorkbook('package')`);
  engine.context.__workbook = workbook;
  const files = await engine.eval(`unzipFiles(globalThis.__workbook)`);
  const names = files.map(file => file.name);
  assert.ok(names.includes('xl/worksheets/sheet1.xml'));
  assert.ok(names.includes('xl/worksheets/sheet2.xml'));
  const text = new TextDecoder().decode(files.find(file => file.name === 'xl/worksheets/sheet1.xml').bytes);
  const issueText = new TextDecoder().decode(files.find(file => file.name === 'xl/worksheets/sheet2.xml').bytes);
  assert.match(text, /标准目录/);
  assert.match(text, /建施-01/);
  assert.match(issueText, /已核对/);
});
