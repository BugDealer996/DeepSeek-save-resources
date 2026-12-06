const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const GATE = require(path.join(__dirname, '..', 'src', 'uploadGate.js'));

class FakeEvent {
  constructor(type, init) {
    this.type = type;
    Object.assign(this, init || {});
    this.defaultPrevented = false;
    this._stopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopImmediatePropagation() { this._stopped = true; }
}

class FakeDoc {
  constructor() {
    this.capture = [];
    this.bubble = [];
    this.defaultView = {};
  }
  addEventListener(type, fn, capture) {
    (capture ? this.capture : this.bubble).push({ type, fn });
  }
  emit(target, ev) {
    ev.target = target;
    for (const l of this.capture) {
      if (l.type !== ev.type) continue;
      l.fn(ev);
      if (ev._stopped) return;
    }
    for (const fn of (target.listeners[ev.type] || [])) {
      fn(ev);
      if (ev._stopped) return;
    }
    for (const l of this.bubble) {
      if (l.type !== ev.type) continue;
      l.fn(ev);
      if (ev._stopped) return;
    }
  }
}

class FakeInput {
  constructor() {
    this.tagName = 'INPUT';
    this.type = 'file';
    this.files = [];
    this.listeners = {};
    this.isConnected = true;
    this.siteCalls = [];
  }
  addEventListener(type, fn) {
    (this.listeners[type] || (this.listeners[type] = [])).push(fn);
  }
  dispatchEvent(ev) { return true; }
}

test('upload change is OBSERVED but never blocked from the site', () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  const file = { name: 'report.pdf', size: 10 };
  input.files = [file];
  input.addEventListener('change', () => input.siteCalls.push(input.files[0].name));

  let seen = null;
  GATE.install(doc, files => { seen = files.map(f => f.name); });

  const ev = new FakeEvent('change');
  doc.emit(input, ev);

  assert.equal(ev.defaultPrevented, false, 'must NOT preventDefault');
  assert.equal(ev._stopped, false, 'must NOT stop propagation');
  assert.deepEqual(seen, ['report.pdf'], 'observer receives a copy of files');
  assert.deepEqual(input.siteCalls, ['report.pdf'], 'site handler runs normally');
  assert.deepEqual(input.files, [file], 'file input untouched');
});

test('no synthetic change event is ever re-dispatched', () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  input.files = [{ name: 'x.pdf', size: 1 }];
  let dispatchCount = 0;
  input.dispatchEvent = () => { dispatchCount += 1; return true; };
  GATE.install(doc, () => {});
  doc.emit(input, new FakeEvent('change'));
  assert.equal(dispatchCount, 0, 'gate must not re-dispatch any event');
});

test('drag and drop is observed without blocking the site', () => {
  const doc = new FakeDoc();
  const target = { listeners: {}, isConnected: true, siteCalls: [] };
  target.addEventListener = (type, fn) => { (target.listeners[type] || (target.listeners[type] = [])).push(fn); };
  const dt = { files: [{ name: 'a.pdf', size: 1 }] };
  target.addEventListener('drop', ev => target.siteCalls.push(ev.dataTransfer.files[0].name));

  let seen = null;
  GATE.install(doc, (files, meta) => { seen = { names: files.map(f => f.name), kind: meta.kind }; });
  const ev = new FakeEvent('drop', { dataTransfer: dt });
  doc.emit(target, ev);

  assert.equal(ev.defaultPrevented, false);
  assert.equal(ev._stopped, false);
  assert.deepEqual(seen, { names: ['a.pdf'], kind: 'drop' });
  assert.deepEqual(target.siteCalls, ['a.pdf']);
});

test('disabled gate neither observes nor blocks', () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  input.files = [{ name: 'c.pdf', size: 3 }];
  input.addEventListener('change', () => input.siteCalls.push('site'));
  let called = false;
  GATE.install(doc, () => { called = true; }, { enabled: () => false });
  const ev = new FakeEvent('change');
  doc.emit(input, ev);
  assert.equal(called, false);
  assert.equal(ev.defaultPrevented, false);
  assert.deepEqual(input.siteCalls, ['site']);
});

test('a throwing observer can never break the page', () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  input.files = [{ name: 'd.pdf', size: 4 }];
  input.addEventListener('change', () => input.siteCalls.push('site'));
  GATE.install(doc, () => { throw new Error('boom'); });
  assert.doesNotThrow(() => doc.emit(input, new FakeEvent('change')));
  assert.deepEqual(input.siteCalls, ['site']);
});
