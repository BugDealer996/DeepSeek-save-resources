/**
 * popup.js — 极简弹窗：只显示"已帮你省下几次"和两个小按钮。
 */
(function () {
  'use strict';

  const T = window.DSR_I18N.t;

  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    el.textContent = T(el.getAttribute('data-i18n'));
  });
  document.documentElement.lang = window.DSR_I18N.lang;

  function send(msg) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(msg, function (r) { resolve(r || {}); });
    });
  }

  // 显示省下的次数（缓存命中 + 压缩次数，都是实际帮用户省下的）
  send({ type: 'GET_STATE' }).then(function (resp) {
    if (!resp.ok) return;
    const st = resp.stats || {};
    const saved = (st.cacheHits || 0) + (st.compressions || 0);
    animateNumber(document.getElementById('dsr-saved-num'), saved);
  });

  function animateNumber(el, target) {
    if (!el) return;
    let current = 0;
    const step = Math.max(1, Math.ceil(target / 15));
    const timer = setInterval(function () {
      current += step;
      if (current >= target) {
        el.textContent = target.toLocaleString();
        clearInterval(timer);
        if (target > 0) {
          el.classList.add('bump');
          setTimeout(function () { el.classList.remove('bump'); }, 500);
        }
      } else {
        el.textContent = current.toLocaleString();
      }
    }, 26);
  }

  document.getElementById('dsr-clear').addEventListener('click', function () {
    if (!window.confirm(T('clearConfirm'))) return;
    send({ type: 'CACHE_CLEAR' }).then(function () { window.location.reload(); });
  });

  document.getElementById('dsr-site').addEventListener('click', function () {
    chrome.tabs.create({ url: 'https://bugdealer996.github.io/DeepSeek-save-resources/' });
  });
})();
