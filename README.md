# AI Web Translator

[![License: MPL-2.0](https://img.shields.io/badge/License-MPL--2.0-blue.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-green.svg)](manifest.json)

一款**完全开源、免费、本地优先**的网页与学术论文双语对照阅读浏览器扩展（支持 Microsoft Edge 与 Google Chrome）。

**[从 Microsoft Edge 商店安装](https://microsoftedge.microsoft.com/addons/detail/nhmlpifhofpibaknfmidfffgjekipdhp)**

随包内置开源英译简中神经网络模型（Bergamot WebAssembly + Mozilla Firefox Translations 2.0），**安装后断网即可使用，无需注册账号、无需申请 API Key、零遥测追踪**；同时支持按需接入用户自己的云端大模型（DeepSeek / OpenAI / Anthropic / 本地 Ollama）对重点段落进行原地 AI 精译。

![桌面双语阅读效果](docs/after.png)

---

## 核心特性

- **真离线开箱即用（零隐私上传）**
  - 内置英译简中离线模型在浏览器本地 Offscreen Web Worker 中运行，支持 WASM 批量矩阵推理、内部缓存加速与划词高优先级插队，正文全程不离开你的设备。
- **复杂网页防破版 & 学术论文公式保护**
  - 采用原生 HTML 标签对齐投射，在离线与快译模式下无损保留超链接与行内代码，杜绝占位符乱码。
  - 完整保护 KaTeX、MathJax、ArXiv LaTeXML 及行内 `$...$` 数学公式，自动跳过独立块级公式。
  - 自动识别 `Flex / Grid` 布局与带边框/底色卡片，避免破坏现代网页排版；默认过滤顶部导航栏、页脚与面包屑噪音。
- **顺手的阅读与交互体验**
  - **4 套双语阅读主题**：经典柔和、学术左线、虚线批注、沉浸学习（默认高斯模糊，鼠标悬停显现译文）。
  - **可拖拽贴边悬浮球**：自由拖拽吸附左右边缘；悬停弹出快捷菜单，一键切换双语/仅译文、切换样式、一键导出或收起为边缘半透明小标签；停用站点支持即时「撤回」及弹窗顶部一键恢复。
  - **原地段落 AI 精译 & 流式词典划词**：悬停任意已译段落可按需调用自己的云端模型原地升级译文；云端划词支持 SSE 流式吐字与单个英文词音标词典模式。
- **免费无限双语文档导出 & 论文工作台**
  - 一键将已翻译的网页或论文导出为保留标题、超链接、公式、代码块与表格的 **双语 Markdown (`.md`)**、支持上下/左右双栏切换的 **独立网页 (`.html`)** 以及 **打印级双语 PDF**。
  - 内置独立 **双语论文与文档工作台**（`docs/studio.html`）：支持 ArXiv PDF 一键跳转官方高保真 HTML 论文双语页、PDF 复制文本跨行连字符自动修复，以及 `.md / .txt / .srt / .vtt / .html` 文件拖入翻译导出。

---

## 隐私与安全声明

- 本项目**无任何开发者自建后端服务器**，无分析统计、无广告 SDK、无浏览历史采集。
- 你自行填写的可选云端 API Key 仅存储在当前浏览器的本地扩展存储（`chrome.storage.local`，已启用 `TRUSTED_CONTEXTS` 隔离），仅在你主动发起云端请求时直连你指定的服务商。
- 完整隐私政策见 [`docs/privacy.html`](docs/privacy.html)（在线访问：[Privacy Policy](https://jazzycy.github.io/ai-web-translator/privacy.html)）。

---

## 安装方式

### 方式一：官方商店安装（推荐，无需开发者模式）
用 Edge 打开 [AI Web Translator 商店页面](https://microsoftedge.microsoft.com/addons/detail/nhmlpifhofpibaknfmidfffgjekipdhp)，点击「获取」，然后按提示确认添加扩展。

### 方式二：从源码本地加载（开发 / 测试）
1. 克隆本仓库：
   ```bash
   git clone https://github.com/JAZZYCY/ai-web-translator.git
   cd ai-web-translator
   ```
2. 在 Edge 打开 `edge://extensions/`（或在 Chrome 打开 `chrome://extensions/`），开启右上角 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，选择本仓库根目录（包含 `manifest.json`）。
4. 在浏览器右上角「扩展 🧩」菜单中点亮本插件旁的 **「图钉 📌」** 即可固定到工具栏。

---

## 开发、测试与打包

环境要求：Node.js 20+、Python 3.10+、Microsoft Edge 或 Chromium。

```powershell
# 安装测试依赖（Playwright）
npm ci

# 运行全部 6 套自动化测试（单测 + HTTP 传输 + 真实浏览器 + 性能基准 + 断网离线模型 + 特性回归）
$env:BROWSER_CHANNEL = 'msedge'
npm test

# 重新生成矢量图标与 300x300 商店徽标（依赖 Pillow）
python make_icons.py

# 重新生成商店高清截图
npm run shots

# 校验离线模型 SHA-256 并构建商店提交 ZIP（输出至 dist/）
python package.py
```

---

## 项目结构

```text
├── manifest.json            Manifest V3 扩展清单
├── _locales/                中英双语国际化资源 (zh_CN / en)
├── src/
│   ├── background.js        Service Worker：设置管理、缓存、云端批调度与 SSE 流式请求
│   ├── reader.js            DOM 捕获、学术公式保护、HTML 标签对齐投射与渲染引擎
│   ├── content.js           防破版注入、视口优先调度、可拖拽悬浮球、原地精译与划词卡片
│   ├── content.css          4 套双语阅读主题与错误提示样式
│   ├── exporter.js          高保真双语 Markdown / 双栏 HTML / 打印级 PDF 导出引擎
│   └── popup.{html,css,js}  三栏控制面板（翻译 / 云端设置 / 高级）与 PDF 智能横幅
├── offline/                 Bergamot WASM 宿主、工作线程与 Mozilla 英译中离线模型
├── docs/                    欢迎页、独立双语文档工作台、隐私政策与商店材料
├── icons/                   纯几何矢量生成的扩展图标
├── test/                    6 套自动化测试与截图生成脚本
├── make_icons.py            无字体版权依赖的纯矢量图标生成脚本
└── package.py               白名单校验与发布包构建脚本
```

---

## 开源许可与致谢

- 本项目源代码遵循 **Mozilla Public License 2.0 ([LICENSE](LICENSE))** 开源发布。
- 内置离线翻译引擎与模型版权归属 Mozilla / Bergamot 社区，详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`offline/NOTICE.txt`](offline/NOTICE.txt)。
