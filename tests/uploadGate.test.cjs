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
  composedPath() { return this.path || [this.target]; }
}

class FakeDoc {
  constructor() {
    this.capture = [];
    this.bubble = [];
    this.defaultView = { Event: FakeEvent, document: this };
  }
  addEventListener(type, fn, capture) {
    (capture ? this.capture : this.bubble).push({ type, fn });
  }
  createEvent() { return new FakeEvent(''); }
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
    this.value = 'C:\\fakepath\\report.pdf';
  }
  addEventListener(type, fn) {
    (this.listeners[type] || (this.listeners[type] = [])).push(fn);
  }
  dispatchEvent(ev) {
    this.siteCalls.push({ type: ev.type, files: this.files, name: this.files[0] && this.files[0].name });
    return true;
  }
}

function flush() { return new Promise(r => setImmediate(r)); }

test('upload is paused until decide() resolves true; site then gets the SAME file', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  const file = { name: 'report.pdf', size: 10 };
  input.files = [file];
  let resolve;
  const decide = () => new Promise(r => { resolve = r; });

  GATE.install(doc, decide);
  const ev = new FakeEvent('change');
  doc.emit(input, ev);

  assert.equal(ev.defaultPrevented, true, 'held event is prevented');
  assert.equal(ev._stopped, true, 'site must not see it yet');
  assert.deepEqual(input.siteCalls, [], 'nothing uploaded while deciding');
  assert.equal(input.files[0], file, 'file object untouched while deciding');

  resolve(true);
  await flush();
  assert.equal(input.siteCalls.length, 1, 'site receives the file once after continue');
  assert.equal(input.siteCalls[0].name, 'report.pdf');
  assert.equal(input.siteCalls[0].files[0], file, 'same File object, not a clone');
});

test('cancelling clears input.value and never reaches the site', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  input.files = [{ name: 'x.pdf', size: 1 }];
  let resolve;
  GATE.install(doc, () => new Promise(r => { resolve = r; }));

  doc.emit(input, new FakeEvent('change'));
  resolve(false);
  await flush();

  assert.equal(input.value, '', 'input cleared so the file is gone');
  assert.deepEqual(input.siteCalls, [], 'site never received the file');
});

test('input+change from one picker action produce ONE decision and ONE upload', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  input.files = [{ name: 'a.pdf', size: 1 }];
  let decisions = 0;
  GATE.install(doc, () => { decisions += 1; return true; });

  doc.emit(input, new FakeEvent('input'));
  doc.emit(input, new FakeEvent('change'));
  await flush();

  assert.equal(decisions, 1, 'one dialog decision for the batch');
  assert.equal(input.siteCalls.length, 2, 'both input and change are released for framework compatibility');
});

test('composedPath finds a file input hidden in a shadow root', async () => {
  const doc = new FakeDoc();
  const realInput = new FakeInput();
  const host = { tagName: 'DS-FILE-PICKER', listeners: {}, isConnected: true };
  host.dispatchEvent = () => {};
  realInput.files = [{ name: 'deep.pdf', size: 2 }];
  let seen = null;
  GATE.install(doc, (files) => { seen = files.map(f => f.name); return true; });

  const ev = new FakeEvent('change', { composed: true });
  ev.path = [realInput, host, doc];
  doc.emit(host, ev);
  await flush();

  assert.deepEqual(seen, ['deep.pdf'], 'file inside shadow DOM is detected');
});

test('drag and drop is held, then released with the SAME DataTransfer', async () => {
  const doc = new FakeDoc();
  const target = { listeners: {}, isConnected: true, calls: [] };
  target.addEventListener = (type, fn) => { (target.listeners[type] || (target.listeners[type] = [])).push(fn); };
  target.dispatchEvent = (ev) => { target.calls.push(ev); return true; };
  const file = { name: 'drop.pdf', size: 1 };
  const dt = { files: [file] };

  let resolve;
  GATE.install(doc, () => new Promise(r => { resolve = r; }));
  const ev = new FakeEvent('drop', { dataTransfer: dt });
  doc.emit(target, ev);

  assert.equal(ev._stopped, true, 'drop held');
  resolve(true);
  await flush();
  assert.equal(target.calls.length, 1, 'drop released to site');
  assert.equal(target.calls[0].dataTransfer, dt, 'same DataTransfer object');
});

test('disabled gate neither holds nor touches the site', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  input.files = [{ name: 'c.pdf', size: 3 }];
  let called = false;
  GATE.install(doc, () => { called = true; return true; }, { enabled: () => false });
  const ev = new FakeEvent('change');
  doc.emit(input, ev);
  await flush();
  assert.equal(called, false);
  assert.equal(ev._stopped, false);
  assert.equal(input.value !== '', true);
});

test('a throwing decision fails open instead of freezing the upload', async () => {
  const doc = new FakeDoc();
  const input = new FakeInput();
  input.files = [{ name: 'd.pdf', size: 4 }];
  GATE.install(doc, () => { throw new Error('boom'); });
  assert.doesNotThrow(() => doc.emit(input, new FakeEvent('change')));
  await flush();
  assert.equal(input.siteCalls.length, 1, 'upload proceeds on decision error');
});
