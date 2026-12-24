# Microsoft Edge Add-ons 商店上架材料清单 (v2.0.0 开源版)

## 一、 商店基础信息（中文 + 英文）

- **扩展名称（简体中文）**：`AI Web Translator · 开源离线与 AI 双语翻译`
- **扩展名称（英文）**：`AI Web Translator - Open-Source Bilingual Reader`
- **版本号**：`2.0.0`
- **类别**：效率工具（Productivity）
- **收费属性**：完全免费、开源（MPL-2.0），无付费墙、无内购、无广告、无数据追踪。
- **简短描述（中文，71 字）**：
  > 免费开源的双语网页与论文阅读扩展。内置离线英译中模型，断网即用无需填 Key；支持公式保护、云端 AI 精译与双语 Markdown/PDF 导出。
- **Short Description (English, 123 chars)**:
  > Open-source bilingual web & paper reader with built-in offline EN-ZH model, math formula protection, and Markdown/PDF export.

### 商店详细说明（简体中文）

AI Web Translator 是一款开源免费、本地优先的网页与学术论文双语对照阅读扩展。在任意英文网页点击右下角「译」（或按快捷键 `Alt + T`），中文译文即刻出现在原文旁；再点一次瞬间还原。

**核心特性：**
1. **真离线开箱即用**：内置 Mozilla / Bergamot 开源英译简中神经网络模型，随扩展安装到本机，无需注册账号、无需填写 API Key，完全断网也能快速翻译，正文数据不离开设备。
2. **学术论文与复杂网页防破版**：采用原生 HTML 标签对齐投射，完整保留超链接、行内代码以及 KaTeX / MathJax / ArXiv LaTeX 数学公式；自动适配 Flex / Grid 布局与带边框卡片并过滤导航栏噪音；内置 ArXiv PDF 一键转高保真 HTML 论文页及独立双语文档工作台。
3. **离线免费 + 按需云端 AI 原地精译**：日常阅读零成本离线完成；遇到长难句时，配置你自己的 DeepSeek / OpenAI / Anthropic / 本地 Ollama 接口，悬停段落点击「✨ AI 精译」即可原地升级译文；云端划词支持流式吐字与单词音标词典模式。
4. **4 套双语阅读主题 & 顺手悬浮球**：内置经典柔和、学术左线、虚线批注和「沉浸学习（悬停显译文）」主题；悬浮球支持自由拖拽贴边、悬停快捷菜单、一键缩成边缘小标签，停用站点后可在扩展弹窗顶部一键恢复。
5. **免费无限双语文档导出**：一键将翻译后的网页或论文导出为保留标题、公式、代码块与表格的双语 Markdown (`.md`)、支持上下/左右双栏切换的独立网页 (`.html`) 及打印级 PDF。

---

## 二、 Edge Partner Center 需上传资产清单

| 上传项 | 本地文件路径 | 规格核验 |
| --- | --- | --- |
| **扩展提交包** | `dist/aiwt-2.0.0-edge.zip` | Manifest V3，已通过模型 SHA-256 校验与解压真机测试 |
| **商店应用徽标 (Store Logo)** | `docs/store-logo-300.png` | `300 × 300` PNG（纯原创几何矢量，零字体版权风险） |
| **小型宣传磁贴 (Small Promo Tile)** | `docs/store-tile.png` | `440 × 280` PNG |
| **商店展示截图 (Screenshots)** | `docs/after.png`、`docs/dark.png`、`docs/studio-shot.png`、`docs/popup.png` | `1280 × 800` 高清实机截图 + 控制面板图 |
| **公开隐私政策 URL (Privacy Policy)** | `https://jazzycy.github.io/ai-web-translator/privacy.html`（源文件：`docs/privacy.html`） | 公开免登录 HTTPS 访问 |
| **网站 / 支持主页 (Website / Support URL)** | `https://github.com/JAZZYCY/ai-web-translator`（支持页：`https://github.com/JAZZYCY/ai-web-translator/issues`） | 开源透明 |

---

## 三、 审核说明（Certification Notes — 可直接粘贴给微软审核员）

### English Version (Recommended for faster Edge review)
> **Single Purpose & Privacy:**
> AI Web Translator is a free, open-source bilingual reading extension. By default, it runs a bundled Mozilla/Bergamot WebAssembly neural translation model (`en -> zh-Hans`) completely offline inside a local Offscreen Web Worker with zero network calls and zero telemetry.
>
> **Permission Justifications:**
> - `offscreen`: Runs the bundled WebAssembly offline translation worker locally.
> - `storage`: Stores user preferences, optional user-supplied API keys (with `TRUSTED_CONTEXTS` isolation), and local translation cache.
> - `activeTab` & `<all_urls>`: Injects the opt-in floating translation toggle, selection button, and bilingual translation blocks onto web pages, and performs background fetches to user-configured translation API endpoints (avoiding page CORS/CSP blocks). No remote code is ever downloaded or executed.
> - `contextMenus`: Adds right-click actions for selection translation, paragraph AI refinement, bilingual Markdown export, and page restore.
>
> **Testing Steps for Reviewer:**
> 1. Install the extension; the onboarding page (`docs/start.html`) opens automatically. Disconnect the network (offline mode) and click the sample translate button to verify the bundled offline WebAssembly model works with zero network/API keys.
> 2. Open any English article (e.g., Wikipedia or an ArXiv HTML page) while still offline, click the bottom-right floating button (or press `Alt+T`) to render bilingual translations, select any sentence and click the small blue dot to test selection translation, and hover the floating button to test "Export Bilingual Document -> Markdown" and "Restore".
> 3. Optional cloud features (`Online Fast` / `Cloud AI`) only run if the user explicitly supplies their own Azure Translator or OpenAI/Anthropic-compatible API key in settings.
