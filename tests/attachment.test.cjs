const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ATT = require(path.join(__dirname, '..', 'src', 'attachment.js'));

class El {
  constructor(opts) {
    opts = opts || {};
    this.tagName = String(opts.tagName || 'DIV').toUpperCase();
    this.type = opts.type || '';
    this.value = opts.value || '';
    this.files = opts.files || [];
    this.textContent = opts.textContent || '';
    this.attrs = opts.attrs || {};
    this.children = opts.children || [];
    this.parentNode = null;
    this.clicked = 0;
    this.events = [];
    this.rect = opts.rect || null;
    const self = this;
    this.children.forEach(function (c) { c.parentNode = self; });
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }
  querySelectorAll() {
    const out = [];
    function walk(n) {
      n.children.forEach(function (c) { out.push(c); walk(c); });
    }
    walk(this);
    return out;
  }
  closest(sel) {
    let p = this;
    const parts = sel.split(',').map(function (s) { return s.trim(); });
    while (p) {
      const hit = parts.some(function (s) {
        if (s.charAt(0) === '#') return p.attrs.id === s.slice(1);
        if (s.charAt(0) === '.') return String(p.attrs.class || '').split(/\s+/).indexOf(s.slice(1)) !== -1;
        return p.tagName === s.toUpperCase();
      });
      if (hit) return p;
      p = p.parentNode;
    }
    return null;
  }
  click() { this.clicked += 1; return true; }
  dispatchEvent(e) { this.events.push(e); return true; }
  getBoundingClientRect() { return this.rect; }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
}

function makeDoc(file, withModal) {
  class FakeEvent {
    constructor(type, init) { this.type = type; this.init = init || {}; }
  }
  const input = new El({
    tagName: 'INPUT', type: 'file', value: 'fakepath/report.pdf', files: [file]
  });
  const removeBtn = new El({
    tagName: 'BUTTON', textContent: '×', attrs: { 'aria-label': 'Remove attachment' }
  });
  const chipText = new El({ tagName: 'SPAN', textContent: file.name });
  const chip = new El({ tagName: 'DIV', textContent: file.name, children: [chipText, removeBtn] });
  const body = new El({ tagName: 'BODY', children: [input, chip] });

  let modalCancel = null;
  if (withModal) {
    const preview = new El({ tagName: 'DIV', textContent: file.name });
    modalCancel = new El({ tagName: 'BUTTON', textContent: '取消', attrs: { class: 'dsr-btn dsr-btn-ghost' } });
    const card = new El({ tagName: 'DIV', attrs: { id: 'dsr-cache-modal' }, children: [preview, modalCancel] });
    body.children.push(card);
    card.parentNode = body;
  }

  const doc = {
    body: body,
    defaultView: { Event: FakeEvent, MouseEvent: FakeEvent },
    querySelectorAll: function (sel) {
      if (sel === 'input[type="file"]') return [input];
      if (sel === 'body *') {
        const out = [];
        function walk(n) {
          n.children.forEach(function (c) { out.push(c); walk(c); });
        }
        walk(body);
        return out;
      }
      return [];
    }
  };
  return { doc, input, removeBtn, chip, modalCancel };
}

test('sameFile compares name and size', () => {
  assert.equal(ATT.sameFile({ name: 'a.pdf', size: 10 }, { name: 'a.pdf', size: 10 }), true);
  assert.equal(ATT.sameFile({ name: 'a.pdf', size: 10 }, { name: 'a.pdf', size: 11 }), false);
  assert.equal(ATT.sameFile({ name: 'a.pdf' }, { name: 'b.pdf' }), false);
});

test('isRemoveControl recognizes common close affordances only', () => {
  assert.equal(ATT.isRemoveControl(new El({ attrs: { 'aria-label': 'Remove attachment' } })), true);
  assert.equal(ATT.isRemoveControl(new El({ attrs: { title: '关闭' } })), true);
  assert.equal(ATT.isRemoveControl(new El({ textContent: '×' })), true);
  assert.equal(ATT.isRemoveControl(new El({ textContent: 'report.pdf' })), false);
  assert.equal(ATT.isRemoveControl(new El({ attrs: { 'aria-label': 'Download file' } })), false);
});

