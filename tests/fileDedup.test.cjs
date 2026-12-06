const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const sim = require(path.join(__dirname, '..', 'src', 'similarity.js'));

const S = (t, n) => sim.signature(t, n || 6000).text;
const hit = (a, b, raw) => sim.findSimilar(S(a), [{ fingerprint: { text: S(b) }, prompt: '' }], 0.9, !!raw);

test('file dedup: identical document hits', () => {
  const doc = '项目周报 本周完成用户模块开发 修复登录缺陷 下周进行压力测试 性能优化'.repeat(30);
  const r = hit(doc, doc, true);
  assert.equal(r.entry !== null, true);
  assert.ok(r.score >= 0.9);
});

test('file dedup: different documents never collide (no over-blocking)', () => {
  const a = '合同 甲方 责任 付款 交付 违约 条款 保密'.repeat(40);
  const b = '天气 报告 温度 湿度 风力 降水 空气 质量'.repeat(40);
  assert.equal(hit(a, b, true).entry, null);
  assert.equal(hit(a, b, false).entry, null);
});

test('file dedup: same cover page but different body is not a duplicate', () => {
  const cover = '机器学习课程作业 学号 姓名 提交日期 2026年'.repeat(6);
  const bodyA = Array.from({ length: 60 }, (_, i) => '第' + i + '题 线性回归 梯度下降 均方误差').join(' ');
  const bodyB = Array.from({ length: 60 }, (_, i) => '第' + i + '题 决策树 信息增益 随机森林').join(' ');
  const a = cover + bodyA;
  const b = cover + bodyB;
  assert.equal(hit(a, b, true).entry, null, 'shared cover must not trigger a false block');
});

test('file dedup: long Chinese numerals in files normalize to digits', () => {
  const a = '订单编号 2026 数量 23 金额 1500'.repeat(30);
  const b = '订单编号 二〇二六 数量 二十三 金额 一千五百'.repeat(30);
  // raw mode still normalizes numerals via normalize(), so they match
  assert.ok(sim.similarity(sim.normalize(a), sim.normalize(b)) >= 0.9);
});

test('file dedup: normalize keeps the original characters (no filler stripping)', () => {
  const text = '这个方案我帮你看看 那个问题我想知道 谢谢你';
  // normalize only lowercases/trims punctuation — every meaningful char survives.
  assert.ok(sim.normalize(text).indexOf('这个') >= 0);
  assert.ok(sim.normalize(text).indexOf('帮你看看') >= 0);
  assert.ok(sim.normalize(text).indexOf('我想知道') >= 0);
});
