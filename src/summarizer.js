/**
 * summarizer.js — 纯本地抽取式摘要引擎 (Zero-dependency extractive summarizer)
 *
 * 原理：TextRank + TF-IDF + MMR 传统 NLP 算法，不调用任何 AI / API。
 * - 中文采用字级 uni/bi-gram，绕开分词歧义
 * - 英文采用小写单词
 * - 从原文中挑选最重要的句子保留（抽取），不生成新文字
 *
 * 用法：
 *   DSR_SUMMARIZER.summarize(text, { ratio: 0.25 })
 *   DSR_SUMMARIZER.compressMessages(messages, { keepRecent: 2, ratio: 0.25 })
 */
(function (root) {
  'use strict';

  const STOP_WORDS = new Set([
    // 英文停用词
    'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'than', 'of', 'in', 'on', 'at', 'to', 'for',
    'with', 'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its',
    'this', 'that', 'these', 'those', 'i', 'you', 'he', 'she', 'we', 'they', 'me', 'him', 'her',
    'us', 'them', 'my', 'your', 'his', 'our', 'their', 'do', 'does', 'did', 'have', 'has', 'had',
    'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must', 'not', 'no', 'nor', 'so',
    'what', 'which', 'who', 'whom', 'when', 'where', 'why', 'how', 'all', 'any', 'both', 'each',
    'few', 'more', 'most', 'other', 'some', 'such', 'only', 'own', 'same', 'too', 'very', 's', 't',
    'just', 'don', 'now', 'about', 'into', 'through', 'during', 'before', 'after', 'above', 'below',
    // 中文停用词
    '的', '了', '和', '是', '在', '我', '有', '就', '不', '人', '都', '一', '一个', '上', '也', '很',
    '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好', '自己', '这', '那', '它', '他', '她',
    '我们', '你们', '他们', '这个', '那个', '这些', '那些', '因为', '所以', '但是', '如果', '可以',
    '已经', '还是', '这样', '怎么', '什么', '多少', '然后', '以及', '对于', '通过', '并且', '或者'
  ]);

  const SENT_SPLIT_RE = /(?<=[。！？!?；;])|(?<=[.!?])\s+(?=[A-Z"'"「])|\n+/;

  /** 将文本切分为句子（中英文兼容） */
  function splitSentences(text) {
    if (!text || typeof text !== 'string') return [];
    return text
      .split(SENT_SPLIT_RE)
      .map(s => s.trim())
      .filter(s => s.length > 0);
  }

  /** 分词：中文取 uni+bi-gram，英文取小写单词；过滤停用词 */
  function tokenize(text) {
    const tokens = [];
    const segments = text.match(/[\u4e00-\u9fff]+|[a-zA-Z0-9]+/g) || [];
    segments.forEach(seg => {
      if (/[\u4e00-\u9fff]/.test(seg)) {
        for (let i = 0; i < seg.length; i++) {
          const uni = seg[i];
          if (!STOP_WORDS.has(uni)) tokens.push(uni);
          if (i < seg.length - 1) tokens.push(seg.slice(i, i + 2));
        }
      } else {
        const word = seg.toLowerCase();
        if (word.length > 1 && !STOP_WORDS.has(word)) tokens.push(word);
      }
    });
    return tokens;
  }

  /** 余弦相似度 */
  function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    a.forEach((v, k) => { dot += v * (b.get(k) || 0); na += v * v; });
    b.forEach(v => { nb += v * v; });
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  /** TF-IDF 向量化 */
  function tfidfVectors(sentences) {
    const N = sentences.length;
    const tokenLists = sentences.map(tokenize);
    const df = new Map();
    tokenLists.forEach(tokens => {
      new Set(tokens).forEach(t => df.set(t, (df.get(t) || 0) + 1));
    });
    return tokenLists.map(tokens => {
      const tf = new Map();
      tokens.forEach(t => tf.set(t, (tf.get(t) || 0) + 1));
      const vec = new Map();
      tf.forEach((count, term) => {
        const idf = Math.log((N + 1) / (df.get(term) + 1)) + 1;
        vec.set(term, (1 + Math.log(count)) * idf);
      });
      return vec;
    });
  }

  /** TextRank：基于句子相似图迭代计算重要性得分 */
  function textrankScores(sentences, iterations = 30, damping = 0.85) {
    const vectors = tfidfVectors(sentences);
    const n = sentences.length;
    const sim = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const s = cosine(vectors[i], vectors[j]);
        sim[i][j] = s;
        sim[j][i] = s;
      }
    }
    let scores = new Float64Array(n).fill(1 / n);
    for (let iter = 0; iter < iterations; iter++) {
      const next = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const total = Array.from(sim[j]).reduce((acc, v) => acc + v, 0);
          if (total > 0) sum += sim[j][i] / total * scores[j];
        }
        next[i] = (1 - damping) / n + damping * sum;
      }
      let diff = 0;
      for (let i = 0; i < n; i++) diff += Math.abs(next[i] - scores[i]);
      scores = next;
      if (diff < 1e-5) break;
    }
    return { scores, vectors };
  }

  /** MMR：最大边际相关性重排，避免选出重复句子 */
  function mmrSelect(scores, vectors, count) {
    const n = scores.length;
    const selected = [];
    const candidates = Array.from({ length: n }, (_, i) => i);
    const lambda = 0.7;
    while (selected.length < count && candidates.length) {
      let bestIdx = -1, bestScore = -Infinity;
      candidates.forEach(idx => {
        let maxSim = 0;
        selected.forEach(sel => { maxSim = Math.max(maxSim, cosine(vectors[idx], vectors[sel])); });
        const mmr = lambda * scores[idx] - (1 - lambda) * maxSim;
        if (mmr > bestScore) { bestScore = mmr; bestIdx = idx; }
      });
      selected.push(bestIdx);
      candidates.splice(candidates.indexOf(bestIdx), 1);
    }
    return selected.sort((a, b) => a - b); // 保持原文顺序，读起来连贯
  }

  /**
   * 对单段文本做抽取式摘要
   * @param {string} text 原文
   * @param {object} opts { ratio: 0.25 (保留比例), maxSentences, minSentences }
   * @returns {string} 摘要文本
   */
  function summarize(text, opts) {
    opts = opts || {};
    const sentences = splitSentences(text);
    if (sentences.length <= 1) return text || '';
    const ratio = typeof opts.ratio === 'number' ? opts.ratio : 0.25;
    const min = opts.minSentences || 1;
    const max = opts.maxSentences || Math.max(min, sentences.length);
    const target = Math.max(min, Math.min(max, Math.ceil(sentences.length * ratio)));
    if (target >= sentences.length) return text;

    const { scores, vectors } = textrankScores(sentences);
    const picked = mmrSelect(scores, vectors, target);
    return picked.map(i => sentences[i]).join(' ');
  }

  /**
   * 压缩对话消息数组：保留最近 N 轮原文，把更早的轮次合并后抽取摘要
   * @param {Array<{role:string,content:string}>} messages OpenAI 格式消息
   * @param {object} opts { keepRecent: 2, ratio: 0.25 }
   * @returns {{ messages: Array, originalTokens: number, compressedTokens: number, changed: boolean }}
   */
  function compressMessages(messages, opts) {
    opts = opts || {};
    if (!Array.isArray(messages)) return { messages, originalTokens: 0, compressedTokens: 0, changed: false };

    const keepRecent = Math.max(1, opts.keepRecent || 2);
    const ratio = typeof opts.ratio === 'number' ? opts.ratio : 0.25;
    const originalTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content || ''), 0);

    // 找出第一条 system 消息（必须保留）
    const systemMsgs = messages.filter(m => m.role === 'system');
    const rest = messages.filter(m => m.role !== 'system');

    if (rest.length <= keepRecent * 2) {
      return { messages, originalTokens, compressedTokens: originalTokens, changed: false };
    }

    const older = rest.slice(0, rest.length - keepRecent * 2);
    const recent = rest.slice(rest.length - keepRecent * 2);

    // 将较早轮次拼成"角色: 内容"文本再做抽取摘要
    const olderText = older.map(m => {
      const role = m.role === 'user' ? 'User' : 'Assistant';
      return role + ': ' + (m.content || '');
    }).join('\n');

    const summary = summarize(olderText, { ratio, minSentences: 1 });
    const summaryMsg = {
      role: 'system',
      content: '[Earlier conversation summary / 此前对话摘要] ' + summary
    };

    const compressed = [...systemMsgs, summaryMsg, ...recent];
    const compressedTokens = compressed.reduce((sum, m) => sum + estimateTokens(m.content || ''), 0);

    return {
      messages: compressed,
      originalTokens,
      compressedTokens,
      changed: true,
      savedTokens: Math.max(0, originalTokens - compressedTokens)
    };
  }

  /** 粗略估算 token 数：中文≈1 token/字，英文≈1 token/4 字符 */
  function estimateTokens(text) {
    if (!text || typeof text !== 'string') return 0;
    const chinese = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    const other = text.length - chinese;
    return Math.ceil(chinese + other / 4);
  }

  root.DSR_SUMMARIZER = { summarize, compressMessages, splitSentences, tokenize, estimateTokens };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.DSR_SUMMARIZER;
  }
})(typeof window !== 'undefined' ? window : globalThis);
