/*
 * attachmentRemover.js — remove the attachment chip the site already created.
 *
 * Design rules (learned from real DeepSeek sessions):
 *  1. NEVER scan the whole page for "something containing the file name".
 *     Already-sent messages quote the file name too; clicking a control there
 *     opens previews / copies code / scrolls the conversation — the "shake".
 *  2. Find the DELETE CONTROL first, then accept it only when it belongs to a
 *     COMPACT chip (small box, short text) holding the file name.
 *  3. Prefer the composer (the picker's own ancestor) over any other root.
 *  4. One click per chip. No hover/move events, no scroll restoration.
 *
 * No site names, no site-specific selectors.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_ATTACHMENT_REMOVER = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DELETE_HINT = /remove|delete|close|clear|dismiss|discard|cancel|删除|移除|关闭|清除|叉|取消/i;
  var X_TEXT = /^[×x✕✖⊗☓]$/i;
  var MAX_SCAN = 6000;
  var RETRIES = 8;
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

  function labelOf(el) {
    return [
      el.getAttribute && el.getAttribute('aria-label'),
      el.getAttribute && el.getAttribute('title'),
      el.getAttribute && el.getAttribute('data-testid'),
      el.getAttribute && el.getAttribute('id'),
      typeof el.className === 'string' ? el.className : ''
    ].join(' ').toLowerCase();
  }

  /** Search roots, composer first, then the input's root, then shadow roots. */
  function collectRoots(input, meta) {
    var seen = [];
    var out = [];
    function push(r, rank) {
      if (!r || !r.querySelectorAll || seen.indexOf(r) >= 0) return;
      seen.push(r);
      out.push({ root: r, rank: rank });
    }

    // The composer is the smallest ancestor of the picker holding an editor.
    var node = input || (meta && meta.target);
    var guard = 0;
    var composer = null;
    var composerHeight = Infinity;
    while (node && guard++ < 14) {
      node = node.parentNode || node.host;
      if (!node || !node.querySelectorAll || node === document.body || node === document.documentElement) continue;
      var r = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      if (!r || r.height <= 0 || r.height > 480 || r.height >= composerHeight) continue;
      if (node.querySelector && (node.querySelector('textarea,[contenteditable]') || node.querySelector('button'))) {
        composer = node;
        composerHeight = r.height;
      }
    }
    push(composer, 0);
    if (input && input.getRootNode) push(input.getRootNode(), 1);
    if (meta && meta.target && meta.target.getRootNode) push(meta.target.getRootNode(), 1);

    var queue = [document];
    guard = 0;
    while (queue.length && guard++ < 24) {
      var scope = queue.shift();
      var all;
      try { all = scope.querySelectorAll('*'); } catch (e) { all = []; }
      for (var i = 0; i < all.length; i++) {
        if (all[i].shadowRoot) { push(all[i].shadowRoot, 2); queue.push(all[i].shadowRoot); }
      }
    }
    push(document, 3);
    return out;
  }

  function elementsIn(scope) {
    try { return Array.prototype.slice.call(scope.querySelectorAll('*')); }
    catch (e) { return []; }
  }

  function nameTokens(files) {
    var out = [];
    function add(v) { v = normalize(v); if (v && out.indexOf(v) < 0) out.push(v); }
    files.forEach(function (file) {
      var name = (file && file.name) || '';
      var stem = name.replace(/\.[^.]+$/, '');
      add(name);
      if (stem && stem !== name) add(stem);
      if (stem.length >= 8) add(stem.slice(0, 8));
      if (name.length >= 8) add(name.slice(0, 8));
    });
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

  /** A chip is a COMPACT box whose text is (mostly) the file name. */
  function chipScore(el, tokens) {
    if (!visible(el)) return 0;
    var r = el.getBoundingClientRect();
    if (r.width > 560 || r.height > 90) return 0;
    var text = (el.textContent || '').trim();
    if (!text || text.length > 200) return 0;
    var hay = chipHaystack(el);
    if (!hay) return 0;
    var best = 0;
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i] && hay.indexOf(tokens[i]) >= 0 && tokens[i].length > best) best = tokens[i].length;
    }
    return best;
  }

  /** Would this element plausibly be a remove control at all? */
  function maybeControl(el) {
    if (!visible(el)) return false;
    var r = el.getBoundingClientRect();
    if (r.width > 64 || r.height > 64) return false;
    var label = labelOf(el);
    if (DELETE_HINT.test(label)) return true;
    var text = (el.textContent || '').trim();
    if (X_TEXT.test(text)) return true;
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'button' || tag === 'svg' || tag === 'path' || el.getAttribute('role') === 'button') return true;
    try { if (window.getComputedStyle(el).cursor === 'pointer') return true; } catch (e) { /* ignore */ }
    return false;
  }

  function controlScore(el, chip) {
    if (!visible(el) || el === chip) return 0;
    var cr = chip.getBoundingClientRect();
    var r = el.getBoundingClientRect();
    var area = r.width * r.height;
    if (!area) return 0;
    var score = 0;
    var label = labelOf(el);
    if (DELETE_HINT.test(label)) score += 100;
    var text = (el.textContent || '').trim();
    if (X_TEXT.test(text)) score += 45;
    else if (!text) score += 12;
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'svg' || tag === 'path') score += 18;
    if (tag === 'button' || el.getAttribute('role') === 'button') score += 20;
    if (r.right >= cr.left + cr.width * 0.5 && r.width <= 64 && r.height <= 64) score += 28;
    try { if (window.getComputedStyle(el).cursor === 'pointer') score += 8; } catch (e) { /* ignore */ }
    if (area > cr.width * cr.height * 0.65) score -= 80;
    if (text && text.length > 3 && chip.textContent && chip.textContent.indexOf(text) >= 0) score -= 60;
    return score;
  }

  /**
   * Returns [{control, chip, score, rank}]: an actual remove control attached
   * to a compact chip containing one of the cancelled files.
   */
  function findTargets(files, roots) {
    var tokens = nameTokens(files);
    var found = [];
    var seenControl = [];
    roots.forEach(function (entry) {
      var list = elementsIn(entry.root);
      for (var i = 0; i < list.length && found.length < MAX_SCAN; i++) {
        var el = list[i];
        if (!maybeControl(el)) continue;
        var node = el.parentElement || el.parentNode;
        var chip = null;
        var bestScore = 0;
        for (var d = 0; d < 4 && node && node.nodeType === 1; d++) {
          var s = chipScore(node, tokens);
          if (s > bestScore) { bestScore = s; chip = node; }
          node = node.parentElement;
        }
        if (!chip) continue;
        var score = controlScore(el, chip);
        if (score <= 0 || seenControl.indexOf(el) >= 0) continue;
        seenControl.push(el);
        found.push({ control: el, chip: chip, score: score, rank: entry.rank });
      }
    });
    found.sort(function (a, b) { return a.rank - b.rank || b.score - a.score; });
    return found;
  }

  /** Kept for callers/tests that just want the matched chips. */
  function findChips(files, roots) {
    if (roots && roots.length && roots[0].root) {
      var out = [];
      findTargets(files, roots).forEach(function (t) {
        if (out.indexOf(t.chip) < 0) out.push(t.chip);
      });
      return out;
    }
    return findTargets(files, [{ root: document, rank: 3 }]).map(function (t) { return t.chip; });
  }

  /** One real click gesture. No hover/move: those repaint the page. */
  function fireGesture(el) {
    if (!visible(el)) return false;
    var r = el.getBoundingClientRect();
    var base = {
      bubbles: true, cancelable: true, composed: true, view: window,
      button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2
    };
    function fire(Ctor, type, extra) {
      try { el.dispatchEvent(new Ctor(type, Object.assign({}, base, extra || {}))); }
      catch (e) { /* older browsers: ignore */ }
    }
    if (window.PointerEvent) fire(PointerEvent, 'pointerdown');
    fire(MouseEvent, 'mousedown');
    if (window.PointerEvent) fire(PointerEvent, 'pointerup', { buttons: 0 });
    fire(MouseEvent, 'mouseup', { buttons: 0 });
    fire(MouseEvent, 'click', { buttons: 0, detail: 1 });
    return true;
  }

  function stillThere(chip) {
    return !!(chip && chip.isConnected !== false && visible(chip));
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /** Silent picker reset; no change event, so other attachments survive. */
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

  async function remove(input, files, meta) {
    if (!files || !files.length) return false;
    var roots = collectRoots(input, meta);
    var sawTarget = false;
    var cleared = false;

    for (var attempt = 0; attempt < RETRIES; attempt++) {
      var targets = findTargets(files, roots);
      if (!targets.length) {
        if (sawTarget) { cleared = true; break; }
        await wait(RETRY_MS);
        continue;
      }
      sawTarget = true;
      var allGone = true;
      var handled = [];
      for (var t = 0; t < targets.length; t++) {
        var tg = targets[t];
        if (handled.indexOf(tg.chip) >= 0 || !stillThere(tg.chip)) continue;
        handled.push(tg.chip);
        // ONE gesture on the single best remove control of this chip.
        fireGesture(tg.control);
        for (var w = 0; w < 6 && stillThere(tg.chip); w++) await wait(30);
        if (stillThere(tg.chip)) allGone = false;
      }
      if (allGone) { cleared = true; break; }
      await wait(RETRY_MS);
    }

    resetInputIfSafe(input, files);
    return cleared;
  }

  return { remove: remove, findChips: findChips, findTargets: findTargets, fireGesture: fireGesture };
});
