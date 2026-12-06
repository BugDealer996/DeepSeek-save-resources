/*
 * 案例测试 - 规格第1条:发问题时回溯类似问题
 * 真实模块 + 真实弹窗按钮点击驱动 send-time 查重链路。
 */
const { CDP, getJSON } = require('./cdp.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PORT = process.env.E2E_PORT || 9555;

async function main() {
  const ts = await getJSON(`http://127.0.0.1:${PORT}/json`);
  const t = ts.find(x => x.type === 'page' && x.url.includes('8792'));
  const c = new CDP(t.webSocketDebuggerUrl);
  await c.ready; await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Page.navigate', { url: 'http://localhost:8792/harness.html' }); await sleep(1600);

  const out = [];
  async function reset() {
    await c.eval(`(function(){
      window.__bg.seen=[];window.__bg.decisions=[];window.__site.arrivals=[];
      window.__dialog.log=[];window.__dialog.lastResolved=null;
      if(window.__memo)window.__memo.clear();
      var ov=document.querySelector('.dsr-overlay');if(ov)ov.parentNode.removeChild(ov);
      return true;
    })()`);
    await sleep(80);
  }
  // seed a baseline by "first send" (this is what RECORD_SEEN does on a clean send)
  async function seed(text) {
    await c.eval(`(function(){
      window.__bg.seen.push({scope:'localhost|default',hash:'seedhash',text:${JSON.stringify(text)},kind:'prompt'});
    })()`);
  }
  // fire DSR_INTERCEPT and get the decision; optionally click a real dialog button
  async function sendPrompt(text, clickWhich) {
    const id = 't_' + Date.now() + '_' + Math.floor(Math.random()*1000);
    const pending = c.eval(`new Promise(function(resolve){
      function onMsg(e){
        if(e.data && e.data.type==='DSR_FETCH_RESULT' && e.data.id===${JSON.stringify(id)}){
          window.removeEventListener('message',onMsg);
          resolve({action:e.data.action, hasBody:!!e.data.body});
        }
      }
      window.addEventListener('message',onMsg);
      window.postMessage({__dsr:true,type:'DSR_INTERCEPT',id:${JSON.stringify(id)},
        body:{messages:[{role:'user',content:${JSON.stringify(text)}}]}},'*');
      setTimeout(function(){resolve({action:'TIMEOUT'});},6000);
    })`);
    let dialogInfo = null;
    if (clickWhich) {
      for (let i=0;i<40;i++){
        const d = await c.eval(`(function(){var o=document.querySelector('.dsr-overlay');return o?{open:true,p:document.querySelector('.dsr-btn-primary')?document.querySelector('.dsr-btn-primary').textContent:null,g:document.querySelector('.dsr-btn-ghost')?document.querySelector('.dsr-btn-ghost').textContent:null}:{open:false};})()`);
        if (d.open) {
          dialogInfo = d;
          const sel = clickWhich==='ghost' ? '.dsr-btn-ghost' : '.dsr-btn-primary';
          await c.eval(`document.querySelector(${JSON.stringify(sel)}).click();true`);
          break;
        }
        await sleep(50);
      }
    } else {
      await sleep(500);
    }
    const result = await pending;
    return { result, dialogInfo, log: await c.eval('window.__dialog.log'), lastResolved: await c.eval('window.__dialog.lastResolved') };
  }

  const Q = '如何评估一个大语言模型的推理能力?';

  // T1: 首次提问(无历史) -> 直接发送,不弹窗
  await reset();
  let r = await sendPrompt('这是一个全新的问题 about quantum physics', null);
  out.push({id:'T1',name:'首次提问(无历史)→直接发送',expect:'action=pass,不弹窗',
    pass:r.result.action==='pass' && r.log.length===0,
    data:{result:r.result,dialogCount:r.log.length}});

  // T2: 重复提问 -> 弹窗 -> 点"继续发送" -> 真实发送
  await reset();
  await seed(Q);
  r = await sendPrompt(Q, 'primary');
  out.push({id:'T2',name:'重复提问→点继续→发送',expect:'弹窗,点继续后action=pass',
    pass:r.result.action==='pass' && r.dialogInfo && r.lastResolved==='continue',
    data:{result:r.result,dialog:r.dialogInfo,lastResolved:r.lastResolved,log:r.log}});

  // T3: 重复提问 -> 弹窗 -> 点"取消发送" -> 拦截(不发送)
  await reset();
  await seed(Q);
  r = await sendPrompt(Q, 'ghost');
  out.push({id:'T3',name:'重复提问→点取消→拦截发送',expect:'弹窗,点取消后action=cancel',
    pass:r.result.action==='cancel' && r.dialogInfo && r.lastResolved==='cancel',
    data:{result:r.result,dialog:r.dialogInfo,lastResolved:r.lastResolved,log:r.log}});

  // T4: 相似问题(改写寒暄,≥90%) -> 弹窗
  await reset();
  await seed('请告诉我怎么学习 Python 编程');
  r = await sendPrompt('你好,请告诉我怎么学习 Python 编程,谢谢', 'primary');
  out.push({id:'T4',name:'相似问题(加寒暄)→弹窗',expect:'弹窗拦截确认',
    pass:!!r.dialogInfo,
    data:{dialog:r.dialogInfo,log:r.log,result:r.result}});

  // T5: 完全不同问题 -> 不弹窗,直接发送
  await reset();
  await seed('今天北京天气怎么样');
  r = await sendPrompt('帮我写一段快速排序的 Python 代码', null);
  out.push({id:'T5',name:'不同问题→不弹窗直接发送',expect:'action=pass,不弹窗',
    pass:r.result.action==='pass' && r.log.length===0,
    data:{result:r.result,dialogCount:r.log.length}});

  // T6: 点取消后同一次事件重放(模拟 fetch+XHR 双通道)应沿用 cancel,不二次弹窗
  await reset();
  await seed(Q);
  // first send with cancel
  r = await sendPrompt(Q, 'ghost');
  const logAfterFirst = r.log.length;
  // immediate resend of SAME text (within 20s) should reuse memo=cancel, no new dialog
  const r2 = await sendPrompt(Q, null);
  out.push({id:'T6',name:'取消后同内容重放→沿用取消不二次弹窗',expect:'action=cancel,无新增弹窗',
    pass:r2.result.action==='cancel' && r2.log.length===logAfterFirst,
    data:{firstResult:r.result,secondResult:r2.result,logBefore:logAfterFirst,logAfter:r2.log.length}});

  console.log('===== 规格第1条:文本发送回溯 案例测试 =====');
  out.forEach(x=>console.log(`[${x.id}] ${x.name} ${x.pass?'PASS':'FAIL'}\n    期望:${x.expect}\n    实际:${JSON.stringify(x.data)}`));
  console.log(`\n===== ${out.filter(x=>x.pass).length}/${out.length} passed =====`);
  c.close();
}
main().catch(e=>{console.error('FATAL',e);process.exit(1);});
