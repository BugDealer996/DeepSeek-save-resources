/**
 * background.js — AI Save Resources local state.
 * Everything stays in chrome.storage.local. No API calls, no remote storage.
 */

'use strict';

try { importScripts('similarity.js'); } catch (e) { /* older runtime */ }

const DEFAULT_SETTINGS = {
  enabled: true,
  cacheEnabled: true,
  compressEnabled: true,
  keepRecent: 2,
  compressRatio: 0.25
};

const DEFAULT_STATS = {
  totalRequests: 0,
  cacheHits: 0,
  tokensSaved: 0,
  compressions: 0,
  tokensCompressed: 0,
  blocks: 0,
  fileBlocks: 0
};

const MAX_CACHE_ENTRIES = 500;
const MAX_HISTORY_ENTRIES = 100;
const DUPLICATE_THRESHOLD = 0.9;

function storageGet(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}
function storageSet(obj) {
  return new Promise(resolve => chrome.storage.local.set(obj, resolve));
}
async function getSettings() {
  const { dsr_settings } = await storageGet('dsr_settings');
  return { ...DEFAULT_SETTINGS, ...(dsr_settings || {}) };
}
async function getStats() {
  const { dsr_stats } = await storageGet('dsr_stats');
  return { ...DEFAULT_STATS, ...(dsr_stats || {}) };
}
async function getCache() {
  const { dsr_cache } = await storageGet('dsr_cache');
  return dsr_cache || {};
}
async function getHistory() {
  const { dsr_history } = await storageGet('dsr_history');
  return Array.isArray(dsr_history) ? dsr_history : [];
}

async function trimCache(cache) {
  const entries = Object.entries(cache);
  if (entries.length <= MAX_CACHE_ENTRIES) return cache;
  entries.sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
  return Object.fromEntries(entries.slice(entries.length - MAX_CACHE_ENTRIES));
}

function scopeOf(entry, msgScope) {
  if (entry && entry.scope) return entry.scope;
  // Legacy DeepSeek cache from older versions: only valid on DeepSeek default chat.
  if (msgScope && /^deepseek\|/.test(msgScope)) return msgScope;
  return '';
}

