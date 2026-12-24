# CW05 总结报告：GLX 内联 SVG 竖版海报与联合交付

- **分支与提交**：`codex/cw-cw05` (`a85917c9e`) → `--no-ff` 合入 `codex/cw-workflow-main` (`5a6d691f5`)，零冲突。
- **范围**：仅 GLX 作者工程内联 SVG 竖版海报（CW05B 原生画板未启动）。
- **核心变动**（11 文件，+2427/−46）：
  - `src/main/workbench/glx/posterAssembly.ts`（新建）：候选/回执分离、提交前文本判定与 `appliedRevision` 报错、共享排期复用、独立导出落盘前校验（私有数据/跨标签文本/断链/`<use>`/`data:text/css`/`data:text/javascript`/`data:text/html`/常量属性名/`srcset`）、保存复核与离线视口裁剪/尺寸/预期值检查（`inspectPosterPage`）。
  - `src/core/v2/guolingProject.ts`：`bindingsSchema` 新增向后兼容可选 `scheduleGroups`（`members` ≥ 1、唯一 `sourceId`/规范化路径、存在工作簿校验），保持既有 `link.id` 稳定。
  - `src/core/v2/guolingLinkage.ts`：联合排期复用、iframe 非册页成员路径登记、全部解绑后仍保留缺失绑定报告。
  - `src/core/v2/guolingLinkageTargets.ts`：统一 SVG 有效可见目标判定（非绘制容器、`display`/`visibility`/`opacity`/`hidden`、同包 CSS `@import` 及嵌套 `@media` 统一 `appliesToScreen`）；有界静态写入分析（`.firstChild.data`/`.nodeValue`/`.textContent`/`.replaceChildren`/静态模块导入、函数作用域隔离的 `simpleAliases`）。
  - `src/core/v2/tableDrivenUpdate.ts`：复用共享目标定位与脚本写入检查。
  - `src/main/workbench/glx/GlxExternal.ts`：全解绑、大小写混合、旧格式回件和部分名单回件均保留 `scheduleGroups` 缺失核对。
  - `src/renderer/glx/GlxSvgEditor.tsx` & `src/renderer/ui/SvgSourceEditor.tsx`：仅在预览 iframe 克隆节点重写图片 URL，保留作者原始引用与 `xlink:href`，支持 `<base>` 与大小写不敏感 `RED.png` → `red.png`。
  - `src/shared/workbench/glxDesktop.ts` & `src/main/workbench/glx/GlxDesktopService.ts`：海报装配与回执契约。
  - `tests/integration/cw05InlineSvgPoster.test.ts`（新建，47 项测试，含真实 Chromium/Chrome 与 `GlxInlineSvgEditor`）。
- **复验与评审**：
  - 宿主机 R8 全绿：`npm run typecheck` exit 0，5 套 **116/116 passed**（`cw05InlineSvgPoster` 47、`glxSvgEditor` 5、`cw03Cw04JointRevision` 2、`cw04TableDrivenUpdate` 59、`glxBindingsDialog` 3）。
  - 独立干净只读 Codex 评审 R8：`PASS`（10/10 项全绿、39/39 CSS 媒体路径检查通过、零阻断）。
- **遗留边界**：
  - CW05B 原生画板未启动；脚本与 CSS 媒体检查采用有界静态分析（非混淆 HTML/CSS/JS，不含媒体特征求值与动态元编程）。
  - 桌面端默认 `withGlxReaderWindow` 回调实开与 CW08 联合端到端流程将在 CW08 继续验证。
