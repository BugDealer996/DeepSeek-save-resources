/*
 * attachmentRemover.js — remove the attachment chip the site already created.
 *
 * Hard rules, learned from real DeepSeek sessions:
 *  1. ONLY look inside the composer (the picker's own ancestor that holds an
 *     editor) and its shadow roots. Already-sent messages quote the same file
 *     name and carry preview / copy / edit buttons — clicking those opens
 *     panels and jumps the page. Never fall back to a whole-document scan.
 *  2. Match the FULL file name or FULL stem. No 8-char prefixes:
 *     "CW2_watermark.txt" must never cross-match "CW2_watermark.ipynb".
 *  3. Only click a control with an explicit DELETE meaning, or an unlabelled
 *     small icon on a compact matching chip. Never click preview / view / open
 *     / edit / copy / download controls.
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
  var OPEN_HINT = /preview|view|open|edit|copy|download|detail|inspect|expand|预览|查看|打开|编辑|复制|下载|详情|展开/i;
  var X_TEXT = /^[×x✕✖⊗☓]$/i;
  var MAX_SCAN = 4000;
  var RETRIES = 8;
  var RETRY_MS = 60;

  function sameFile(a, b) {
    return !!(a && b && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified);
  }

  function rectOf(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    try { return el.getBoundingClientRect(); } catch (e) { return null; }
  }

  function visible(el) {
    if (!el || el.nodeType !== 1) return false;
    var r = rectOf(el);
    return !!r && r.width > 0 && r.height > 0;
  }

  /** Keep separators — they are what distinguish .txt from .ipynb. */
  function normalize(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, '');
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

  function elementsIn(scope) {
    try { return Array.prototype.slice.call(scope.querySelectorAll('*')); }
    catch (e) { return []; }
  }

  /** All visible editors, including those inside open shadow roots. */
  function findEditors() {
    var out = [];
    var seenRoot = [];
    var queue = [document];
    var guard = 0;
    while (queue.length && guard++ < 40) {
      var scope = queue.shift();
      if (seenRoot.indexOf(scope) >= 0) continue;
      seenRoot.push(scope);
      var editors;
      try { editors = scope.querySelectorAll('textarea,[contenteditable],[role="textbox"]'); }
      catch (e) { editors = []; }
      for (var i = 0; i < editors.length; i++) {
        var r = editors[i].getBoundingClientRect ? editors[i].getBoundingClientRect() : null;
        if (r && r.width > 0 && r.height > 0) out.push(editors[i]);
      }
      var all = elementsIn(scope);
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot && seenRoot.indexOf(all[j].shadowRoot) < 0) {
          queue.push(all[j].shadowRoot);
        }
      }
    }
    return out;
  }

  /**
   * A bounded DOM container that may reasonably be the composer: visible,
   * not the whole page, and short enough that sent-message history is excluded.
   * We deliberately do NOT require a button here — real sites put the button
   * in an editor row while the attachment chips sit in a sibling row above it.
   */
  function boundedContainer(node) {
    if (!node || node.nodeType !== 1 || !node.querySelectorAll) return null;
    if (node === document.body || node === document.documentElement) return null;
    var r = rectOf(node);
    if (!r || r.width <= 0 || r.height <= 0 || r.height > 460 || r.width > 1100) return null;
    return { node: node, area: r.width * r.height };
  }

  /**
   * Every bounded ancestor of a visible editor, smallest first. Keeping the
   * whole chain is the fix for the real DeepSeek layout: the smallest ancestor
   * holds the textarea and send button, while the attachment chip lives in the
   * next ancestor up. Picking only one of them made the remover give up.
   */
  function composerCandidatesFromEditor(editor) {
    var out = [];
    var seen = [];
    var node = editor;
    var guard = 0;
    while (node && guard++ < 14) {
      node = node.parentNode || node.host;
      if (!node || seen.indexOf(node) >= 0) continue;
      seen.push(node);
      var info = boundedContainer(node);
      if (info) out.push(info);
    }
    out.sort(function (a, b) { return a.area - b.area; });
    return out.map(function (x) { return x.node; });
  }

  /** Same idea for the picker chain, used only as a secondary anchor. */
  function composerCandidatesFromInput(input, meta) {
    var out = [];
    var seen = [];
    var node = input || (meta && meta.target);
    var guard = 0;
    while (node && guard++ < 16) {
      node = node.parentNode || node.host;
      if (!node || seen.indexOf(node) >= 0) continue;
      seen.push(node);
      var info = boundedContainer(node);
      if (info) out.push(info);
    }
    out.sort(function (a, b) { return a.area - b.area; });
    return out.map(function (x) { return x.node; });
  }

  function collectRoots(input, meta) {
    var seen = [];
    var out = [];
    function push(r, rank) {
      if (!r || !r.querySelectorAll || seen.indexOf(r) >= 0) return;
      seen.push(r);
      out.push({ root: r, rank: rank });
    }
    // Primary: derive bounded composer candidates from the VISIBLE EDITOR.
    // The hidden file input lives elsewhere on real sites and cannot be
    // trusted as an anchor. We keep the full bounded ancestor chain because
    // the chip row and the editor row are usually siblings.
    findEditors().forEach(function (editor) {
      composerCandidatesFromEditor(editor).forEach(function (node, i) {
        push(node, i);
      });
    });
    // Secondary: the input's own bounded chain, in case it really is helpful.
    composerCandidatesFromInput(input, meta).forEach(function (node, i) {
      push(node, 30 + i);
    });
    // Nested shadow roots inside every chosen composer.
    var queue = out.map(function (e) { return e.root; });
    var guard = 0;
    while (queue.length && guard++ < 20) {
      var scope = queue.shift();
      var all = elementsIn(scope);
      for (var i = 0; i < all.length; i++) {
        if (all[i].shadowRoot) { push(all[i].shadowRoot, 2); queue.push(all[i].shadowRoot); }
      }
    }
    return out;
  }

  /** Full name + full stem only. Prefixes are deliberately NOT generated. */
  function nameTokens(files) {
    var out = [];
    function add(v) { v = normalize(v); if (v && out.indexOf(v) < 0) out.push(v); }
    files.forEach(function (file) {
      var name = (file && file.name) || '';
      var stem = name.replace(/\.[^.]+$/, '');
      add(name);
      if (stem && stem !== name) add(stem);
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

  function tokenIn(hay, token, file) {
    var at = hay.indexOf(token);
    if (at < 0) return 0;
    // A stem match must only be followed by the SAME extension (or end / a
    // truncation marker). "CW2_watermark.txt" must not match ".ipynb".
    var isStem = file && normalize(file.name).replace(/\.[^.]+$/, '') === token;
    if (isStem) {
      var after = hay.slice(at + token.length, at + token.length + 16);
      var ext = (file.name.match(/\.[^.]+$/) || [''])[0];
      var m = after.match(/^\.[a-z0-9]+/i);
      if (m && normalize(m[0]) !== normalize(ext)) return 0;
    }
    return token.length;
  }

  /** A chip is a COMPACT box whose text is (mostly) the full file name. */
  function chipScore(el, tokens, file) {
    if (!visible(el)) return 0;
    var r = el.getBoundingClientRect();
    if (r.width > 560 || r.height > 90) return 0;
    var text = (el.textContent || '').trim();
    if (!text || text.length > 200) return 0;
    var hay = chipHaystack(el);
    if (!hay) return 0;
    var best = 0;
    for (var i = 0; i < tokens.length; i++) {
      if (!tokens[i]) continue;
      var n = tokenIn(hay, tokens[i], file);
      if (n > best) best = n;
    }
    return best;
  }

  function maybeControl(el) {
    var label = labelOf(el);
    // Hard exclusion: these are the buttons that opened the preview panel.
    if (OPEN_HINT.test(label)) return false;
    var text = (el.textContent || '').trim();
    var r = rectOf(el);
    if (!r || r.width <= 0 || r.height <= 0) {
      // CSS-hidden X controls are common. Only consider them when they already
      // carry an explicit delete label — never guess from a hidden generic div.
      return DELETE_HINT.test(label) || X_TEXT.test(text);
    }
    if (r.width > 64 || r.height > 64) return false;
    if (DELETE_HINT.test(label)) return true;
    if (X_TEXT.test(text)) return true;
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'svg' || tag === 'path') return true;
    if (tag === 'button' || el.getAttribute('role') === 'button') return !text;
    try { return !text && window.getComputedStyle(el).cursor === 'pointer'; }
    catch (e) { return false; }
  }

  function controlScore(el, chip) {
    if (el === chip) return 0;
    var label = labelOf(el);
    if (OPEN_HINT.test(label)) return -1;
    var text = (el.textContent || '').trim();
    var cr = chip.getBoundingClientRect();
    var r = rectOf(el);
    if (!r || r.width <= 0 || r.height <= 0) {
      return (DELETE_HINT.test(label) || X_TEXT.test(text)) ? 120 : 0;
    }
    var area = r.width * r.height;
    if (!area) return 0;
    var score = 0;
    if (DELETE_HINT.test(label)) score += 100;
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
   * Returns [{control, chip, score, rank}]: a real delete control attached to
   * a compact chip holding one of the cancelled files, inside the composer.
   */
  function findTargets(files, roots) {
    var found = [];
    var seenControl = [];
    roots.forEach(function (entry) {
      var list = elementsIn(entry.root);
      for (var i = 0; i < list.length && found.length < MAX_SCAN; i++) {
        var el = list[i];
        if (!maybeControl(el)) continue;
        // Score the surrounding chip against EACH cancelled file, because the
        // same stem with a different extension must not cross-match.
        var bestChip = null;
        var bestChipScore = 0;
        for (var f = 0; f < files.length; f++) {
          var file = files[f];
          var tokens = nameTokens([file]);
          var node = el.parentElement || el.parentNode;
          for (var d = 0; d < 4 && node && node.nodeType === 1; d++) {
            var s = chipScore(node, tokens, file);
            if (s > bestChipScore) { bestChipScore = s; bestChip = node; }
            node = node.parentElement;
          }
        }
        var chip = bestChip;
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

  function findChips(files, roots) {
    var out = [];
    if (!roots || !roots.length) return out;
    findTargets(files, roots).forEach(function (t) {
      if (out.indexOf(t.chip) < 0) out.push(t.chip);
    });
    return out;
  }

  /** Reveal a CSS-hidden delete control only for this one gesture. */
  function revealHidden(el) {
    if (visible(el) || !el || !el.style) return null;
    var s = el.style;
    var saved = {
      display: s.display, visibility: s.visibility, opacity: s.opacity,
      pointerEvents: s.pointerEvents
    };
    try {
      s.display = 'inline-flex';
      s.visibility = 'visible';
      s.opacity = '1';
      s.pointerEvents = 'auto';
    } catch (e) { /* ignore */ }
    return function restore() {
      try {
        s.display = saved.display;
        s.visibility = saved.visibility;
        s.opacity = saved.opacity;
        s.pointerEvents = saved.pointerEvents;
      } catch (e) { /* ignore */ }
    };
  }

  /** One gesture only. No hover/move: those repaint the page. */
  function fireGesture(el) {
    var restore = revealHidden(el);
    if (!visible(el)) {
      if (restore) restore();
      return false;
    }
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
    if (restore) restore();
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
    // Without a composer we refuse to guess: scanning the page is exactly how
    // the preview panel was opened. Better to leave the chip than mis-click.
    if (!roots.length) return false;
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
