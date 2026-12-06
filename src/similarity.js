/**
 * similarity.js — 纯本地文本相似度（零依赖、零 API）
 * 用途：判断新问题是否与缓存中的旧问题"类似"，从而弹窗让用户确认。
 * 中文用字级 bigram，英文用单词，取加权 Jaccard + 包含度综合分。
 */
(function (root) {
  'use strict';

  var CN_DIGITS = {
    '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
    '五': 5, '六': 6, '七': 7, '八': 8, '九': 9
  };
  var CN_NUM_RE = /[零〇一二两三四五六七八九十百千万亿]+/g;

  /** 把连续汉字数字转成阿拉伯数字，仅用于查重，不用于改写发送请求。 */
  function cnRunToArabic(run) {
    if (!run) return run;
    var digitOnly = /^[零〇一二两三四五六七八九]+$/.test(run);
    if (digitOnly && run.length > 1) {
      return run.split('').map(function (c) { return String(CN_DIGITS[c]); }).join('');
    }
    var total = 0;
    var section = 0;
    var number = 0;
    for (var i = 0; i < run.length; i += 1) {
      var c = run.charAt(i);
      if (CN_DIGITS[c] !== undefined) {
        number = CN_DIGITS[c];
      } else if (c === '十' || c === '百' || c === '千') {
        var unit = c === '十' ? 10 : (c === '百' ? 100 : 1000);
        section += (number || 1) * unit;
        number = 0;
      } else if (c === '万' || c === '亿') {
        var big = c === '万' ? 10000 : 100000000;
        total += (section + number) * big;
        section = 0;
        number = 0;
      }
    }
    return String(total + section + number);
  }

  function canonicalizeNumerals(text) {
    return String(text || '').replace(CN_NUM_RE, function (run) {
      return cnRunToArabic(run);
    });
  }

  function normalize(text) {
    return canonicalizeNumerals(text)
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
    var cleanPrompt = cleanNoise(prompt);
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e) continue;
      var candidate = e.fingerprint && e.fingerprint.text ? e.fingerprint.text : e.prompt;
      if (!candidate) continue;
      // 先清洗垃圾词再比雷同，寒暄/语气差异不影响判断。
      var score = similarity(cleanPrompt, cleanNoise(candidate));
      if (score > bestScore) { bestScore = score; best = e; }
    }
    return bestScore >= threshold ? { entry: best, score: bestScore } : { entry: null, score: bestScore };
  }

  /**
   * 对「AI 生成答案毫无意义」的寒暄、语气、礼貌词，按长度从长到短删除。
   * 只用于雷同判断，不改动用户实际发送的消息。
   */
  var FILLER = [
    // 寒暄 / 礼貌
    '不客气', '多谢了', '非常感谢', '谢谢您', '谢谢', '感谢', '多谢', '您好',
    '你好', '麻烦了', '拜托了', '再见', '拜拜',
    // 引导语 / 废话问句（整句删除，长句优先）
    '你可以给我说吗', '你可以告诉我吗', '你能给我说吗', '你能告诉我吗',
    '可以给我说吗', '可以告诉我吗', '给我说一下', '给我讲讲', '给我说', '给我讲',
    '我想知道', '我想请教', '我想了解', '我想问', '我想', '告诉我', '麻烦帮我',
    '请帮我', '帮我看看', '帮我', '谁知道', '哪知道', '请问一下', '请教一下',
    '请问', '请教', '问下', '问一下', '能不能', '可不可以', '可以吗', '是不是',
    '给我', '麻烦', '一下', '这个', '那个',
    // 语气 / 助词 / 代词
    '吗', '嘛', '呢', '啊', '吧', '呀', '哦', '嗯', '咯', '啦', '哈', '滴',
    '请', '问', '的', '了', '着', '过', '你', '我', '他', '她', '它'
  ].sort(function (a, b) { return b.length - a.length; });

  /** 清洗垃圾词：先做基础归一化，再逐条剔除无意义词。 */
  function cleanNoise(text) {
    var cleaned = normalize(text);
    FILLER.forEach(function (w) { cleaned = cleaned.split(w).join(''); });
    return cleaned.replace(/\s+/g, ' ').trim();
  }

  /** 提取核心特征：数字序列（强特征）+ 清洗后剩下的中文/英文实义字。 */
  function coreFeatures(text) {
    var raw = canonicalizeNumerals(String(text || ''));
    var numbers = raw.match(/\d+/g) || [];
    var cleaned = cleanNoise(raw);
    var tokens = Object.create(null);
    numbers.forEach(function (n) { tokens['n:' + n] = true; });
    var words = cleaned.toLowerCase().match(/[a-z0-9]+/g) || [];
    words.forEach(function (w) { if (!/^\d+$/.test(w)) tokens['w:' + w] = true; });
    var zh = (cleaned.match(/[\u4e00-\u9fa5]+/g) || []).join('');
    for (var i = 0; i < zh.length; i += 1) {
      tokens['c:' + zh.charAt(i)] = true;
      if (i + 1 < zh.length) tokens['b:' + zh.slice(i, i + 2)] = true;
    }
    return { tokens: tokens, numbers: numbers.join(','), keys: Object.keys(tokens) };
  }

  /**
   * 核心特征匹配：换说法但问同一件事也能识别。
   * 数字序列完全一致时直接判为重复（如「告诉我1+1等于几」和「1+1？答案是什么」）；
   * 否则用去语气词后的实义特征做 Jaccard。
   */
  function coreMatch(a, b) {
    var A = coreFeatures(a), B = coreFeatures(b);
    if (!A.keys.length || !B.keys.length) return 0;
    if (A.numbers && A.numbers === B.numbers) return 1;
    var inter = 0;
    for (var i = 0; i < A.keys.length; i += 1) {
      if (B.tokens[A.keys[i]]) inter += 1;
    }
    var union = A.keys.length + B.keys.length - inter;
    return union ? inter / union : 0;
  }

  /** 找出核心特征达到阈值的最佳条目。 */
  function findCoreMatch(prompt, entries, threshold) {
    threshold = threshold || 0.9;
    var best = null, bestScore = 0;
    if (!prompt || !Array.isArray(entries)) return { entry: null, score: 0 };
    for (var i = 0; i < entries.length; i += 1) {
      var e = entries[i];
      if (!e) continue;
      var candidate = e.prompt || (e.fingerprint && e.fingerprint.text) || '';
      if (!candidate) continue;
      var score = coreMatch(prompt, candidate);
      if (score > bestScore) { bestScore = score; best = e; }
    }
    return bestScore >= threshold ? { entry: best, score: bestScore } : { entry: null, score: bestScore };
  }

  /**
   * 发送时优化：只删对答案无意义的寒暄/废话，保留正文的语法词和原意。
   * 与 cleanNoise（专供雷同判断的激进归一化）不同，这里的结果会真的发给 AI，
   * 所以规则更保守：只动句首引导、句尾客套、句末语气词。
   */
  var SEND_LEAD = [
    '你可以给我说一下吗', '你可以告诉我一下吗', '你能给我说一下吗', '你能告诉我一下吗',
    '你可以给我说吗', '你可以告诉我吗', '你能给我说吗', '你能告诉我吗',
    '可以给我说一下', '可以告诉我一下', '可以给我说', '可以告诉我',
    '我想知道一下', '我想请教一下', '我想了解一下', '麻烦帮我看一下',
    '帮我看一下', '帮我看看', '给我说一下', '给我讲一下',
    '我想知道', '我想请教', '我想了解', '我想问', '请问一下', '请教一下',
    '告诉我', '谁知道', '哪知道', '请问', '请教', '问一下', '问下',
    '麻烦你', '麻烦帮我', '请帮我', '帮我', '我想', '给我'
  ].sort(function (a, b) { return b.length - a.length; });

  var SEND_TAIL = ['谢谢你', '非常感谢', '多谢了', '谢谢您', '谢谢', '感谢', '多谢', '麻烦了', '辛苦了'];
  var SEND_PARTICLE = /[吗嘛呢啊吧呀哦嗯咯啦]+$/;
  var SEND_GREETING = /^(?:你好|您好|hi|hello|hey)[，,！!。.\s]*/i;

  function optimizeForSend(text) {
    var out = String(text || '');
    var original = out;
    // 句首寒暄（可连续多个，如「你好，谢谢」）
    for (var g = 0; g < 3; g += 1) {
      var gre = out.match(SEND_GREETING);
      if (!gre || !gre[0]) break;
      out = out.slice(gre[0].length);
    }
    // 句首废话引导（可连续删多个，长句优先；后面可直接跟正文，不一定有标点）
    for (var pass = 0; pass < 4; pass += 1) {
      var removed = false;
      for (var i = 0; i < SEND_LEAD.length; i += 1) {
        var lead = SEND_LEAD[i];
        if (out.slice(0, lead.length) === lead) {
          var rest = out.slice(lead.length);
          rest = rest.replace(/^[，,：:\s　？?！!。.、]+/, '');
          out = rest;
          removed = true;
          break;
        }
      }
      if (!removed) break;
    }
    // 句尾客套（可连续多个，如「谢谢，麻烦了」；整句只有客套词时删到空再回退原文）
    for (var pass2 = 0; pass2 < 3; pass2 += 1) {
      var removedTail = false;
      for (var t = 0; t < SEND_TAIL.length; t += 1) {
        var tail = SEND_TAIL[t];
        if (out.length >= tail.length && out.slice(-tail.length) === tail) {
          out = out.slice(0, -tail.length).replace(/[，,。！!？?\s　]+$/, '');
          removedTail = true;
          break;
        }
      }
      if (!removedTail) break;
    }
    // 句末语气词
    out = out.replace(SEND_PARTICLE, '').replace(/[，,。！!？?\s　]+$/, '');
    // 空白收敛
    out = out.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    // 优化后过短或为空，回退原文，绝不让用户发出空消息
    if (!out || out.length < 2) return original;
    return out;
  }

  var api = {
    similarity: similarity, findSimilar: findSimilar, normalize: normalize,
    canonicalizeNumerals: canonicalizeNumerals,
    cleanNoise: cleanNoise, signature: signature,
    coreMatch: coreMatch, findCoreMatch: findCoreMatch,
    optimizeForSend: optimizeForSend
  };
  root.DSR_SIMILARITY = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
