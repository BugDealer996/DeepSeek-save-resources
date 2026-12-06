const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function makeButton() {
  return {
    tagName: 'BUTTON',
    className: '',
    textContent: '',
    listeners: {},
    classList: { add() {}, remove() {} },
    addEventListener(t, fn) { (this.listeners[t] || (this.listeners[t] = [])).push(fn); },
    click() { (this.listeners.click || []).forEach(fn => fn({ target: this })); }
  };
}

function loadDialog(buttons) {
  const nodes = {
    '.dsr-title': { textContent: '' },
    '.dsr-desc': { textContent: '' },
    '.dsr-preview-text': { textContent: '' },
    '.dsr-icon': { classList: { add() {} } },
    '.dsr-actions': { appendChild(c) { buttons.push(c); } }
  };
  const sandbox = {
    document: {
      createElement(tag) {
        if (String(tag).toLowerCase() === 'button') {
          const b = makeButton();
          buttons.push(b);
          return b;
        }
        return {
          tagName: String(tag).toUpperCase(),
          className: '',
          textContent: '',
          listeners: {},
          children: [],
          classList: { add() {}, remove() {} },
          set innerHTML(v) {},
          get innerHTML() { return ''; },
          addEventListener(t, fn) { (this.listeners[t] || (this.listeners[t] = [])).push(fn); },
          appendChild() {},
          removeChild() {},
          querySelector(sel) { return nodes[sel] || {}; }
        };
      },
      body: { appendChild() {} },
      documentElement: { appendChild() {} }
    },
    requestAnimationFrame(fn) { fn(); },
    setTimeout(fn) { fn(); },
    Promise
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'confirmDialog.js'), 'utf8'), sandbox);
  return sandbox.DSR_CONFIRM_DIALOG;
}

const T = k => ({ btnContinue: '继续发送', btnCancel: '取消发送', savedToast: '已省下' }[k] || k);

test('cache dialog: clicking "继续问" returns continue, NOT cancel', async () => {
  const buttons = [];
  const dialog = loadDialog(buttons);
  const promise = dialog.ask({
    primaryText: '不问了', primaryAction: 'cache',
    ghostText: '继续问', ghostAction: 'continue',
    preview: 'x'
  }, T);

  const ghost = buttons.find(b => b.textContent === '继续问');
  assert.ok(ghost, 'ghost button exists with the "继续问" label');
  ghost.click();
  assert.equal(await promise, 'continue', '继续问 must send, never cancel');
});

test('cache dialog: clicking "不问了" returns cache', async () => {
  const buttons = [];
  const dialog = loadDialog(buttons);
  const promise = dialog.ask({
    primaryText: '不问了', primaryAction: 'cache',
    ghostText: '继续问', ghostAction: 'continue', preview: 'x'
  }, T);

  const primary = buttons.find(b => b.textContent === '不问了');
  assert.ok(primary);
  primary.click();
  assert.equal(await promise, 'cache');
});

test('upload dialog: 继续上传=continue, 取消上传=cancel', async () => {
  const buttons = [];
  const dialog = loadDialog(buttons);
  const promise = dialog.ask({
    primaryText: '继续上传', primaryAction: 'continue',
    ghostText: '取消上传', ghostAction: 'cancel', preview: 'x'
  }, T);

  const ghost = buttons.find(b => b.textContent === '取消上传');
  assert.ok(ghost);
  ghost.click();
  assert.equal(await promise, 'cancel');
});

test('actions come from caller, not from button labels', async () => {
  const buttons = [];
  const dialog = loadDialog(buttons);
  const promise = dialog.ask({
    primaryText: '看起来是取消', primaryAction: 'continue',
    ghostText: '看起来是继续', ghostAction: 'cancel', preview: 'x'
  }, T);

  const primary = buttons.find(b => b.textContent === '看起来是取消');
  primary.click();
  assert.equal(await promise, 'continue', 'wiring follows primaryAction, not the label');
});
