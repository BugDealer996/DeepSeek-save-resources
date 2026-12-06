// Regression suite for the "nothing uploads / 1-minute dialog / both buttons
// block" bug. Runs the REAL modules in a real Chrome page via CDP.
const { CDP, getJSON } = require('./cdp.js');
const PORT = process.env.E2E_PORT || 9333;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function record(id, name, pass, data) { results.push({ id, name, pass, data }); console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id} ${name}`); }

(async () => {
  const ts = await getJSON(`http://127.0.0.1:${PORT}/json`);
  const t = ts.find(x => x.type === 'page' && x.url.includes('harness.html'));
  if (!t) throw new Error('no harness page; got ' + ts.map(x => x.url));
  const c = new CDP(t.webSocketDebuggerUrl);
  await c.ready; await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Page.navigate', { url: `http://localhost:8792/harness.html` });
  await sleep(1800);

  const ready = await c.eval('({ready:!!window.__harnessReady, gate:!!window.DSR_UPLOAD_GATE, content:!!window.DSR_CONFIRM_DIALOG, err:window.__err||null})');
  if (!ready.ready) throw new Error('harness not ready: ' + JSON.stringify(ready));

  const reset = () => c.eval(`(function(){
    window.__bg.seen=[]; window.__bg.decisions=[]; window.__bg.hits=0;
    window.__site.arrivals=[]; window.__site.sends=[];
    window.__site.removed=[]; window.__site.chipKeys={};
    document.getElementById('attachments').innerHTML='';
    window.__dialog.log=[]; window.__dialog.lastResolved=null;
    if(window.__memo) window.__memo.clear();
    var ov=document.querySelector('.dsr-overlay'); if(ov) ov.remove();
  })()`);
  const pick = (name, size, lm) => c.eval(`(function(){
    var f=new File(['x'.repeat(${size||10})], ${JSON.stringify(name)}, {type:'text/plain', lastModified:${lm||1}});
    var dt=new DataTransfer(); dt.items.add(f);
    var i=document.getElementById('plainFile'); i.files=dt.files;
    i.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
    i.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  })()`);
  const clickBtn = async (which) => {
    for (let i = 0; i < 30; i++) {
      const ok = await c.eval(`(function(){
        var ov=document.querySelector('.dsr-overlay'); if(!ov||!ov.classList.contains('dsr-in')) return false;
        var b=ov.querySelector('.dsr-btn-${which}'); if(!b) return false; b.click(); return true;
      })()`);
      if (ok) return true;
      await sleep(100);
    }
    return false;
  };
  const snap = () => c.eval(`({
    arrivals: window.__site.arrivals.map(function(a){return a.label+':'+a.type+':'+a.names.join(',');}),
    dialogs: window.__dialog.log.length,
    resolved: window.__dialog.lastResolved,
    decisions: window.__bg.decisions.map(function(d){return d.kind+':'+d.decision;}),
    seen: window.__bg.seen.length,
    chips: Array.prototype.map.call(document.querySelectorAll('.attachment-chip'), function(c){return c.getAttribute('data-name');}),
    removed: window.__site.removed.slice(),
    text: document.getElementById('composer').value,
    overlay: !!document.querySelector('.dsr-overlay')
  })`);

  // --- Scenario 1: brand-new file uploads instantly, no dialog ---
  await reset();
  const t0 = Date.now();
  await pick('brandnew.txt', 100, 111);
  const s1fast = await snap();
  const elapsed = Date.now() - t0;
  await sleep(400);
  const s1 = await snap();
  record('R1', 'new file: instant, no block, no dialog',
    s1fast.arrivals.length >= 2 && s1.dialogs === 0 && elapsed < 200 && s1.arrivals.length >= 2,
    { elapsed, arrivals: s1.arrivals, dialogs: s1.dialogs });

  // --- Scenario 2: same file again -> one dialog; CONTINUE keeps it ---
  await reset();
  await pick('repeat.txt', 200, 222);       // baseline
  await sleep(1700);
  await pick('repeat.txt', 200, 222);       // duplicate
  const clicked2 = await clickBtn('primary'); // continue
  await sleep(300);
  const s2 = await snap();
  const arrivals2 = s2.arrivals.filter(a => a.indexOf('repeat.txt') >= 0).length;
  record('R2', 'duplicate + continue: ONE dialog, file reached site',
    clicked2 && s2.dialogs === 1 && s2.resolved === 'continue' && arrivals2 >= 4,
    { clicked: clicked2, dialogs: s2.dialogs, resolved: s2.resolved, arrivals: arrivals2 });

  // --- Scenario 3: duplicate + CANCEL: one dialog, no repeated dialog ---
  await reset();
  await pick('cancelme.txt', 300, 333);
  await sleep(1700);
  await pick('cancelme.txt', 300, 333);
  const clicked3 = await clickBtn('ghost'); // cancel upload
  await sleep(500);
  const s3 = await snap();
  record('R3', 'duplicate + cancel: dialog once, chip removed, text untouched',
    clicked3 && s3.dialogs === 1 && s3.resolved === 'cancel' &&
    s3.decisions.some(d => d === 'file:cancel') &&
    s3.chips.indexOf('cancelme.txt') < 0 && s3.removed.indexOf('cancelme.txt') >= 0 &&
    s3.text === '1+1等于几',
    { clicked: clicked3, dialogs: s3.dialogs, resolved: s3.resolved, decisions: s3.decisions, chips: s3.chips, removed: s3.removed, text: s3.text });

  // --- Scenario 4: re-dispatched events (framework) do not re-open dialog ---
  await reset();
  await pick('redispatch.txt', 400, 444);
  await sleep(1700);
  await pick('redispatch.txt', 400, 444);
  await clickBtn('primary');
  await sleep(200);
  // simulate framework re-dispatching input+change several times
  await c.eval(`(function(){
    var i=document.getElementById('plainFile');
    for(var k=0;k<4;k++){ i.dispatchEvent(new Event('input',{bubbles:true,composed:true})); i.dispatchEvent(new Event('change',{bubbles:true,composed:true})); }
  })()`);
  await sleep(500);
  const s4 = await snap();
  record('R4', 'framework re-dispatch: still ONE dialog overall',
    s4.dialogs === 1,
    { dialogs: s4.dialogs, decisions: s4.decisions });

  // --- Scenario 5: dirty-conversation arithmetic (1+1 vs reworded) ---
  await reset();
  await c.eval(`(function(){
    var S=window.DSR_SIMILARITY;
    window.__arith = {
      same: S.coreMatch('1+1=?','你知道1加上等于几吗？可以告诉我吗'),
      diff: S.coreMatch('1+1=?','1+2=?'),
      op: S.coreMatch('1+1=?','1-1=?')
    };
  })()`);
  const ar = await c.eval('window.__arith');
  record('R5', 'dirty conversation: reworded arithmetic caught, different ones not',
    ar.same >= 0.9 && ar.diff < 0.9 && ar.op < 0.9,
    ar);

  // --- Scenario 6: cancel removes only the duplicate chip, other attachments stay ---
  await reset();
  await pick('onlydup.txt', 500, 555);
  await sleep(1700);
  await c.eval(`(function(){
    var f=new File(['keep'],'keepme.txt',{type:'text/plain',lastModified:666});
    window.addChip(f);
  })()`);
  await pick('onlydup.txt', 500, 555);
  const clicked6 = await clickBtn('ghost');
  await sleep(400);
  const s6 = await snap();
  record('R6', 'cancel removes only duplicate chip, keeps other attachment',
    clicked6 && s6.chips.indexOf('onlydup.txt') < 0 &&
    s6.chips.indexOf('keepme.txt') >= 0 && s6.text === '1+1等于几',
    { clicked: clicked6, chips: s6.chips, removed: s6.removed, text: s6.text });

  console.log('\nRESULT', results.filter(r => r.pass).length + '/' + results.length);
  const failed = results.filter(r => !r.pass);
  if (failed.length) console.log('FAILED:', JSON.stringify(failed, null, 1));
  c.close();
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error('ERR', e); process.exit(2); });
