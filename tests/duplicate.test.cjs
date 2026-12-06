const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function createBackground() {
  const store = {};
  let listener = null;
  const chrome = {
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach(function (k) {
            if (store[k] !== undefined) out[k] = store[k];
          });
          cb(out);
        },
        set(obj, cb) {
          Object.assign(store, obj);
          if (cb) cb();
        }
      }
    },
    runtime: {
      onMessage: {
        addListener(fn) { listener = fn; }
      }
    },
    tabs: { query: async () => [] },
    action: { openPopup: async () => {} }
  };
  const sandbox = {
    chrome,
    console,
    setTimeout,
    clearTimeout,
    importScripts() {},
    crypto: require('node:crypto').webcrypto
  };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/similarity.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/background.js'), 'utf8'), sandbox);
  return {
    store,
    send(type, extra) {
      return new Promise(function (resolve) {
        listener(Object.assign({ type: type }, extra || {}), {}, resolve);
      });
    }
  };
}

const SCOPE = 'deepseek|abc123';

test('a never-sent prompt has no duplicate baseline', async () => {
  const bg = createBackground();
  const r = await bg.send('FIND_DUPLICATE', {
    hash: 'hash-1', text: '1+1等于几', scope: SCOPE
  });
  assert.equal(r.hit, false);
});

test('first sent prompt is recorded as a baseline without adding a block to history', async () => {
  const bg = createBackground();
  await bg.send('RECORD_SEEN', {
    hash: 'hash-1', text: '1+1等于几', scope: SCOPE,
    siteId: 'deepseek', kind: 'prompt'
  });
  assert.ok(bg.store.dsr_seen['hash-1']);
  assert.equal(bg.store.dsr_seen['hash-1'].fingerprint.text.length > 0, true);
  assert.equal((bg.store.dsr_history || []).length, 0);
  assert.equal(bg.store.dsr_stats, undefined);
});

test('same prompt with the same hash is intercepted as exact duplicate', async () => {
  const bg = createBackground();
  await bg.send('RECORD_SEEN', {
    hash: 'hash-1', text: '1+1等于几', scope: SCOPE, siteId: 'deepseek'
  });
  const r = await bg.send('FIND_DUPLICATE', {
    hash: 'hash-1', text: '1+1等于几', scope: SCOPE
  });
  assert.equal(r.hit, true);
  assert.equal(r.exact, true);
  assert.equal(r.score, 1);
});

test('same prompt on a different AI does not trigger', async () => {
  const bg = createBackground();
  await bg.send('RECORD_SEEN', {
    hash: 'hash-1', text: '1+1等于几', scope: 'deepseek|abc123', siteId: 'deepseek'
  });
  const r = await bg.send('FIND_DUPLICATE', {
    hash: 'hash-1', text: '1+1等于几', scope: 'chatgpt|abc123'
  });
  assert.equal(r.hit, false);
});

test('same PDF text with a different hash is caught by fingerprint similarity', async () => {
  const bg = createBackground();
  const pdf = Array.from({ length: 600 }, (_, i) =>
    'AIP402TC page ' + i + ' discusses transformer attention and experimental results.'
  ).join('\n');
  await bg.send('RECORD_SEEN', {
    hash: 'pdf-first', text: pdf, scope: SCOPE, siteId: 'deepseek', kind: 'file'
  });
  const r = await bg.send('FIND_DUPLICATE', {
    hash: 'pdf-second', text: pdf, scope: SCOPE, kind: 'file'
  });
  assert.equal(r.hit, true);
  assert.ok(r.score >= 0.9, 'score=' + r.score);
});

test('clearing cache also clears the duplicate baseline', async () => {
  const bg = createBackground();
  await bg.send('RECORD_SEEN', {
    hash: 'hash-1', text: '1+1等于几', scope: SCOPE
  });
  await bg.send('CACHE_CLEAR', {});
  const r = await bg.send('FIND_DUPLICATE', {
    hash: 'hash-1', text: '1+1等于几', scope: SCOPE
  });
  assert.equal(r.hit, false);
});
