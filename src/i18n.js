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
      statusOn: '已自动开启',
      statusOff: '已暂停',
      autoOnHint: '装上就自动工作，你不用做任何设置',
      savedLabel: '次重复提问已帮你省下',
      workingHint: '正常聊天就行，遇到问过的问题我会提醒你',
      // 缓存确认弹窗（大白话，零术语）
      hitBadge: '自动拦截',
      hitTitle: '这个问题你刚才问过',
      hitTitleSimilar: '这个问题有点眼熟',
      hitDesc: '这条消息还没发出去。点「不问了」就用上次的回答，不花额度；点「继续问」才真的发送。',
      cachePreview: '上次的回答',
      btnUseCache: '不问了',
      btnUseCacheHint: '直接用上次的答案，不花额度',
      btnResend: '继续问',
      btnResendHint: '照常发给 DeepSeek，会消耗额度',
      hitFrom: '这次已经帮你省下了',
      readyToast: '已自动开启 · 正常聊天就行，遇到重复问题我会提醒你',
      checkPage: '检测当前页面是否正常',
      checking: '检测中…',
      checkOk: '✓ 正常！当前页面已被接管，直接聊天即可',
      checkFail: '✗ 当前页面还没接管。请按 F5 刷新该页面，再点一次检测',
      // 压缩提示
      compressedBadge: '已帮你压缩',
      compressedDetail: '较早的对话已精简，不影响当前聊天',
      // popup 提示
      noCache: '还没有记录，去 DeepSeek 聊几句吧',
      cacheCount: '条记录',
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
      statusOn: 'Auto-on',
      statusOff: 'Paused',
      autoOnHint: 'Works right after install — no setup needed',
      savedLabel: 'repeat questions saved so far',
      workingHint: 'Just chat — I will ask you before repeating a question',
      hitBadge: 'AUTO-CAUGHT',
      hitTitle: 'You just asked this',
      hitTitleSimilar: 'This looks familiar',
      hitDesc: 'Nothing has been sent yet. Tap "Skip it" to reuse the last answer, or "Ask anyway" to really send.',
      cachePreview: 'Last answer',
      btnUseCache: 'Skip it',
      btnUseCacheHint: 'Use last answer, no quota spent',
      btnResend: 'Ask anyway',
      btnResendHint: 'Send to DeepSeek as usual, uses quota',
      hitFrom: 'Saved you one request',
      readyToast: 'Auto-on · Chat normally, I will ask you when a question repeats',
      checkPage: 'Check if this page is protected',
      checking: 'Checking…',
      checkOk: '✓ All good! This page is protected — just chat normally',
      checkFail: '✗ Not active yet. Press F5 to refresh the page, then check again',
      compressedBadge: 'Trimmed for you',
      compressedDetail: 'Older turns shortened, current chat unaffected',
      noCache: 'No answers yet — start a chat on DeepSeek',
      cacheCount: 'saved',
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
