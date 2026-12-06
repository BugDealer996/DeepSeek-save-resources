/*
 * uploadGate.js — OBSERVE uploads only. Never block, never re-dispatch.
 *
 * Earlier versions intercepted change/drop in the capture phase, held the
 * files, then re-dispatched a synthetic event after the user decided. That
 * broke on real sites in three ways:
 *   - React/Vue listen to `input`, not `change` -> "continue" never uploaded;
 *   - sites that fire both events produced TWO duplicate modals;
 *   - the site sometimes captured the File before our block -> "cancel" left
 *     a stale attachment chip.
 *
 * This version is read-only: the site receives every file exactly as if the
 * extension were not installed. We only hand a copy of the FileList to the
 * caller so it can parse the text for a SEND-TIME duplicate check. No
 * preventDefault, no stopPropagation, no synthetic events, no DOM edits.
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

  /**
   * Install capture-phase OBSERVERS.
   * @param {Document} doc
   * @param {Function} onFiles (files: File[], meta) -> void   (never awaited)
   * @param {Object} opts { enabled: Function -> Boolean }
   */
  function install(doc, onFiles, opts) {
    if (!doc || typeof doc.addEventListener !== 'function') return false;
    opts = opts || {};
    var enabled = opts.enabled || function () { return true; };

    function observe(files, meta) {
      if (!files || !files.length || !enabled()) return;
      // Never let a caller exception affect the page.
      try { onFiles(files, meta); } catch (e) { /* ignore */ }
    }

    doc.addEventListener('change', function (e) {
      var input = e.target;
      if (!input || input.tagName !== 'INPUT' || input.type !== 'file') return;
      observe(fileArray(input.files), { kind: 'input', input: input });
    }, true);

    doc.addEventListener('drop', function (e) {
      var dt = e.dataTransfer;
      observe(fileArray(dt && dt.files), { kind: 'drop', target: e.target });
    }, true);

    return true;
  }

  return {
    install: install,
    fileArray: fileArray
  };
});
