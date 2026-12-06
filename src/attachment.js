/*
 * attachment.js — best-effort local removal of a just-added upload.
 * Used when the user cancels a duplicate-file warning: clear the real file
 * input(s), then remove the visible attachment chip. Many AI pages render the
 * X with no aria-label/title/class, so we also click the chip's right edge by
 * coordinates, which works for plain <div>, <svg> and CSS pseudo-elements.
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

    // Do not click a large label; only a small icon (or the chip itself when
    // the X is a pseudo-element) can be the remove affordance.
    if (target !== chip) {
      var tr = null;
      try { tr = target.getBoundingClientRect ? target.getBoundingClientRect() : null; } catch (e) { /* ignore */ }
      if (tr && (tr.width > 60 || tr.height > 60)) return false;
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
   * Last resort: if the X click did not make the site remove its chip,
   * delete the still-visible chip element from the page directly.
   * This guarantees the attachment disappears visually; it cannot undo any
   * upload the site already made to its own server.
   */
  function forceRemoveStaleChip(file, doc, delay) {
    var keys = nameKeys(file);
    if (!keys.length || !doc || typeof doc.querySelectorAll !== 'function') return;
    setTimeout(function () {
      try {
        var all = Array.prototype.slice.call(doc.querySelectorAll('body *'));
        all.forEach(function (el) {
          if (isOurModal(el) || !matchesName(el.textContent, keys)) return;
          if (el.isConnected === false) return;
          var r = null;
          try { r = el.getBoundingClientRect ? el.getBoundingClientRect() : null; } catch (e) { /* ignore */ }
          if (r && (r.width > 520 || r.height > 100)) return;
          if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
            el.parentNode.removeChild(el);
          }
        });
      } catch (e) { /* ignore */ }
    }, delay || 240);
  }

  /** Click the X on a visible attachment chip whose text includes the filename. */
  function removeVisibleChip(file, doc) {
    var keys = nameKeys(file);
    if (!keys.length || !doc || typeof doc.querySelectorAll !== 'function') return false;
    var all = Array.prototype.slice.call(doc.querySelectorAll('body *'));
    var chips = all.filter(function (el) {
      if (isOurModal(el)) return false;
      return matchesName(el.textContent, keys);
    });
    chips.sort(function (a, b) { return depth(b, doc.body) - depth(a, doc.body); });

    for (var i = 0; i < chips.length; i += 1) {
      var chip = chips[i];
      var box = chipBox(chip);
      if (!box || isOurModal(box)) continue;
      if (clickChipRightEdge(box, doc)) return true;
      if (clickLabelledControl(box, chip, doc)) return true;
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
    // 即使站点的 X 点击没生效，也要保证附件从当前页面消失。
    forceRemoveStaleChip(file, d, 240);
    return removed;
  }

  return {
    sameFile: sameFile,
    isRemoveControl: isRemoveControl,
    removeAttachment: removeAttachment
  };
});
