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
  var FILE_DB = 'dsr_pending_files_db';
  var FILE_STORE = 'pending';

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

  function getStores(doc) {
    var view = doc && doc.defaultView;
    var out = [];
    try { if (view && view.sessionStorage) out.push(view.sessionStorage); } catch (e) { /* ignore */ }
    try { if (view && view.localStorage) out.push(view.localStorage); } catch (e) { /* ignore */ }
    try { if (typeof sessionStorage !== 'undefined') out.push(sessionStorage); } catch (e) { /* ignore */ }
    try { if (typeof localStorage !== 'undefined') out.push(localStorage); } catch (e) { /* ignore */ }
    return out.filter(function (s, i, arr) { return s && arr.indexOf(s) === i; });
  }

  function writeDraft(stores, payload) {
    var raw = JSON.stringify(payload);
    var wrote = false;
    stores.forEach(function (st) {
      try { st.setItem(RESET_KEY, raw); wrote = true; } catch (e) { /* ignore */ }
    });
    return wrote;
  }

  function readDraft(stores) {
    for (var i = 0; i < stores.length; i += 1) {
      var raw = null;
      try { raw = stores[i].getItem(RESET_KEY); } catch (e) { /* ignore */ }
      if (raw) return { raw: raw, store: stores[i] };
    }
    return null;
  }

  function clearDraft(stores) {
    stores.forEach(function (st) {
      try { st.removeItem(RESET_KEY); } catch (e) { /* ignore */ }
    });
  }

  function openFileDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
      var req;
      try { req = indexedDB.open(FILE_DB, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(FILE_STORE)) db.createObjectStore(FILE_STORE, { keyPath: 'id' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbPut(record) {
    return openFileDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(FILE_STORE, 'readwrite');
        tx.objectStore(FILE_STORE).put(record);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  }

  /** Read and consume the preserved files in one transaction. */
  function idbTake(id) {
    return openFileDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(FILE_STORE, 'readwrite');
        var store = tx.objectStore(FILE_STORE);
        var record = null;
        var req = store.get(id);
        req.onsuccess = function () {
          record = req.result || null;
          if (record) { try { store.delete(id); } catch (e) { /* ignore */ } }
        };
        tx.oncomplete = function () { resolve(record); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  }

  /** Save other pending attachments so a page reset does not lose them. */
  function captureOtherFiles(dupeFile, doc, draftId) {
    if (!draftId) return Promise.resolve(false);
    var d = doc || (typeof document !== 'undefined' ? document : null);
    var files = [];
    try {
      var inputs = d && d.querySelectorAll ? Array.prototype.slice.call(d.querySelectorAll('input[type="file"]')) : [];
      inputs.forEach(function (inp) {
        Array.prototype.slice.call(inp.files || []).forEach(function (f) {
          if (!sameFile(f, dupeFile)) files.push(f);
        });
      });
    } catch (e) { /* ignore */ }
    if (!files.length) return Promise.resolve(false);
    var view = d && d.defaultView;
    var href = (view && view.location && view.location.href) || '';
    return idbPut({ id: draftId, ts: Date.now(), url: href, files: files })
      .then(function () { return true; }, function () { return false; });
  }

  /** Re-add preserved attachments after the reset reload. */
  function restoreOtherFiles(doc, draftId) {
    if (!draftId) return Promise.resolve(false);
    return idbTake(draftId).then(function (rec) {
      if (!rec || !rec.files || !rec.files.length) return false;
      var d = doc || (typeof document !== 'undefined' ? document : null);
      var view = d && d.defaultView;
      var href = (view && view.location && view.location.href) || '';
      if (Date.now() - (rec.ts || 0) > RESET_MAX_AGE_MS) return false;
      if (rec.url && href && rec.url !== href) return false;

      var inputs = [];
      try {
        inputs = d && d.querySelectorAll ? Array.prototype.slice.call(d.querySelectorAll('input[type="file"]')) : [];
      } catch (e) { /* ignore */ }
      var target = null;
      inputs.forEach(function (inp) {
        if (target || inp.disabled) return;
        if (!inp.files || !inp.files.length) target = inp;
      });
      if (!target) target = inputs[0];
      if (!target) return false;

      var DT = (view && view.DataTransfer) || (typeof DataTransfer !== 'undefined' ? DataTransfer : null);
      if (!DT) return false;
      var dt = new DT();
      rec.files.forEach(function (f) { try { dt.items.add(f); } catch (e) { /* ignore */ } });
      if (!dt.files || !dt.files.length) return false;
      try { target.files = dt.files; } catch (e) { return false; }

      var E = (view && view.Event) || (typeof Event !== 'undefined' ? Event : null);
      if (E) {
        target.dispatchEvent(new E('change', { bubbles: true }));
        target.dispatchEvent(new E('input', { bubbles: true }));
      }
      return true;
    }, function () { return false; });
  }

  /** Includes open shadow roots; some AI editors live inside web components. */
  function editorList(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    var out = [];
    var seen = [];
    function collect(root) {
      var found = [];
      try {
        found = Array.prototype.slice.call(root.querySelectorAll(
          'textarea, input[type="text"], input[type="search"], input:not([type]), [contenteditable="true"], [role="textbox"]'
        ));
      } catch (e) { return; }
      found.forEach(function (el) {
        if (seen.indexOf(el) !== -1) return;
        seen.push(el);
        out.push(el);
      });
      found.forEach(function (el) {
        try { if (el.shadowRoot) collect(el.shadowRoot); } catch (e) { /* ignore */ }
      });
    }
    collect(doc);
    return out;
  }

  function editorValue(el) {
    if (!el) return '';
    var tag = editorTag(el);
    if (tag === 'textarea' || tag === 'input') return String(el.value || '');
    return String(el.innerText != null ? el.innerText : (el.textContent || ''));
  }

  function editorTag(el) {
    return String(el.tagName || '').toLowerCase();
  }

  /** Save unsent text so a page reset does not lose what the user typed. */
  function captureComposer(doc, file) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    var stores = getStores(d);
    if (!stores.length) return false;
    var tagCounts = {};
    var editors = editorList(d).map(function (el) {
      var tag = editorTag(el);
      var idx = tagCounts[tag] || 0;
      tagCounts[tag] = idx + 1;
      return {
        tag: tag,
        tagIndex: idx,
        placeholder: String((el.getAttribute && el.getAttribute('placeholder')) || ''),
        value: editorValue(el)
      };
    });
    var view = d && d.defaultView;
    var draftId = 'dsr-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    var payload = {
      id: draftId,
      ts: Date.now(),
      url: (view && view.location && view.location.href) || '',
      file: (file && file.name) || '',
      scrollY: (view && typeof view.scrollY === 'number') ? view.scrollY : 0,
      editors: editors
    };
    return writeDraft(stores, payload) ? draftId : false;
  }

  function setValue(el, value) {
    try {
      if (editorTag(el) === 'textarea' || editorTag(el) === 'input') {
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
    var stores = getStores(d);
    if (!stores.length) return false;
    var found = readDraft(stores);
    if (!found) return false;

    var saved;
    try { saved = JSON.parse(found.raw); } catch (e) { clearDraft(stores); return false; }
    clearDraft(stores);
    if (!saved || !saved.editors || !Array.isArray(saved.editors)) return false;
    // Other pending attachments were saved to IndexedDB before the reload.
    // Re-add them now; fire-and-forget so text restoration is never delayed.
    restoreOtherFiles(d, saved.id);
    var view = d && d.defaultView;
    var href = (view && view.location && view.location.href) || '';
    if (Date.now() - (saved.ts || 0) > RESET_MAX_AGE_MS) return false;
    if (saved.url && href && saved.url !== href) return false;

    var pending = saved.editors.filter(function (s) { return !!s.value; });
    if (!pending.length) return false;

    var restored = 0;
    function attempt(tries) {
      var current = editorList(d);
      var matched = 0;
      pending.forEach(function (s) {
        var target = null;
        // First: exact tag + placeholder (most sites keep the same placeholder).
        for (var i = 0; i < current.length; i += 1) {
          var el = current[i];
          if (editorTag(el) !== s.tag) continue;
          var ph = String((el.getAttribute && el.getAttribute('placeholder')) || '');
          if (ph !== (s.placeholder || '')) continue;
          if (editorValue(el)) continue;
          target = el;
          break;
        }
        // Fallback: same editor type by index, when the placeholder changes
        // between page loads (common with localised / dynamic placeholders).
        if (!target) {
          var sameTag = current.filter(function (el) { return editorTag(el) === s.tag; });
          var cand = sameTag[s.tagIndex || 0];
          if (cand && !editorValue(cand)) target = cand;
        }
        if (target && setValue(target, s.value)) { matched += 1; restored += 1; }
      });
      // Keep polling while the editor DOM is still being built, up to 10s.
      if (matched < pending.length && tries < 100) {
        setTimeout(function () { attempt(tries + 1); }, 100);
        return;
      }
      if (restored && view && typeof view.scrollTo === 'function') {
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
    var draftId = captureComposer(d, file);
    function reload() {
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
    // Wait until other files are safely stored before unloading the page.
    if (!draftId) return Promise.resolve(reload());
    return captureOtherFiles(file, d, draftId).then(reload, reload);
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
    captureOtherFiles: captureOtherFiles,
    restoreOtherFiles: restoreOtherFiles,
    hardReset: hardReset,
    deleteStaleChips: deleteStaleChips,
    RESET_KEY: RESET_KEY
  };
});
