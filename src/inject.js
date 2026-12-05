/**
 * inject.js — 在页面 MAIN world 运行，hook window.fetch
 * 职责：拦截 DeepSeek 聊天请求 → 询问内容脚本（缓存/压缩决策）→ 执行决策。
 * 无任何 chrome.* API 调用，通过 postMessage 与 content script 通信。
 */
(function () {
  'use strict';

  if (window.__dsrFetchHooked) return;
  window.__dsrFetchHooked = true;

  const originalFetch = window.fetch.bind(window);
  const pending = new Map();
  let seq = 0;
  const TIMEOUT_MS = 8000;

  // 接收内容脚本的决策结果
  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data || event.data.__dsr !== true) return;
    if (event.data.type === 'DSR_FETCH_RESULT') {
      const id = event.data.id;
      const resolve = pending.get(id);
      if (resolve) {
        pending.delete(id);
        resolve(event.data);
      }
    }
  });

  function isChatCompletion(url, body) {
    return /\/api\/v0\/chat\//i.test(url) && body && Array.isArray(body.messages);
  }

  function parseBody(init) {
    if (!init || typeof init.body !== 'string') return null;
    try { return JSON.parse(init.body); } catch (e) { return null; }
  }

  /** 构造兼容 OpenAI/DeepSeek SSE 格式的流式响应 */
  function buildCachedStream(content, model, reasoning) {
    const encoder = new TextEncoder();
    const id = 'dsr-' + Date.now().toString(36);
    const created = Math.floor(Date.now() / 1000);
    const chunks = [];

    function chunk(delta, finishReason) {
      return 'data: ' + JSON.stringify({
        id: id,
        object: 'chat.completion.chunk',
        created: created,
        model: model || 'deepseek-chat',
        choices: [{ index: 0, delta: delta, finish_reason: finishReason }]
      }) + '\n\n';
    }

    const step = 6;
    if (reasoning) {
      for (let i = 0; i < reasoning.length; i += step) {
        chunks.push(chunk({ reasoning_content: reasoning.slice(i, i + step) }, null));
      }
      chunks.push(chunk({ reasoning_content: '' }, null));
    }

    const text = content || '';
    if (!text) {
      chunks.push(chunk({ content: '' }, 'stop'));
    } else {
      for (let i = 0; i < text.length; i += step) {
        const isLast = i + step >= text.length;
        chunks.push(chunk({ content: text.slice(i, i + step) }, isLast ? 'stop' : null));
      }
    }
    chunks.push('data: [DONE]\n\n');

    return new ReadableStream({
      start(controller) {
        let i = 0;
        function push() {
          if (i >= chunks.length) { controller.close(); return; }
          controller.enqueue(encoder.encode(chunks[i++]));
          setTimeout(push, 12); // 轻微延迟，让前端流式渲染更自然
        }
        push();
      }
    });
  }

  /** 从 SSE 原始文本中提取助手回复内容 */
  function extractAssistantContent(raw) {
    let content = '', reasoning = '';
    const lines = String(raw || '').split('\n');
    lines.forEach(line => {
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        const json = JSON.parse(payload);
        const delta = json.choices && json.choices[0] && json.choices[0].delta;
        if (!delta) return;
        if (typeof delta.content === 'string') content += delta.content;
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
      } catch (e) { /* 忽略非 JSON 行 */ }
    });
    return { content, reasoning };
  }

  /** 向内容脚本请求决策，带超时降级 */
  function askContentScript(body) {
    return new Promise(resolve => {
      const id = 'dsr_' + (++seq) + '_' + Date.now();
      const timer = setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); resolve({ action: 'pass' }); }
      }, TIMEOUT_MS);
      pending.set(id, result => { clearTimeout(timer); resolve(result); });
      window.postMessage({
        __dsr: true,
        type: 'DSR_INTERCEPT',
        id: id,
        body: body
      }, '*');
    });
  }

  /** 缓存本次真实响应 */
  function cacheResponse(hash, prompt, model, response) {
    if (!hash) return;
    window.postMessage({
      __dsr: true,
      type: 'DSR_CACHE_RESPONSE',
      hash: hash,
      prompt: prompt,
      model: model,
      response: response
    }, '*');
  }

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const body = parseBody(init);

    if (!isChatCompletion(url, body)) {
      return originalFetch(input, init);
    }

    try {
      const lastUser = [...(body.messages || [])].reverse().find(m => m.role === 'user');
      const prompt = lastUser ? (typeof lastUser.content === 'string' ? lastUser.content : JSON.stringify(lastUser.content)) : '';

      const decision = await askContentScript(body);

      // 用户选择使用缓存：构造流式响应，完全跳过网络请求
      if (decision.action === 'cache' && decision.entry) {
        const entry = decision.entry;
        const content = entry.response || entry.content || '';
        return new Response(
          buildCachedStream(content, body.model || entry.model, entry.reasoning),
          {
            status: 200,
            statusText: 'OK',
            headers: {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
              'X-DSR-Cache': 'HIT'
            }
          }
        );
      }

      // 应用上下文压缩后的 body
      if (decision.body && Array.isArray(decision.body.messages)) {
        init = init || {};
        init.body = JSON.stringify(decision.body);
      }

      const hash = decision.hash || null;
      const response = await originalFetch(input, init);

      // 异步读取真实响应并缓存（不阻塞页面）
      if (response && response.ok && hash) {
        try {
          const clone = response.clone();
          clone.text().then(raw => {
            const { content, reasoning } = extractAssistantContent(raw);
            if (content) cacheResponse(hash, prompt, body.model || '', { content, reasoning });
          }).catch(() => {});
        } catch (e) { /* 流式响应可能已被消费，忽略 */ }
      }

      return response;
    } catch (err) {
      // 任何异常都降级为原始请求，绝不破坏 DeepSeek 正常使用
      return originalFetch(input, init);
    }
  };
})();
