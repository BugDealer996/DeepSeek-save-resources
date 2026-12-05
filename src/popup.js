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
