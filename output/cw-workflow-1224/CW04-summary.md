# CW04 验收摘要（独立 HTML 与 GLX 持久表驱动局部更新）

- **任务 ID**：`CW04-TABLE-DRIVEN-UPDATE`
- **提交与合入**：`codex/cw-cw04` `a4c014142` → 无冲突 `--no-ff` 合入 `codex/cw-workflow-main` `c88506ccd`（23 文件，+1735/−50；`vitest.config.ts` 与已跟踪测试零 diff）。
- **独立复评**：R1–R6 全新干净只读 Codex 复评，**R6 终审 `PASS`（零阻断）**。
- **核心改动**：
  - 新增领域模块：`src/core/v2/tableDrivenUpdate.ts`、`src/main/workbench/glx/keyedWorkbookMerge.ts`。
  - 独立裸 HTML：走 `DocumentSession` + `commitHtmlSource` / `commitHtmlTableUpdate`，当次明示定向更新（`remaining: 3 -> 4`）、零源码污染（无路径/绑定/版本/私有列）、自由文案 `仅余三席` 标 `needs-review`、撤销/重做/放弃/保存/冷开拒静默更新/同处手改冲突保留。
  - GLX 持久联动：基于 `bindings.links` 与 `.guoling/bindings.json` 扩展业务键重定位、部分列移动冲突检测、三方合并与换表原子提交（内容与绑定同进退）；传递静态/动态公式（`INDIRECT`/`OFFSET`/定义名称含跨表限定与作用域）与合并后新增依赖的脏缓存校验；具名区域偏移与换行后缓存重映射；最终链接集合一致性；显式 `returned` 分离依赖复核与 XML 合并；无余位列重算超额席位拦截；`bindingVersion` 校验；严格类型比较与脚本覆写检测。
- **宿主机验证**：
  - `npm run typecheck` → exit 0。
  - 合并前：`cw04TableDrivenUpdate` **59/59**、真实 Chrome `glxBindingsDialog` **3/3**、`glxExternalRoundTrip` **6/6**、`htmlDraftCreation` **12/12**、`1cProjectEditAndLinkage` **6/6**（合计 **86/86**）。
  - 合并后联合回归（`cw-workflow-main`）：既有 9 套 **439/439 passed** + 同稿联验 `cw03Cw04JointRevision.test.ts` **2/2 passed**（合计 **441/441**）。
- **遗留边界**：自由文案（如“仅余三席”）离线模式下仅保留并标 `needs-review`，不做自动改写；`OFFSET` 等无法静态确定范围的动态引用遇任意脏缓存时保守拦截。
