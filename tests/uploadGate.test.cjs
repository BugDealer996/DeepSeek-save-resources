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

class FakeDataTransfer {
  constructor() { this._files = []; this.items = { add: f => this._files.push(f) }; }
  get files() { return this._files; }
}

class FakeDoc {
  constructor() {
    this.capture = [];
    this.bubble = [];
    const self = this;
    this.defaultView = {
      Event: FakeEvent,
      DragEvent: FakeEvent,
      DataTransfer: FakeDataTransfer
    };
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
  constructor(doc) {
    this.doc = doc;
    this.tagName = 'INPUT';
    this.type = 'file';
    this.files = [];
    this.value = 'C:\\fakepath\\x';
    this.listeners = {};
    this.isConnected = true;
    this.siteCalls = [];
  }
  addEventListener(type, fn) {
    (this.listeners[type] || (this.listeners[type] = [])).push(fn);
  }
  dispatchEvent(ev) { this.doc.emit(this, ev); return true; }
}

test('cancel drops the file before the site ever sees it', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput(doc);
  const file = { name: 'report.pdf', size: 10 };
  input.files = [file];
  input.addEventListener('change', () => input.siteCalls.push('site'));

  let decided = null;
  GATE.install(doc, files => { decided = files.map(f => f.name); return 'cancel'; });

  const ev = new FakeEvent('change');
  doc.emit(input, ev);
  await new Promise(r => setTimeout(r, 0));

  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev._stopped, true, 'site handler must be blocked immediately');
  assert.deepEqual(decided, ['report.pdf']);
  assert.equal(input.siteCalls.length, 0, 'site must never receive the cancelled file');
  assert.equal(input.value, '');
});

test('pass hands the file back to the site exactly once', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput(doc);
  const file = { name: 'notes.docx', size: 20 };
  input.files = [file];
  input.addEventListener('change', () => input.siteCalls.push(input.files[0].name));

  GATE.install(doc, () => 'pass');

  doc.emit(input, new FakeEvent('change'));
  await new Promise(r => setTimeout(r, 0));

  assert.deepEqual(input.siteCalls, ['notes.docx']);
});

test('drag and drop cancel never reaches the site', async () => {
  const doc = new FakeDoc();
  const target = { listeners: {}, isConnected: true, siteCalls: [], dispatchEvent(ev) { doc.emit(this, ev); } };
  target.addEventListener = (type, fn) => { (target.listeners[type] || (target.listeners[type] = [])).push(fn); };
  target.addEventListener('drop', () => target.siteCalls.push('site'));

  const dt = new FakeDataTransfer();
  dt.items.add({ name: 'a.pdf', size: 1 });

  GATE.install(doc, () => 'cancel');
  const ev = new FakeEvent('drop', { dataTransfer: dt });
  doc.emit(target, ev);
  await new Promise(r => setTimeout(r, 0));

  assert.equal(ev._stopped, true);
  assert.equal(target.siteCalls.length, 0);
});

test('drag and drop pass delivers restored files once', async () => {
  const doc = new FakeDoc();
  const target = { listeners: {}, isConnected: true, siteCalls: [], dispatchEvent(ev) { doc.emit(this, ev); } };
  target.addEventListener = (type, fn) => { (target.listeners[type] || (target.listeners[type] = [])).push(fn); };
  target.addEventListener('drop', ev => target.siteCalls.push(ev.dataTransfer.files[0].name));

  const dt = new FakeDataTransfer();
  dt.items.add({ name: 'b.pdf', size: 2 });

  GATE.install(doc, () => 'pass');
  doc.emit(target, new FakeEvent('drop', { dataTransfer: dt }));
  await new Promise(r => setTimeout(r, 0));

  assert.deepEqual(target.siteCalls, ['b.pdf']);
});

test('a decision error fails open instead of swallowing the upload', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput(doc);
  input.files = [{ name: 'c.pdf', size: 3 }];
  input.addEventListener('change', () => input.siteCalls.push('site'));

  GATE.install(doc, () => Promise.reject(new Error('boom')));
  doc.emit(input, new FakeEvent('change'));
  await new Promise(r => setTimeout(r, 0));

  assert.deepEqual(input.siteCalls, ['site']);
});
