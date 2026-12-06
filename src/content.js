/**
 * content.js — runs on any AI chat page in the isolated world.
 * Local-only: detects identical / ≥90% similar text or uploaded files inside
 * the SAME AI + SAME conversation, and asks before the message is sent.
 */
(function () {
  'use strict';

  const T = (window.DSR_I18N && window.DSR_I18N.t) || function (k) { return k; };
  const S = window.DSR_SUMMARIZER;
  const SIM = window.DSR_SIMILARITY;
  const SITES = window.DSR_SITES;
  const PARSER = window.AITidyFileParser;
  const GATE = window.DSR_UPLOAD_GATE;
  const LANG = (window.DSR_I18N && window.DSR_I18N.lang) || 'en';

  let settings = {
    enabled: true, cacheEnabled: true, compressEnabled: true, optimizeSend: true,
    keepRecent: 2, compressRatio: 0.25
  };
  let seenCount = 0;
  let modalOpen = false;
  const allowed = new Map();
  // Files observed on this page since the last send, parsed to text.
  // They are checked together with the prompt when the user sends.
  let pendingFiles = [];

  function ctx() {
    const url = location.href;
    const site = (SITES && SITES.match(url)) || { id: 'unknown', name: 'AI' };
    return {
      url,
      scope: (SITES && SITES.scope(url)) || site.id + '|default',
      siteId: site.id,
      siteName: site.name,
      conversationId: (SITES && SITES.conversationId(url)) || 'default'
    };
  }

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
    return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  function renderBadge() {
    let badge = document.getElementById('dsr-badge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'dsr-badge';
      badge.className = 'dsr-badge-fixed';
      badge.title = LANG === 'zh' ? 'AI Save Resources 正在工作' : 'AI Save Resources is active';
      (document.body || document.documentElement).appendChild(badge);
    }
    // A filled SVG stays crisp at small sizes; the ⚡ glyph renders as a
    // blurry platform emoji on some systems.
    const count = seenCount > 0 ? '<span class="dsr-badge-count">' + seenCount + '</span>' : '';
    badge.innerHTML =
      '<svg class="dsr-bolt" viewBox="0 0 24 24" aria-hidden="true">' +
        '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>' + count;
  }

  function flashBadge() {
    renderBadge();
    const badge = document.getElementById('dsr-badge');
    if (!badge) return;
    badge.classList.add('dsr-badge-live');
    clearTimeout(badge._timer);
    badge._timer = setTimeout(function () { badge.classList.remove('dsr-badge-live'); }, 1200);
  }

  const PROMPT_KEYS = ['prompt', 'message', 'input', 'question', 'query', 'text', 'content'];

  function getPrompt(body) {
    if (!body || typeof body !== 'object') return '';
    for (const key of PROMPT_KEYS) {
      if (typeof body[key] === 'string' && body[key].trim()) return body[key];
    }
    if (Array.isArray(body.messages)) {
      for (let i = body.messages.length - 1; i >= 0; i--) {
        const m = body.messages[i];
        if (m && m.role === 'user') {
          const c = m.content;
          if (typeof c === 'string') return c;
          if (Array.isArray(c)) {
            return c.map(function (part) {
              if (typeof part === 'string') return part;
              return (part && (part.text || part.content)) || '';
            }).join(' ');
          }
        }
      }
    }
    return '';
  }

  /**
   * 发送时优化：只复制并改写 prompt 所在字段，其他字段（会话 ID、模型、参数）原样保留。
   * 返回 null 表示无需改写，inject 就会用原始请求体发送。
   */
  function optimizeBody(body) {
    if (!SIM || !SIM.optimizeForSend || !body || typeof body !== 'object') return null;
    let next = null;
    for (const key of PROMPT_KEYS) {
      if (typeof body[key] === 'string' && body[key].trim()) {
        const optimized = SIM.optimizeForSend(body[key]);
        if (optimized !== body[key]) {
          next = next || Object.assign({}, body);
          next[key] = optimized;
        }
        return next;
      }
    }
    if (Array.isArray(body.messages)) {
      for (let i = body.messages.length - 1; i >= 0; i -= 1) {
        const m = body.messages[i];
        if (!m || m.role !== 'user') continue;
        if (typeof m.content === 'string') {
          const optimized = SIM.optimizeForSend(m.content);
          if (optimized !== m.content) {
            next = Object.assign({}, body, { messages: body.messages.slice() });
            next.messages[i] = Object.assign({}, m, { content: optimized });
          }
          return next;
        }
        if (Array.isArray(m.content)) {
          const idx = m.content.findIndex(function (part) {
            return typeof part === 'string' || (part && typeof part.text === 'string');
          });
          if (idx >= 0) {
            const part = m.content[idx];
            const value = typeof part === 'string' ? part : part.text;
            const optimized = SIM.optimizeForSend(value);
            if (optimized !== value) {
              const copy = m.content.slice();
              copy[idx] = typeof part === 'string' ? optimized : Object.assign({}, part, { text: optimized });
              next = Object.assign({}, body, { messages: body.messages.slice() });
              next.messages[i] = Object.assign({}, m, { content: copy });
            }
            return next;
          }
        }
        return null;
      }
    }
    return null;
  }

  /** Returns the user's decision: 'continue' | 'cancel' | 'cache'. */
  function askDuplicate(info) {
    return new Promise(function (resolve) {
      if (modalOpen) { resolve('continue'); return; }
      modalOpen = true;

      const overlay = document.createElement('div');
      overlay.id = 'dsr-cache-modal';
      overlay.className = 'dsr-overlay';
      overlay.innerHTML =
        '<div class="dsr-card" role="dialog" aria-modal="true">' +
          '<div class="dsr-icon"><svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden="true">' +
            '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg></div>' +
          '<h2 class="dsr-title"></h2>' +
          '<p class="dsr-desc"></p>' +
          '<div class="dsr-preview"><div class="dsr-preview-text"></div></div>' +
          '<div class="dsr-actions"></div>' +
        '</div>';

      const title = info.kind === 'file' ? T('hitTitleFile') : (info.exact ? T('hitTitle') : T('hitTitleSimilar'));
      overlay.querySelector('.dsr-title').textContent = title;

      const desc = info.exact
        ? T('hitDescExact')
        : T('hitDescSimilar').replace('{score}', Math.round((info.score || 0) * 100) + '%');
      overlay.querySelector('.dsr-desc').textContent = desc;

      const preview = info.preview || '';
      overlay.querySelector('.dsr-preview-text').textContent = preview.length > 180 ? preview.slice(0, 180) + '…' : preview;

      const actions = overlay.querySelector('.dsr-actions');
      const primary = document.createElement('button');
      primary.className = 'dsr-btn dsr-btn-primary';
      if (info.canUseCache) {
        primary.textContent = T('btnUseCache');
        primary.addEventListener('click', function () {
          primary.classList.add('dsr-saved-btn');
          primary.textContent = '✓ ' + T('savedToast');
          const icon = overlay.querySelector('.dsr-icon');
          if (icon) icon.classList.add('dsr-joy');
          setTimeout(function () { close('cache'); }, 480);
        });
      } else {
        primary.textContent = T('btnContinue');
        primary.addEventListener('click', function () { close('continue'); });
      }
      const ghost = document.createElement('button');
      ghost.className = 'dsr-btn dsr-btn-ghost';
      ghost.textContent = info.canUseCache ? T('btnResend') : T('btnCancel');
      ghost.addEventListener('click', function () { close('cancel'); });
      actions.appendChild(primary);
      actions.appendChild(ghost);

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
      overlay.addEventListener('click', function (e) { if (e.target === overlay) close('cancel'); });
      (document.body || document.documentElement).appendChild(overlay);
      requestAnimationFrame(function () { overlay.classList.add('dsr-in'); });
    });
  }

  function rememberDecision(msg) {
    seenCount += 1;
    flashBadge();
    sendToBg(Object.assign({ type: 'RECORD_DECISION' }, msg));
  }

  function allowKey(text) {
    if (!text) return '';
    if (SIM && SIM.signature) {
      const sig = SIM.signature(text, 1600);
      return sig.len + ':' + sig.text;
    }
    return text.length + ':' + text.slice(0, 1600);
  }

  function isAllowed(text) {
    const key = allowKey(text);
    if (!key) return false;
    const at = allowed.get(key);
    // 只用来挡住同一次发送里 fetch/XHR 双通道重复弹窗。
    // 之前 5 分钟的豁免会让用户短时间内再次发送相同内容也不拦截。
    return !!at && Date.now() - at < 2 * 1000;
  }

  function allow(text) {
    const key = allowKey(text);
    if (key) allowed.set(key, Date.now());
  }

  async function handleDuplicate(text, info) {
    const base = ctx();
    const meta = Object.assign({}, base, {
      text: text,
      kind: info.kind || 'prompt',
      fileName: info.fileName || '',
      score: info.score || 0,
      exact: !!info.exact,
      canUseCache: !!info.canUseCache && base.siteId === 'deepseek',
      preview: info.preview || (info.entry && info.entry.preview) || text.slice(0, 120),
      hit: info.entry
    });
    window.postMessage({ __dsr: true, type: 'DSR_MODAL_OPEN', id: info.id }, '*');
    const decision = await askDuplicate(meta);
    rememberDecision({
      scope: base.scope, siteId: base.siteId, siteName: base.siteName,
      conversationId: base.conversationId, kind: meta.kind, decision: decision,
      score: meta.score, fileName: meta.fileName, text: text,
      tokens: info.tokens || 0
    });
    if (decision !== 'cancel') allow(text);
    return decision;
  }

  /** Remember the parsed text of each file uploaded on this page. */
  function recordFileBaselines(base, files) {
    files.forEach(function (pf) {
      if (!pf.hash) return;
      sendToBg({
        type: 'RECORD_SEEN', scope: base.scope, hash: pf.hash, text: pf.text,
        siteId: base.siteId, siteName: base.siteName,
        conversationId: base.conversationId, kind: 'file', fileName: pf.name
      });
    });
  }

  /** Handle a network request decision requested by inject.js. */
  async function handleIntercept(data) {
    const result = { __dsr: true, type: 'DSR_FETCH_RESULT', id: data.id, action: 'pass' };

    // 发送时优化：把优化后的请求体挂到结果上，inject 会用它替换原始请求。
    // 只在真正放行时生效；取消/缓存回放不会用到。
    const body = data.body || {};
    if (settings.enabled && settings.optimizeSend !== false) {
      try {
        const optimized = optimizeBody(body);
        if (optimized) result.body = optimized;
      } catch (e) { /* 优化失败则原样发送，绝不影响用户 */ }
    }

    if (!settings.enabled) {
      window.postMessage(result, '*');
      return;
    }

    const base = ctx();
    // 只把最近 10 分钟内上传的文件算作「本次随消息一起发送」，
    // 避免整个页面生命周期里最早的附件污染后面的对话。
    const now = Date.now();
    pendingFiles = pendingFiles.filter(function (pf) { return now - pf.at < 10 * 60 * 1000; });

    const prompt = getPrompt(body);
    if ((SITES && !SITES.looksLikeChat()) || (!prompt && !pendingFiles.length)) {
      window.postMessage(result, '*');
      return;
    }

    let hash = '';
    if (prompt) {
      try { hash = await sha256(prompt); } catch (e) { /* ignore */ }
      if (hash) result.hash = hash;
    }

    if (prompt && isAllowed(prompt)) {
      window.postMessage(result, '*');
      return;
    }

    let exactHit = null;
    let similarHit = null;
    let promptScore = 0;
    if (prompt) {
      if (settings.cacheEnabled && hash) {
        const lookup = await sendToBg({ type: 'CACHE_LOOKUP', hash: hash, scope: base.scope });
        if (lookup.ok && lookup.hit && lookup.entry) exactHit = lookup.entry;
      }
      const duplicate = await sendToBg({
        type: 'FIND_DUPLICATE', scope: base.scope, text: prompt, hash: hash, kind: 'prompt'
      });
      if (duplicate.ok && duplicate.hit) similarHit = duplicate.entry;
      promptScore = duplicate.exact ? 1 : (duplicate.score || 0);
    }

    // 文件在「发送」这一刻一起查重：只有 ≥90% 相似才命中。
    // 上传阶段完全不拦截，所以不存在「继续没上传」「取消要点两次」。
    let fileHit = null;
    for (const pf of pendingFiles) {
      if (isAllowed(pf.text)) continue;
      const dup = await sendToBg({
        type: 'FIND_DUPLICATE', scope: base.scope, text: pf.text, hash: pf.hash, kind: 'file'
      });
      if (dup.ok && dup.hit) {
        fileHit = { pf: pf, entry: dup.entry, score: dup.exact ? 1 : (dup.score || 0), exact: !!dup.exact };
        break;
      }
    }

    const hasHit = !!(exactHit || similarHit || fileHit);
    if (!hasHit) {
      // 第一次发送要留下查重基线，否则第二次永远查不到第一次。
      if (prompt && hash) {
        sendToBg({
          type: 'RECORD_SEEN', scope: base.scope, hash: hash, text: prompt,
          siteId: base.siteId, siteName: base.siteName,
          conversationId: base.conversationId, kind: 'prompt'
        });
      }
      recordFileBaselines(base, pendingFiles);
      pendingFiles = [];
      window.postMessage(result, '*');
      return;
    }

    // 一次发送只弹一个窗。文件命中优先展示，因为那是用户刚加进来的附件。
    let info;
    let decisionText;
    if (fileHit) {
      decisionText = fileHit.pf.text;
      info = {
        id: data.id, kind: 'file', entry: fileHit.entry,
        score: fileHit.score, exact: fileHit.exact, canUseCache: false,
        fileName: fileHit.pf.name,
        preview: fileHit.entry.preview || fileHit.pf.name,
        tokens: fileHit.entry.tokens || 0
      };
    } else {
      const entry = exactHit || similarHit;
      decisionText = prompt;
      info = {
        id: data.id, kind: 'prompt', entry: entry,
        score: exactHit ? 1 : promptScore, exact: !!exactHit, canUseCache: !!exactHit,
        preview: entry.preview || (entry.prompt || '').slice(0, 120),
        tokens: entry.tokens || 0
      };
    }

    const decision = await handleDuplicate(decisionText, info);

    if (decision === 'cancel') {
      // 取消 = 真实请求根本不发（inject 会用空响应替代）。
      // 页面、输入框、其他附件一律不动；用户改完再发即可。
      result.action = 'cancel';
    } else if (decision === 'cache' && exactHit) {
      result.action = 'cache';
      result.entry = exactHit;
      sendToBg({ type: 'RECORD_HIT', hash: result.hash });
    } else {
      result.action = 'pass';
    }

    if (result.action === 'pass') {
      // 真正发出去的内容记成基线；未命中的文件也要记，方便下次识别。
      if (prompt && hash && !exactHit && !similarHit) {
        sendToBg({
          type: 'RECORD_SEEN', scope: base.scope, hash: hash, text: prompt,
          siteId: base.siteId, siteName: base.siteName,
          conversationId: base.conversationId, kind: 'prompt'
        });
      }
      recordFileBaselines(base, pendingFiles.filter(function (pf) { return !fileHit || pf !== fileHit.pf; }));
      // 双通道（fetch + XHR）短暂豁免，避免同一次发送弹两次。
      allow(decisionText);
      if (result.body) {
        try { allow(getPrompt(result.body)); } catch (e) { /* ignore */ }
      }
      pendingFiles = [];
    }

    window.postMessage(result, '*');

    // Keep DeepSeek response caching working for newly sent prompts.
    if (result.action === 'pass' && base.siteId === 'deepseek') result._cachePrompt = prompt;
  }

  /**
   * PASSIVELY observe uploaded files. We never block the site's event and
   * never re-dispatch anything — the site receives the file normally.
   * Parsed text is buffered and checked together with the prompt at send time.
   */
  function observeFiles(files) {
    if (!settings.enabled || !SITES || !SITES.looksLikeChat() || !PARSER) return;
    if (!files || !files.length) return;
    Array.prototype.forEach.call(files, function (file) {
      if (!PARSER.isSupported(file.name)) return;
      PARSER.parseFile(file, {
        workerSrc: chrome.runtime.getURL('vendor/pdf.worker.min.js')
      }).then(function (parsed) {
        const text = (parsed && parsed.text) || '';
        if (!text.trim()) return;
        return sha256(text).then(function (hash) {
          pendingFiles.push({ name: file.name, text: text, hash: hash, at: Date.now() });
          if (pendingFiles.length > 12) pendingFiles = pendingFiles.slice(-12);
        }, function () {
          pendingFiles.push({ name: file.name, text: text, hash: '', at: Date.now() });
          if (pendingFiles.length > 12) pendingFiles = pendingFiles.slice(-12);
        });
      }).catch(function () { /* 解析失败：文件照常上传，只是不参与查重 */ });
    });
  }

  chrome.runtime.sendMessage({ type: 'GET_STATE' }, function (resp) {
    if (resp && resp.ok && resp.settings) settings = resp.settings;
  });
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes.dsr_settings && changes.dsr_settings.newValue) {
      settings = Object.assign({}, settings, changes.dsr_settings.newValue);
    }
  });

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
        tokens: tokens,
        scope: ctx().scope
      });
    }
  });

  // 只读观察上传，绝不拦截、绝不重放事件。
  // 查重统一放到「发送」时刻：取消只是不发请求，页面和附件完全不动。
  if (GATE && GATE.install) {
    GATE.install(document, observeFiles, {
      enabled: function () {
        return !!(settings.enabled && SITES && SITES.looksLikeChat());
      }
    });
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === 'PING') sendResponse({ ok: true });
  });

  renderBadge();
})();
