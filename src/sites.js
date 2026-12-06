/*
 * sites.js — local-only site identity for AI Save Resources.
 * Known assistants get a friendly name; any other page falls back to its
 * hostname. No network calls, no permissions beyond the current tab.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DSR_SITES = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var KNOWN = [
    { id: 'deepseek', name: 'DeepSeek', hosts: ['chat.deepseek.com', 'deepseek.com'] },
    { id: 'chatgpt', name: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com'] },
    { id: 'claude', name: 'Claude', hosts: ['claude.ai'] },
    { id: 'kimi', name: 'Kimi', hosts: ['kimi.com', 'kimi.moonshot.cn'] },
    { id: 'tongyi', name: '通义千问', hosts: ['tongyi.com'] },
    { id: 'yiyan', name: '文心一言', hosts: ['yiyan.baidu.com'] },
    { id: 'doubao', name: '豆包', hosts: ['doubao.com'] },
    { id: 'gemini', name: 'Gemini', hosts: ['gemini.google.com'] }
  ];

  function hostMatch(hostname, host) {
    return hostname === host || hostname.endsWith('.' + host);
  }

  function match(url) {
    try {
      var parsed = new URL(url);
      var host = parsed.hostname.replace(/^www\./, '');
      for (var i = 0; i < KNOWN.length; i += 1) {
        for (var j = 0; j < KNOWN[i].hosts.length; j += 1) {
          if (hostMatch(host, KNOWN[i].hosts[j])) return KNOWN[i];
        }
      }
      var id = host.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'unknown';
      return { id: id, name: host || 'AI', hosts: [host] };
    } catch (e) {
      return { id: 'unknown', name: 'AI', hosts: [] };
    }
  }

  /** Best-effort conversation identity so scope stays inside one AI + one chat. */
  function conversationId(url) {
    try {
      var parsed = new URL(url);
      var m = parsed.pathname.match(/\/(?:c|s|chat|conversation|thread)\/([A-Za-z0-9_-]{6,})/i);
      if (m) return m[1];
      var search = parsed.searchParams.get('conversation') || parsed.searchParams.get('chat') || parsed.searchParams.get('id');
      if (search && search.length >= 6) return search;
      var parts = parsed.pathname.split('/').filter(Boolean);
      var last = parts[parts.length - 1];
      if (last && last.length >= 8 && /[0-9a-f-]{8,}/i.test(last)) return last;
      return 'default';
    } catch (e) {
      return 'default';
    }
  }

  function scope(url) {
    var site = match(url);
    return site.id + '|' + conversationId(url);
  }

  /** True when the page looks like a chat UI (used to avoid random file inputs). */
  function looksLikeChat() {
    if (document.querySelector('textarea, [contenteditable="true"], [role="textbox"]')) return true;
    return /chat|ai|gpt|assistant|bot|conversation/i.test(location.hostname);
  }

  return {
    list: KNOWN,
    match: match,
    conversationId: conversationId,
    scope: scope,
    looksLikeChat: looksLikeChat
  };
});
