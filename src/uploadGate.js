/*
 * uploadGate.js — decide BEFORE the site ever sees an uploaded file.
 *
 * The old approach let the site accept the file, then tried to undo it.
 * Undoing required a page reload on many sites, which destroyed drafts and
 * other pending attachments. This gate instead intercepts the `change` /
 * `drop` event in the capture phase, holds the files while the duplicate
 * check runs, and only then either:
 *   - 'pass'   -> give the files back to the page by re-dispatching the event;
 *   - 'cancel' -> drop the files completely. The site never saw them, so
 *                 there is nothing to undo and no reason to reload.
 *
 * Pure local DOM logic, no network, no page reload anywhere in this file.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_UPLOAD_GATE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var BYPASS_INPUT = new WeakSet();
  var BYPASS_DT = new WeakSet();

  function fileArray(files) {
    return Array.prototype.slice.call(files || []);
  }

  function makeDataTransfer(doc, files) {
    var view = doc && doc.defaultView;
    var DT = (view && view.DataTransfer) || (typeof DataTransfer !== 'undefined' ? DataTransfer : null);
    if (!DT) return null;
    var dt;
    try { dt = new DT(); } catch (e) { return null; }
    files.forEach(function (f) {
      try { dt.items.add(f); } catch (e) { /* ignore */ }
    });
    return dt;
  }

  function eventClass(doc, name) {
    var view = doc && doc.defaultView;
    return (view && view[name]) || (typeof window !== 'undefined' && window[name]) || null;
  }

  function setInputFiles(input, files, doc) {
    var dt = makeDataTransfer(doc, files);
    if (!dt) return false;
    try { input.files = dt.files; return true; } catch (e) { return false; }
  }

  function releaseInput(input, files, doc) {
    if (!input || input.isConnected === false) return;
    setInputFiles(input, files, doc);
    var E = eventClass(doc, 'Event');
    if (!E) return;
    BYPASS_INPUT.add(input);
    try {
      input.dispatchEvent(new E('change', { bubbles: true, cancelable: true }));
    } finally {
      BYPASS_INPUT.delete(input);
    }
  }

  function releaseDrop(target, files, doc) {
    if (!target || target.isConnected === false) return;
    var dt = makeDataTransfer(doc, files);
    if (!dt) return;
    var ev = null;
    var DragEventCtor = eventClass(doc, 'DragEvent');
    if (DragEventCtor) {
      try {
        ev = new DragEventCtor('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
      } catch (e) { ev = null; }
    }
    if (!ev) {
      var E = eventClass(doc, 'Event');
      if (!E) return;
      ev = new E('drop', { bubbles: true, cancelable: true });
      try { Object.defineProperty(ev, 'dataTransfer', { value: dt }); }
      catch (e) { try { ev.dataTransfer = dt; } catch (e2) { /* ignore */ } }
    }
    BYPASS_DT.add(dt);
    try {
      target.dispatchEvent(ev);
    } finally {
      BYPASS_DT.delete(dt);
    }
  }

  function settle(input, files, doc, decision, release) {
    Promise.resolve(decision).then(function (result) {
      if (result === 'cancel') {
        // Never touch the page: the site has not seen these files at all.
        if (input) { try { input.value = ''; } catch (e) { /* ignore */ } }
        return;
      }
      release();
    }, function () {
      // Any error must fail open: never block the user's upload.
      release();
    });
  }

  /**
   * Install capture-phase gates.
   * @param {Document} doc
   * @param {Function} decide (files, meta) -> 'cancel' | 'pass' | Promise
   * @param {Object} opts { enabled: Function -> Boolean }
   */
  function install(doc, decide, opts) {
    if (!doc || typeof doc.addEventListener !== 'function') return false;
    opts = opts || {};
    var enabled = opts.enabled || function () { return true; };

    doc.addEventListener('change', function (e) {
      var input = e.target;
      if (!input || input.tagName !== 'INPUT' || input.type !== 'file') return;
      if (BYPASS_INPUT.has(input)) return;
      var files = fileArray(input.files);
      if (!files.length || !enabled()) return;

      // Stop the site's own handler from seeing this file for now.
      e.preventDefault();
      e.stopImmediatePropagation();
      var held = files.slice();
      settle(input, held, doc, decide(held, { kind: 'input', input: input }), function () {
        releaseInput(input, held, doc);
      });
    }, true);

    doc.addEventListener('drop', function (e) {
      var dt = e.dataTransfer;
      var files = fileArray(dt && dt.files);
      if (!files.length || !enabled()) return;
      if (BYPASS_DT.has(dt)) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      var held = files.slice();
      var target = e.target;
      settle(null, held, doc, decide(held, { kind: 'drop', target: target }), function () {
        releaseDrop(target, held, doc);
      });
    }, true);

    return true;
  }

  return {
    install: install,
    fileArray: fileArray,
    makeDataTransfer: makeDataTransfer,
    BYPASS_INPUT: BYPASS_INPUT,
    BYPASS_DT: BYPASS_DT
  };
});
