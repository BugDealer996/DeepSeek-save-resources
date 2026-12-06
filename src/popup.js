(function () {
  'use strict';

  const I18N = window.DSR_I18N;
  const T = I18N.t;

  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    el.textContent = T(el.getAttribute('data-i18n'));
  });
  document.documentElement.lang = I18N.lang;

  function send(msg) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(msg, function (r) { resolve(r || {}); });
    });
  }

  function pad(v) { return v < 10 ? '0' + v : String(v); }
  function formatTime(ts) {
    const d = new Date(ts || Date.now());
    const now = new Date();
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return same ? hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  }

  function decisionLabel(d) {
    if (d === 'cancel') return T('decisionCancel');
    if (d === 'cache') return T('decisionCache');
    return T('decisionContinue');
  }

  function renderHistory(history) {
    const box = document.getElementById('historyList');
    const section = document.getElementById('historySection');
    box.innerHTML = '';
    if (!history || !history.length) {
      section.hidden = false;
      const empty = document.createElement('div');
      empty.className = 'empty-history';
      empty.textContent = T('emptyHistory');
      box.appendChild(empty);
      return;
    }
    history.slice(0, 12).forEach(function (rec) {
      const item = document.createElement('div');
      item.className = 'history-item';
      const row = document.createElement('div');
      row.className = 'history-row';
      const name = document.createElement('strong');
      const conv = rec.conversationId && rec.conversationId !== 'default'
        ? ' / ' + String(rec.conversationId).slice(0, 6) : '';
      name.textContent = (rec.siteName || rec.siteId || 'AI') + conv;
      const result = document.createElement('span');
      result.textContent = decisionLabel(rec.decision);
      row.appendChild(name);
      row.appendChild(result);

      const meta = document.createElement('div');
      meta.className = 'history-meta';
      const kind = rec.kind === 'file' ? T('kindFile') : T('kindPrompt');
      const detail = rec.fileName || rec.preview || '';
      const score = rec.score ? Math.round(rec.score * 100) + '% · ' : '';
      meta.textContent = [formatTime(rec.at), kind, score + detail].filter(Boolean).join(' · ');
      item.appendChild(row);
      item.appendChild(meta);
      box.appendChild(item);
    });
    section.hidden = false;
  }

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

  function load() {
    send({ type: 'GET_STATE' }).then(function (resp) {
      if (!resp.ok) return;
      const st = resp.stats || {};
      animateNumber(document.getElementById('dsr-saved-num'), (st.blocks || 0) + (st.cacheHits || 0));
      renderHistory(resp.history || []);
    });
  }

  document.getElementById('dsr-status').addEventListener('click', function () {
    const label = document.getElementById('dsr-status-text');
    label.textContent = T('checking');
    send({ type: 'PING_TAB' }).then(function (resp) {
      label.textContent = resp.injected ? T('checkOk') : T('checkFail');
      const row = document.getElementById('dsr-status');
      row.classList.remove('bump');
      void row.offsetWidth;
      row.classList.add('bump');
      setTimeout(function () { row.classList.remove('bump'); }, 520);
    });
  });

  document.getElementById('dsr-clear').addEventListener('click', function () {
    if (!window.confirm(T('confirmClear'))) return;
    send({ type: 'CACHE_CLEAR' }).then(function () { window.location.reload(); });
  });

  document.getElementById('dsr-site').addEventListener('click', function () {
    chrome.tabs.create({ url: 'https://bugdealer996.github.io/ai-save-resources/' });
  });

  load();
})();