test('cancel removes the file input value and clicks the attachment chip X', () => {
  const file = { name: 'report.pdf', size: 1234 };
  const s = makeDoc(file, false);

  const removed = ATT.removeAttachment(file, s.input, s.doc);

  assert.equal(removed, true);
  assert.equal(s.input.value, '');
  assert.equal(s.input.events.some(function (e) { return e.type === 'change'; }), true);
  assert.equal(s.input.events.some(function (e) { return e.type === 'input'; }), true);
  assert.equal(s.removeBtn.clicked, 1);
});

test('our own duplicate modal is never mistaken for an attachment chip', () => {
  const file = { name: 'report.pdf', size: 1234 };
  const s = makeDoc(file, true);

  const removed = ATT.removeAttachment(file, s.input, s.doc);

  assert.equal(removed, true);
  assert.equal(s.removeBtn.clicked, 1, 'the real chip X should be clicked');
  assert.equal(s.modalCancel.clicked, 0, 'the modal cancel button must not be re-clicked');
});

test('clicks an unlabelled X at the chip right edge when the filename is truncated', () => {
  class FakeEvent {
    constructor(type, init) { this.type = type; this.init = init || {}; }
  }
  const file = { name: 'AIP402TC_Coursework_v2.txt', size: 15800 };
  const label = new El({
    tagName: 'SPAN',
    textContent: 'AIP402TC_Coursewo...',
    rect: { right: 180, width: 140, height: 20, top: 10 }
  });
  const xButton = new El({
    tagName: 'DIV',
    textContent: '',
    rect: { right: 198, width: 12, height: 12, top: 14 }
  });
  const chip = new El({
    tagName: 'DIV',
    textContent: 'AIP402TC_Coursewo... 15.42KB',
    children: [label, xButton],
    rect: { right: 200, width: 160, height: 24, top: 12 }
  });
  const input = new El({ tagName: 'INPUT', type: 'file', files: [file] });
  const body = new El({ tagName: 'BODY', children: [input, chip] });

  let clickedAt = null;
  const doc = {
    body,
    defaultView: { Event: FakeEvent, MouseEvent: FakeEvent },
    elementFromPoint(x, y) { clickedAt = { x, y }; return xButton; },
    querySelectorAll(sel) {
      if (sel === 'input[type="file"]') return [input];
      if (sel === 'body *') {
        const out = [];
        function walk(n) { n.children.forEach(c => { out.push(c); walk(c); }); }
        walk(body);
        return out;
      }
      return [];
    }
  };

  const removed = ATT.removeAttachment(file, input, doc);

  assert.equal(removed, true);
  assert.ok(clickedAt && clickedAt.x >= 180 && clickedAt.x <= 200, 'clicked near chip right edge');
  assert.equal(xButton.events.filter(e => e.type === 'click').length, 1);
  assert.equal(input.value, '');
});

test('force removes the stale chip if no X click takes effect', async () => {
  class FakeEvent { constructor(type, init) { this.type = type; this.init = init || {}; } }
  const file = { name: 'AIP402TC_Coursework_v2.txt', size: 15800 };
  const input = new El({ tagName: 'INPUT', type: 'file', files: [file] });
  const chip = new El({ tagName: 'DIV', textContent: 'AIP402TC_Coursewo... 15.42KB' });
  const body = new El({ tagName: 'BODY', children: [input, chip] });
  const doc = {
    body,
    defaultView: { Event: FakeEvent, MouseEvent: FakeEvent },
    elementFromPoint() { return null; },
    querySelectorAll(sel) {
      if (sel === 'input[type="file"]') return [input];
      if (sel === 'body *') {
        const out = [];
        function walk(n) { n.children.forEach(c => { out.push(c); walk(c); }); }
        walk(body);
        return out;
      }
      return [];
    }
  };

  ATT.removeAttachment(file, input, doc);
  await new Promise(resolve => setTimeout(resolve, 350));

  assert.equal(body.children.indexOf(chip), -1, 'stale chip must be removed from the page');
  assert.equal(input.value, '');
});

