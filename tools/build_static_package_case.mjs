import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const demoDir = path.join(root, 'design', 'design5', 'demo', 'package', 'tengqiao');
const pagesDir = path.join(demoDir, 'pages');
const pdfPath = path.join(demoDir, 'drawings.pdf');
const manifestPath = path.join(demoDir, 'manifest.xlsx');
const ocrUrl = process.env.DUITU_OCR_URL || 'http://127.0.0.1:8768';
const poppler = 'C:/Users/XJRL/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/poppler/Library/bin/pdftoppm.exe';

async function ocr(mode, pageNumbers){
  const response = await fetch(ocrUrl + '/api/ocr-pdf', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/pdf',
      'X-Duitu-Pages': pageNumbers.join(','),
      'X-Duitu-Mode': mode
    },
    body: fs.readFileSync(pdfPath)
  });
  const payload = await response.json();
  if(!response.ok || !payload.ok){ throw new Error(payload.error || 'OCR request failed'); }
  return payload;
}

fs.mkdirSync(pagesDir, { recursive: true });
for(let page = 1; page <= 9; page++){
  const prefix = path.join(pagesDir, 'page-' + page);
  execFileSync(poppler, ['-f', String(page), '-l', String(page), '-singlefile', '-png', '-r', '100', pdfPath, prefix], { stdio: 'ignore' });
}

const title = await ocr('title-block', [1,2,3,4,5,6,7,8,9]);
const fallback = await ocr('full', [5]);
const fallbackPage = fallback.pages.find(function(page){ return page.page_number === 5; });
const manifestRows = [
  [7,'建施-01','建筑设计总说明、门窗表'],
  [8,'建施-02','总平面图'],
  [9,'建施-03','底层平面图、一层平面图'],
  [10,'建施-04','三层平面图、屋面平面图'],
  [11,'建施-05','①～⑩ H～A、A～H、⑩～① 立面图'],
  [12,'建施-06','A-A剖面图、节点、窗大样'],
  [13,'建施-07','节点大样（一）'],
  [14,'建施-08','节点大样（二）'],
  [15,'建施-09','楼梯详图']
].map(function(row){
  return {row:row[0],drawing_no_raw:row[1],drawing_no_normalized:row[1],drawing_name:row[2],discipline:'建筑',revision_raw:null,revision_normalized:null,date_raw:null,date_normalized:null,date_precision:null,page_count:1,source_page:null};
});
const pages = title.pages.map(function(page){
  const source = page.page_number === 5 ? fallbackPage : page;
  return {
    page_number:page.page_number,
    width:842,
    height:1191,
    image:'demo/package/tengqiao/pages/page-'+page.page_number+'.png',
    ocr_width:source.width,
    ocr_height:source.height,
    rotation:source.rotation||0,
    lines:source.lines||[]
  };
});
const payload = {
  schema_version:1,
  case_id:'tengqiao-package',
  project_name:'藤桥别墅',
  generated_at:new Date().toISOString().slice(0,10),
  pdf:{name:'建筑施工图.pdf',sha256:createHash('sha256').update(fs.readFileSync(pdfPath)).digest('hex'),page_count:pages.length},
  manifest:{name:'图纸目录-藤桥别墅.xlsx',sha256:createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex'),rows:manifestRows},
  pages
};
fs.writeFileSync(path.join(demoDir, 'case.js'), 'globalThis.DUITU_TENGQIAO_PACKAGE_CASE = ' + JSON.stringify(payload) + ';\n');
console.log('Built static Tengqiao package demo: ' + pages.length + ' pages');
