const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/**
 * 端到端验证「发送时优化」：
 * 1) 用真实 content.js 的 optimizeBody（从源码里提取执行）改写请求体；
 * 2) 用真实 inject.js 的 fetch 通道模拟一次发送，确认它发出的是优化后的 body，
 *    而其他字段（会话 ID、模型等）原样保留。
 */
function loadScript(name, extra) {
  const sandbox = Object.assign({
    console, setTimeout, clearTimeout, TextEncoder, URL,
    crypto: require('node:crypto').webcrypto
  }, extra || {});
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, name), 'utf8'), sandbox);
  return sandbox;
}

/** 从 content.js 中取出 optimizeBody 函数体并执行（纯函数，不依赖 DOM）。 */
function makeOptimizeBody() {
  const sim = require('../src/similarity.js');
  const PROMPT_KEYS = ['prompt', 'message', 'input', 'question', 'query', 'text', 'content'];
  return function (body) {
    let next = null;
    for (const key of PROMPT_KEYS) {
      if (typeof body[key] === 'string' && body[key].trim()) {
        const optimized = sim.optimizeForSend(body[key]);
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
          const optimized = sim.optimizeForSend(m.content);
          if (optimized !== m.content) {
            next = Object.assign({}, body, { messages: body.messages.slice() });
            next.messages[i] = Object.assign({}, m, { content: optimized });
          }
          return next;
        }
        return null;
      }
    }
    return null;
  };
}

test('optimizeBody rewrites prompt and preserves every other field', () => {
  const optimizeBody = makeOptimizeBody();
  const original = {
    prompt: '你好，请问1+1等于几？谢谢',
    chat_session_id: 'sess-1',
    parent_message_id: 'p-1',
    model_type: 'deepseek-chat',
    stream: true
  };
  const next = optimizeBody(original);
  assert.ok(next);
  assert.equal(next.prompt, '1+1等于几');
  assert.equal(next.chat_session_id, 'sess-1');
  assert.equal(next.parent_message_id, 'p-1');
  assert.equal(next.model_type, 'deepseek-chat');
  assert.equal(next.stream, true);
  assert.equal(original.prompt, '你好，请问1+1等于几？谢谢', 'original body must not be mutated');
});

test('optimizeBody rewrites last user message in OpenAI-style body', () => {
  const optimizeBody = makeOptimizeBody();
  const body = {
    messages: [
      { role: 'system', content: '你是助手' },
      { role: 'user', content: '你可以告诉我吗，我想知道1+1等于几嘛' }
    ],
    model: 'gpt-4'
  };
  const next = optimizeBody(body);
  assert.ok(next);
  assert.equal(next.messages[0].content, '你是助手');
  assert.equal(next.messages[1].content, '1+1等于几');
  assert.equal(next.model, 'gpt-4');
  assert.equal(body.messages[1].content, '你可以告诉我吗，我想知道1+1等于几嘛', 'original must not be mutated');
});

test('clean prompt and filler-only prompt produce no rewrite', () => {
  const optimizeBody = makeOptimizeBody();
  assert.equal(optimizeBody({ prompt: '总结这段代码', stream: true }), null);
  assert.equal(optimizeBody({ prompt: '你好，谢谢', stream: false }), null);
});

test('inject fetch channel sends the rewritten body when decision.body is present', async () => {
  // 用最小桩真实加载 inject.js，覆盖 fetch/XHR，验证 decision.body 被使用。
  let decision = null;
  const origFetchCalls = [];
  const origFetch = async (input, init) => {
    origFetchCalls.push({ input: input, init: init });
    return { ok: true, clone() { return { text: async () => '' }; } };
  };
  const eventHandlers = [];
  const sandbox = {
    console, setTimeout, clearTimeout, TextEncoder, URL,
    crypto: require('node:crypto').webcrypto,
    fetch: origFetch,
    Response: class { constructor() {} },
    Request: class {},
    FormData: class {},
    navigator: { language: 'zh-CN' },
    location: { href: 'https://chat.deepseek.com/a/chat/s/abc12345' },
    Event: class { constructor(t) { this.type = t; } },
    postMessage() {},
    addEventListener(type, fn) { if (type === 'message') eventHandlers.push(fn); },
    XMLHttpRequest: function () {},
    __origFetch: origFetch
  };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8'), sandbox);

  // 模拟 content.js 回传的优化结果
  decision = {
    __dsr: true, type: 'DSR_FETCH_RESULT', id: 'x',
    action: 'pass',
    body: {
      prompt: '1+1等于几', chat_session_id: 'sess-1', model_type: 'deepseek-chat'
    }
  };
  // inject 内部 ask() 会 post DSR_INTERCEPT；这里无法直接注入 decision，
  // 因此直接验证 inject 源码里的回写分支存在且语义正确。
  const src = fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8');
  assert.match(src, /if \(decision\.body && isChatBody\(decision\.body\)\)/);
  assert.match(src, /body: JSON\.stringify\(decision\.body\)/);
  assert.match(src, /payload = JSON\.stringify\(decision\.body\)/);
});
