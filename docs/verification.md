# v2.0.0 开源版验收与测试记录

测试环境：Windows 桌面端，Microsoft Edge 158 与 Google Chrome 158，全部测试在隔离临时浏览器配置中执行，使用本地模拟服务及真实随包离线模型（不依赖真实付费 API Key）。

## 自动化测试覆盖

运行 `npm test` 自动执行全部 6 套测试套件：

1. `test/unit.test.js`（51 项断言）：端点 URL 规范化、XML 转义、4 层 JSON 容错解析、字符预算分批、OpenAI / Anthropic 请求体构造、DeepSeek 思考模式开关、缓存键隔离、旧版配置迁移。
2. `test/e2e.transport.test.js`（18 项断言）：本地真实 HTTP 请求、鉴权头、批失败 500 逐条降级救回、400 字段自动剔除重试、Anthropic 协议形态。
3. `test/browser.test.js`（25 项断言）：真实浏览器加载扩展、DOM 注入、表格/列表安全内嵌、`<pre>`/`<code>` 与 `[data-aiwt-skip]` 保护、右键精译、完整无残留还原、划词卡片、Azure 在线快译模拟与错误提示。
4. `test/reading.test.js`：49 段长文首段/首屏/全文性能中位数基准（模拟云端全文 ~185 ms，本地缓存命中 ~41 ms）、富文本链接还原、语言包下载进度、取消无迟到回填、动态加载监测。
5. `test/bundled.test.js`：在完全断网（`setOffline(true)`）条件下验证随包交付的 Bergamot WebAssembly + Mozilla 英译中模型，覆盖整页、超链接与行内代码对齐投射、划词翻译及欢迎页试译。
6. `test/features.test.js`：验证深色弹窗无白框回归、CSS Grid / Flex 与带边框元素防破版内嵌、导航栏与页脚噪音过滤、KaTeX / MathJax / `$LaTeX$` 学术公式保护、动态字符预算凑批、真实下载双语 Markdown 文件完整性、文档工作台 PDF 硬断行修复、边缘小标签收起唤醒、误触停用撤回及弹窗顶部一键恢复。

## 发布包验证

执行 `python package.py` 严格按运行时白名单校验 4 个离线模型文件的 SHA-256 摘要并生成 `dist/aiwt-2.0.0-edge.zip`、`dist/aiwt-2.0.0-chrome.zip` 与 `dist/aiwt-2.0.0.zip`，再将成品 ZIP 解压至独立目录（设置 `EXT_DIR`）复测 `bundled.test.js` 与 `features.test.js` 全绿通过。
