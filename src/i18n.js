/**
 * i18n — 运行时自动检测浏览器/系统语言，中英文双语
 * Detects browser/system language at runtime: Chinese or English.
 */
(function (root) {
  'use strict';

  const DICT = {
    zh: {
      // 扩展弹窗
      extTitle: 'DeepSeek 节省资源',
      extSubtitle: '本地缓存 · 上下文压缩',
      cacheEnabled: '响应缓存',
      cacheEnabledDesc: '相同问题优先使用本地缓存',
      compressEnabled: '上下文压缩',
      compressEnabledDesc: '自动压缩较早的对话轮次',
      statsTitle: '节省统计',
      statHits: '缓存命中',
      statSaved: '节省 Token',
      statCompressed: '压缩次数',
      statRequests: '请求总数',
      clearCache: '清空缓存',
      clearConfirm: '确定清空全部本地缓存吗？此操作不可撤销。',
      openSite: '查看介绍网页',
      poweredBy: '纯本地运行 · 零 API 调用',
      statusOn: '运行中',
      statusOff: '已暂停',
      // 缓存确认弹窗
      hitBadge: '缓存命中',
      hitTitle: '这个问题之前问过',
      hitDesc: '直接使用缓存结果可省下这次请求的额度，也可以照常重新发送。',
      cachePreview: '缓存的回复',
      btnUseCache: '使用缓存',
      btnResend: '重新发送',
      hitFrom: '来自缓存 · 零额度消耗',
      // 压缩提示
      compressedBadge: '上下文已压缩',
      compressedDetail: '较早的轮次已替换为本地摘要',
      // popup 提示
      noCache: '还没有缓存记录，去 DeepSeek 聊几句吧',
      cacheCount: '条缓存',
      // 网页（供 docs 引用相同词条）
      siteTitle: '让每一次 DeepSeek 提问都更省',
      siteDesc: '纯本地缓存与上下文压缩，零 API 调用、零成本、零延迟。'
    },
    en: {
      extTitle: 'DeepSeek Save Resources',
      extSubtitle: 'Local cache · Context compression',
      cacheEnabled: 'Response cache',
      cacheEnabledDesc: 'Reuse local answers for identical prompts',
      compressEnabled: 'Context compression',
      compressEnabledDesc: 'Auto-summarize older conversation turns',
      statsTitle: 'Savings',
      statHits: 'Cache hits',
      statSaved: 'Tokens saved',
      statCompressed: 'Compressions',
      statRequests: 'Total requests',
      clearCache: 'Clear cache',
      clearConfirm: 'Clear all local cache? This cannot be undone.',
      openSite: 'Visit website',
      poweredBy: '100% on-device · Zero API calls',
      statusOn: 'Active',
      statusOff: 'Paused',
      hitBadge: 'CACHE HIT',
      hitTitle: 'You asked this before',
      hitDesc: 'Use the cached answer to save quota, or send a fresh request anyway.',
      cachePreview: 'Cached answer',
      btnUseCache: 'Use cache',
      btnResend: 'Resend anyway',
      hitFrom: 'From cache · zero quota used',
      compressedBadge: 'Context compressed',
      compressedDetail: 'Older turns replaced with a local summary',
      noCache: 'No cached answers yet — start a chat on DeepSeek',
      cacheCount: 'cached',
      siteTitle: 'Make every DeepSeek prompt count',
      siteDesc: 'On-device cache and context compression. Zero API calls, zero cost, zero latency.'
    }
  };

  function detectLang() {
    let lang = 'en';
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getUILanguage) {
        lang = chrome.i18n.getUILanguage();
      }
    } catch (e) { /* ignore */ }
    if (!lang || lang === 'en') {
      lang = (navigator.language || navigator.userLanguage || 'en');
    }
    return /^zh/i.test(lang) ? 'zh' : 'en';
  }

  const lang = detectLang();
  const dict = DICT[lang];

  function t(key) {
    return dict[key] !== undefined ? dict[key] : DICT.en[key] || key;
  }

  root.DSR_I18N = { lang: lang, t: t, dict: dict, detectLang: detectLang };

  // 同时供 Node/CommonJS 环境使用（网页构建工具友好）
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.DSR_I18N;
  }
})(typeof window !== 'undefined' ? window : globalThis);
