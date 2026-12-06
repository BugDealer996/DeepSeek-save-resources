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
