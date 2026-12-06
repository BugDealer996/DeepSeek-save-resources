/*
 * uploadGate.js — pause an upload until the user decides, then let the
 * SAME files through (or cancel them entirely).
 *
 * Design invariants (learned from two earlier broken rewrites):
 *   1. Never remove or replace the File objects. The site always receives
 *      the original `input.files` / `DataTransfer`, so "continue" really
 *      uploads and "cancel" really leaves no attachment behind.
 *   2. Pause the original `input`/`change`/`drop` event in the capture
 *      phase, then re-dispatch an equivalent event after the decision.
 *      We dispatch BOTH input and change for file inputs because React uses
 *      change while Vue/other frameworks listen to input.
 *   3. Look through `composedPath()` — DeepSeek keeps its picker in a
 *      shadow root, so `event.target` alone is never enough.
 *   4. One decision per upload batch: input+change (or drop) are grouped
 *      into a single session so the dialog opens only once.
 *   5. Fail open. Any error or timeout lets the file through; the user is
 *      never stuck with a frozen upload.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_UPLOAD_GATE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var BATCH_WINDOW_MS = 3000;   // input+change belonging to one picker action
  var DEFAULT_TIMEOUT_MS = 5 * 60 * 1000; // long enough for a user dialog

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

  /** Find a DataTransfer on drop / paste events. */
  function findDataTransfer(ev) {
    if (!ev) return null;
    if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length) return ev.dataTransfer;
    if (ev.clipboardData && ev.clipboardData.files && ev.clipboardData.files.length) return ev.clipboardData;
    return null;
  }

  function stopEvent(ev) {
    try { ev.preventDefault(); } catch (e) { /* ignore */ }
    try { ev.stopImmediatePropagation(); } catch (e) { /* ignore */ }
  }

  function cloneEvent(rec, view) {
    var original = rec.event;
    var Ctor = (original && original.constructor) || (view && view.Event);
    var options = { bubbles: true, cancelable: true, composed: true };
    if (rec.dataTransfer) options.dataTransfer = rec.dataTransfer;
    try {
      return new Ctor(rec.type, options);
    } catch (e) {
      var fallback = view && view.document ? view.document.createEvent('Event') : null;
      if (!fallback) return null;
      fallback.initEvent(rec.type, true, true);
      return fallback;
    }
  }

  /**
   * @param {Document} doc
   * @param {Function} decide (files, meta) -> Promise<boolean>|boolean
   *        true  = let the files into the page
   *        false = cancel the upload (nothing reaches the site)
   * @param {Object} opts { enabled:Function, timeout:Number }
   */
  function install(doc, decide, opts) {
    if (!doc || typeof doc.addEventListener !== 'function') return false;
    opts = opts || {};
    var enabled = opts.enabled || function () { return true; };
    var timeout = opts.timeout || DEFAULT_TIMEOUT_MS;

    var sessions = new Map();   // key (input or DataTransfer) -> current session
    var bypass = new WeakSet(); // events we re-dispatch (must not be gated again)

    function release(session, allow) {
      if (session.done) return;
      session.done = true;
      if (sessions.get(session.key) === session) sessions.delete(session.key);

      if (allow === false) {
        // Cancel: clear the picker so the site can never read the file.
        if (session.input) {
          try { session.input.value = ''; } catch (e) { /* ignore */ }
        }
        return;
      }

      // Continue: re-dispatch equivalent events with the ORIGINAL files.
      // input.files / dataTransfer were never touched, so the site gets
      // exactly the same File objects as a native selection.
      var view = doc.defaultView || globalThis;
      session.events.forEach(function (rec) {
        var fresh = cloneEvent(rec, view);
        if (!fresh) return;
        try { fresh.__dsrGateBypass = true; } catch (e) { /* ignore */ }
        bypass.add(fresh);
        try { rec.target.dispatchEvent(fresh); } catch (e) { /* ignore */ }
      });
    }

    function start(ev, kind, input, files, dt, target) {
      var key = input || dt || target;
      var now = Date.now();
      var session = sessions.get(key);
      if (session && !session.done && now - session.at < BATCH_WINDOW_MS) {
        session.events.push({ event: ev, type: ev.type, target: target, dataTransfer: dt });
        stopEvent(ev);
        return;
      }

      session = {
        key: key, at: now, input: input, dataTransfer: dt, files: files,
        events: [{ event: ev, type: ev.type, target: target, dataTransfer: dt }],
        done: false
      };
      sessions.set(key, session);
      stopEvent(ev);

      var timer = setTimeout(function () { release(session, true); }, timeout);
      var result;
      try { result = decide(files, { kind: kind, input: input, target: target, dataTransfer: dt }); }
      catch (e) { result = true; }
      Promise.resolve(result).then(function (allow) {
        clearTimeout(timer);
        release(session, allow !== false);
      }).catch(function () {
        clearTimeout(timer);
        release(session, true);
      });
    }

    function onPickerEvent(ev) {
      if (bypass.has(ev)) return;
      if (!enabled()) return;
      if (!/^(input|change)$/i.test(ev.type)) return;
      var input = findFileInput(ev);
      if (!input) return;
      var files = fileArray(input.files);
      if (!files.length) return;
      start(ev, 'input', input, files, null, input);
    }

    function onDropEvent(ev) {
      if (bypass.has(ev)) return;
      if (!enabled()) return;
      if (!/^(drop|paste)$/i.test(ev.type)) return;
      var dt = findDataTransfer(ev);
      if (!dt) return;
      var files = fileArray(dt.files);
      if (!files.length) return;
      start(ev, ev.type === 'paste' ? 'paste' : 'drop', null, files, dt, ev.target);
    }

    doc.addEventListener('input', onPickerEvent, true);
    doc.addEventListener('change', onPickerEvent, true);
    doc.addEventListener('drop', onDropEvent, true);
    doc.addEventListener('paste', onDropEvent, true);
    return true;
  }

  return { install: install, fileArray: fileArray, findFileInput: findFileInput };
});
