const test = require('node:test');
const assert = require('node:assert/strict');
const sites = require('../src/sites.js');

test('known AI sites get friendly names', () => {
  assert.equal(sites.match('https://chat.deepseek.com/a/chat/s/abc12345').name, 'DeepSeek');
  assert.equal(sites.match('https://chatgpt.com/c/abcdefgh123').name, 'ChatGPT');
});

test('same question on different AI sites has a different scope', () => {
  const a = sites.scope('https://chat.deepseek.com/a/chat/s/session123');
  const b = sites.scope('https://chatgpt.com/c/session123');
  assert.notEqual(a, b);
});

test('same conversation keeps the same scope', () => {
  const a = sites.scope('https://chat.deepseek.com/a/chat/s/session123');
  const b = sites.scope('https://chat.deepseek.com/a/chat/s/session123?x=1');
  assert.equal(a, b);
});

test('unknown hosts fall back to hostname', () => {
  const site = sites.match('https://my-local-ai.example.com/chat');
  assert.equal(site.name, 'my-local-ai.example.com');
  assert.equal(site.id, 'my-local-ai-example-com');
});
