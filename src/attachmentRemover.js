/*
 * attachmentRemover.js — remove the attachment chip the site already created.
 *
 * Why this module exists
 * ----------------------
 * Uploads are observe-only: the site receives every file synchronously and the
 * duplicate dialog appears afterwards. "Stop upload" therefore has to undo the
 * site's own state. The only reliable, site-agnostic way is to click the close
 * control on the attachment chip, i.e. the same X a human would click.
 *
 * This module contains NO site names and NO site-specific selectors. It works
 * from structural signals shared by DeepSeek / ChatGPT / Gemini / Claude / ...:
 *   - the chip shows (part of) the file name as text or in a data attribute
 *   - the close control is a small button, an SVG, or an icon div near the
 *     chip's right edge, sometimes labelled remove/close/delete/x
 *   - frameworks bind the handler to click, mousedown or pointerdown
 *
 * It never reloads the page, never edits the composer text and never touches
 * attachments other than the ones passed in.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_ATTACHMENT_REMOVER = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var REMOVE_HINT = /remove|delete|close|clear|dismiss|discard|删除|移除|关闭|清除|取消|叉/i;
  var X_TEXT = /^[×x✕✖⊗☓]$/i;
  var MAX_SCAN = 5000;
  var RETRIES = 10;
  var RETRY_MS = 60;

  function sameFile(a, b) {
    return !!(a && b && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified);
  }

  function visible(el) {
    if (!el || el.nodeType !== 1) return false;
    var r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    return !!r && r.width > 0 && r.height > 0;
  }

  function normalize(s) {
    return String(s || '').toLowerCase().replace(/[\s_\-\.]/g, '');
  }

  /** All search roots: document, the input's root, and every OPEN shadow root. */
  function collectRoots(input, meta) {
    var roots = [];
    function push(r) { if (r && r.querySelectorAll && roots.indexOf(r) < 0) roots.push(r); }
    push(document);
    if (input && input.getRootNode) push(input.getRootNode());
    if (meta && meta.target && meta.target.getRootNode) push(meta.target.getRootNode());
    var queue = [document];
    var guard = 0;
    while (queue.length && guard++ < 24) {
      var scope = queue.shift();
      var all;
      try { all = scope.querySelectorAll('*'); } catch (e) { all = []; }
      for (var i = 0; i < all.length; i++) {
        if (all[i].shadowRoot) { push(all[i].shadowRoot); queue.push(all[i].shadowRoot); }
      }
    }
    return roots;
  }

  function elementsIn(scope) {
    try { return Array.prototype.slice.call(scope.querySelectorAll('*')); }
    catch (e) { return []; }
  }

  /** Forms that survive UI truncation ("report.pdf" -> "repo…"). */
  function nameTokens(file) {
    var name = (file && file.name) || '';
    var stem = name.replace(/\.[^.]+$/, '');
    var out = [];
    function add(v) { v = String(v || ''); if (v && out.indexOf(v) < 0) out.push(normalize(v)); }
    add(name);
    if (stem && stem !== name) add(stem);
    if (stem.length >= 8) add(stem.slice(0, 8));
    if (name.length >= 8) add(name.slice(0, 8));
    return out;
  }

  function chipHaystack(el) {
    var parts = [el.textContent || ''];
    var attrs = ['title', 'aria-label', 'alt', 'data-file-name', 'data-name', 'data-filename', 'placeholder'];
    for (var i = 0; i < attrs.length; i++) {
      var v = el.getAttribute && el.getAttribute(attrs[i]);
      if (v) parts.push(v);
    }
    return normalize(parts.join(' '));
  }

  function matchLength(el, file) {
    if (!visible(el)) return 0;
    var r = el.getBoundingClientRect();
    // A chip is compact: never treat a whole message bubble or composer as one.
    if (r.width > 540 || r.height > 150) return 0;
    var hay = chipHaystack(el);
    if (!hay) return 0;
    var tokens = nameTokens(file);
    var best = 0;
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i] && hay.indexOf(tokens[i]) >= 0 && tokens[i].length > best) best = tokens[i].length;
    }
    return best;
  }

  function findChips(files, roots) {
    var found = [];
    var seen = [];
    roots.forEach(function (root) {
      var list = elementsIn(root);
      for (var i = 0; i < list.length && found.length < MAX_SCAN; i++) {
        var el = list[i];
        if (seen.indexOf(el) >= 0) continue;
        seen.push(el);
        var score = 0;
        for (var f = 0; f < files.length; f++) {
          var m = matchLength(el, files[f]);
          if (m > score) score = m;
        }
        if (score > 0) found.push({ el: el, score: score, textLen: (el.textContent || '').length });
      }
    });
    // Strongest name match first; among equals prefer the tighter element.
    found.sort(function (a, b) { return b.score - a.score || a.textLen - b.textLen; });
    // Drop nested duplicates — keep the smaller chip, not its wrapper chain.
    return found.filter(function (c, i) {
      for (var j = 0; j < found.length; j++) {
        if (j === i || found[j].textLen >= c.textLen) continue;
        if (c.el.contains && c.el.contains(found[j].el)) return false;
      }
      return true;
    });
  }

  function labelOf(el) {
    var label = [
      el.getAttribute && el.getAttribute('aria-label'),
      el.getAttribute && el.getAttribute('title'),
      el.getAttribute && el.getAttribute('data-testid'),
      el.getAttribute && el.getAttribute('id'),
      typeof el.className === 'string' ? el.className : ''
    ].join(' ').toLowerCase();
    return label;
  }

  /** Score how likely an element is the chip's own remove control. */
  function controlScore(el, chip) {
    if (!visible(el) || el === chip) return 0;
    var cr = chip.getBoundingClientRect();
    var r = el.getBoundingClientRect();
    var area = r.width * r.height;
    var chipArea = cr.width * cr.height;
    if (!area || !chipArea) return 0;

    var score = 0;
    var label = labelOf(el);
    if (REMOVE_HINT.test(label)) score += 100;

    var text = (el.textContent || '').trim();
    if (X_TEXT.test(text)) score += 45;
    else if (!text) score += 12;

    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'svg' || tag === 'path') score += 18;
    if (tag === 'button' || el.getAttribute('role') === 'button') score += 20;

    try {
      if (window.getComputedStyle(el).cursor === 'pointer') score += 10;
    } catch (e) { /* ignore */ }

    // The X almost always sits on the chip's right edge and is small.
    if (r.right >= cr.left + cr.width * 0.55 && r.width <= 64 && r.height <= 64) score += 28;

    // Never click something that is the chip itself or its filename label.
    if (area > chipArea * 0.65) score -= 80;
    if (text && text.length > 3 && chip.textContent && chip.textContent.indexOf(text) >= 0) score -= 60;
    return score;
  }

  function findControls(chip) {
    var scopes = [chip];
    if (chip.parentElement) scopes.push(chip.parentElement);
    if (chip.parentElement && chip.parentElement.parentElement) scopes.push(chip.parentElement.parentElement);
    var out = [];
    var seen = [];
    scopes.forEach(function (scope) {
      var list = [scope].concat(elementsIn(scope));
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (seen.indexOf(el) >= 0) continue;
        seen.push(el);
        var s = controlScore(el, chip);
        if (s > 0) out.push({ el: el, score: s });
      }
    });
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }

  /**
   * A real click is a gesture, not a single event. React libs bind to any of
   * pointerdown / mousedown / click. Deliberately NO pointerover/pointermove:
   * those synthetic hover events make the site repaint on every frame and can
   * start a text selection underneath the card — the visible "shake".
   */
  function fireGesture(el) {
    if (!visible(el)) return false;
    var r = el.getBoundingClientRect();
    var base = {
      bubbles: true, cancelable: true, composed: true, view: window,
      button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2
    };
    function fire(Ctor, type, extra) {
      try {
        var init = Object.assign({}, base, extra || {});
        el.dispatchEvent(new Ctor(type, init));
      } catch (e) { /* older browsers: ignore */ }
    }
    if (window.PointerEvent) fire(PointerEvent, 'pointerdown');
    fire(MouseEvent, 'mousedown');
    if (window.PointerEvent) fire(PointerEvent, 'pointerup', { buttons: 0 });
    fire(MouseEvent, 'mouseup', { buttons: 0 });
    fire(MouseEvent, 'click', { buttons: 0, detail: 1 });
    return true;
  }

  /** Remember every scroll offset so removing a chip cannot jump the page. */
  function captureScroll() {
    var saved = [];
    try {
      var se = document.scrollingElement || document.documentElement;
      if (se) saved.push({ el: se, top: se.scrollTop });
      if (document.body) saved.push({ el: document.body, top: document.body.scrollTop });
      var all = document.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 2) {
          saved.push({ el: el, top: el.scrollTop });
        }
      }
    } catch (e) { /* never break the page */ }
    return saved;
  }

  function restoreScroll(saved) {
    try {
      for (var i = 0; i < saved.length; i++) {
        var s = saved[i];
        if (s.el && s.el.isConnected !== false) s.el.scrollTop = s.top;
      }
    } catch (e) { /* never break the page */ }
  }

  function stillThere(chip) {
    return !!(chip && chip.isConnected !== false && visible(chip));
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /**
   * Silent input reset — only when the picker holds nothing but the files the
   * user asked to cancel. No change event: that would let the site re-add or
   * drop other attachments. This is a safety net, not the primary mechanism.
   */
  function resetInputIfSafe(input, files) {
    if (!input) return;
    try {
      var current = Array.prototype.slice.call(input.files || []);
      if (!current.length) return;
      var allCancelled = current.every(function (f) {
        return files.some(function (c) { return sameFile(f, c); });
      });
      if (allCancelled) input.value = '';
    } catch (e) { /* never break the page */ }
  }

  /**
   * @param {HTMLInputElement} input  the picker that produced the files (may be null)
   * @param {File[]} files           exactly the files the user chose to cancel
   * @param {Object} meta            gate metadata (target/root hints)
   * @returns {Promise<boolean>}     true when every chip disappeared
   */
  async function remove(input, files, meta) {
    if (!files || !files.length) return false;
    var roots = collectRoots(input, meta);
    var sawChip = false;
    var cleared = false;
    var savedScroll = null;

    for (var attempt = 0; attempt < RETRIES; attempt++) {
      var chips = findChips(files, roots);
      if (!chips.length) {
        // The chip may render a tick after the dialog closes.
        if (sawChip) { cleared = true; break; }
        await wait(RETRY_MS);
        continue;
      }
      sawChip = true;
      if (!savedScroll) savedScroll = captureScroll();

      var allGone = true;
      for (var c = 0; c < chips.length; c++) {
        var chip = chips[c].el;
        // Only the two best-scoring controls are ever clicked, and we POLL
        // for the result instead of firing more gestures. The old loop fired
        // every candidate in rapid succession, which hit neighbouring
        // controls (and even the send button) once React had re-rendered.
        var controls = findControls(chip).slice(0, 2);
        for (var k = 0; k < controls.length && stillThere(chip); k++) {
          fireGesture(controls[k].el);
          for (var w = 0; w < 8 && stillThere(chip); w++) await wait(30);
        }
        if (stillThere(chip)) allGone = false;
      }
      if (allGone) { cleared = true; break; }
      await wait(RETRY_MS);
    }

    // The site auto-scrolls its conversation when the composer shrinks. Put
    // every scroll offset back so the view stays where the user left it.
    if (savedScroll) {
      restoreScroll(savedScroll);
      await wait(60);
      restoreScroll(savedScroll);
    }
    resetInputIfSafe(input, files);
    return cleared;
  }

  return { remove: remove, findChips: findChips, fireGesture: fireGesture };
});
