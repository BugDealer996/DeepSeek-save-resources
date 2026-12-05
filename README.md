# DeepSeek Save Resources

> 纯本地响应缓存 + 上下文压缩，缓解 DeepSeek 资源紧张 · Local response cache + context compression

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Manifest%20V3-4d6bfe.svg)](manifest.json)

🌐 **介绍网页 / Website:** https://bugdealer996.github.io/DeepSeek-save-resources/

---

## 它解决什么问题？

DeepSeek 的额度按「对话总量」计算，而很多请求其实是重复或高度相似的：反复调试同一段 prompt、多次查询同一事实、在长对话里反复携带同样的历史上下文。本插件在浏览器本地做两层轻量优化：

1. **响应缓存** — 对 prompt 计算 SHA-256，完全相同的提问命中本地缓存时弹窗询问是否直接使用，零网络请求、零额度消耗。
2. **上下文压缩** — 长对话中较早的轮次用纯本地抽取式摘要（TextRank + TF-IDF + MMR）替代原文，直接减少每次请求的 token 量。

> ⚠️ **说明**：缓存只能命中高度重复的请求，**无法从根本上解决额度消耗**，但作为低成本辅助手段是合理的。

## 功能特性

- ✅ **零 API、零成本、零延迟** — 所有算法在浏览器内运行，不需要 API Key，不上传对话内容
- ✅ **精确匹配优先** — SHA-256 哈希作为 key，命中后由用户决定是否使用缓存
- ✅ **抽取式摘要** — 中文采用字级 n-gram 绕开分词歧义，英文采用单词级处理；单篇处理 < 5ms
- ✅ **中英双语自动检测** — 网页与插件均在运行时根据系统语言切换
- ✅ **DeepSeek 风格极简界面** — 缓存命中弹窗与插件面板均适配 DeepSeek 蓝白设计语言
- ✅ **隐私安全** — 数据只存在 `chrome.storage.local`，随时可一键清空

## 工作原理

```
用户输入 prompt
      │
      ▼
┌─────────────────────┐
│  SHA-256 计算       │  ← content.js（纯本地）
└──────────┬──────────┘
           ▼
┌─────────────────────┐
│  chrome.storage     │  ← background.js（Service Worker）
│  查询缓存            │
└──────────┬──────────┘
     命中  │  未命中
     ┌─────┴─────┐
     ▼           ▼
 弹窗确认     上下文压缩
     │           │
  使用缓存    TextRank 摘要
     │           │
     ▼           ▼
 跳过请求     发送请求并缓存结果
```

- `src/inject.js` 在页面 MAIN world hook `fetch`，负责拦截请求与还原缓存响应
- `src/content.js` 负责哈希计算、缓存决策弹窗与压缩调度
- `src/summarizer.js` 是零依赖的 TextRank + TF-IDF + MMR 抽取式摘要引擎
- `src/background.js` 管理缓存、统计与设置

## 安装

1. 从 [Releases](https://github.com/BugDealer996/DeepSeek-save-resources/releases) 或本仓库下载源码 ZIP 并解压
2. 打开 Chrome，访问 `chrome://extensions`
3. 开启右上角「开发者模式 / Developer mode」
4. 点击「加载已解压的扩展程序 / Load unpacked」，选择项目根目录（含 `manifest.json` 的文件夹）
5. 访问 [chat.deepseek.com](https://chat.deepseek.com) 开始使用

## 本地开发

```bash
git clone https://github.com/BugDealer996/DeepSeek-save-resources.git
cd DeepSeek-save-resources
# 修改源码后，在 chrome://extensions 点击扩展的「重新加载」即可
```

核心文件说明：

| 文件 | 职责 |
|------|------|
| `manifest.json` | Manifest V3 配置 |
| `src/inject.js` | 页面请求拦截（MAIN world） |
| `src/content.js` | 缓存决策、压缩调度、弹窗 UI |
| `src/summarizer.js` | 纯本地抽取式摘要算法 |
| `src/background.js` | 缓存/统计/设置（Service Worker） |
| `src/i18n.js` | 中英文词条与语言检测 |
| `docs/index.html` | GitHub Pages 介绍网页 |

## 项目结构

```
DeepSeek-save-resources/
├── manifest.json
├── src/
│   ├── background.js
│   ├── content.js
│   ├── i18n.js
│   ├── inject.js
│   ├── popup.css
│   ├── popup.html
│   ├── popup.js
│   ├── styles.css
│   └── summarizer.js
├── docs/
│   └── index.html
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── LICENSE
└── README.md
```

## License

[MIT](LICENSE) © BugDealer996
