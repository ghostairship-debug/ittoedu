# CW-FIX-B 验收摘要（工作流材料接线、无随机命名与多件自动结算）

- 分支/提交：`codex/cw-fix-b` @ `b8c7a463c` → 合入 `codex/cw-workflow-main`（`18f02bbce`）
- 独立复验：`npm run typecheck` 通过；单独工作树 6 套件 **202/202** + R4 `cwFixBWorkflowClosure.test.ts` **15/15**；合入后 16 套件联合回归 **627/627**。
- 全新只读 Codex 联合评审：`codex-review-r4.md` **总体结论：PASS**。
- 核心改动：
  1. 新增 `workspaceWorkflowMaterials.ts`，为 `ExecutionDesktopService` 接入工作流库方法素材解析（经 `AgentFileService.readCurrentMaterial` 与 `WeakMap<AbortSignal, Map>` 单次解析缓存，严格 `publicColumns` 白名单）。
  2. 空行及仅含私有列可见行终止读取；跳过筛选隐藏行保留后续可见记录；同名目标表（含隐藏表）无效时阻断回退到其他表；未重算（`value: null`）公式表头阻断跨空行跳表；过滤 7 种标准 Excel 错误字面量且保留合法公式文本（如 `="#A01"`）；缺省 `keyColumn` 优先 `场次/编号/名称/主题/日期`。
  3. `studioPlan.ts` / `workflowComposition.ts` 支持确定性 `targetFile`（无随机后缀，保留未指定时的默认命名）。
  4. `DelegationJobService.ts` 与 `materialHandoff.ts` 逐节点核对冻结 `source` 与 `sourceVersion`，阻止受理期间换图混版自动结算。
- 约定非阻断边界：B1-1（零空行紧贴上下堆叠两张表）按创作平台电子表格结构边界接受，不加私有词黑名单；日期格式 20/22 序列号与不同 `keyColumn` 摘要冲突留待后续独立项。
