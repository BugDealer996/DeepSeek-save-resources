/*
 * attachment.js — best-effort local removal of a just-added upload.
 * Used when the user cancels a duplicate-file warning: clear the real file
 * input(s) and click the visible attachment chip's own remove control.
 * No network calls, no DOM rewriting beyond the current page.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_ATTACHMENT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function sameFile(a, b) {
    if (!a || !b || !a.name || !b.name || a.name !== b.name) return false;
    if (typeof a.size === 'number' && typeof b.size === 'number' && a.size !== b.size) return false;
    return true;
  }

  function isRemoveControl(el) {
    if (!el || typeof el.getAttribute !== 'function') return false;
    var parts = [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.getAttribute('data-testid'),
      el.getAttribute('class'),
      el.textContent
    ].filter(Boolean).join(' ').toLowerCase();
    return /remove|close|delete|cancel|clear|dismiss|移除|删除|关闭|取消|清除|×|✕|✖|╳/.test(parts);
  }

  function isOurModal(el) {
    if (!el || typeof el.closest !== 'function') return false;
    try { return !!el.closest('#dsr-cache-modal, .dsr-overlay'); } catch (e) { return false; }
  }

  function fireChange(input, doc) {
    try {
      input.value = '';
      var E = (doc && doc.defaultView && doc.defaultView.Event) || (typeof Event !== 'undefined' ? Event : null);
      if (!E) return;
      try { input.dispatchEvent(new E('change', { bubbles: true })); } catch (e) { /* ignore */ }
      try { input.dispatchEvent(new E('input', { bubbles: true })); } catch (e) { /* ignore */ }
    } catch (e) { /* ignore */ }
  }

  function depth(el, body) {
    var n = 0;
    var p = el;
    while (p && p !== body) { n += 1; p = p.parentNode; }
    return n;
  }

  /** Click the X on a visible attachment chip whose text includes the filename. */
  function removeVisibleChip(file, doc) {
    if (!file || !file.name || !doc || typeof doc.querySelectorAll !== 'function') return false;
    var name = String(file.name);
    var all = Array.prototype.slice.call(doc.querySelectorAll('body *'));
    var chips = all.filter(function (el) {
      if (isOurModal(el)) return false;
      var t = (el.textContent || '').trim();
      return !!t && t.length <= name.length + 80 && t.indexOf(name) !== -1;
    });
    chips.sort(function (a, b) { return depth(b, doc.body) - depth(a, doc.body); });

    for (var i = 0; i < chips.length; i += 1) {
      var chip = chips[i];
      var scope = chip;
      for (var up = 0; up < 3 && scope && scope.parentNode; up += 1) {
        scope = scope.parentNode;
        if (isOurModal(scope)) break;
        var scopeText = (scope.textContent || '').trim();
        if (scopeText.length > name.length + 120) break;
        var controls = Array.prototype.slice.call(scope.querySelectorAll ? scope.querySelectorAll(
          'button, [role="button"], svg, i, span, [class*="close"], [class*="remove"], [class*="delete"], [aria-label], [title]'
        ) : []);
        for (var j = 0; j < controls.length; j += 1) {
          var c = controls[j];
          if (c === chip || isOurModal(c) || !isRemoveControl(c)) continue;
          try {
            if (typeof c.click === 'function') { c.click(); return true; }
            var E = (doc.defaultView && doc.defaultView.MouseEvent) || (typeof MouseEvent !== 'undefined' ? MouseEvent : null);
            if (E) { c.dispatchEvent(new E('click', { bubbles: true })); return true; }
          } catch (e) { /* try next control */ }
        }
      }
    }
    return false;
  }

  /**
   * Remove the attachment from the current page.
   * @param {File} file the duplicate file that was just added
   * @param {HTMLInputElement|Object} sourceInput real input, or a drop-event stub
   * @param {Document} doc optional document (defaults to global document)
   * @returns {boolean} whether at least one removal action was performed
   */
  function removeAttachment(file, sourceInput, doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    var removed = false;
    var inputs = [];

    if (sourceInput && sourceInput.tagName === 'INPUT' && String(sourceInput.type).toLowerCase() === 'file') {
      inputs.push(sourceInput);
    }
    try {
      var allInputs = d && typeof d.querySelectorAll === 'function'
        ? Array.prototype.slice.call(d.querySelectorAll('input[type="file"]')) : [];
      allInputs.forEach(function (inp) {
        if (inputs.indexOf(inp) !== -1) return;
        var files = Array.prototype.slice.call(inp.files || []);
        if (files.some(function (f) { return sameFile(f, file); })) inputs.push(inp);
      });
    } catch (e) { /* ignore */ }

    inputs.forEach(function (inp) { fireChange(inp, d); removed = true; });
    if (removeVisibleChip(file, d)) removed = true;
    return removed;
  }

  return {
    sameFile: sameFile,
    isRemoveControl: isRemoveControl,
    removeAttachment: removeAttachment
  };
});
