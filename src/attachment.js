/*
 * attachment.js — cancel-safe local removal of a just-added upload.
 *
 * Strategy, from least to most disruptive:
 *   1. clear the real file input(s) and fire change/input;
 *   2. click the site's own attachment X (labelled control, or chip right-edge
 *      coordinates for unlabelled SVG / CSS pseudo-element icons);
 *   3. if the site did not react, delete the stale chip from the DOM;
 *   4. FINAL GUARANTEE: reload the page so the site's in-memory upload state
 *      is discarded too. The unsent composer text is saved before reload and
 *      restored afterwards, so the user does not lose what they typed.
 *
 * Steps 1-3 cover the common case without a reload. Step 4 is the only method
 * that works on every AI site, because it resets the page itself instead of
 * guessing at site-specific UI internals. No network calls are made here.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_ATTACHMENT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var RESET_KEY = 'dsr_attachment_reset_v1';
  var RESET_MAX_AGE_MS = 120000;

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

  /** Full name, extension-less name and a stable prefix, for truncated chips. */
  function nameKeys(file) {
    var name = String((file && file.name) || '');
    if (!name) return [];
    var base = name.replace(/\.[^.]+$/, '');
    var keys = [name, base];
    if (name.length >= 8) keys.push(name.slice(0, 10));
    if (base.length >= 8) keys.push(base.slice(0, 10));
    var out = [];
    keys.forEach(function (k) {
      k = k.toLowerCase();
      if (k && out.indexOf(k) === -1) out.push(k);
    });
    return out;
  }

  function matchesName(text, keys) {
    var s = String(text || '').trim().toLowerCase();
    if (!s || s.length > 260) return false;
    for (var i = 0; i < keys.length; i += 1) {
      if (keys[i].length >= 6 && s.indexOf(keys[i]) !== -1) return true;
    }
    return false;
  }

  /** Walk up from the label to the smallest card that still contains the X. */
  function chipBox(el) {
    var box = el;
    for (var up = 0; up < 3 && box && box.parentNode; up += 1) {
      var p = box.parentNode;
      if (!p.getBoundingClientRect || !box.getBoundingClientRect) break;
      var br = box.getBoundingClientRect();
      var pr = p.getBoundingClientRect();
      if (!br || !pr) break;
      if (pr.width >= br.width + 16 && pr.width <= 520 && pr.height <= 100 && pr.height >= br.height) {
        box = p;
      } else {
        break;
      }
    }
    return box;
  }

  function dispatchClick(target, doc, x, y) {
    var view = doc.defaultView || {};
    var E = view.MouseEvent || (typeof MouseEvent !== 'undefined' ? MouseEvent : null);
    if (!E) return false;
    var opts = { bubbles: true, cancelable: true, clientX: x, clientY: y };
    try {
      target.dispatchEvent(new E('pointerdown', opts));
      target.dispatchEvent(new E('mousedown', opts));
      target.dispatchEvent(new E('pointerup', opts));
      target.dispatchEvent(new E('mouseup', opts));
      target.dispatchEvent(new E('click', opts));
      return true;
    } catch (e) {
      try { target.dispatchEvent(new E('click', opts)); return true; }
      catch (e2) { return false; }
    }
  }

  /**
   * DeepSeek-style chips often have an unlabelled X. Click the real element
   * under the chip's right edge (works for SVG and CSS ::after too).
   */
  function clickChipRightEdge(chip, doc) {
    if (!chip || !chip.getBoundingClientRect || !doc.elementFromPoint) return false;
    var r;
    try { r = chip.getBoundingClientRect(); } catch (e) { return false; }
    if (!r || !r.width || !r.height || r.width > 520 || r.height > 100) return false;

    var x = r.right - Math.min(14, r.width / 4);
    var y = r.top + r.height / 2;
    var target = null;
    try { target = doc.elementFromPoint(x, y); } catch (e) { return false; }
    if (!target) return false;
    if (target !== chip && chip.contains && !chip.contains(target)) return false;

    if (target !== chip) {
      var tr = null;
      try { tr = target.getBoundingClientRect ? target.getBoundingClientRect() : null; } catch (e) { /* ignore */ }
      if (tr && (tr.width > 60 || tr.height > 60)) return false;
      // Never click a labelled/text affordance (preview, download, filename).
      // Only an unlabelled icon, a real remove control, or the chip itself
      // (X drawn with a CSS pseudo-element) can be the remove affordance.
      var txt = String(target.textContent || '').trim();
      if (txt && !isRemoveControl(target)) return false;
    }
    return dispatchClick(target, doc, x, y);
  }

  /** Fallback for sites that expose a proper remove button. */
  function clickLabelledControl(box, chip, doc) {
    var controls = Array.prototype.slice.call(box.querySelectorAll ? box.querySelectorAll(
      'button, [role="button"], svg, i, span, [class*="close"], [class*="remove"], [class*="delete"], [aria-label], [title]'
    ) : []);
    for (var i = 0; i < controls.length; i += 1) {
      var c = controls[i];
      if (c === chip || isOurModal(c) || !isRemoveControl(c)) continue;
      try {
        if (typeof c.click === 'function') { c.click(); return true; }
        return dispatchClick(c, doc, 0, 0);
      } catch (e) { /* try next */ }
    }
    return false;
  }

  /**
   * A filename can also appear in a chat message or a code block. Deleting or
   * clicking such an element would corrupt the page, so only treat it as an
   * attachment chip when it also has an X, a file size, or a file-ish class.
   */
  function looksLikeChip(el, keys) {
    if (isOurModal(el)) return false;
    if (!matchesName(el.textContent, keys)) return false;
    if (el.isConnected === false) return false;
    var r = null;
    try { r = el.getBoundingClientRect ? el.getBoundingClientRect() : null; } catch (e) { /* ignore */ }
    if (r && (r.width > 520 || r.height > 100)) return false;

    var text = String(el.textContent || '');
    if (/\b\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)\b/i.test(text)) return true;

    var cls = String(el.getAttribute && (el.getAttribute('class') || '') + ' ' +
      (el.getAttribute('data-testid') || '') + ' ' + (el.getAttribute('role') || '') || '');
    if (/attach|upload|file|chip|document|attachment/i.test(cls)) return true;

    var kids = Array.prototype.slice.call(el.querySelectorAll ? el.querySelectorAll('*') : []);
    return kids.some(isRemoveControl);
  }

  function findChips(file, doc) {
    var keys = nameKeys(file);
    if (!keys.length || !doc || typeof doc.querySelectorAll !== 'function') return [];
    var all = Array.prototype.slice.call(doc.querySelectorAll('body *'));
    return all.filter(function (el) { return looksLikeChip(el, keys); })
      .sort(function (a, b) { return depth(b, doc.body) - depth(a, doc.body); });
  }

  /** Delete any still-visible chip immediately (visual cleanup only). */
  function deleteStaleChips(file, doc) {
    findChips(file, doc).forEach(function (el) {
      try {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') el.parentNode.removeChild(el);
      } catch (e) { /* ignore */ }
    });
  }

  function forceRemoveStaleChip(file, doc, delay) {
    setTimeout(function () { deleteStaleChips(file, doc); }, delay || 240);
  }

  /** Click the X on a visible attachment chip whose text includes the filename. */
  function removeVisibleChip(file, doc) {
    var chips = findChips(file, doc);
    for (var i = 0; i < chips.length; i += 1) {
      var chip = chips[i];
      var box = chipBox(chip);
      if (!box || isOurModal(box)) continue;
      if (clickChipRightEdge(box, doc)) return true;
      if (clickLabelledControl(box, chip, doc)) return true;
    }
    return false;
  }

  function getStore(doc) {
    try {
      return (doc && doc.defaultView && doc.defaultView.sessionStorage) ||
        (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
    } catch (e) { return null; }
  }

  function editorList(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    try {
      return Array.prototype.slice.call(doc.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'));
    } catch (e) { return []; }
  }

  function editorValue(el) {
    if (!el) return '';
    if (String(el.tagName || '').toLowerCase() === 'textarea') return String(el.value || '');
    return String(el.innerText != null ? el.innerText : (el.textContent || ''));
  }

  function editorTag(el) {
    return String(el.tagName || '').toLowerCase();
  }

  /** Save unsent text so a page reset does not lose what the user typed. */
  function captureComposer(doc, file) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    var st = getStore(d);
    if (!st) return false;
    var editors = editorList(d).map(function (el) {
      return {
        tag: editorTag(el),
        placeholder: String(el.getAttribute && el.getAttribute('placeholder') || ''),
        value: editorValue(el)
      };
    });
    var view = d && d.defaultView;
    var payload = {
      ts: Date.now(),
      url: (view && view.location && view.location.href) || '',
      file: (file && file.name) || '',
      scrollY: (view && typeof view.scrollY === 'number') ? view.scrollY : 0,
      editors: editors
    };
    try {
      st.setItem(RESET_KEY, JSON.stringify(payload));
      return true;
    } catch (e) { return false; }
  }

  function setValue(el, value) {
    try {
      if (editorTag(el) === 'textarea') {
        var proto = Object.getPrototypeOf(el);
        var desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && typeof desc.set === 'function') desc.set.call(el, value);
        else el.value = value;
      } else {
        el.textContent = value;
      }
      var view = (typeof document !== 'undefined' && document.defaultView) || {};
      var E = view.Event || (typeof Event !== 'undefined' ? Event : null);
      // Only `input` is needed for React/Vue-style controlled editors.
      // A synthetic `change` can trigger site-specific validation or blur
      // handlers and make the restored page behave oddly.
      if (E) el.dispatchEvent(new E('input', { bubbles: true }));
      return true;
    } catch (e) { return false; }
  }

  /** Restore the composer after a reset-page reload. Safe to call on every load. */
  function restoreComposer(doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    var st = getStore(d);
    if (!st) return false;
    var raw;
    try { raw = st.getItem(RESET_KEY); } catch (e) { return false; }
    if (!raw) return false;
    try { st.removeItem(RESET_KEY); } catch (e) { /* ignore */ }

    var saved;
    try { saved = JSON.parse(raw); } catch (e) { return false; }
    if (!saved || !saved.editors || !Array.isArray(saved.editors)) return false;
    var view = d && d.defaultView;
    var href = (view && view.location && view.location.href) || '';
    if (Date.now() - (saved.ts || 0) > RESET_MAX_AGE_MS) return false;
    if (saved.url && href && saved.url !== href) return false;

    var restored = 0;
    function attempt(tries) {
      var current = editorList(d);
      var matched = 0;
      saved.editors.forEach(function (s) {
        if (!s.value) return;
        for (var i = 0; i < current.length; i += 1) {
          var el = current[i];
          if (editorTag(el) !== s.tag) continue;
          var ph = String(el.getAttribute && el.getAttribute('placeholder') || '');
          if (ph !== (s.placeholder || '')) continue;
          if (editorValue(el)) continue;
          if (setValue(el, s.value)) { matched += 1; restored += 1; }
          break;
        }
      });
      if (matched === 0 && tries < 40) {
        setTimeout(function () { attempt(tries + 1); }, 100);
        return;
      }
      if (matched && view && typeof view.scrollTo === 'function') {
        try { view.scrollTo(0, saved.scrollY || 0); } catch (e) { /* ignore */ }
      }
      if (restored && view) {
        var first = editorList(d)[0];
        if (first && typeof first.focus === 'function') { try { first.focus(); } catch (e) { /* ignore */ } }
      }
    }
    attempt(0);
    return true;
  }

  /**
   * Final guarantee: a page reload discards any upload state the site keeps
   * in memory, on every AI site, without site-specific selectors.
   */
  function hardReset(file, doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    captureComposer(d, file);
    var view = d && d.defaultView;
    try {
      if (view && view.location && typeof view.location.reload === 'function') {
        view.location.reload();
      } else if (typeof location !== 'undefined' && typeof location.reload === 'function') {
        location.reload();
      } else {
        return false;
      }
    } catch (e) { return false; }
    return true;
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { restoreComposer(document); });
    } else {
      setTimeout(function () { restoreComposer(document); }, 0);
    }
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
    var clicked = removeVisibleChip(file, d);
    if (clicked) removed = true;

    // Give the site's own handler a moment to update, then verify. If anything
    // is left — or if we never saw a real X click — reset the page: that is the
    // only site-independent way to clear its in-memory state as well.
    setTimeout(function () {
      var stale = findChips(file, d);
      if (stale.length) {
        deleteStaleChips(file, d);
        hardReset(file, d);
        return;
      }
      var stillHasFile = inputs.some(function (inp) {
        return Array.prototype.slice.call(inp.files || []).some(function (f) { return sameFile(f, file); });
      });
      if (stillHasFile || !clicked) hardReset(file, d);
    }, 320);

    return removed;
  }

  return {
    sameFile: sameFile,
    isRemoveControl: isRemoveControl,
    removeAttachment: removeAttachment,
    captureComposer: captureComposer,
    restoreComposer: restoreComposer,
    hardReset: hardReset,
    deleteStaleChips: deleteStaleChips,
    RESET_KEY: RESET_KEY
  };
});
