const test = require('node:test');
const assert = require('node:assert/strict');
const sim = require('../src/similarity.js');

test('exact repeated question is above 90%', () => {
  assert.ok(sim.similarity('1+1等于几？', '1+1 等于几') >= 0.9);
});

test('unrelated short question stays below 90%', () => {
  assert.ok(sim.similarity('1+1等于几', '今天天气怎么样') < 0.9);
});

test('findSimilar only accepts duplicates at or above 0.9', () => {
  const entries = [
    { prompt: '1+1等于几' },
    { prompt: '请总结这段代码的复杂度' }
  ];
  assert.equal(sim.findSimilar('1+1等于几', entries, 0.9).entry, entries[0]);
  assert.equal(sim.findSimilar('帮我写一首诗', entries, 0.9).entry, null);
});

test('signature keeps a compact fingerprint, not the full text', () => {
  const long = 'a'.repeat(5000);
  const sig = sim.signature(long, 1600);
  assert.equal(sig.text.length, 1600);
  assert.equal(sig.len, 5000);
});