async function addHistory(rec) {
  const history = await getHistory();
  const sim = self.DSR_SIMILARITY || null;
  const fingerprint = sim && sim.signature
    ? sim.signature(String(rec.text || ''), 1600)
    : { text: String(rec.text || '').toLowerCase().slice(0, 1600), len: String(rec.text || '').length };
  const text = String(rec.text || '');
  history.push({
    at: Date.now(),
    scope: rec.scope || '',
    siteId: rec.siteId || 'unknown',
    siteName: rec.siteName || 'AI',
    conversationId: rec.conversationId || 'default',
    kind: rec.kind || 'prompt',
    decision: rec.decision || 'continue',
    score: Math.round((rec.score || 0) * 100) / 100,
    fileName: rec.fileName || '',
    preview: text.length > 80 ? text.slice(0, 80) + '…' : text,
    fingerprint,
    tokens: rec.tokens || 0
  });
  const trimmed = history.slice(-MAX_HISTORY_ENTRIES);
  await storageSet({ dsr_history: trimmed });
  return trimmed;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'GET_STATE': {
          const [settings, stats, cache, history, debug] = await Promise.all([
            getSettings(), getStats(), getCache(), getHistory(), storageGet('dsr_debug')
          ]);
          sendResponse({
            ok: true,
            settings,
            stats,
            cacheCount: Object.keys(cache).length,
            history: history.slice(-12).reverse(),
            debug: debug.dsr_debug || null
          });
          break;
        }
        case 'GET_HISTORY': {
          sendResponse({ ok: true, history: (await getHistory()).slice(-12).reverse() });
          break;
        }
        case 'PING_TAB': {
          let injected = false;
          try {
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tabs && tabs[0] && tabs[0].url) {
              injected = await new Promise(function (resolve) {
                try {
                  chrome.tabs.sendMessage(tabs[0].id, { type: 'PING' }, function (resp) {
                    resolve(!!(resp && resp.ok));
                  });
                } catch (e) { resolve(false); }
              });
            }
          } catch (e) { /* ignore */ }
          sendResponse({ ok: true, injected: injected });
          break;
        }
        case 'OPEN_POPUP': {
          try { await chrome.action.openPopup(); } catch (e) { /* unsupported */ }
          sendResponse({ ok: true });
          break;
        }
        case 'SET_SETTINGS': {
          const settings = { ...(await getSettings()), ...(msg.settings || {}) };
          await storageSet({ dsr_settings: settings });
          sendResponse({ ok: true, settings });
          break;
        }
        case 'CACHE_LOOKUP': {
          const cache = await getCache();
          const entry = cache[msg.hash] || null;
          const hit = !!(entry && scopeOf(entry, msg.scope) === msg.scope);
          sendResponse({ ok: true, hit, entry: hit ? entry : null });
          break;
        }
        case 'FIND_DUPLICATE': {
          const history = await getHistory();
          const scoped = history.filter(function (h) { return h.scope === msg.scope; });
          const text = String(msg.text || '');
          const sim = self.DSR_SIMILARITY || null;
          let best = null, score = 0;
          if (sim && text) {
            const r = sim.findSimilar(sim.normalize(text), scoped, DUPLICATE_THRESHOLD);
            best = r.entry; score = r.score;
          }
          sendResponse({ ok: true, hit: !!best, entry: best, score });
          break;
        }
        case 'CACHE_SAVE': {
          const cache = await getCache();
          const existing = cache[msg.hash];
          cache[msg.hash] = {
            prompt: msg.prompt || '',
            response: msg.response || '',
            reasoning: msg.reasoning || '',
            model: msg.model || '',
            tokens: msg.tokens || 0,
            scope: msg.scope || '',
            createdAt: existing ? existing.createdAt : Date.now(),
            updatedAt: Date.now(),
            hits: existing ? existing.hits : 0
          };
          await storageSet({ dsr_cache: await trimCache(cache) });
          sendResponse({ ok: true });
          break;
        }
        case 'CACHE_CLEAR': {
          await storageSet({ dsr_cache: {}, dsr_stats: DEFAULT_STATS, dsr_history: [] });
          sendResponse({ ok: true });
          break;
        }
        case 'CLEAR_HISTORY': {
          await storageSet({ dsr_history: [] });
          sendResponse({ ok: true });
          break;
        }
        case 'RECORD_DECISION': {
          const stats = await getStats();
          stats.blocks += 1;
          if (msg.kind === 'file') stats.fileBlocks += 1;
          await storageSet({ dsr_stats: stats });
          const history = await addHistory(msg);
          sendResponse({ ok: true, stats, history: history.slice(-12).reverse() });
          break;
        }
        case 'RECORD_HIT': {
          const stats = await getStats();
          stats.cacheHits += 1;
          const cache = await getCache();
          if (cache[msg.hash]) {
            cache[msg.hash].hits = (cache[msg.hash].hits || 0) + 1;
            stats.tokensSaved += cache[msg.hash].tokens || 0;
            await storageSet({ dsr_cache: cache });
          }
          await storageSet({ dsr_stats: stats });
          sendResponse({ ok: true, stats });
          break;
        }
        case 'RECORD_REQUEST': {
          const stats = await getStats();
          stats.totalRequests += 1;
          await storageSet({ dsr_stats: stats });
          sendResponse({ ok: true, stats });
          break;
        }
        case 'RECORD_DEBUG': {
          const prompt = String(msg.prompt || '');
          await storageSet({
            dsr_debug: {
              url: msg.url || '',
              action: msg.action || 'pass',
              prompt: prompt.length > 80 ? prompt.slice(0, 80) + '…' : prompt,
              messages: msg.messages || 0,
              at: Date.now()
            }
          });
          sendResponse({ ok: true });
          break;
        }
        case 'RECORD_COMPRESSION': {
          const stats = await getStats();
          stats.compressions += 1;
          stats.tokensCompressed += msg.savedTokens || 0;
          stats.tokensSaved += msg.savedTokens || 0;
          await storageSet({ dsr_stats: stats });
          sendResponse({ ok: true, stats });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown message type: ' + msg.type });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message || err) });
    }
  })();
  return true;
});
