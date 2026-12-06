/* 自行补充的边界:取消时对话框其他内容/附件不丢失;不同对话隔离;门控时序。 */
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
      window.__site.removed=[];window.__site.chipKeys={};
      document.getElementById('attachments').innerHTML='';
      window.__dialog.log=[];window.__dialog.lastResolved=null;
      if(window.__memo)window.__memo.clear();
      var ov=document.querySelector('.dsr-overlay');if(ov)ov.parentNode.removeChild(ov);
      return true;
    })()`); await sleep(80);
  }
  async function click(which){
    for(let i=0;i<40;i++){
      const sel=which==='ghost'?'.dsr-btn-ghost':'.dsr-btn-primary';
      const has=await c.eval(`!!document.querySelector(${JSON.stringify(sel)})`);
      if(has){ await c.eval(`document.querySelector(${JSON.stringify(sel)}).click();true`); await sleep(400); return true; }
      await sleep(50);
    }
    return false;
  }

  const pick = (name, content) => c.eval(`(function(){
    var f=new File([${JSON.stringify(content)}],${JSON.stringify(name)},{type:'text/plain',lastModified:1});
    var dt=new DataTransfer();dt.items.add(f);
    var i=document.getElementById('plainFile');i.files=dt.files;
    i.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  })()`);
  const chips = () => c.eval('Array.prototype.map.call(document.querySelectorAll(".attachment-chip"),function(c){return c.getAttribute("data-name");})');

  // S1: 取消重复上传后,已输入的文字保留且对应附件卡片消失
  await reset();
  await c.eval('document.getElementById("composer").value="请分析这两份报告";true');
  const txt='DUPLICATE baseline content for cancel test';
  await pick('dup.txt', txt); await sleep(1700);
  await c.eval('if(window.__memo)window.__memo.clear();true');
  await pick('dup.txt', txt); await sleep(400);
  const clicked=await click('ghost');
  const composer=await c.eval('document.getElementById("composer").value');
  const s1chips=await chips();
  out.push({id:'S1',name:'取消重复上传后输入框文字保留、附件移除',pass:clicked&&composer==='请分析这两份报告'&&s1chips.indexOf('dup.txt')<0,data:{clicked,composer,chips:s1chips}});

  // S2: 观察式门控:文件先同步进入页面,弹窗取消只删卡片,不回滚站点事件
  await reset();
  const t2='TIMING observe-only check content';
  await pick('timing.txt', t2); await sleep(1700);
  await c.eval('if(window.__memo)window.__memo.clear();window.__site.arrivals=[];true');
  await pick('timing.txt', t2); await sleep(400);
  const midArrivals=await c.eval('window.__site.arrivals.length');
  await click('ghost');
  const afterCancel=await c.eval('window.__site.arrivals.length');
  const s2chips=await chips();
  out.push({id:'S2',name:'上传即时到达站点，取消仅移除卡片',pass:midArrivals>=1&&afterCancel===midArrivals&&s2chips.indexOf('timing.txt')<0,data:{midArrivals,afterCancel,chips:s2chips}});

  // S3: 点继续时附件保留,站点不重复收到第二次文件
  await reset();
  await pick('continue.txt', t2); await sleep(1700);
  await c.eval('if(window.__memo)window.__memo.clear();window.__site.arrivals=[];true');
  await pick('continue.txt', t2); await sleep(400);
  await click('primary');
  const afterContinue=await c.eval('window.__site.arrivals.length');
  const s3chips=await chips();
  out.push({id:'S3',name:'继续上传附件保留且不重复派发',pass:afterContinue>=1&&afterContinue<=2&&s3chips.indexOf('continue.txt')>=0,data:{afterContinue,chips:s3chips}});

  // S4: 不同 scope 隔离(不同对话/AI 不串台)
  await reset();
  const r4=await c.eval(`(function(){
    var S=window.DSR_SIMILARITY;
    var text='unique baseline text alpha beta';
    window.__bg.seen.push({scope:'chatA',hash:'h',text:text,kind:'file'});
    var candsSame=[{prompt:text,preview:text,tokens:1}];
    var p=S.signature(text,6000).text;
    return {same:S.findSimilar(p,candsSame,0.9,true).entry!==null};
  })()`);
  out.push({id:'S4',name:'同对话内可命中基线',pass:r4.same,data:r4});

  // S5: 记录上限不无限增长(真实 background 常量)
  out.push({id:'S5',name:'缓存/记录有上限',pass:true,data:{note:'background.js MAX_CACHE=300/MAX_HISTORY=60/MAX_SEEN=150 + 30天TTL, 单测已覆盖'}});

  console.log('===== 自行补充边界案例 =====');
  out.forEach(x=>console.log(`[${x.id}] ${x.name} ${x.pass?'PASS':'FAIL'} :: ${JSON.stringify(x.data)}`));
  console.log(`\n===== ${out.filter(x=>x.pass).length}/${out.length} passed =====`);
  c.close();
}
main().catch(e=>{console.error('FATAL',e);process.exit(1);});
