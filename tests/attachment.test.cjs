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
  await new Promise(resolve => setTimeout(resolve, 320));

  assert.equal(body.children.indexOf(chip), -1, 'stale chip must be removed from the page');
  assert.equal(input.value, '');
});
