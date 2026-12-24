# CW-FIX-A 验收摘要（公共 HTML 交付修复）

- 分支/提交：`codex/cw-fix-a` @ `86793ad07` → 合入 `codex/cw-workflow-main`（`18f02bbce`）
- 独立复验：`npm run typecheck` 通过；单独工作树 5 套件 **201/201**（含真实 Chromium）；R4 `cwFixAHtmlDelivery.test.ts` **23/23**；合入后 16 套件联合回归 **627/627**。
- 全新只读 Codex 联合评审：`codex-review-r4.md` **总体结论：PASS**。
- 核心改动：
  1. 移除 `standaloneHtmlDelivery.ts` 全部自然语言正则分诊（`DEVELOPMENT.md:13`），改为显式 `inlineImages?: boolean` + 每运行 `inlinedHtmlFiles` + 结构化 `hasFrozenImageMaterial(record)`（含 `application/octet-stream` 冻结工作区图片后缀识别）。
  2. `file.write({ mode: 'create', name, inlineImages: true })` 自动打开时抑制展开的 `data:image/...` 正文回显，磁盘完整保留内嵌图片。
  3. 返修路径（`file.write(mode: 'replace')` / `file.patch`）复用打包与复检；`remainingPageIssues` 仅在同文件新 `passed` 回执时清除旧失败；`mustStayInlined=true` 下 `<img>`、CSS `url()` 及 `image-set()` 字符串相对引用均阻断假内嵌放行。
  4. `posterAssembly.ts` 修复 CSS 背景图解码与可见性、同 `<svg>` 跨 `<g>` 重叠、HTML 关键文本自裁切、区分 SVG `display:none` 与 `opacity:0`、`position:fixed` 视窗交集。
- 已知非阻断边界：已有当前稿按路径内嵌图片后，下一轮源码增量可能仍带 base64；未做“品牌图标 vs 主图”的过度语义分类。
