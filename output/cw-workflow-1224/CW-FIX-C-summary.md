# CW-FIX-C 验收摘要（轻量 `workflow-html` 工作流节点与 `file.read` 参数一致性）

- 分支/提交：`codex/cw-fix-c` @ `c4d315e24` → 合入 `codex/cw-workflow-main`（`18f02bbce`）
- 独立复验：`npm run typecheck` 通过；单独工作树 4 套件 **94/94**；合入后 16 套件联合回归 **627/627**。
- 全新只读 Codex 联合评审：`codex-review-r2.md` **总体结论：PASS**。
- 核心改动：
  1. 仅对 `NativeTaskRunner` 核实的纯 HTML 隔离工作流节点（`products.every(/\.html?$/i)` 且 `delivery !== 'text'`）启用 `initialToolProfile: 'workflow-html'`，默认披露 7 个工具（`file.list`/`file.read`/`file.write`/`file.patch`/`view.observe`/`view.check`/`tools.load`）及短系统提示。
  2. `ExecutionContextProjection.ts` 保留完整 `file.read` 于 `host`，仅首轮向模型投影工作区严格 schema（无 `full`/`refresh`）；`tools.load` 非空展开后恢复完整定义，空目录查询保持精简。
  3. `ordinaryTools.ts` 澄清 `full`/`refresh` 仅用于 `source=project` 按 `path` 读工程文件。
- 负载口径（严格限定为**首轮固定开销**，非完整首轮请求或计费实测）：
  - 独立工作树：`general 63,573 B / ~24,544 est tok` → `workflow-html 8,744 B / ~3,138 est tok`（−86.25% B / −87.21% est tok）
  - 合入 A/B 后（含 `inlineImages`）：`general 63,801 B / ~24,640 est tok` → `workflow-html 8,972 B / ~3,234 est tok`（−85.94% B / −86.87% est tok）
- 已知非阻断项：无效 `tools.load` 也会提前展开完整 `file.read`；空目录未列出无 family 网关工具（既有机制）；`GlxSourceTools` 仍按预算分页。
