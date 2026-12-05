/**
 * content.js — 在 DeepSeek 页面 ISOLATED world 运行
 * 极简逻辑：拦截到提问 → 精确/相似命中历史回答 → 弹窗让用户选"直接用"或"还是问"。
 */
(function () {
  'use strict';

  const T = (window.DSR_I18N && window.DSR_I18N.t) || function (k) { return k; };
  const S = window.DSR_SUMMARIZER;
  const SIM = window.DSR_SIMILARITY;
  const LANG = (window.DSR_I18N && window.DSR_I18N.lang) || 'en';
  const ZH = LANG === 'zh';

  let settings = {
    enabled: true, cacheEnabled: true, compressEnabled: true,
    keepRecent: 2, compressRatio: 0.25
  };
  let seenCount = 0;
  let firstSeen = false;
  let modalOpen = false; // 同一时刻只弹一个窗

  // ---------- 页面状态标（极简：只有一个小圆点+数字） ----------
  function renderBadge() {
    let badge = document.getElementById('dsr-badge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'dsr-badge';
      badge.className = 'dsr-badge-fixed';
      badge.title = ZH ? '节省资源插件正在工作' : 'Save Resources is active';
      (document.body || document.documentElement).appendChild(badge);
    }
    badge.textContent = seenCount > 0 ? '⚡' + seenCount : '⚡';
  }

  function flashBadge() {
    renderBadge();
    const badge = document.getElementById('dsr-badge');
    badge.classList.add('dsr-badge-live');
    clearTimeout(badge._timer);
    badge._timer = setTimeout(function () { badge.classList.remove('dsr-badge-live'); }, 1200);
  }

  chrome.runtime.sendMessage({ type: 'GET_STATE' }, function (resp) {
    if (resp && resp.ok && resp.settings) settings = resp.settings;
  });
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes.dsr_settings && changes.dsr_settings.newValue) {
      settings = Object.assign({}, settings, changes.dsr_settings.newValue);
    }
  });

  function sendToBg(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (resp) { resolve(resp || { ok: false }); });
      } catch (e) { resolve({ ok: false }); }
    });
  }

  async function sha256(text) {
    const data = new TextEncoder().encode(text || '');
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function getPrompt(body) {
    if (!body || typeof body !== 'object') return '';
    if (typeof body.prompt === 'string') return body.prompt;
    if (Array.isArray(body.messages)) {
      for (let i = body.messages.length - 1; i >= 0; i--) {
        if (body.messages[i] && body.messages[i].role === 'user') {
          const c = body.messages[i].content;
          return typeof c === 'string' ? c : JSON.stringify(c);
        }
      }
    }
    return '';
  }

  /**
   * 极简确认弹窗：两个大白话按钮。
   * 返回 true=用上次的回答（不问），false=照常问。
   */
  function askUseCache(entry, isSimilar) {
    return new Promise(function (resolve) {
      if (modalOpen) { resolve(false); return; }
      modalOpen = true;

      const overlay = document.createElement('div');
      overlay.id = 'dsr-cache-modal';
      overlay.className = 'dsr-overlay';
      overlay.innerHTML =
        '<div class="dsr-card" role="dialog" aria-modal="true">' +
          '<div class="dsr-icon">' +
            '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
              '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>' +
            '</svg>' +
          '</div>' +
          '<h2 class="dsr-title">' + (isSimilar ? T('hitTitleSimilar') : T('hitTitle')) + '</h2>' +
          '<p class="dsr-desc">' + T('hitDesc') + '</p>' +
          '<div class="dsr-preview">' +
            '<div class="dsr-preview-text"></div>' +
          '</div>' +
          '<div class="dsr-actions">' +
            '<button class="dsr-btn dsr-btn-primary">' + T('btnUseCache') + '</button>' +
            '<button class="dsr-btn dsr-btn-ghost">' + T('btnResend') + '</button>' +
          '</div>' +
        '</div>';

      const answer = (entry && (entry.response || entry.content)) || '';
      overlay.querySelector('.dsr-preview-text').textContent =
        answer.length > 180 ? answer.slice(0, 180) + '…' : answer;

      let settled = false;
      function close(value) {
        if (settled) return;
        settled = true;
        modalOpen = false;
        overlay.classList.remove('dsr-in');
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }, 160);
        resolve(value);
      }

      var primaryBtn = overlay.querySelector('.dsr-btn-primary');
      var saving = false;
      primaryBtn.addEventListener('click', function () {
        if (settled || saving) return;
        saving = true;
        // 小惊喜：按钮变绿说「已省下」，图标开心地跳一下，再关闭
        primaryBtn.classList.add('dsr-saved-btn');
        primaryBtn.textContent = '✓ ' + (ZH ? '已省下！' : 'Saved!');
        var icon = overlay.querySelector('.dsr-icon');
        if (icon) icon.classList.add('dsr-joy');
        setTimeout(function () { close(true); }, 520);
      });
      overlay.querySelector('.dsr-btn-ghost').addEventListener('click', function () { close(false); });
      overlay.addEventListener('click', function (e) { if (e.target === overlay) close(false); });

      (document.body || document.documentElement).appendChild(overlay);
      requestAnimationFrame(function () { overlay.classList.add('dsr-in'); });
    });
  }

  /** 处理来自 inject.js 的决策请求 */
  async function handleIntercept(data) {
    const result = { __dsr: true, type: 'DSR_FETCH_RESULT', id: data.id, action: 'pass' };

    if (!settings.enabled) {
      window.postMessage(result, '*');
      return;
    }

    const body = data.body || {};
    const prompt = getPrompt(body);
    if (!prompt) {
      window.postMessage(result, '*');
      return;
    }

    let hash = '';
    try { hash = await sha256(prompt); } catch (e) { /* ignore */ }
    if (hash) result.hash = hash;

    if (settings.cacheEnabled && hash) {
      // ① 精确匹配
      const lookup = await sendToBg({ type: 'CACHE_LOOKUP', hash: hash });
      let hit = lookup.ok && lookup.hit && lookup.entry ? lookup.entry : null;
      let isSimilar = false;

      // ② 相似匹配：类似问题也弹窗确认
      if (!hit && SIM) {
        const similar = await sendToBg({ type: 'CACHE_FIND_SIMILAR', prompt: prompt });
        if (similar.ok && similar.entry) {
          hit = similar.entry;
          isSimilar = true;
          // 用相似条目的 hash 记录命中，便于统计
          result.hash = similar.hash || hash;
        }
      }

      if (hit) {
        // 弹窗出现前先通知 inject.js 延长等待：
        // 在用户明确选择之前，消息绝对不会被发出去。
        window.postMessage({ __dsr: true, type: 'DSR_MODAL_OPEN', id: data.id }, '*');
        const useCache = await askUseCache(hit, isSimilar);
        if (useCache) {
          result.action = 'cache';
          result.entry = hit;
          // ① 先把决策发出去（关键：不能 await 后台统计，否则后台卡住会导致超时放行）
          window.postMessage(result, '*');
          // ② 统计异步进行，即使失败也不影响拦截结果
          sendToBg({ type: 'RECORD_HIT', hash: result.hash });
          return;
        }
      }
    }

    // ③ 上下文压缩（仅 OpenAI 风格 messages 请求；网页端由服务端管理上下文，不改写）
    if (settings.compressEnabled && S && Array.isArray(body.messages)) {
      try {
        const comp = S.compressMessages(body.messages, {
          keepRecent: settings.keepRecent,
          ratio: settings.compressRatio
        });
        if (comp.changed) {
          result.body = Object.assign({}, body, { messages: comp.messages });
          await sendToBg({ type: 'RECORD_COMPRESSION', savedTokens: comp.savedTokens });
        }
      } catch (e) { /* 压缩失败不影响发送 */ }
    }

    window.postMessage(result, '*');
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data || event.data.__dsr !== true) return;

    if (event.data.type === 'DSR_INTERCEPT') {
      handleIntercept(event.data).catch(function () {
        window.postMessage({
          __dsr: true, type: 'DSR_FETCH_RESULT', id: event.data.id, action: 'pass'
        }, '*');
      });
    } else if (event.data.type === 'DSR_REQUEST_SEEN') {
      seenCount += 1;
      flashBadge();
      sendToBg({ type: 'RECORD_REQUEST' });
      if (!firstSeen) {
        firstSeen = true;
        // 首次：一句大白话，之后不再打扰
        setTimeout(function () {
          const toast = document.createElement('div');
          toast.id = 'dsr-toast';
          toast.className = 'dsr-toast dsr-toast-in';
          toast.textContent = ZH ? '已在帮你省额度 ✓' : 'Saving quota for you ✓';
          (document.body || document.documentElement).appendChild(toast);
          setTimeout(function () { toast.classList.remove('dsr-toast-in'); }, 2600);
        }, 600);
      }
    } else if (event.data.type === 'DSR_CACHE_RESPONSE') {
      const d = event.data;
      const tokens = S ? S.estimateTokens((d.response && d.response.content) || '') : 0;
      sendToBg({
        type: 'CACHE_SAVE',
        hash: d.hash,
        prompt: d.prompt,
        response: (d.response && d.response.content) || '',
        reasoning: (d.response && d.response.reasoning) || '',
        model: d.model || '',
        tokens: tokens
      });
    }
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === 'PING') sendResponse({ ok: true });
  });

  renderBadge();
})();
