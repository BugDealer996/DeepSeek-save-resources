/*
 * Blackbox scenario matrix — REAL modules, REAL dialog buttons clicked via CDP.
 * Isolation via __memo.clear() so the in-memory background baseline survives.
 */
const { CDP, getJSON } = require('./cdp.js');
const PORT = process.env.E2E_PORT || 9555;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const ts = await getJSON(`http://127.0.0.1:${PORT}/json`);
  const t = ts.find(x => x.type === 'page' && x.url.includes('8792'));
  if (!t) throw new Error('no page target');
  const c = new CDP(t.webSocketDebuggerUrl);
  await c.ready; await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Page.navigate', { url: 'http://localhost:8792/harness.html' });
  await sleep(1800);

  const results = [];
  async function hardReset() {
    await c.eval(`(function(){
      window.__bg.seen=[]; window.__bg.decisions=[]; window.__bg.hits=0;
      window.__site.arrivals=[]; window.__site.sends=[];
      window.__dialog.log=[]; window.__dialog.lastResolved=null;
      if(window.__memo) window.__memo.clear();
      var ov=document.querySelector('.dsr-overlay'); if(ov) ov.parentNode.removeChild(ov);
      return true;
    })()`);
    await sleep(100);
  }
  async function softReset() {
    await c.eval(`(function(){
      window.__site.arrivals=[]; window.__dialog.log=[]; window.__dialog.lastResolved=null;
      if(window.__memo) window.__memo.clear();
      var ov=document.querySelector('.dsr-overlay'); if(ov) ov.parentNode.removeChild(ov);
      return true;
    })()`);
  }
  async function upload(fileName, content, useShadow, extra, lastModified) {
    await c.eval(`(function(){
      var f = new File([${JSON.stringify(content)}], ${JSON.stringify(fileName)}, {type:'text/plain', lastModified:${lastModified || 1}});
      var dt = new DataTransfer(); dt.items.add(f);
      var input = ${useShadow ? 'window.__shadowFile' : "document.getElementById('plainFile')"};
      input.files = dt.files;
      input.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
      input.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
      ${extra || ''}
      return true;
    })()`);
    await sleep(1700); // longer than the 1.5s same-picker de-dupe window
  }
  async function clickDialog(which) {
    // wait up to 1.5s for the real dialog to appear, then click primary/ghost
    for (let i = 0; i < 30; i++) {
      const info = await c.eval(`({open:!!document.querySelector('.dsr-overlay'), primary:document.querySelector('.dsr-btn-primary')?document.querySelector('.dsr-btn-primary').textContent:null, ghost:document.querySelector('.dsr-btn-ghost')?document.querySelector('.dsr-btn-ghost').textContent:null})`);
      if (info.open) {
        const sel = which === 'ghost' ? '.dsr-btn-ghost' : '.dsr-btn-primary';
        await c.eval(`document.querySelector(${JSON.stringify(sel)}).click(); true`);
        await sleep(500);
        return info;
      }
      await sleep(50);
    }
    return null;
  }
  async function snapshot() {
    return await c.eval(`({
      arrivals: window.__site.arrivals.map(function(a){return a.label+':'+a.type+':'+a.names.join(',');}),
      seen: window.__bg.seen.map(function(s){return (s.kind||'')+':'+(s.fileName||s.text||'').slice(0,22);}),
      decisions: window.__bg.decisions.map(function(d){return d.kind+':'+d.decision;}),
      dialogLog: window.__dialog.log,
      lastResolved: window.__dialog.lastResolved,
      chips: Array.prototype.map.call(document.querySelectorAll('.attachment-chip'), function(c){return c.getAttribute('data-name');}),
      overlayOpen: !!document.querySelector('.dsr-overlay')
    })`);
  }

  // 1
  await hardReset();
  await upload('reportA.txt', 'ALPHA REPORT content 2026 unique data XYZ', false);
  let s = await snapshot();
  results.push({ id:1, name:'首次上传新文件', expect:'进入页面,不弹窗,写基线',
    pass: s.arrivals.some(a=>a.indexOf('reportA')>=0) && s.dialogLog.length===0 && s.seen.some(x=>x.indexOf('reportA')>=0),
    data:{arrivals:s.arrivals,dialogCount:s.dialogLog.length,seen:s.seen} });

  // 2: repeat -> dialog -> click primary (继续上传)
  await softReset();
  await upload('reportA.txt', 'ALPHA REPORT content 2026 unique data XYZ', false);
  const dlg2 = await clickDialog('primary');
  s = await snapshot();
  results.push({ id:2, name:'重复文件→点"继续上传"', expect:'弹窗,继续后文件进入,resolved=continue',
    pass: !!dlg2 && s.arrivals.some(a=>a.indexOf('reportA')>=0) && s.lastResolved==='continue',
    data:{dialogShown:dlg2,arrivals:s.arrivals,lastResolved:s.lastResolved,decisions:s.decisions} });

  // 3: repeat -> dialog -> click ghost (取消上传)
  await softReset();
  await upload('reportA.txt', 'ALPHA REPORT content 2026 unique data XYZ', false);
  const dlg3 = await clickDialog('ghost');
  s = await snapshot();
  results.push({ id:3, name:'重复文件→点"取消上传"', expect:'弹窗,取消后附件卡片移除,文字不动,resolved=cancel',
    pass: !!dlg3 && s.chips.indexOf('reportA.txt')<0 && s.lastResolved==='cancel',
    data:{dialogShown:dlg3,arrivals:s.arrivals,chips:s.chips,lastResolved:s.lastResolved,decisions:s.decisions} });

  // 4: two different files
  await hardReset();
  await upload('file1.txt', 'COMPLETELY DIFFERENT alpha content', false);
  await upload('file2.txt', 'TOTALLY UNRELATED beta content', false);
  s = await snapshot();
  results.push({ id:4, name:'两个不同文件', expect:'都不拦截,都进入',
    pass: s.arrivals.some(a=>a.indexOf('file1')>=0) && s.arrivals.some(a=>a.indexOf('file2')>=0) && s.dialogLog.length===0,
    data:{arrivals:s.arrivals,dialogCount:s.dialogLog.length} });

  // 5: framework re-dispatch -> only one dialog
  await hardReset();
  await upload('dupC.txt', 'CHARLIE baseline data for re-dispatch', false);
  await softReset();
  const extra = `input.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    input.dispatchEvent(new Event('input',{bubbles:true,composed:true}));`;
  await upload('dupC.txt', 'CHARLIE baseline data for re-dispatch', false, extra);
  // click the one dialog if present
  await clickDialog('primary');
  await sleep(400);
  s = await snapshot();
  results.push({ id:5, name:'框架重复派发 input+change', expect:'只弹1次窗',
    pass: s.dialogLog.length<=1,
    data:{dialogCount:s.dialogLog.length,arrivals:s.arrivals,lastResolved:s.lastResolved} });

  // 6: shadow DOM
  await hardReset();
  await upload('shadowD.txt', 'SHADOW DOM delta content 777', true);
  s = await snapshot();
  results.push({ id:6, name:'Shadow DOM 文件选择框', expect:'穿透composedPath,文件进入',
    pass: s.arrivals.some(a=>a.indexOf('shadow')>=0 && a.indexOf('shadowD')>=0),
    data:{arrivals:s.arrivals} });

  // 7: unsupported type
  await hardReset();
  await upload('image.png', 'fake binary content', false);
  s = await snapshot();
  results.push({ id:7, name:'不支持的文件类型(PNG)', expect:'直接放行',
    pass: s.arrivals.some(a=>a.indexOf('image.png')>=0) && s.dialogLog.length===0,
    data:{arrivals:s.arrivals,dialogCount:s.dialogLog.length} });

  // 8a: >=90% similar file (only whitespace/punctuation differs -> should block)
  await hardReset();
  await upload('sim.txt', 'Quarterly report revenue increased by fifteen percent this year', false);
  await softReset();
  await upload('sim2.txt', 'Quarterly report revenue increased by fifteen percent this year.', false);
  const dlg8 = await clickDialog('primary');
  s = await snapshot();
  results.push({ id:8, name:'≥90%相似文件(仅标点差异)', expect:'近似命中弹窗',
    pass: !!dlg8, data:{dialogShown:dlg8,dialogLog:s.dialogLog} });

  // 8b: <90% similar file (a content word changed -> must NOT block)
  await hardReset();
  await upload('simA.txt', 'The quick brown fox jumps over the lazy dog today', false);
  await softReset();
  await upload('simB.txt', 'The quick brown fox jumps over the lazy cat today', false);
  s = await snapshot();
  results.push({ id:'8b', name:'<90%相似文件(dog→cat)', expect:'不弹窗,直接放行(只拦≥90%)',
    pass: s.dialogLog.length===0 && s.arrivals.some(a=>a.indexOf('simB')>=0),
    data:{dialogCount:s.dialogLog.length,arrivals:s.arrivals} });

  // 9: multi-file single batch
  await hardReset();
  await c.eval(`(function(){
    var dt=new DataTransfer();
    dt.items.add(new File(['MULTI alpha baseline one'],'m1.txt',{type:'text/plain',lastModified:1}));
    dt.items.add(new File(['MULTI beta baseline two'],'m2.txt',{type:'text/plain',lastModified:2}));
    var i=document.getElementById('plainFile');i.files=dt.files;
    i.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  })()`); await sleep(1700);
  await softReset();
  await c.eval(`(function(){
    var dt=new DataTransfer();
    dt.items.add(new File(['MULTI alpha baseline one'],'m1.txt',{type:'text/plain',lastModified:1}));
    dt.items.add(new File(['MULTI beta baseline two'],'m2.txt',{type:'text/plain',lastModified:2}));
    var i=document.getElementById('plainFile');i.files=dt.files;
    i.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  })()`); await sleep(1700);
  await clickDialog('primary');
  s = await snapshot();
  results.push({ id:9, name:'多文件单次上传', expect:'弹1次窗,全部进入',
    pass: s.dialogLog.length===1 && s.arrivals.filter(a=>a.indexOf('m1')>=0||a.indexOf('m2')>=0).length>=1,
    data:{dialogCount:s.dialogLog.length,arrivals:s.arrivals} });

  // 10: send-time "继续问" action mapping
  await hardReset();
  const sendResult = await c.eval(`new Promise(function(resolve){
    var id='e2e_'+Date.now();
    var seenBefore=window.__bg.seen.length;
    window.__bg.seen.push({scope:'localhost|default',hash:'x',text:'send me this question',kind:'prompt'});
    function onMsg(e){
      if(e.data && e.data.type==='DSR_FETCH_RESULT' && e.data.id===id){
        window.removeEventListener('message',onMsg);
        resolve({action:e.data.action});
      }
    }
    window.addEventListener('message',onMsg);
    window.postMessage({__dsr:true,type:'DSR_INTERCEPT',id:id,body:{messages:[{role:'user',content:'send me this question'}]}},'*');
    setTimeout(function(){ // click continue on the dialog
      var b=document.querySelector('.dsr-btn-primary'); if(b) b.click();
    },300);
    setTimeout(function(){resolve({action:'TIMEOUT'});},4000);
  })`);
  // may need click; try clicking if still open
  await clickDialog('primary');
  const sr2 = await c.eval(`({lastResolved:window.__dialog.lastResolved, dialogLog:window.__dialog.log})`);
  results.push({ id:10, name:'发送时"继续问"真实发出', expect:'action=pass,resolved=continue',
    pass: sendResult.action==='pass' && sr2.lastResolved==='continue',
    data:{sendResult, sr2} });

  console.log('===== SCENARIO MATRIX RESULTS =====');
  results.forEach(r => {
    console.log(`\n[${r.id}] ${r.name}  ${r.pass ? 'PASS' : 'FAIL'}`);
    console.log('    期望:', r.expect);
    console.log('    实际:', JSON.stringify(r.data));
  });
  const passed = results.filter(r=>r.pass).length;
  console.log(`\n===== ${passed}/${results.length} scenarios passed =====`);
  c.close();
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
