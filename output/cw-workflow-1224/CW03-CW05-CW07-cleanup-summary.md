# CW03 / CW05 / CW07 过度防御与过度设计清理汇总

依据用户指令，按**创作平台真实威胁模型**（宿主信任自身持久化记录与回执，模型为协作方编写常规未混淆 HTML/CSS/SVG/JS）完成全面排查与瘦身重构。

## 排查结论
- **无需动刀（体量合理、边界清晰）**：CW01（`effectivePageDraft.ts` 347L）、CW02（`pageFaultSlicer.ts` 294L）、CW02.5（`pageAssetAssembly.ts` 420L）、CW04（`tableDrivenUpdate.ts` 295L、`keyedWorkbookMerge.ts` 158L）、CW06（`workflowDiscovery.ts` 74L、`studioExecution.ts` 117L、`workflowComposition.ts` 570L）。
- **已清理并合入**：CW07（`a2c906ec3`）、CW03 & CW05（`35e6a4b07`）。

## 精简量化

| 模块 | 清理前 | 清理后 | 变化 | 移除的过度防御 |
|---|---:|---:|---:|---|
| `workflowPendingTargets.ts`（CW07） | 1,518 行 | 593 行 | **−925 行（−61%）** | 反恶意旧宿主篡改历史图求解器、反恶意模型 `grep.query`/多跳 `save→backup→copy→rename` 污点追踪；回退 `AgentFileText.ts` 与 `lineageDocumentPaths` |
| `materialPageChecks.ts`（CW03） | 297 行 | 112 行（含 B1/B2 修复后微增） | **−185 行** | CSS `@layer` 树、`2^n` 条件组合矩阵、`:nth-child(... of S)` 正则改写、CSS 转义反混淆 |
| `guolingLinkageTargets.ts`（CW05） | 499 行 | 293 行（含 B2/B3 修复后） | **−206 行** | `simpleAliases` JS 闭包别名追踪、`@import layer(...)` 嵌套、跨文件/data-JS 递归加载 |
| `posterAssembly.ts`（CW05） | 442 行 | 353 行（含 B4 修复后） | **−89 行** | `checkScriptReferences` AST 别名折叠、递归 `data:text/html` 套娃 |
| 测试文件（CW07 / CW03 / CW05） | 5,466 行 | ~3,240 行 | **−2,226 行** | 仅移除红队对抗构造用例，完整保留真实产品需求与 Chromium 验收 |

## 独立只读复审与真 Bug 捕获
瘦身后按真实威胁模型复审，反而迅速暴露并精准修复了 **7 处真实工程缺陷**：
- **CW07（3 处，+13 行，`codex-review-slim-r2.md` `PASS`）**：无 `path` 句柄读取手改漏拦、`detail:'object'` 缺独立 `epoch/revision` 误判过期、`repairWorkflowChecks` 替换失败候选后 `retainBranch` 未追踪重定向必检。
- **CW03/CW05（4 处，+14 行，`codex-review-cleanup-r2.md` B1–B3 `PASS` + B4 正则修复 43/43 + `glxBindingsDialog` 3/3）**：基础 CSS 优先级（`p b` vs `b`）、逗号分隔媒体列表（`print, screen`）、内联 `on*` 直接覆写、跨标签短隐私号合并与 `on*` `setAttribute` 断链检查（同时放行 `this.dataset.action='close'`）。

## 已知边界（非阻断）
- 不防范恶意旧宿主篡改持久化图/伪造回执；
- 不防范恶意模型利用多跳文件复制/`grep.query` 回显偷渡旧稿；
- 不防范刻意混淆的 CSS Level-5 `@layer`/转义字符、JS 闭包别名或递归 `data:text/html` 套娃。
