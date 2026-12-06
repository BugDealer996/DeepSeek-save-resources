/*
 * uploadGate.js — non-blocking upload observer.
 *
 * HARD INVARIANT: the site's own input/change/drop/paste event is NEVER
 * stopped, prevented or replaced. The page receives every file exactly once,
 * synchronously, as if the extension were not installed. This is the only
 * design that is reliable on React/Vue apps with file pickers in shadow DOM.
 *
 * The gate only OBSERVES the picked files and hands them to `observe`. Any
 * duplicate check / dialog happens asynchronously afterwards in content.js,
 * and can never delay or block the upload itself.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_UPLOAD_GATE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function fileArray(files) {
    return Array.prototype.slice.call(files || []);
  }

  /** Find the real <input type=file>, even inside a shadow root. */
  function findFileInput(ev) {
    var path = (ev && typeof ev.composedPath === 'function') ? ev.composedPath() : null;
    var i, el;
    if (path) {
      for (i = 0; i < path.length; i += 1) {
        el = path[i];
        if (el && el.tagName === 'INPUT' && String(el.type).toLowerCase() === 'file') return el;
      }
    }
    var t = ev && ev.target;
    if (t && t.tagName === 'INPUT' && String(t.type).toLowerCase() === 'file') return t;
    return null;
  }

  function findDataTransfer(ev) {
    if (!ev) return null;
    if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length) return ev.dataTransfer;
    if (ev.clipboardData && ev.clipboardData.files && ev.clipboardData.files.length) return ev.clipboardData;
    return null;
  }

  /**
   * Install a pure observer.
   * @param {Document} doc
   * @param {Function} observe (files, meta) -> void   fire-and-forget; never awaited
   * @param {Object} opts { enabled:Function }
   */
  function install(doc, observe, opts) {
    if (!doc || typeof doc.addEventListener !== 'function') return false;
    opts = opts || {};
    var enabled = opts.enabled || function () { return true; };
    // De-dupe the burst (input + change carry the same FileList object).
    var lastSignature = '';
    var lastAt = 0;

    function signature(files) {
      var parts = [];
      for (var i = 0; i < files.length; i += 1) {
        var f = files[i];
        parts.push((f && f.name || '') + ':' + (f && f.size || 0) + ':' + (f && f.lastModified || 0));
      }
      return parts.join('|');
    }

    function notify(files, kind, input, dt, target) {
      if (!files || !files.length) return;
      var sig = signature(files);
      var now = Date.now();
      if (sig === lastSignature && now - lastAt < 1500) return;
      lastSignature = sig;
      lastAt = now;
      try { observe(files, { kind: kind, input: input, dataTransfer: dt, target: target }); }
      catch (e) { /* observing must never affect the page */ }
    }

    function onPickerEvent(ev) {
      if (!enabled()) return;
      if (!/^(input|change)$/i.test(ev.type)) return;
      var input = findFileInput(ev);
      if (!input) return;
      notify(fileArray(input.files), 'input', input, null, input);
    }

    function onDropEvent(ev) {
      if (!enabled()) return;
      if (!/^(drop|paste)$/i.test(ev.type)) return;
      var dt = findDataTransfer(ev);
      if (!dt) return;
      notify(fileArray(dt.files), ev.type === 'paste' ? 'paste' : 'drop', null, dt, ev.target);
    }

    doc.addEventListener('input', onPickerEvent, true);
    doc.addEventListener('change', onPickerEvent, true);
    doc.addEventListener('drop', onDropEvent, true);
    doc.addEventListener('paste', onDropEvent, true);
    return true;
  }

  return { install: install, fileArray: fileArray, findFileInput: findFileInput };
});
