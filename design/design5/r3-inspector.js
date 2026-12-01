function focusTabHTML(change){
  const selected = change.id === state.activeChangeId;
  const oldText = compactChangeText(change.oldText)||'无';
  const newText = compactChangeText(change.newText)||'无';
  return '<button type=button class=focus-tab role=tab id=tab-'+change.id+' data-action=change data-change-id='+change.id+' aria-selected='+(selected?'true':'false')+' aria-controls=inspectionPanel tabindex='+(selected?'0':'-1')+'>'
    +'<span class=focus-tab-label>'+esc(focusCardLabel(change))+'</span>'
    +'<span class=focus-tab-values><span class=focus-tab-old>'+esc(oldText)+'</span><span aria-hidden=true>→</span><span class=focus-tab-new>'+esc(newText)+'</span></span>'
    +statusChip(change.status)+'</button>';
}
function benchMoreMenuHTML(change){
  if(!state.moreOpen){ return ''; }
  const items = change.status === 'pending'
    ? ['false_positive','误报','ignored','忽略']
    : ['pending','恢复待复核'];
  let html = '<div class=bench-more-menu role=menu aria-label=更多复核操作>';
  for(let i=0;i<items.length;i+=2){
    html += '<button type=button role=menuitem data-action=review data-scope=change data-id='+esc(change.id)+' data-status='+items[i]+'><span>'+items[i+1]+'</span></button>';
  }
  return html+'</div>';
}
function benchActionsHTML(change){
  return '<div class=bench-actions>'
    +(change.status === 'pending'?'<button type=button class="btn btn-primary" data-action=review data-scope=change data-id='+esc(change.id)+' data-status=confirmed>确认差异</button>':'')
    +'<button type=button class="btn btn-secondary" data-action=toggle-note aria-expanded='+(state.noteOpen?'true':'false')+'>备注</button>'
    +'<div class=bench-more-wrap><button type=button class="btn btn-secondary" data-action=toggle-more aria-haspopup=menu aria-expanded='+(state.moreOpen?'true':'false')+'>更多</button>'+benchMoreMenuHTML(change)+'</div>'
    +'</div>';
}
function noteEditorHTML(change){
  if(!state.noteOpen){ return ''; }
  return '<div class=bench-note><textarea id=noteField placeholder=备注 aria-label=人工备注>'+esc(change.note||'')+'</textarea>'
    +'<div class=bench-note-row><button type=button class="btn btn-secondary btn-sm" data-action=save-note data-scope=change data-id='+esc(change.id)+'>保存备注</button><span class=hint>Ctrl+Enter 保存</span></div></div>';
}
function undoToastHTML(){
  if(!state.undoNotice){ return ''; }
  return '<div class=undo-toast role=status aria-live=polite><span>已更新为 '+esc(state.undoNotice.label)+'</span><button type=button data-action=undo-review>撤销</button></div>';
}
function benchDetailHTML(change){
  return '<div class=bench-body id=inspectionPanel role=tabpanel aria-labelledby=tab-'+change.id+'>'
    +'<div class=bench-evidence>'+changeCrop('v1',change)+changeCrop('v2',change)+'</div>'
    +'<div class=bench-detail>'
    +'<div class=bench-detail-head><span class=bench-detail-title>'+esc(changeTitle(change))+'</span>'
    +'<span class=bench-status tabindex=-1>'+statusChip(change.status)+'</span>'
    +'<span class=bench-source>'+esc(change.rule)+' · '+esc(change.sheet)+'</span></div>'
    +'<div class=bench-values><div class=bench-value><span>V1 旧值</span><strong>'+esc(change.oldText||'无')+'</strong></div>'
    +'<span class=bench-value-arrow aria-hidden=true>→</span>'
    +'<div class=bench-value><span>V2 新值</span><strong>'+esc(change.newText||'无')+'</strong></div></div>'
    +'<div class=bench-main><p class=bench-explain>'+esc(change.explain)+'</p></div>'
    +benchActionsHTML(change)
    +noteEditorHTML(change)
    +'</div></div>';
}
function inspectionBenchHTML(){
  const focused = orderedFocusChanges();
  const change = activeChange() || focused[0] || null;
  const pending = pendingReviewCount();
  const rawCount = rawCandidateChanges().length;
  const tabs = focused.map(focusTabHTML).join('');
  const tabClass = state.changes.some(function(item){ return !!item.focus; }) ? 'focus-tabs' : 'focus-tabs multi';
  const body = change ? benchDetailHTML(change) : '<div class=bench-body id=inspectionPanel role=tabpanel><div class=empty-proof><p class=empty-title>没有可复核的业务重点</p></div></div>';
  return '<section class=inspection-bench id=inspectionBench aria-label=统一检查台>'
    +'<div class=bench-head><div class=bench-heading><span class=bench-title>检查台</span><div class="'+tabClass+'" role=tablist aria-label=业务文字变化>'+tabs+'</div></div>'
    +'<div class=bench-meta><span>待复核 <b>'+pending+'</b> / '+focused.length+'</span></div></div>'
    +body
    +'<button type=button class=raw-candidates-link data-action=open-diagnostics aria-haspopup=dialog aria-expanded='+(state.diagnosticOpen?'true':'false')+'>原始候选 '+rawCount+'</button>'
    +undoToastHTML()+'</section>';
}
function diagnosticItemHTML(change,index){
  return '<article class=diagnostic-item aria-label=识别候选'+(index+1)+'>'
    +'<div class=diagnostic-item-head><strong>'+esc(TYPE[change.type]||'识别候选')+' · '+esc(change.field||'文字')+'</strong><span>P'+(change.page+1)+'</span></div>'
    +'<div class=diagnostic-values><span>'+esc(change.oldText||'无')+'</span><i aria-hidden=true>→</i><span>'+esc(change.newText||'无')+'</span></div>'
    +'<p class=diagnostic-source>'+esc(changeSource(change))+' · '+esc(change.rule||'OCR')+'</p></article>';
}
function diagnosticDrawerHTML(){
  if(!state.diagnosticOpen || state.view !== 'compare'){ return ''; }
  const candidates = rawCandidateChanges();
  return '<div class=diagnostic-layer>'
    +'<button type=button class=diagnostic-scrim data-action=close-diagnostics aria-label=关闭原始候选诊断 tabindex=-1></button>'
    +'<aside class=diagnostic-drawer id=diagnosticDrawer role=dialog aria-modal=true aria-labelledby=diagnosticTitle>'
    +'<header class=diagnostic-head><div><h2 class=diagnostic-title id=diagnosticTitle>原始候选诊断</h2><p class=hint>仅供排查识别与配对过程</p></div>'+iconBtn('close-diagnostics','关闭',ICON.close,' id="diagnosticClose"')+'</header>'
    +'<div class=diagnostic-copy role=note>识别候选，不属于业务结论。原始候选不计入待复核，也不提供业务确认操作。</div>'
    +'<div class=diagnostic-list>'+(candidates.length?candidates.map(diagnosticItemHTML).join(''):'<p class=hint>当前没有原始候选。</p>')+'</div></aside></div>';
}
function actualDirectoryHTML(){
  if(state.packageMode !== 'self'){ return ''; }
  const rows = PKG_PAGES.map(function(page,index){
    const issue = currentIssues().find(function(item){ return item.page === index; });
    return '<tr><td class=mono>'+esc(page.no)+'</td><td>'+esc(page.name)+'</td><td>'+esc(page.file||'')+'</td><td class=mono>第 '+(index+1)+' 页</td><td>'+esc(issue?issue.category:'未发现包内问题')+'</td></tr>';
  }).join('');
  return '<section class=report-section><h2>实收图纸清单</h2><div class=table-wrap><table class=report-table><colgroup><col style="width:92px"><col><col style="width:130px"><col style="width:74px"><col style="width:120px"></colgroup><thead><tr><th>图号</th><th>识别图名</th><th>实际文件</th><th>页码</th><th>包内状态</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}
function staticPackageManifest(){
  return {
    headers:['图号','图名'],
    map:{drawing_no:0,drawing_name:1},
    rows:PACKAGE_CASE.manifest.rows.map(function(row){ return Object.assign({},row); }),
    source:{type:'xlsx',filename:PACKAGE_CASE.manifest.name,sha256:PACKAGE_CASE.manifest.sha256}
  };
}
function staticPackageDocument(){
  const fileId = stableId('file',[PACKAGE_CASE.pdf.sha256]);
  const pages = PACKAGE_CASE.pages.map(function(source,index){
    const page = {
      page_id:stableId('page',[PACKAGE_CASE.pdf.sha256,index+1]),
      file_id:fileId,
      page_number:index+1,
      width:source.width,
      height:source.height,
      rotation:0,
      read_status:'unreadable',
      source:'ocr',
      text_blocks:[],
      imageData:source.image
    };
    applyServiceOcrPage(page,{
      width:source.ocr_width,
      height:source.ocr_height,
      rotation:source.rotation||0,
      lines:source.lines||[]
    });
    page.rotation = 0;
    page.display_rotation = source.rotation||0;
    page.imageData = source.image;
    page.ocr = {engine:'Windows.Media.Ocr',language:'zh-Hans-CN',confidence:null,dpi:240,rotation:source.rotation||0};
    page.file = PACKAGE_CASE.pdf.name;
    page.file_index = 0;
    page.file_sha256 = PACKAGE_CASE.pdf.sha256;
    page.package_page_index = index;
    return page;
  });
  return {
    files:[{file_index:0,name:PACKAGE_CASE.pdf.name,sha256:PACKAGE_CASE.pdf.sha256,page_count:pages.length}],
    pages
  };
}
function buildStaticPackageResult(){
  const manifest = state.packageMode === 'reconcile' ? staticPackageManifest() : null;
  const parsed = staticPackageDocument();
  const requiredFields = manifest ? ['drawing_no','drawing_name'] : state.ruleTemplate.required_fields;
  return comparePackageDocuments(manifest,parsed,state.packageMode === 'reconcile'?'complete':'self',{requiredFields});
}
function openStaticPackageResult(result){
  applyPackageResult(result);
  state.task.status = 'ready';
  state.task.completed_at = new Date().toISOString();
  state.task.project_name = PACKAGE_CASE.project_name;
  state.view = 'package';
  state.pkgFilter = 'dir';
  const firstIssue = currentIssues()[0];
  state.pkgPage = firstIssue && firstIssue.page != null ? firstIssue.page : 0;
  state.pkgSel = firstIssue ? 'i:'+firstIssue.id : 'p:0';
  state.noteOpen = false;
  render();
}
function runStaticPackageProc(){
  state.taskError = '';
  state.task = {
    task_id:'tengqiao-package-static',
    task_type:'package_check',
    project_name:PACKAGE_CASE.project_name,
    mode:state.packageMode === 'reconcile'?'complete':'self',
    status:'processing',
    rule_version:RULE_VERSION,
    created_at:new Date().toISOString(),
    completed_at:null
  };
  state.view = 'processingPackage';
  render();
  try{
    const result = buildStaticPackageResult();
    openStaticPackageResult(result);
  }catch(error){
    state.taskError = error && error.message ? error.message : '静态示例处理失败。';
    state.view = 'importPackage';
    render();
  }
}
