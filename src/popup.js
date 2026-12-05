/**
 * popup.js — 弹窗逻辑：语言自动适配、开关、统计展示
 */
(function () {
  'use strict';

  const T = window.DSR_I18N.t;

  // 应用所有 data-i18n 文案
  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    el.textContent = T(el.getAttribute('data-i18n'));
  });
  document.documentElement.lang = window.DSR_I18N.lang;
  document.getElementById('dsr-auto-hint').textContent = T('autoOnHint');

  const cacheToggle = document.getElementById('dsr-cache-toggle');
  const compressToggle = document.getElementById('dsr-compress-toggle');
  const statusEl = document.getElementById('dsr-status');

  function send(msg) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(msg, function (r) { resolve(r || {}); });
    });
  }

  // 加载状态
  send({ type: 'GET_STATE' }).then(function (resp) {
    if (!resp.ok) return;
    const s = resp.settings || {};
    cacheToggle.checked = s.cacheEnabled !== false;
    compressToggle.checked = s.compressEnabled !== false;
    statusEl.textContent = s.enabled === false ? T('statusOff') : T('statusOn');
    statusEl.classList.toggle('dsr-off', s.enabled === false);

    const st = resp.stats || {};
    animateNumber('dsr-stat-hits', st.cacheHits || 0);
    animateNumber('dsr-stat-saved', st.tokensSaved || 0);
    animateNumber('dsr-stat-comp', st.compressions || 0);
    animateNumber('dsr-stat-req', st.totalRequests || 0);

    const note = document.getElementById('dsr-cache-note');
    note.textContent = (resp.cacheCount || 0) + ' ' + T('cacheCount');

    // 自检信息：让用户直接看到插件是否真的拦截到了请求
    const isZh = window.DSR_I18N.lang === 'zh';
    const head = document.getElementById('dsr-debug-head');
    const body = document.getElementById('dsr-debug');
    head.textContent = isZh ? '最近帮你拦下的一次' : 'LAST ONE CAUGHT FOR YOU';
    const dbg = resp.debug;
    if (!dbg) {
      body.textContent = isZh
        ? '尚未捕获请求。请在 DeepSeek 网页发送一条消息后重新打开本面板。'
        : 'No request captured yet. Send a message on DeepSeek, then reopen this panel.';
      body.classList.remove('dsr-debug-ok');
    } else {
      const ago = Math.max(0, Math.round((Date.now() - (dbg.at || 0)) / 1000));
      let action;
      if (dbg.action === 'cache') action = isZh ? '用了缓存' : 'cache hit';
      else if (dbg.action === 'pass') action = isZh ? '正常发送' : 'forwarded';
      else if (dbg.action === 'recognized') action = isZh ? '已识别（处理中）' : 'recognized';
      else if (String(dbg.action).indexOf('unrecognized') === 0) {
        action = isZh
          ? '请求已捕获但结构未识别（IDE 里可反馈）'
          : 'captured but structure unrecognized';
      } else action = dbg.action;
      body.style.whiteSpace = 'pre-wrap';
      body.textContent =
        (isZh ? '时间：' : 'Time: ') + ago + (isZh ? ' 秒前' : 's ago') + '  ·  ' +
        (isZh ? '处理：' : 'Action: ') + action + '  ·  ' +
        (isZh ? '消息数：' : 'Messages: ') + (dbg.messages || 0) + '\n' +
        (dbg.prompt ? (isZh ? '提问：' : 'Prompt: ') + dbg.prompt : (isZh ? '（无提问内容）' : '(no prompt)'));
      body.classList.add('dsr-debug-ok');
    }
  });

  function animateNumber(id, target) {
    const el = document.getElementById(id);
    let current = 0;
    const step = Math.max(1, Math.ceil(target / 20));
    const timer = setInterval(function () {
      current += step;
      if (current >= target) {
        el.textContent = target.toLocaleString();
        clearInterval(timer);
      } else {
        el.textContent = current.toLocaleString();
      }
    }, 28);
  }

  // 开关切换
  cacheToggle.addEventListener('change', function () {
    send({ type: 'SET_SETTINGS', settings: { cacheEnabled: cacheToggle.checked } });
  });
  compressToggle.addEventListener('change', function () {
    send({ type: 'SET_SETTINGS', settings: { compressEnabled: compressToggle.checked } });
  });

  // 自检当前 DeepSeek 页面是否已注入（直接问当前标签页，最可靠）
  document.getElementById('dsr-check').addEventListener('click', function () {
    const result = document.getElementById('dsr-check-result');
    result.textContent = T('checking');
    result.classList.remove('dsr-fail');
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const tab = tabs && tabs[0];
      if (!tab || !tab.url || tab.url.indexOf('chat.deepseek.com') < 0) {
        result.textContent = isZhNow()
          ? '当前不是 DeepSeek 聊天页，请先打开 chat.deepseek.com'
          : 'Not on DeepSeek chat — open chat.deepseek.com first';
        result.classList.add('dsr-fail');
        return;
      }
      try {
        chrome.tabs.sendMessage(tab.id, { type: 'PING' }, function (resp) {
          const ok = !chrome.runtime.lastError && resp && resp.ok;
          result.textContent = ok ? T('checkOk') : T('checkFail');
          result.classList.toggle('dsr-fail', !ok);
        });
      } catch (e) {
        result.textContent = T('checkFail');
        result.classList.add('dsr-fail');
      }
    });
  });

  function isZhNow() { return window.DSR_I18N.lang === 'zh'; }

  // 清空缓存
  document.getElementById('dsr-clear').addEventListener('click', function () {
    if (!window.confirm(T('clearConfirm'))) return;
    send({ type: 'CACHE_CLEAR' }).then(function () { window.location.reload(); });
  });

  // 打开介绍网页
  document.getElementById('dsr-site').addEventListener('click', function () {
    chrome.tabs.create({ url: 'https://bugdealer996.github.io/DeepSeek-save-resources/' });
  });
})();
