/**
 * similarity.js — 纯本地文本相似度（零依赖、零 API）
 * 用途：判断新问题是否与缓存中的旧问题"类似"，从而弹窗让用户确认。
 * 中文用字级 bigram，英文用单词，取加权 Jaccard + 包含度综合分。
 */
(function (root) {
  'use strict';

  function normalize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[\s\u3000]+/g, ' ')
      .replace(/[，。！？、；：""''《》（）\[\]{}<>,.!?;:'"\/\\|~`@#$%^&*+=_-]/g, ' ')
      .trim();
  }

  /** 生成特征集合：中文单字 + 相邻 bigram；英文/数字单词 */
  function features(text) {
    var s = normalize(text);
    var set = Object.create(null);
    var total = 0;
    var words = s.match(/[a-z0-9]+/g) || [];
    words.forEach(function (w) {
      if (w.length >= 1) { set['w:' + w] = (set['w:' + w] || 0) + 1; total += 1; }
    });
    var zh = (s.match(/[\u4e00-\u9fa5]+/g) || []).join('');
    for (var i = 0; i < zh.length; i++) {
      set['c:' + zh.charAt(i)] = (set['c:' + zh.charAt(i)] || 0) + 1;
      total += 1;
      if (i + 1 < zh.length) {
        set['b:' + zh.slice(i, i + 2)] = (set['b:' + zh.slice(i, i + 2)] || 0) + 1;
        total += 1;
      }
    }
    return { set: set, len: s.length, total: total };
  }

  /**
   * 返回 0~1 的相似度。
   * 综合：Jaccard（双向重叠）+ 短文本包含度（避免长问题被稀释）。
   */
  function similarity(a, b) {
    var A = features(a), B = features(b);
    var ka = Object.keys(A.set), kb = Object.keys(B.set);
    if (!ka.length || !kb.length) return 0;
    var inter = 0, minCount = 0;
    for (var i = 0; i < ka.length; i++) {
      if (B.set[ka[i]] !== undefined) {
        inter++;
        minCount += Math.min(A.set[ka[i]], B.set[ka[i]]);
      }
    }
    var union = ka.length + kb.length - inter;
    var jaccard = union ? inter / union : 0;
    // containment 必须是 0~1：分母用「特征出现总次数」，不能用唯一特征数，
    // 否则一个词重复 100 次就会算出远大于 1 的分数。
    var containment = minCount / Math.max(1, Math.min(A.total, B.total));
    // 长度差异惩罚：问题长度相差过大时降低分数
    var lenRatio = Math.min(A.len, B.len) / Math.max(1, Math.max(A.len, B.len));
    var lengthPenalty = lenRatio < 0.5 ? lenRatio : 1;
    var score = Math.max(jaccard, containment * 0.9) * lengthPenalty;
    return score > 1 ? 1 : (score < 0 ? 0 : score);
  }

  /**
   * Compact fingerprint: enough to compare ≥90% similarity without storing full text.
   * For long documents we sample head + middle + tail instead of only the head,
   * so two different PDFs with the same cover page are not treated as identical.
   */
  function signature(text, maxChars) {
    var normalized = normalize(text);
    var limit = maxChars || 1600;
    if (normalized.length <= limit) return { text: normalized, len: normalized.length };
    var head = Math.floor(limit * 0.5);
    var tail = Math.floor(limit * 0.25);
    var mid = limit - head - tail;
    var midStart = Math.floor((normalized.length - mid) / 2);
    return {
      text: normalized.slice(0, head) +
            normalized.slice(midStart, midStart + mid) +
            normalized.slice(-tail),
      len: normalized.length
    };
  }

  /** 在记录列表中找与当前文本最相似的条目，返回 {entry, score} */
  function findSimilar(prompt, entries, threshold) {
    // 用户要求：相似度 ≥90% 才拦截。
    threshold = threshold || 0.9;
    var best = null, bestScore = 0;
    if (!prompt || !Array.isArray(entries)) return { entry: null, score: 0 };
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e) continue;
      var candidate = e.fingerprint && e.fingerprint.text ? e.fingerprint.text : e.prompt;
      if (!candidate) continue;
      var score = similarity(prompt, candidate);
      if (score > bestScore) { bestScore = score; best = e; }
    }
    return bestScore >= threshold ? { entry: best, score: bestScore } : { entry: null, score: bestScore };
  }

  var api = { similarity: similarity, findSimilar: findSimilar, normalize: normalize, signature: signature };
  root.DSR_SIMILARITY = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
