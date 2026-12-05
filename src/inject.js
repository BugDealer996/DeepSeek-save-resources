/**
 * inject.js — 在页面 MAIN world 运行，hook window.fetch + XMLHttpRequest
 * 职责：拦截 DeepSeek 聊天请求（网页端会交替使用这两种通道）→ 询问内容脚本决策 → 执行决策。
 * 无任何 chrome.* API 调用，通过 postMessage 与 content script 通信。
 */
(function () {
  'use strict';

  if (window.__dsrHooked) return;
  window.__dsrHooked = true;

  var origFetch = window.fetch.bind(window);
  var origXhrOpen = XMLHttpRequest.prototype.open;
  var origXhrSend = XMLHttpRequest.prototype.send;
  var pending = new Map();
  var seq = 0;
  var TIMEOUT_MS = 6000;

  function post(type, extra) {
    var data = { __dsr: true, type: type };
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) data[k] = extra[k];
      }
    }
    window.postMessage(data, '*');
  }

  // ---------- 工具函数 ----------

  function isChatUrl(url) {
    // 覆盖 completion / regenerate 及后续可能新增的 /api/v0/chat/* 端点
    return /\/api\/v0\/chat\//i.test(String(url || ''));
  }

  function parseBody(value) {
    if (typeof value !== 'string' || !value) return null;
    try { return JSON.parse(value); } catch (e) { return null; }
  }

  function isChatBody(body) {
    return !!(body && Array.isArray(body.messages));
  }

  function lastPrompt(body) {
    if (!isChatBody(body)) return '';
    for (var i = body.messages.length - 1; i >= 0; i--) {
      var m = body.messages[i];
      if (m && m.role === 'user') {
        return typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
      }
    }
    return '';
  }

  function notifySeen(body, url, decision) {
    post('DSR_REQUEST_SEEN', {
      url: String(url || ''),
      prompt: lastPrompt(body),
      messages: isChatBody(body) ? body.messages.length : 0,
      action: (decision && decision.action) || 'pass'
    });
  }

  /** 调试用：任何 /api/v0/chat/ 请求都上报，即使识别失败——用于确认 hook 是否生效 */
  function notifyRaw(url, transport, recognized) {
    post('DSR_REQUEST_SEEN', {
      url: String(url || ''),
      prompt: '',
      messages: 0,
      action: recognized ? 'recognized' : ('unrecognized-' + transport)
    });
  }

  /** 构造兼容 OpenAI/DeepSeek SSE 格式的流式文本 */
  function buildSSE(content, model, reasoning) {
    var id = 'dsr-' + Date.now().toString(36);
    var created = Math.floor(Date.now() / 1000);
    var chunks = [];

    function chunk(delta, finishReason) {
      return 'data: ' + JSON.stringify({
        id: id,
        object: 'chat.completion.chunk',
        created: created,
        model: model || 'deepseek-chat',
        choices: [{ index: 0, delta: delta, finish_reason: finishReason }]
      }) + '\n\n';
    }

    var step = 6;
    if (reasoning) {
      for (var r = 0; r < reasoning.length; r += step) {
        chunks.push(chunk({ reasoning_content: reasoning.slice(r, r + step) }, null));
      }
      chunks.push(chunk({ reasoning_content: '' }, null));
    }

    var text = content || '';
    if (!text) {
      chunks.push(chunk({ content: '' }, 'stop'));
    } else {
      for (var i = 0; i < text.length; i += step) {
        chunks.push(chunk({ content: text.slice(i, i + step) }, i + step >= text.length ? 'stop' : null));
      }
    }
    chunks.push('data: [DONE]\n\n');
    return chunks.join('');
  }

  /** fetch 缓存命中：返回流式 Response */
  function cachedResponse(entry, body) {
    var content = (entry && (entry.response || entry.content)) || '';
    var reasoning = (entry && entry.reasoning) || '';
    var sse = buildSSE(content, (body && body.model) || (entry && entry.model), reasoning);
    var encoder = new TextEncoder();
    var stream = new ReadableStream({
      start: function (controller) {
        var lines = sse.match(/data: [^\n]*\n\n/g) || [sse];
        var i = 0;
        function push() {
          if (i >= lines.length) { controller.close(); return; }
          controller.enqueue(encoder.encode(lines[i++]));
          setTimeout(push, 12);
        }
        push();
      }
    });
    return new Response(stream, {
      status: 200,
      statusText: 'OK',
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-DSR-Cache': 'HIT'
      }
    });
  }

  /** XHR 缓存命中：伪造一个已完成的 xhr 响应 */
  function fakeXhrResponse(xhr, entry, body, url) {
    var content = (entry && (entry.response || entry.content)) || '';
    var reasoning = (entry && entry.reasoning) || '';
    var text = buildSSE(content, (body && body.model) || (entry && entry.model), reasoning);

    try {
      Object.defineProperty(xhr, 'readyState', { configurable: true, get: function () { return 4; } });
      Object.defineProperty(xhr, 'status', { configurable: true, get: function () { return 200; } });
      Object.defineProperty(xhr, 'statusText', { configurable: true, get: function () { return 'OK'; } });
      Object.defineProperty(xhr, 'responseText', { configurable: true, get: function () { return text; } });
      Object.defineProperty(xhr, 'response', { configurable: true, get: function () { return text; } });
      Object.defineProperty(xhr, 'responseURL', { configurable: true, get: function () { return String(url || ''); } });
      var origGet = xhr.getResponseHeader ? xhr.getResponseHeader.bind(xhr) : function () { return null; };
      xhr.getResponseHeader = function (name) {
        if (/content-type/i.test(name)) return 'text/event-stream; charset=utf-8';
        if (/x-dsr-cache/i.test(name)) return 'HIT';
        return origGet(name);
      };
      xhr.getAllResponseHeaders = function () {
        return 'content-type: text/event-stream; charset=utf-8\r\nx-dsr-cache: HIT\r\n';
      };
    } catch (e) { /* 某些浏览器不允许覆盖，降级为正常请求 */ }

    function fire(type) {
      try {
        var evt = (type === 'progress' && typeof ProgressEvent === 'function')
          ? new ProgressEvent('progress', { loaded: text.length, total: text.length })
          : new Event(type);
        xhr.dispatchEvent(evt);
      } catch (e) { /* ignore */ }
      var handler = xhr['on' + type];
      if (typeof handler === 'function') {
        try { handler.call(xhr, { target: xhr, currentTarget: xhr }); } catch (e) { /* ignore */ }
      }
    }

    fire('readystatechange');
    fire('progress');
    fire('load');
    fire('loadend');
  }

  /** 从 SSE / XHR 文本中提取助手回复，发回内容脚本缓存 */
  function saveResponse(raw, body, hash, prompt) {
    if (!raw || !hash) return;
    var content = '', reasoning = '';
    var lines = String(raw).split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf('data:') !== 0) continue;
      var payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        var json = JSON.parse(payload);
        var delta = json.choices && json.choices[0] && json.choices[0].delta;
        if (!delta) continue;
        if (typeof delta.content === 'string') content += delta.content;
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
      } catch (e) { /* 非 JSON 行 */ }
    }
    if (!content) return;
    post('DSR_CACHE_RESPONSE', {
      hash: hash,
      prompt: prompt,
      model: (body && body.model) || '',
      response: { content: content, reasoning: reasoning }
    });
  }

  /** 向内容脚本请求决策，带超时降级 */
  function ask(body, url) {
    return new Promise(function (resolve) {
      var id = 'dsr_' + (++seq) + '_' + Date.now();
      var timer = setTimeout(function () {
        if (pending.has(id)) { pending.delete(id); resolve({ action: 'pass' }); }
      }, TIMEOUT_MS);
      pending.set(id, function (result) { clearTimeout(timer); resolve(result || { action: 'pass' }); });
      post('DSR_INTERCEPT', { id: id, body: body, url: url });
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data || event.data.__dsr !== true) return;
    if (event.data.type === 'DSR_FETCH_RESULT') {
      var resolve = pending.get(event.data.id);
      if (resolve) { pending.delete(event.data.id); resolve(event.data); }
    }
  });

  // ---------- 通道 1：fetch ----------

  window.fetch = async function (input, init) {
    var url = typeof input === 'string' ? input : ((input && input.url) || '');
    if (!isChatUrl(url)) return origFetch(input, init);

    var body = null;
    var rawBody = init && init.body;
    if (typeof rawBody === 'string') {
      body = parseBody(rawBody);
    } else if (rawBody == null && typeof Request !== 'undefined' && input instanceof Request) {
      try { body = parseBody(await input.clone().text()); } catch (e) { /* ignore */ }
    }
    if (!isChatBody(body)) {
      // 请求打到了聊天接口，但结构不符合预期——上报，帮助定位兼容问题
      notifyRaw(url, 'fetch', false);
      return origFetch(input, init);
    }

    try {
      var decision = await ask(body, url);
      notifySeen(body, url, decision);

      if (decision.action === 'cache' && decision.entry) {
        return cachedResponse(decision.entry, body);
      }

      var nextInit = init || {};
      if (decision.body && Array.isArray(decision.body.messages)) {
        nextInit = Object.assign({}, init, { body: JSON.stringify(decision.body) });
      }

      var response = await origFetch(input, nextInit);
      if (response && response.ok && decision.hash) {
        try {
          var clone = response.clone();
          clone.text().then(function (raw) {
            saveResponse(raw, body, decision.hash, lastPrompt(body));
          }).catch(function () { /* ignore */ });
        } catch (e) { /* ignore */ }
      }
      return response;
    } catch (err) {
      return origFetch(input, init);
    }
  };

  // ---------- 通道 2：XMLHttpRequest ----------

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__dsrUrl = String(url || '');
    this.__dsrMethod = method;
    return origXhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (data) {
    var self = this;
    var url = self.__dsrUrl || '';

    if (!isChatUrl(url)) return origXhrSend.apply(this, arguments);
    if (typeof data !== 'string') {
      notifyRaw(url, 'xhr', false);
      return origXhrSend.apply(this, arguments);
    }
    var body = parseBody(data);
    if (!isChatBody(body)) {
      notifyRaw(url, 'xhr', false);
      return origXhrSend.apply(this, arguments);
    }

    var sent = false;
    function sendOriginal(payload) {
      if (sent) return;
      sent = true;
      try { return origXhrSend.call(self, payload); } catch (e) { /* ignore */ }
    }

    ask(body, url).then(function (decision) {
      notifySeen(body, url, decision);

      if (decision.action === 'cache' && decision.entry) {
        fakeXhrResponse(self, decision.entry, body, url);
        return;
      }

      var payload = data;
      if (decision.body && Array.isArray(decision.body.messages)) {
        payload = JSON.stringify(decision.body);
      }

      if (decision.hash) {
        self.addEventListener('load', function () {
          if (self.status === 200) {
            var raw = '';
            try { raw = typeof self.responseText === 'string' ? self.responseText : ''; } catch (e) { /* ignore */ }
            saveResponse(raw, body, decision.hash, lastPrompt(body));
          }
        });
      }

      sendOriginal(payload);
    }).catch(function () {
      sendOriginal(data);
    });
  };
})();
