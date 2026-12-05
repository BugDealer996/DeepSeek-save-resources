/**
 * background.js — Manifest V3 Service Worker
 * 职责：本地缓存存储、统计、设置管理。所有数据仅存在 chrome.storage.local。
 */

'use strict';

// MV3 service worker 中通过 importScripts 载入纯本地相似度模块
try { importScripts('similarity.js'); } catch (e) { /* 老版本兼容 */ }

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
  tokensCompressed: 0
};

const MAX_CACHE_ENTRIES = 500;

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

/** 缓存超出上限时，按创建时间淘汰最旧的条目 */
async function trimCache(cache) {
  const entries = Object.entries(cache);
  if (entries.length <= MAX_CACHE_ENTRIES) return cache;
  entries.sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
  const keep = entries.slice(entries.length - MAX_CACHE_ENTRIES);
  return Object.fromEntries(keep);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'GET_STATE': {
          const [settings, stats, cache, debug] = await Promise.all([
            getSettings(), getStats(), getCache(), storageGet('dsr_debug')
          ]);
          sendResponse({
            ok: true,
            settings,
            stats,
            cacheCount: Object.keys(cache).length,
            debug: debug.dsr_debug || null
          });
          break;
        }
        case 'PING_TAB': {
          // 检查当前标签页是否已注入插件（content script 能回复说明已注入）
          let injected = false;
          try {
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tabs && tabs[0] && tabs[0].url && tabs[0].url.indexOf('chat.deepseek.com') >= 0) {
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
          try { await chrome.action.openPopup(); } catch (e) { /* 部分版本不支持 */ }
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
          sendResponse({ ok: true, hit: !!entry, entry });
          break;
        }
        case 'CACHE_FIND_SIMILAR': {
          // 纯本地相似度：把缓存条目按 prompt 匹配，返回最相似的一条
          const cache = await getCache();
          const entries = Object.entries(cache).map(([hash, e]) => ({ hash: hash, ...e }));
          let best = null, bestScore = 0, bestHash = '';
          if (msg.prompt && entries.length) {
            try {
              const sim = self.DSR_SIMILARITY || null;
              if (sim) {
                const r = sim.findSimilar(msg.prompt, entries, 0.32);
                best = r.entry; bestScore = r.score; bestHash = (r.entry && r.entry.hash) || '';
              }
            } catch (e) { /* ignore */ }
          }
          sendResponse({ ok: true, entry: best, hash: bestHash, score: bestScore });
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
            createdAt: existing ? existing.createdAt : Date.now(),
            updatedAt: Date.now(),
            hits: existing ? existing.hits : 0
          };
          await storageSet({ dsr_cache: await trimCache(cache) });
          sendResponse({ ok: true });
          break;
        }
        case 'CACHE_CLEAR': {
          await storageSet({ dsr_cache: {}, dsr_stats: DEFAULT_STATS });
          sendResponse({ ok: true });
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
          // 保留最近一次被拦截请求的摘要，供弹窗自检（不含完整回答）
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
  return true; // 保持通道开放，异步 sendResponse
});
