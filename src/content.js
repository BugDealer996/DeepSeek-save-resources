/**
 * content.js — 在 DeepSeek 页面 ISOLATED world 运行
 * 职责：SHA-256 计算、缓存查询、用户确认弹窗、上下文压缩调度。
 */
(function () {
  'use strict';

  const T = (window.DSR_I18N && window.DSR_I18N.t) || function (k) { return k; };
  const S = window.DSR_SUMMARIZER;
  const LANG = (window.DSR_I18N && window.DSR_I18N.lang) || 'en';

  let settings = {
    enabled: true, cacheEnabled: true, compressEnabled: true,
    keepRecent: 2, compressRatio: 0.25
  };

  let seenCount = 0;
  let firstSeen = false;

  /** 左下角常驻状态标：一进页面就显示"待命"，用户随时能看到插件在工作 */
  function ensureBadge() {
    let badge = document.getElementById('dsr-badge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'dsr-badge';
      badge.className = 'dsr-badge-fixed';
      badge.addEventListener('click', function () {
        chrome.runtime.sendMessage({ type: 'OPEN_POPUP' });
      });
      badge.title = LANG === 'zh' ? '点击查看插件状态' : 'Click to view extension status';
      badge.style.pointerEvents = 'auto';
      badge.style.cursor = 'pointer';
      (document.body || document.documentElement).appendChild(badge);
    }
    return badge;
  }

  function renderBadge() {
    const badge = ensureBadge();
    badge.textContent = seenCount > 0
      ? (LANG === 'zh' ? '⚡ 已拦截 ' : '⚡ Intercepted ') + seenCount
      : (LANG === 'zh' ? '⚡ 省资源已待命 · 正常聊天即可' : '⚡ Ready · Just chat normally');
  }

  function updateBadge() {
    renderBadge();
    const badge = ensureBadge();
    badge.classList.add('dsr-badge-live');
    clearTimeout(badge._timer);
    badge._timer = setTimeout(function () { badge.classList.remove('dsr-badge-live'); }, 2200);
  }

  // 加载初始设置
  chrome.runtime.sendMessage({ type: 'GET_STATE' }, function (resp) {
    if (resp && resp.ok && resp.settings) settings = resp.settings;
  });

  // 设置变化时实时同步（popup 中修改后立即生效）
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes.dsr_settings && changes.dsr_settings.newValue) {
      settings = { ...settings, ...changes.dsr_settings.newValue };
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

  function getLastUserPrompt(messages) {
    if (!Array.isArray(messages)) return '';
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        const c = messages[i].content;
        return typeof c === 'string' ? c : JSON.stringify(c);
      }
    }
    return '';
  }

  /** 显示缓存命中确认弹窗，返回用户是否选择使用缓存 */
  function askUseCache(entry) {
    return new Promise(function (resolve) {
      // 避免重复弹窗
      const existing = document.getElementById('dsr-cache-modal');
      if (existing) existing.remove();

      const overlay = document.createElement('div');
      overlay.id = 'dsr-cache-modal';
      overlay.className = 'dsr-overlay';
      overlay.innerHTML =
        '<div class="dsr-card" role="dialog" aria-modal="true">' +
          '<div class="dsr-card-head">' +
            '<div class="dsr-spark">' +
              '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>' +
              '</svg>' +
            '</div>' +
            '<div class="dsr-badge">' + T('hitBadge') + '</div>' +
          '</div>' +
          '<h2 class="dsr-title">' + T('hitTitle') + '</h2>' +
          '<p class="dsr-desc">' + T('hitDesc') + '</p>' +
          '<div class="dsr-preview">' +
            '<div class="dsr-preview-label">' + T('cachePreview') + '</div>' +
            '<div class="dsr-preview-text"></div>' +
          '</div>' +
          '<div class="dsr-meta">' + T('hitFrom') + '</div>' +
          '<div class="dsr-actions">' +
            '<button class="dsr-btn dsr-btn-primary">' +
              '<b>' + T('btnUseCache') + '</b><small>' + T('btnUseCacheHint') + '</small>' +
            '</button>' +
            '<button class="dsr-btn dsr-btn-ghost">' +
              '<b>' + T('btnResend') + '</b><small>' + T('btnResendHint') + '</small>' +
            '</button>' +
          '</div>' +
        '</div>';

      const previewText = overlay.querySelector('.dsr-preview-text');
      const answer = (entry && entry.response) || (entry && entry.content) || '';
      previewText.textContent = answer.length > 240 ? answer.slice(0, 240) + '…' : answer;

      function close(value) {
        overlay.classList.remove('dsr-in');
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }, 180);
        resolve(value);
      }

      overlay.querySelector('.dsr-btn-primary').addEventListener('click', function () { close(true); });
      overlay.querySelector('.dsr-btn-ghost').addEventListener('click', function () { close(false); });

      (document.body || document.documentElement).appendChild(overlay);
      requestAnimationFrame(function () { overlay.classList.add('dsr-in'); });
    });
  }

  /** 右下角轻量提示 */
  function showToast(message, accent) {
    let toast = document.getElementById('dsr-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'dsr-toast';
      toast.className = 'dsr-toast';
      (document.body || document.documentElement).appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.toggle('dsr-toast-accent', !!accent);
    toast.classList.add('dsr-toast-in');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () {
      toast.classList.remove('dsr-toast-in');
    }, 3200);
  }

  /** 处理来自 inject.js 的请求决策 */
  async function handleIntercept(data) {
    const result = {
      __dsr: true,
      type: 'DSR_FETCH_RESULT',
      id: data.id,
      action: 'pass'
    };

    if (!settings.enabled) {
      window.postMessage(result, '*');
      return;
    }

    const body = data.body || {};
    const prompt = getLastUserPrompt(body.messages);
    let hash = '';
    try { hash = await sha256(prompt); } catch (e) { hash = ''; }
    if (hash) result.hash = hash;

    // ① 精确缓存匹配
    if (settings.cacheEnabled && hash) {
      const lookup = await sendToBg({ type: 'CACHE_LOOKUP', hash: hash });
      if (lookup.ok && lookup.hit && lookup.entry) {
        const useCache = await askUseCache(lookup.entry);
        if (useCache) {
          await sendToBg({ type: 'RECORD_HIT', hash: hash });
          result.action = 'cache';
          result.entry = lookup.entry;
          window.postMessage(result, '*');
          return;
        }
      }
    }

    // ② 上下文压缩：早期轮次 → 本地抽取式摘要
    if (settings.compressEnabled && S && Array.isArray(body.messages)) {
      try {
        const comp = S.compressMessages(body.messages, {
          keepRecent: settings.keepRecent,
          ratio: settings.compressRatio
        });
        if (comp.changed) {
          result.body = { ...body, messages: comp.messages };
          await sendToBg({ type: 'RECORD_COMPRESSION', savedTokens: comp.savedTokens });
          showToast(T('compressedBadge') + ' · −' + comp.savedTokens + ' tokens', true);
        }
      } catch (e) { /* 压缩失败不影响正常发送 */ }
    }

    window.postMessage(result, '*');
  }

  /** 接收 inject.js 的消息 */
  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data || event.data.__dsr !== true) return;

    if (event.data.type === 'DSR_INTERCEPT') {
      handleIntercept(event.data).catch(function () {
        // 决策链任何异常都要放行，绝不卡住用户请求
        window.postMessage({
          __dsr: true, type: 'DSR_FETCH_RESULT', id: event.data.id, action: 'pass'
        }, '*');
      });
    } else if (event.data.type === 'DSR_REQUEST_SEEN') {
      // 每次真正拦截到聊天请求都计数、记录，并在页面上可见
      seenCount += 1;
      updateBadge();
      sendToBg({ type: 'RECORD_REQUEST' });
      sendToBg({
        type: 'RECORD_DEBUG',
        url: event.data.url || '',
        action: event.data.action || 'pass',
        prompt: event.data.prompt || '',
        messages: event.data.messages || 0
      });
      if (!firstSeen) {
        firstSeen = true;
        // 首次拦截时用大白话说明插件在做什么，之后只靠角落小标提示，不打扰用户
        showToast(LANG === 'zh'
          ? '已自动帮你盯着了，重复问题会问你一声 ✓'
          : 'Watching for repeat questions — I will ask you ✓', true);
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

  // 响应后台的注入自检
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === 'PING') sendResponse({ ok: true });
  });

  // 一进页面就显示待命状态，让用户立刻确认插件已加载
  renderBadge();

  // 页面加载提示：明确告诉用户"不用设置，正常聊天即可"
  setTimeout(function () {
    if (settings.enabled) showToast(T('readyToast'));
  }, 1200);
})();
