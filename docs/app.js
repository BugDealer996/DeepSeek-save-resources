(function () {
  'use strict';

  var ZH = /^zh/i.test(navigator.language || 'zh');
  var DICT = ZH ? {
    navFeat:'功能', navDemo:'体验', navInstall:'安装', navFaq:'问答', navGh:'GitHub',
    pill:'100% 本地运行 · 零 API 调用',
    heroTitle:'同一个问题，<br><span class="grad">别再问第二遍。</span>',
    heroDesc:'在任意 AI 聊天页，同一个 AI 同一对话里重复发送文本或上传相似文件时，AI Save Resources 会先拦一下，问你要不要继续。全部判断都在浏览器本地完成。',
    heroDownload:'下载插件 ZIP', heroGh:'查看源码', heroNote:'无需账号 · 无需密钥 · 不会跨 AI 混用记录',
    cardTitle:'重复拦截工作台', cardModel:'LOCAL GUARD', again:'再次发送', scanning:'本地相似度检测',
    modalTitle:'这个问题你刚才问过', modalDesc:'消息还没发出去。继续发送，还是停止？', modalContinue:'继续发送', modalCancel:'停止发送',
    cardFoot:'仅当前 AI 当前对话生效 · 零上传',
    st1:'网络请求', st2:'上传内容', st3:'本地运行',
    fk:'WHY IT WORKS', ft:'四层设计，省得明明白白', fd:'不请求任何服务，所有判断都在浏览器本地完成。重复先问，不误伤别的 AI。',
    f1t:'重复内容先拦截', f1d:'文本相似度 ≥90% 时弹窗确认。相同问题、相似文件都不会悄悄再发一遍。',
    f2t:'任意当前 AI', f2d:'DeepSeek、ChatGPT、Claude、Gemini 或自定义 AI 页面都可工作；只比较当前 AI 当前对话。',
    f3t:'文件也能比对', f3d:'PDF、DOCX、XLSX、PPTX、TXT、Markdown、代码文件都在本地提取文字后比对。',
    f4t:'轻量拦截历史', f4d:'只存时间、AI、对话 ID、相似度和一小段预览，最多 100 条；不保存完整原文。',
    dk:'TRY IT LIVE', dt:'亲手玩一玩', dd:'下面的检测直接运行插件里的真实相似度算法，数据不会离开你的浏览器。',
    d1t:'输入一条内容', d1d:'先点「模拟第一次发送」，再改几个字点「再次发送」。',
    d2t:'检测结果', d2d:'相似度达到 90% 就会触发拦截确认。',
    inputPlaceholder:'例如：1+1 等于几？', firstSend:'模拟第一次发送', againSend:'再次发送 / 检测',
    resultPlaceholder:'等待检测…', historyDemo:'历史预览', historyEmpty:'还没有记录',
    ik:'GET STARTED', it:'三步装好，之后自动工作', id:'无需编译，无需命令行，直接在 Chrome 中加载即可。',
    s1t:'下载插件', s1d:'点页面上的下载按钮拿到 ZIP，解压后得到含 manifest.json 的文件夹。',
    s2t:'加载到 Chrome', s2d:'打开扩展页面，开启开发者模式，点击「加载已解压的扩展程序」并选择文件夹。',
    s3t:'在任意 AI 页面使用', s3d:'正常聊天或上传文件。同一对话里重复发送时，会先弹窗确认。',
    fqk:'GOOD TO KNOW', fqt:'常见问题',
    q1:'会上传我输入的内容吗？', a1:'不会。相似度判断、文件解析、历史记录全部在本机完成，插件不发起任何网络请求。',
    q2:'跨 AI 会互相拦截吗？', a2:'不会。记录按「AI + 当前对话」隔离：在 DeepSeek 问过 1+1，再去 ChatGPT 问同样的问题不会触发拦截。',
    q3:'历史会保存原文吗？', a3:'不会保存完整原文。每条记录只有时间、AI、对话 ID、相似度、类型和一小段预览，最多 100 条，可一键清空。',
    q4:'扫描版 PDF 怎么办？', a4:'扫描版图片 PDF 没有文字层，无法提取文本；需要先做 OCR，再上传 TXT / Markdown 等文本格式。',
    ct:'开源、免费、即刻可用', cd:'下载 ZIP 解压后，在 Chrome 扩展页加载即可。', cb:'下载插件 ZIP', dn:'纯本地运行 · 无 API 调用 · MIT 开源',
    resultHit:'相似度 {score}%，达到 90% 阈值，会弹窗确认。',
    resultMiss:'相似度 {score}%，未达到 90%，正常发送。',
    resultFirst:'已记录第一次发送，试着改几个字再检测。',
    resultEmpty:'请先输入内容。',
    demoHistory:'{time} · DeepSeek / demo123 · 对话 · {score}%'
  } : {
    navFeat:'Features', navDemo:'Try it', navInstall:'Install', navFaq:'FAQ', navGh:'GitHub',
    pill:'100% local · Zero API calls',
    heroTitle:'Don’t ask twice.<br><span class="grad">Save the quota.</span>',
    heroDesc:'On any AI chat page, AI Save Resources checks repeated text or uploaded files inside the same AI chat before you send again. Everything runs locally in your browser.',
    heroDownload:'Download ZIP', heroGh:'View source', heroNote:'No account · No API key · No cross-AI mixing',
    cardTitle:'Duplicate guard', cardModel:'LOCAL GUARD', again:'Send again', scanning:'Local similarity check',
    modalTitle:'You just asked this', modalDesc:'Nothing has been sent yet. Send anyway, or cancel?', modalContinue:'Send anyway', modalCancel:'Cancel',
    cardFoot:'Same AI + same chat only · Zero upload',
    st1:'Network calls', st2:'Uploads', st3:'Local runtime',
    fk:'WHY IT WORKS', ft:'Four layers, all local', fd:'No services, no uploads. Repeats get checked, other AI chats stay untouched.',
    f1t:'Check repeats first', f1d:'Similarity ≥90% triggers a confirmation. Repeated questions or files never slip through silently.',
    f2t:'Any current AI', f2d:'Works on DeepSeek, ChatGPT, Claude, Gemini or custom AI pages — scoped to the current chat.',
    f3t:'Files too', f3d:'PDF, DOCX, XLSX, PPTX, TXT, Markdown and code files are parsed locally before comparison.',
    f4t:'Tiny history', f4d:'Time, AI, chat ID, similarity and a short preview only — max 100 records, no full text.',
    dk:'TRY IT LIVE', dt:'Play with it', dd:'This demo runs the exact similarity module used by the extension. Nothing leaves your browser.',
    d1t:'Enter something', d1d:'Click "Save first send", tweak a few words, then click "Check again".',
    d2t:'Result', d2d:'At 90% similarity the duplicate guard would ask first.',
    inputPlaceholder:'e.g. What is 1+1?', firstSend:'Save first send', againSend:'Check again',
    resultPlaceholder:'Waiting…', historyDemo:'History preview', historyEmpty:'No records yet',
    ik:'GET STARTED', it:'Three steps, then it just works', id:'No build, no terminal — load it directly in Chrome.',
    s1t:'Download', s1d:'Get the ZIP and unzip it into a folder with manifest.json.',
    s2t:'Load in Chrome', s2d:'Open the extensions page, enable developer mode, and choose "Load unpacked".',
    s3t:'Use on any AI page', s3d:'Chat or upload files as usual. Repeats in the same chat are checked first.',
    fqk:'GOOD TO KNOW', fqt:'Common questions',
    q1:'Does it upload what I type?', a1:'No. Similarity checks, file parsing and history all stay on your machine.',
    q2:'Does it mix chats across AIs?', a2:'No. Records are scoped to AI + current chat. Asking 1+1 on DeepSeek will not block the same question on ChatGPT.',
    q3:'Does history store full text?', a3:'No. Only time, AI, chat ID, similarity, type and a short preview — max 100 records, clearable in one click.',
    q4:'What about scanned PDFs?', a4:'Image-only PDFs have no text layer. Run OCR first, then upload TXT or Markdown.',
    ct:'Open source, free, ready now', cd:'Download the ZIP, unzip it, then load it in Chrome.', cb:'Download ZIP', dn:'100% local · No API calls · MIT license',
    resultHit:'Similarity {score}% — above 90%, confirmation would appear.',
    resultMiss:'Similarity {score}% — below 90%, the message would send.',
    resultFirst:'First send saved. Change a few words and check again.',
    resultEmpty:'Please enter something first.',
    demoHistory:'{time} · DeepSeek / demo123 · chat · {score}%'
  };

  function t(k) { return DICT[k] || k; }

  document.querySelectorAll('[data-i18n]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
  document.querySelectorAll('[data-i18n-html]').forEach(function (el) { el.innerHTML = t(el.getAttribute('data-i18n-html')); });
  document.querySelectorAll('[data-i18n-ph]').forEach(function (el) { el.placeholder = t(el.getAttribute('data-i18n-ph')); });

  var progress = document.getElementById('progress');
  function onScroll() {
    var h = document.documentElement;
    var max = h.scrollHeight - h.clientHeight;
    progress.style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + '%';
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  window.addEventListener('pointermove', function (e) {
    document.documentElement.style.setProperty('--mx', e.clientX + 'px');
    document.documentElement.style.setProperty('--my', e.clientY + 'px');
  });

  var stored = '';
  var input = document.getElementById('rawInput');
  var score = document.getElementById('score');
  var result = document.getElementById('resultText');
  var history = document.getElementById('historyPreview');

  function time() {
    var d = new Date();
    return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
  }

  function render(value, pct) {
    score.textContent = pct;
    result.textContent = value;
    history.textContent = t('demoHistory').replace('{time}', time()).replace('{score}', pct);
  }

  document.getElementById('firstBtn').addEventListener('click', function () {
    var text = input.value.trim();
    if (!text) { render(t('resultEmpty'), '—'); return; }
    stored = text;
    render(t('resultFirst'), '100%');
  });

  document.getElementById('againBtn').addEventListener('click', function () {
    var text = input.value.trim();
    if (!text || !stored) { render(t('resultEmpty'), '—'); return; }
    var sim = window.DSR_SIMILARITY;
    var pct = sim ? Math.round(sim.similarity(text, stored) * 100) : 0;
    render(t(pct >= 90 ? 'resultHit' : 'resultMiss').replace('{score}', pct), pct + '%');
  });
})();