function makeResetDoc(textareaValue, opts) {
  opts = opts || {};
  class FakeEvent { constructor(type, init) { this.type = type; this.init = init || {}; } }
  const store = new Map();
  const storage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); }
  };
  const textarea = new El({
    tagName: 'TEXTAREA', value: textareaValue || '',
    attrs: { placeholder: 'Ask anything' }
  });
  const textInput = new El({
    tagName: 'INPUT', type: 'text', value: opts.title || '',
    attrs: { placeholder: 'Title' }
  });
  const body = new El({ tagName: 'BODY', children: [textarea, textInput] });
  let reloads = 0;
  const view = {
    Event: FakeEvent,
    MouseEvent: FakeEvent,
    sessionStorage: opts.storage === 'local' ? undefined : storage,
    localStorage: opts.storage === 'local' ? storage : undefined,
    scrollY: 0,
    scrollTo() {},
    location: { href: 'https://chat.example.com/c/123', reload() { reloads += 1; } }
  };
  const doc = {
    body,
    defaultView: view,
    querySelectorAll(sel) {
      if (sel.indexOf('textarea') !== -1 || sel.indexOf('input') !== -1) return [textarea, textInput];
      return [];
    }
  };
  return { doc, store, textarea, textInput, storage, reloads: () => reloads };
}

test('hard reset saves unsent text and restores it after reload', async () => {
  const before = makeResetDoc('请解释这段代码');
  assert.equal(await ATT.hardReset({ name: 'report.pdf' }, before.doc), true);
  assert.equal(before.reloads(), 1);
  assert.equal(JSON.parse(before.store.get(ATT.RESET_KEY)).editors[0].value, '请解释这段代码');

  const after = makeResetDoc('');
  // Simulate a fresh page reading the same sessionStorage and URL.
  before.store.forEach(function (v, k) { after.store.set(k, v); });
  assert.equal(ATT.restoreComposer(after.doc), true);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(after.textarea.value, '请解释这段代码');
  assert.ok(after.textarea.events.some(e => e.type === 'input'));
  assert.equal(after.store.has(ATT.RESET_KEY), false, 'restore marker is consumed once');
});

test('other text inputs are restored too, not just the main composer', async () => {
  const before = makeResetDoc('主问题', { title: '未发送的标题' });
  await ATT.hardReset({ name: 'a.pdf' }, before.doc);

  const after = makeResetDoc('', { title: '' });
  before.store.forEach(function (v, k) { after.store.set(k, v); });
  ATT.restoreComposer(after.doc);
  await new Promise(resolve => setTimeout(resolve, 50));

  assert.equal(after.textarea.value, '主问题');
  assert.equal(after.textInput.value, '未发送的标题', 'secondary input must survive the reset');
});

test('draft still survives when sessionStorage is unavailable', async () => {
  const before = makeResetDoc('只用 localStorage', { storage: 'local' });
  assert.equal(await ATT.hardReset({ name: 'b.pdf' }, before.doc), true);
  assert.equal(before.store.has(ATT.RESET_KEY), true, 'draft written to localStorage');

  const after = makeResetDoc('', { storage: 'local' });
  before.store.forEach(function (v, k) { after.store.set(k, v); });
  ATT.restoreComposer(after.doc);
  await new Promise(resolve => setTimeout(resolve, 50));

  assert.equal(after.textarea.value, '只用 localStorage');
});

