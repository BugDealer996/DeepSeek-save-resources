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
  emit(target, ev) {
    ev.target = target;
    for (const l of this.capture) {
      if (l.type !== ev.type) continue;
      l.fn(ev);
      if (ev._stopped) return;
    }
    for (const fn of (target.listeners[ev.type] || [])) fn(ev);
    for (const l of this.bubble) {
      if (l.type !== ev.type) continue;
      l.fn(ev);
      if (ev._stopped) return;
    }
  }
}

// Stands in for a real DOM node with the site's own listener attached.
class FakeTarget {
  constructor(tagName, type) {
    this.tagName = tagName;
    this.type = type;
    this.files = [];
    this.listeners = {};
    this.siteCalls = [];
    this.value = 'C:\\fakepath\\report.pdf';
  }
  addEventListener(type, fn) {
    (this.listeners[type] || (this.listeners[type] = [])).push(fn);
  }
  // Simulate the site registering its own handler (what React/DeepSeek does).
  siteListen(type) {
    this.addEventListener(type, (ev) => {
      this.siteCalls.push({ type: ev.type, files: this.files, dataTransfer: ev.dataTransfer });
    });
  }
  dispatchEvent(ev) {
    (this.listeners[ev.type] || []).slice().forEach((fn) => fn(ev));
    return true;
  }
}

function makeInput(files) {
  const input = new FakeTarget('INPUT', 'file');
  input.files = files;
  input.siteListen('input');
  input.siteListen('change');
  return input;
}

test('site receives file synchronously and event is never prevented/stopped', () => {
  const doc = new FakeDoc();
  const file = { name: 'report.pdf', size: 10 };
  const input = makeInput([file]);
  let observed = null;
  GATE.install(doc, (files) => { observed = files; });

  const ev = new FakeEvent('change', { bubbles: true, composed: true });
  doc.emit(input, ev);

  assert.equal(observed[0], file, 'observer sees the SAME File object');
  assert.equal(ev.defaultPrevented, false, 'event is never prevented');
  assert.equal(ev._stopped, false, 'event is never stopped');
  assert.equal(input.siteCalls.length, 1, 'site handler ran exactly once, synchronously');
  assert.equal(input.siteCalls[0].files[0], file);
});

test('slow async observe never delays or blocks the site', async () => {
  const doc = new FakeDoc();
  const input = makeInput([{ name: 'big.pdf', size: 999 }]);
  GATE.install(doc, () => new Promise(r => setTimeout(r, 100)));

  const t0 = Date.now();
  doc.emit(input, new FakeEvent('change'));
  assert.ok(Date.now() - t0 < 30, 'emit returns immediately, no await on decision');
  assert.equal(input.siteCalls.length, 1);
  await new Promise(r => setTimeout(r, 130));
  assert.equal(input.siteCalls.length, 1, 'no re-dispatch, no duplicate upload');
});

test('input+change from one picker collapse into ONE observation (no double dialog)', () => {
  const doc = new FakeDoc();
  const input = makeInput([{ name: 'a.pdf', size: 1, lastModified: 5 }]);
  let observations = 0;
  GATE.install(doc, () => { observations += 1; });

  doc.emit(input, new FakeEvent('input'));
  doc.emit(input, new FakeEvent('change'));
  assert.equal(observations, 1, 'same FileList within 1.5s observed once');
  assert.equal(input.siteCalls.length, 2, 'both events reached the site normally');
});

test('composedPath finds a file input inside a shadow root', () => {
  const doc = new FakeDoc();
  const realInput = makeInput([{ name: 'deep.pdf', size: 2 }]);
  const host = { tagName: 'DS-FILE-PICKER', listeners: {}, isConnected: true };
  let seen = null;
  GATE.install(doc, (files) => { seen = files.map(f => f.name); });

  const ev = new FakeEvent('change', { composed: true });
  ev.path = [realInput, host, doc];
  doc.emit(host, ev);

  assert.deepEqual(seen, ['deep.pdf']);
  assert.equal(ev._stopped, false, 'shadow-DOM event also passes through untouched');
});

test('drop and paste pass the SAME DataTransfer through and observe once', () => {
  const doc = new FakeDoc();
  const target = new FakeTarget('DIV', undefined);
  target.siteListen('drop');
  const file = { name: 'drop.pdf', size: 1, lastModified: 1 };
  const dt = { files: [file] };
  let observed = 0;
  GATE.install(doc, () => { observed += 1; });

  const ev = new FakeEvent('drop', { dataTransfer: dt });
  doc.emit(target, ev);
  assert.equal(observed, 1);
  assert.equal(ev._stopped, false);
  assert.equal(target.siteCalls.length, 1, 'site receives the drop natively');
  assert.equal(target.siteCalls[0].dataTransfer, dt, 'same DataTransfer, not a clone');
});

test('disabled observer neither observes nor touches the site', () => {
  const doc = new FakeDoc();
  const input = makeInput([{ name: 'c.pdf', size: 3 }]);
  let called = false;
  GATE.install(doc, () => { called = true; }, { enabled: () => false });
  const ev = new FakeEvent('change');
  doc.emit(input, ev);
  assert.equal(called, false);
  assert.equal(ev._stopped, false);
  assert.equal(input.value !== '', true);
  assert.equal(input.siteCalls.length, 1, 'site still receives the file');
});

test('a throwing observer can never break the upload', () => {
  const doc = new FakeDoc();
  const input = makeInput([{ name: 'd.pdf', size: 4 }]);
  GATE.install(doc, () => { throw new Error('boom'); });
  assert.doesNotThrow(() => doc.emit(input, new FakeEvent('change')));
  assert.equal(input.siteCalls.length, 1, 'upload proceeds even if observer throws');
});
