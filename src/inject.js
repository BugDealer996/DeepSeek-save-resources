/**
 * inject.js — MAIN world hook for fetch / XMLHttpRequest.
 * Works on any AI chat page: detects chat-like request bodies, asks the
 * content script for a local duplicate decision, and holds the request until
 * the user chooses. No chrome.* APIs here.
 */
(function () {
  'use strict';

  if (window.__dsrHooked) return;
  window.__dsrHooked = true;

  var origFetch = window.fetch.bind(window);
  var origXhrOpen = XMLHttpRequest.prototype.open;
  var origXhrSend = XMLHttpRequest.prototype.send;
  // pending: id -> { resolve, timer }
  var pending = new Map();
  var seq = 0;
  var QUICK_TIMEOUT_MS = 6000;   // 未弹窗时的兜底（防止消息通道故障卡死）
  var MODAL_TIMEOUT_MS = 300000; // 弹窗打开后：给用户充足时间决定，绝不擅自放行

  function resolvePending(id, result) {
    var p = pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(id);
    p.resolve(result || { action: 'pass' });
  }

  function post(type, extra) {
    var data = { __dsr: true, type: type };
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) data[k] = extra[k];
      }
    }
    window.postMessage(data, '*');
  }

  // ---------- 请求识别 ----------

  function isChatUrl(url) {
    var u = String(url || '');
    return /\/api\//i.test(u) || /\/chat\b|\/completions?\b|\/ask\b|\/generate\b|\/message\b/i.test(u);
  }

  function parseBody(value) {
    if (typeof value !== 'string' || !value) return null;
    try { return JSON.parse(value); } catch (e) { return null; }
  }

  function parseFormData(value) {
    if (typeof FormData === 'undefined' || !(value instanceof FormData)) return null;
    var out = {};
    try {
      value.forEach(function (v, k) {
        if (typeof v === 'string') out[k] = v;
      });
    } catch (e) { /* ignore */ }
    return out;
  }

  var PROMPT_KEYS = ['prompt', 'message', 'input', 'question', 'query', 'text', 'content'];

  function isChatBody(body) {
    if (!body || typeof body !== 'object') return false;
    for (var i = 0; i < PROMPT_KEYS.length; i++) {
      if (typeof body[PROMPT_KEYS[i]] === 'string' && body[PROMPT_KEYS[i]].trim()) return true;
    }
    return Array.isArray(body.messages) && body.messages.length > 0;
  }

  function lastPrompt(body) {
    if (!body || typeof body !== 'object') return '';
    for (var i = 0; i < PROMPT_KEYS.length; i++) {
      if (typeof body[PROMPT_KEYS[i]] === 'string' && body[PROMPT_KEYS[i]].trim()) return body[PROMPT_KEYS[i]];
    }
    if (Array.isArray(body.messages)) {
      for (var j = body.messages.length - 1; j >= 0; j--) {
        var m = body.messages[j];
        if (m && m.role === 'user') {
          return typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
        }
      }
    }
    return '';
  }

  function messageCount(body) {
    if (!body || typeof body !== 'object') return 0;
    if (Array.isArray(body.messages)) return body.messages.length;
    // 网页端用 parent_message_id 表示上下文位置，粗略估算为 1（当前轮）
    return typeof body.prompt === 'string' ? 1 : 0;
  }

  function notifySeen(body, url, decision) {
    post('DSR_REQUEST_SEEN', {
      url: String(url || ''),
      prompt: lastPrompt(body),
      messages: messageCount(body),
      action: (decision && decision.action) || 'pass'
    });
  }

  function notifyRaw(url, transport) {
    post('DSR_REQUEST_SEEN', {
      url: String(url || ''),
      prompt: '',
      messages: 0,
      action: 'unrecognized-' + transport
    });
  }

  // ---------- DeepSeek 网页端 JSON Patch SSE ----------

  /** 构造网页端原生 patch 格式的流式响应（而非 OpenAI 格式） */
  function buildWebSSE(answer, reasoning, model) {
    var out = '';
    out += 'event: ready\ndata: ' + JSON.stringify({ model_type: model || 'default' }) + '\n\n';

    function pushFragment(type, text) {
      if (!text) return;
      out += 'data: ' + JSON.stringify({
        p: 'response/fragments', o: 'APPEND',
        v: [{ type: type, content: text.slice(0, 60) }]
      }) + '\n\n';
      var rest = text.slice(60);
      if (rest) {
        out += 'data: ' + JSON.stringify({ p: 'response/fragments/-1/content', v: rest }) + '\n\n';
      }
    }

    pushFragment('THINK', reasoning || '');
    pushFragment('RESPONSE', answer || '');
    out += 'data: ' + JSON.stringify({ p: 'response/status', v: 'FINISHED' }) + '\n\n';
    return out;
  }

  function streamFromText(text, delay) {
    var encoder = new TextEncoder();
    var step = 80;
    return new ReadableStream({
      start: function (controller) {
        var i = 0;
        function push() {
          if (i >= text.length) { controller.close(); return; }
          controller.enqueue(encoder.encode(text.slice(i, i + step)));
          i += step;
          setTimeout(push, delay || 8);
        }
        push();
      }
    });
  }

  function cachedResponse(entry, body) {
    var answer = (entry && (entry.response || entry.content)) || '';
    var reasoning = (entry && entry.reasoning) || '';
    var sse = buildWebSSE(answer, reasoning, (body && body.model_type) || (entry && entry.model));
    return new Response(streamFromText(sse), {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-DSR-Cache': 'HIT'
      }
    });
  }

  function fakeXhrResponse(xhr, entry, body, url) {
    var answer = (entry && (entry.response || entry.content)) || '';
    var reasoning = (entry && entry.reasoning) || '';
    var text = buildWebSSE(answer, reasoning, (body && body.model_type) || (entry && entry.model));
    try {
      Object.defineProperty(xhr, 'readyState', { configurable: true, get: function () { return 4; } });
      Object.defineProperty(xhr, 'status', { configurable: true, get: function () { return 200; } });
      Object.defineProperty(xhr, 'statusText', { configurable: true, get: function () { return 'OK'; } });
      Object.defineProperty(xhr, 'responseText', { configurable: true, get: function () { return text; } });
      Object.defineProperty(xhr, 'response', { configurable: true, get: function () { return text; } });
      Object.defineProperty(xhr, 'responseURL', { configurable: true, get: function () { return String(url || ''); } });
      xhr.getResponseHeader = function (name) {
        if (/content-type/i.test(name)) return 'text/event-stream; charset=utf-8';
        if (/x-dsr-cache/i.test(name)) return 'HIT';
        return null;
      };
      xhr.getAllResponseHeaders = function () {
        return 'content-type: text/event-stream; charset=utf-8\r\nx-dsr-cache: HIT\r\n';
      };
    } catch (e) { /* 覆盖失败则降级 */ }

    function fire(type) {
      try { xhr.dispatchEvent(new Event(type)); } catch (e) { /* ignore */ }
      var h = xhr['on' + type];
      if (typeof h === 'function') {
        try { h.call(xhr, { target: xhr, currentTarget: xhr }); } catch (e) { /* ignore */ }
      }
    }
    fire('readystatechange');
    fire('progress');
    fire('load');
    fire('loadend');
  }

  /**
   * 从 DeepSeek JSON Patch SSE 中提取助手正文与思考内容。
   * 同时兼容 OpenAI choices[].delta.content。
   */
  function parseAnswer(raw) {
    var text = '', reasoning = '';
    var lines = String(raw || '').split('\n');
    var currentType = 'RESPONSE';

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf('data:') !== 0) continue;
      var payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      var json;
      try { json = JSON.parse(payload); } catch (e) { continue; }
      if (!json || typeof json !== 'object') continue;

      // OpenAI 风格
      var delta = json.choices && json.choices[0] && json.choices[0].delta;
      if (delta) {
        if (typeof delta.content === 'string') text += delta.content;
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
        continue;
      }

      // BATCH：递归展开
      if (json.o === 'BATCH' && Array.isArray(json.v)) {
        for (var b = 0; b < json.v.length; b++) {
          var sub = json.v[b];
          if (sub && /quasi_status/.test(sub.p || '')) continue;
          if (sub && typeof sub.v === 'string') {
            if (/reasoning_content|thinking_content/.test(sub.p || '')) reasoning += sub.v;
            else if (/\/content$|\/text$|\/markdown$|\/delta$/.test(sub.p || '')) text += sub.v;
          }
        }
        continue;
      }

      // fragment 创建：THINK / RESPONSE
      if (json.p === 'response/fragments' && json.o === 'APPEND' && Array.isArray(json.v)) {
        for (var f = 0; f < json.v.length; f++) {
          var frag = json.v[f];
          if (!frag) continue;
          var type = String(frag.type || 'RESPONSE').toUpperCase();
          currentType = type === 'THINK' ? 'THINK' : 'RESPONSE';
          var initText = typeof frag.content === 'string' ? frag.content : (typeof frag.text === 'string' ? frag.text : '');
          if (initText) {
            if (currentType === 'THINK') reasoning += initText; else text += initText;
          }
        }
        continue;
      }

      var p = String(json.p || '');
      if (/reasoning_content|thinking_content/.test(p)) {
        if (typeof json.v === 'string') reasoning += json.v;
        continue;
      }
      if (p === 'response/status' || /status$/.test(p)) continue;
      if (/accumulated_token_usage|message_id|model_type|inserted_at|updated_at/.test(p)) continue;

      // 裸 v 追加：按当前 fragment 类型分流
      if (!p && typeof json.v === 'string') {
        if (currentType === 'THINK') reasoning += json.v; else text += json.v;
        continue;
      }
      if (/\/content$|\/text$|\/markdown$|\/delta$/.test(p) && typeof json.v === 'string') {
        if (currentType === 'THINK') reasoning += json.v; else text += json.v;
      }
    }
    return { text: text, reasoning: reasoning };
  }

  function saveResponse(raw, body, hash, prompt) {
    if (!raw || !hash) return;
    var parsed = parseAnswer(raw);
    if (!parsed.text.trim()) return;
    post('DSR_CACHE_RESPONSE', {
      hash: hash,
      prompt: prompt,
      model: (body && (body.model_type || body.model)) || '',
      response: { content: parsed.text, reasoning: parsed.reasoning }
    });
  }

  function ask(body, url) {
    return new Promise(function (resolve) {
      var id = 'dsr_' + (++seq) + '_' + Date.now();
      var p = { resolve: resolve, timer: null };
      pending.set(id, p);
      p.timer = setTimeout(function () {
        resolvePending(id, { action: 'pass' });
      }, QUICK_TIMEOUT_MS);
      post('DSR_INTERCEPT', { id: id, body: body, url: url });
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data || event.data.__dsr !== true) return;
    if (event.data.type === 'DSR_FETCH_RESULT') {
      resolvePending(event.data.id, event.data);
    } else if (event.data.type === 'DSR_MODAL_OPEN') {
      // content.js 弹窗已出现：把兜底超时延长到 5 分钟。
      // 在用户明确点「继续问 / 不问了」之前，绝不因为超时而擅自把请求发出去。
      var p = pending.get(event.data.id);
      if (p) {
        clearTimeout(p.timer);
        p.timer = setTimeout(function () {
          resolvePending(event.data.id, { action: 'pass' });
        }, MODAL_TIMEOUT_MS);
      }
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
    } else if (typeof FormData !== 'undefined' && rawBody instanceof FormData) {
      body = parseFormData(rawBody);
    } else if (rawBody == null && typeof Request !== 'undefined' && input instanceof Request) {
      try { body = parseBody(await input.clone().text()); } catch (e) { /* ignore */ }
    }
    if (!isChatBody(body)) {
      notifyRaw(url, 'fetch');
      return origFetch(input, init);
    }

    // 先等到用户的明确决定；拿不到决定时才按「继续问」处理。
    var decision;
    try { decision = await ask(body, url); }
    catch (err) { decision = { action: 'pass' }; }
    notifySeen(body, url, decision);

    // User cancelled: never send the real request.
    if (decision.action === 'cancel') {
      try { return new Response('', { status: 200, headers: { 'X-DSR-Cancel': '1' } }); }
      catch (e) { return { ok: true, status: 200, body: '' }; }
    }

    // DeepSeek cache replay. Other sites never receive a cache action.
    if (decision.action === 'cache' && decision.entry) {
      try {
        return cachedResponse(decision.entry, body);
      } catch (e) {
        try { return new Response('', { status: 200 }); }
        catch (e2) { return { ok: true, status: 200, body: '' }; }
      }
    }

    var nextInit = init || {};
    if (decision.body && isChatBody(decision.body)) {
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
    var body = typeof data === 'string' ? parseBody(data) : parseFormData(data);
    if (!isChatBody(body)) {
      notifyRaw(url, 'xhr');
      return origXhrSend.apply(this, arguments);
    }

    var sent = false;
    function sendOriginal(payload) {
      if (sent) return;
      sent = true;
      try { return origXhrSend.call(self, payload); } catch (e) { /* ignore */ }
    }

    var decided = null;
    function proceed(decision) {
      decided = decision;
      notifySeen(body, url, decision);

      // Cancelled: never call sendOriginal.
      if (decision.action === 'cancel') {
        try { fakeXhrResponse(self, null, body, url); }
        catch (e) { /* still never send */ }
        return;
      }

      // DeepSeek cache replay.
      if (decision.action === 'cache' && decision.entry) {
        try { fakeXhrResponse(self, decision.entry, body, url); }
        catch (e) { /* 伪造失败也不发送真实请求 */ }
        return;
      }

      var payload = data;
      if (decision.body && isChatBody(decision.body)) {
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
    }
    ask(body, url).then(proceed).catch(function () {
      // 只有完全没拿到决定（通道异常）才按「继续问」放行；
      // 已决定用缓存的情况绝不走到这里发送。
      if (!decided || decided.action !== 'cache') sendOriginal(data);
    });
  };
})();