test('other uploaded files are preserved across the reset', async () => {
  const data = new Map();
  const fakeIndexedDB = {
    open() {
      const req = {};
      setTimeout(() => {
        const db = {
          objectStoreNames: { contains: () => data.size > 0 || true },
          createObjectStore() { return {}; },
          transaction() {
            const store = {
              put(rec) { data.set(rec.id, rec); },
              get(id) {
                const r = {};
                queueMicrotask(() => { r.result = data.get(id) || null; if (r.onsuccess) r.onsuccess(); });
                return r;
              },
              delete(id) { data.delete(id); }
            };
            const tx = { objectStore() { return store; } };
            setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
            return tx;
          }
        };
        req.result = db;
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    }
  };
  const savedIndexedDB = global.indexedDB;
  global.indexedDB = fakeIndexedDB;

  class FakeEvent { constructor(type) { this.type = type; } }
  class FakeDT {
    constructor() { this._files = []; this.items = { add: f => this._files.push(f) }; }
    get files() { return this._files; }
  }

  const dupe = { name: 'dupe.pdf', size: 1 };
  const other = { name: 'other.docx', size: 2 };
  const dupeInput = new El({ tagName: 'INPUT', type: 'file', files: [dupe] });
  const otherInput = new El({ tagName: 'INPUT', type: 'file', files: [other] });
  const beforeDoc = {
    querySelectorAll(sel) { return sel === 'input[type="file"]' ? [dupeInput, otherInput] : []; },
    defaultView: { Event: FakeEvent, location: { href: 'https://chat.example.com/c/123' } }
  };

  const restInput = new El({ tagName: 'INPUT', type: 'file', files: [] });
  const afterDoc = {
    querySelectorAll(sel) { return sel === 'input[type="file"]' ? [restInput] : []; },
    defaultView: {
      Event: FakeEvent,
      DataTransfer: FakeDT,
      location: { href: 'https://chat.example.com/c/123' }
    }
  };

  try {
    assert.equal(await ATT.captureOtherFiles(dupe, beforeDoc, 'keep-files-1'), true);
    assert.equal(await ATT.restoreOtherFiles(afterDoc, 'keep-files-1'), true);
    assert.deepEqual(restInput.files.map(f => f.name), ['other.docx']);
    assert.ok(restInput.events.some(e => e.type === 'change'));
  } finally {
    global.indexedDB = savedIndexedDB;
  }
});

test('a chat message mentioning the filename is never deleted as a chip', async () => {
  class FakeEvent { constructor(type, init) { this.type = type; this.init = init || {}; } }
  const file = { name: 'report.pdf', size: 1234 };
  const input = new El({ tagName: 'INPUT', type: 'file', files: [file] });
  const codeBlock = new El({ tagName: 'PRE', textContent: 'please read report.pdf first' });
  const body = new El({ tagName: 'BODY', children: [input, codeBlock] });
  const doc = {
    body,
    defaultView: { Event: FakeEvent, MouseEvent: FakeEvent },
    elementFromPoint() { return null; },
    querySelectorAll(sel) {
      if (sel === 'input[type="file"]') return [input];
      if (sel === 'body *') return [input, codeBlock];
      return [];
    }
  };

  ATT.removeAttachment(file, input, doc);
  await new Promise(resolve => setTimeout(resolve, 350));

  assert.equal(body.children.indexOf(codeBlock), 1, 'conversation text mentioning the filename must survive');
});

test('page reset is used when the site never accepts the removal click', async () => {
  class FakeEvent { constructor(type, init) { this.type = type; this.init = init || {}; } }
  const file = { name: 'unknown-file.bin', size: 99 };
  const base = makeResetDoc('draft text');
  const input = new El({ tagName: 'INPUT', type: 'file', files: [file] });
  const chip = new El({ tagName: 'DIV', textContent: 'unknown-file.bin' });
  base.doc.body.children.push(input, chip);
  base.doc.querySelectorAll = function (sel) {
    if (sel === 'input[type="file"]') return [input];
    if (sel === 'body *') return [input, chip];
    if (sel.indexOf('textarea') !== -1) return base.doc.body.children.filter(c => c.tagName === 'TEXTAREA');
    return [];
  };
  base.doc.defaultView.elementFromPoint = function () { return null; };

  ATT.removeAttachment(file, input, base.doc);
  await new Promise(resolve => setTimeout(resolve, 350));

  assert.equal(base.reloads(), 1, 'site-independent reset must run when no X click worked');
  assert.equal(base.store.has(ATT.RESET_KEY), true, 'draft text was saved before reset');
});
