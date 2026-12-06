/*
 * Cross-site "stop upload" suite.
 *
 * Proves the X-out is generic: the same remover must dismiss the attachment
 * chip created by DeepSeek (icon div + mousedown), ChatGPT (aria-labelled SVG
 * button + click) and Gemini (shadow root + pointerdown), without touching the
 * typed message or any other attachment.
 */
const { CDP, getJSON } = require('./cdp.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PORT = process.env.E2E_PORT || 9555;

async function main() {
  const ts = await getJSON(`http://127.0.0.1:${PORT}/json`);
  const t = ts.find(x => x.type === 'page' && x.url.includes('8792'));
  if (!t) throw new Error('no page target');
  const c = new CDP(t.webSocketDebuggerUrl);
  await c.ready; await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Page.navigate', { url: 'http://localhost:8792/harness.html' });
  await sleep(1600);

  const results = [];
  async function reset(style) {
    await c.eval(`(function(){
      window.__bg.seen=[];window.__bg.decisions=[];window.__site.arrivals=[];
      window.__site.resetChips();
      window.__chipStyle=${JSON.stringify(style)};
      window.__dialog.log=[];window.__dialog.lastResolved=null;
    document.getElementById('composer').value='请分析这两份报告';
    window.__siteDecoys={preview:0,copy:0,edit:0};
    if(window.__memo)window.__memo.clear();
      var ov=document.querySelector('.dsr-overlay');if(ov)ov.parentNode.removeChild(ov);
      return true;
    })()`);
    await sleep(80);
  }
  async function upload(name, content) {
    await c.eval(`(function(){
      var f=new File([${JSON.stringify(content)}],${JSON.stringify(name)},{type:'text/plain',lastModified:1});
      var dt=new DataTransfer();dt.items.add(f);
      var i=document.getElementById('plainFile');i.files=dt.files;
      i.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
      i.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
      return true;
    })()`);
    await sleep(1700); // longer than the 1.5s picker de-dupe window
  }
  async function clickGhost() {
    for (let i = 0; i < 40; i++) {
      const has = await c.eval(`!!document.querySelector('.dsr-btn-ghost')`);
      if (has) {
        await c.eval(`document.querySelector('.dsr-btn-ghost').click();true`);
        await sleep(500);
        return true;
      }
      await sleep(50);
    }
    return false;
  }
  async function snapshot() {
    return c.eval(`({
      chips: window.__site.chipNames(),
      removed: window.__site.removed,
      text: document.getElementById('composer').value,
      resolved: window.__dialog.lastResolved,
      arrivals: window.__site.arrivals.length,
      decoys: window.__siteDecoys
    })`);
  }

  for (const style of ['deepseek', 'deepseek-hidden', 'chatgpt', 'gemini']) {
    await reset(style);
    const content = 'UNIQUE BASELINE for ' + style + ' chip style 2026';
    const name = 'ADS2003-TC2_cw_coverage.txt';
    // First upload lays the baseline; second is the duplicate we stop.
    await upload(name, content);
    await upload(name, content);
    const dialogShown = await c.eval(`!!document.querySelector('.dsr-overlay')`);
    const clicked = await clickGhost();
    const s = await snapshot();
    results.push({
      id: style,
      name: `${style} 附件点停止上传`,
      expect: '弹窗，取消后对应卡片被叉掉，正文保留',
      pass: dialogShown && clicked && s.chips.indexOf(name) < 0 &&
            s.removed.indexOf(name) >= 0 && s.text === '请分析这两份报告' &&
            s.resolved === 'cancel' &&
            s.decoys.preview === 0 && s.decoys.copy === 0 && s.decoys.edit === 0,
      data: { dialogShown, clicked, ...s }
    });
  }

  // No-shake safety: no synthetic hover/move events, and scroll offsets stay
  // put while the chip is removed. This is what made the real page "jitter".
  await reset('deepseek');
  await c.eval(`(function(){
    var probe=document.createElement('div');
    probe.id='scrollProbe';
    probe.style.cssText='height:60px;overflow:auto;position:fixed;top:0;left:0;width:50px;z-index:1';
    probe.innerHTML='<div style="height:600px"></div>';
    document.body.appendChild(probe);
    probe.scrollTop=123;
    window.__scrollProbe=probe;
    window.__hoverEvents=[];
    ['pointerover','pointermove','mousemove'].forEach(function(t){
      document.addEventListener(t,function(){window.__hoverEvents.push(t);},true);
    });
    return true;
  })()`);
  const shakeContent = 'NO SHAKE baseline content 2026-12-06';
  await upload('shake.txt', shakeContent);
  await upload('shake.txt', shakeContent);
  const shakeDialog = await c.eval(`!!document.querySelector('.dsr-overlay')`);
  const shakeClick = await clickGhost();
  const shake = await c.eval(`({
    scrollTop: window.__scrollProbe.scrollTop,
    hovers: window.__hoverEvents.length,
    chips: window.__site.chipNames(),
    text: document.getElementById('composer').value
  })`);
  results.push({
    id: 'no-shake',
    name: '叉掉附件不抖动',
    expect: '无 pointerover/pointermove/mousemove，滚动位置保持 123，正文保留',
    pass: shakeDialog && shakeClick && shake.hovers === 0 &&
          shake.scrollTop === 123 && shake.chips.indexOf('shake.txt') < 0 &&
          shake.text === '请分析这两份报告',
    data: { shakeDialog, shakeClick, ...shake }
  });
  await c.eval(`(function(){
    var p=document.getElementById('scrollProbe');if(p&&p.parentNode)p.parentNode.removeChild(p);
    return true;
  })()`);

  // Regression: CW2_watermark.txt cancelled while a message-area
  // CW2_watermark.ipynb chip has a preview button. The old 8-char prefix
  // matched both and opened the preview panel.
  await reset('deepseek');
  const similarName = 'CW2_watermark.txt';
  const similarContent = 'PREFIX COLLISION baseline content for cw2 watermark';
  await upload(similarName, similarContent);
  await upload(similarName, similarContent);
  const similarDialog = await c.eval(`!!document.querySelector('.dsr-overlay')`);
  const similarClick = await clickGhost();
  const similar = await c.eval(`({
    chips: window.__site.chipNames(),
    decoys: window.__siteDecoys,
    ipynbStillThere: !!document.querySelector('#messages .attachment-chip'),
    text: document.getElementById('composer').value
  })`);
  results.push({
    id: 'prefix',
    name: '相似文件名不误开预览',
    expect: 'CW2_watermark.txt 被叉掉，消息里 CW2_watermark.ipynb 的预览按钮点击数 0',
    pass: similarDialog && similarClick && similar.chips.indexOf(similarName) < 0 &&
          similar.decoys.preview === 0 && similar.ipynbStillThere &&
          similar.text === '请分析这两份报告',
    data: { similarDialog, similarClick, ...similar }
  });

  // Regression: real DeepSeek hides its file input OUTSIDE the composer.
  // Anchoring the search on the input's ancestors then finds nothing and the
  // cancelled attachment survives. The remover must derive the composer from
  // the visible editor instead.
  await reset('deepseek');
  await c.eval(`(function(){
    var i=document.getElementById('plainFile');
    document.getElementById('remotePickerHost').appendChild(i);
    document.getElementById('remotePickerHost').style.display='block';
    return true;
  })()`);
  const remoteContent = 'REMOTE PICKER baseline content 2026-12-06';
  await upload('remote.txt', remoteContent);
  await upload('remote.txt', remoteContent);
  const remoteDialog = await c.eval(`!!document.querySelector('.dsr-overlay')`);
  const remoteClick = await clickGhost();
  const remote = await snapshot();
  results.push({
    id: 'remote-picker',
    name: 'file input 在 composer 外时仍能叉掉附件',
    expect: 'remote.txt 被叉掉，正文保留',
    pass: remoteDialog && remoteClick && remote.chips.indexOf('remote.txt') < 0 &&
          remote.removed.indexOf('remote.txt') >= 0 && remote.text === '请分析这两份报告',
    data: { remoteDialog, remoteClick, ...remote }
  });
  await c.eval(`(function(){
    var i=document.getElementById('plainFile');
    document.getElementById('composerBox').appendChild(i);
    document.getElementById('remotePickerHost').style.display='none';
    return true;
  })()`);

  // Multi-attachment safety: only the duplicate chip goes away.
  await reset('deepseek');
  await c.eval(`(function(){
    var add=function(n,txt){
      var f=new File([txt],n,{type:'text/plain',lastModified:1});
      var dt=new DataTransfer();dt.items.add(f);
      var i=document.getElementById('plainFile');i.files=dt.files;
      i.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    };
    add('dupe.txt','MULTI baseline duplicate content alpha');
    add('keep.txt','MULTI other unique attachment content beta');
    return true;
  })()`);
  await sleep(1700);
  await c.eval(`(function(){
    var f=new File(['MULTI baseline duplicate content alpha'],'dupe.txt',{type:'text/plain',lastModified:1});
    var dt=new DataTransfer();dt.items.add(f);
    var i=document.getElementById('plainFile');i.files=dt.files;
    i.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  })()`);
  await sleep(600);
  const multiClick = await clickGhost();
  const sm = await snapshot();
  results.push({
    id: 'multi',
    name: '多附件时只叉掉重复的那个',
    expect: 'dupe.txt 消失，keep.txt 与正文都在',
    pass: multiClick && sm.chips.indexOf('dupe.txt') < 0 &&
          sm.chips.indexOf('keep.txt') >= 0 && sm.text === '请分析这两份报告',
    data: { multiClick, ...sm }
  });

  console.log('===== 跨站点 X 掉附件测试 =====');
  results.forEach(r => {
    console.log(`\n[${r.id}] ${r.name}  ${r.pass ? 'PASS' : 'FAIL'}`);
    console.log('    期望:', r.expect);
    console.log('    实际:', JSON.stringify(r.data));
  });
  const passed = results.filter(r => r.pass).length;
  console.log(`\n===== ${passed}/${results.length} chip-style scenarios passed =====`);
  c.close();
  if (passed !== results.length) process.exitCode = 1;
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
