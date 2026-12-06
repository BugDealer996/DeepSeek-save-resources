/*
 * confirmDialog.js — the single confirmation card used by both the
 * send-time prompt check and the upload-time file check.
 *
 * Pure UI: builds the card, resolves with the user's choice, owns its own
 * "one dialog at a time" guard. No knowledge of similarity, files or
 * network requests.
 *
 * Resolves with: 'continue' | 'cancel' | 'cache'
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_CONFIRM_DIALOG = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var open = false;

  function isOpen() { return open; }

  function ask(info, T) {
    return new Promise(function (resolve) {
      if (open) { resolve('continue'); return; }
      open = true;

      var overlay = document.createElement('div');
      overlay.id = 'dsr-cache-modal';
      overlay.className = 'dsr-overlay';
      overlay.innerHTML =
        '<div class="dsr-card" role="dialog" aria-modal="true">' +
          '<div class="dsr-icon"><svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden="true">' +
            '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg></div>' +
          '<h2 class="dsr-title"></h2>' +
          '<p class="dsr-desc"></p>' +
          '<div class="dsr-preview"><div class="dsr-preview-text"></div></div>' +
          '<div class="dsr-actions"></div>' +
        '</div>';

      overlay.querySelector('.dsr-title').textContent = info.title || T('hitTitleSimilar');
      overlay.querySelector('.dsr-desc').textContent = info.desc || '';
      var preview = info.preview || '';
      overlay.querySelector('.dsr-preview-text').textContent =
        preview.length > 180 ? preview.slice(0, 180) + '…' : preview;

      var actions = overlay.querySelector('.dsr-actions');
      // The value a button returns is supplied by the caller, never inferred
      // from its label. Previously "继续问" was wired to 'cancel', which made
      // clicking it silently cancel the request.
      var primaryAction = info.primaryAction || 'continue';
      var ghostAction = info.ghostAction || 'cancel';

      var primary = document.createElement('button');
      primary.className = 'dsr-btn dsr-btn-primary';
      primary.textContent = info.primaryText || T('btnContinue');
      primary.addEventListener('click', function () {
        if (primaryAction === 'cache') {
          primary.classList.add('dsr-saved-btn');
          primary.textContent = '✓ ' + T('savedToast');
          var icon = overlay.querySelector('.dsr-icon');
          if (icon) icon.classList.add('dsr-joy');
          setTimeout(function () { close('cache'); }, 480);
        } else {
          close(primaryAction);
        }
      });

      var ghost = document.createElement('button');
      ghost.className = 'dsr-btn dsr-btn-ghost';
      ghost.textContent = info.ghostText || T('btnCancel');
      ghost.addEventListener('click', function () { close(ghostAction); });

      actions.appendChild(primary);
      actions.appendChild(ghost);

      var settled = false;
      function close(value) {
        if (settled) return;
        settled = true;
        open = false;
        overlay.classList.remove('dsr-in');
        // Resolve only AFTER the fade-out has finished. Previously the caller
        // started removing the attachment while the blurred overlay was still
        // animating; the two transitions overlapped and the page looked like
        // it shook. Now the sequence is strictly: card fades -> card gone ->
        // action runs.
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(value);
        }, 160);
      }

      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close('cancel');
      });
      (document.body || document.documentElement).appendChild(overlay);
      requestAnimationFrame(function () { overlay.classList.add('dsr-in'); });
    });
  }

  return { ask: ask, isOpen: isOpen };
});
