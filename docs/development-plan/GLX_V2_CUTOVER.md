# GLX v2 旧栈退场清单

现役消费者已切换，旧生产栈已物理移除。独立依赖安装和桌面构建已通过。全仓回归与实测结果见[集成验收表](GLX_V2_INTEGRATION.md)。下面先保留[执行方案](GLX_V2_EXECUTABLE_PLAN.md)切换前的依赖快照，计数均为当时的扫描结果。

## 切换前的引用入口

按暂停后集成工作树的 TS、TSX、JS、CJS、MJS 和 JSON 文件计算。以主进程、preload 的 `index.ts`、主进程 `*WorkerEntry.ts` 和 `*StdioEntry.ts`、Vite 的七个 HTML 入口为起点。解析本地静态导入、再导出、字面量 `import()` 和 `require()`，解析 `@/`、`.js` 对应的 TS 源码和目录入口。桌面可达排除显式纯类型边，表示可能加载，不能证明功能已执行。测试列只计直接导入该组的 `tests/**/*.test.ts(x)` 和 `*.spec.ts(x)`，含类型。各行有交集。生成、字符串拼接、IPC、测试夹具和打包清单另查。

| 抽查范围，路径相对 `src/` | 文件 | 桌面可达 | 组外桌面直接消费者 | 直接依赖的测试文件 |
|---|---:|---:|---:|---:|
| `core/drivers/{CourseV10Driver,codecs/courseProjectV10Archive}.ts`、`core/course/` | 73 | 67 | 120 | 834 |
| `core/publish/`、`player/` | 141 | 114 | 40 | 289 |
| `components/`、`core/components/`、`shared/contracts/component-platform/`、`shared/generated/componentBuiltinSource*` | 169 | 145 | 332 | 807 |
| `renderer/phaser/`、`renderer/ui/{flow/,FlowWorkspace.tsx,workspaces/FlowWorkspaceConnector.tsx}` | 36 | 19 | 17 | 41 |
| `core/projectFiles/componentPlatform/`、`main/workbench/execution/professionalTools.ts` | 11 | 11 | 14 | 96 |
| 五组合并去重 | 430 | 356 | 292 | 1,180 |

**无需功能替身的删除候选**。以下文件本次未发现源码、脚本、测试导入或构建入口，整批切换时复查新增调用即可。只限所列文件。

- `src/core/tools/courseNavigationSchema.ts`、`src/player/sceneAssets.ts`、`src/renderer/phaser/createEditorGame.ts`、`src/renderer/ui/flow/FlowPaperMedia.tsx`。
- 旧单体 `src/shared/generated/componentBuiltinSources.json`。现用 `componentBuiltinSourceLoaders.ts` 仍动态加载 19 个分模块，生成脚本还按名称打包 `components/builtin-source/`。两者都须随最后一个消费者退出。

## 切换批次与复验

- [x] **先移出仍需保留的行为与类型。** 将 `htmlInlineImageStyle → flowBilateralLayout` 的图文绕排移到标准 HTML。解除 `ownedDocumentAuthoring → components/web/htmlBlobCapture`、`directEditFacade` 和 `templateStringSourceMap → ComponentAuthorRecord`、`officeFields → EmbeddedWorkbookOrigin` 的旧类型依赖。保留 `shared/html/{preview,modules}`、`core/office/linkage` 和 Office 原件引擎。复验嵌套选区、重复项定位、JSX/Vue、多行直编和撤销。
- [x] **统一工程、外链和历史读取。** 仅旧驱动和归档就有 14 个桌面直接消费者。迁移 `documentArchiveWorker*`、`independentCourseCopy`、`workspaceFilesDesktopService`、`workspaceCourseDiff`、`PptxCourseImportProducer`、`pptxCourseCreation`、`acceptedContentInput`、`CourseV10DocumentBridge`、`courseLifecycleSlice`、旧文件协调器及下两项执行入口。新建、导入、复制、另存、恢复共用 `GlxV2Driver` 与 `DocumentSession`。`workspaceLinks`、`workspaceEmbeddedReferences` 已有授权读取分支，须迁完磁盘、指定历史版本及反查中仍解压 `project.json` 的路径。锁定历史版本不能借用当前稿。验改格联动、插行、冲突、撤销与加密冷开。
- [x] **替换旧课件工具的调用方。** 从 `ToolCatalog` 逐项跟到 `DocumentToolGateway`、`ToolTargets`、`AgentFileService`、`ExternalMcpService` 与能力清单。21 个专用写操作涉及 `course.{configure,logic,media,productivity}`、`surface.{configure,duplicate,recipe,remix}`、`object.{update,convert,structure,place,author,insert,layout,compose}`、`media.{apply,insert}`、`presentation.update`、`interaction.update`、`teacher.ensure`。按能力改接标准原件、`project.edit` 或 HTML 源码。另迁 `course.recipes`、`surface.remix.inspect`、`project.apply`、PPTX/HTML 导入与私有组件资产。保留普通 12 工具、Office、通用文本、图像、文件、权限和回执能力。按注册、披露、执行及重试逐项销账，不按“约 35 个”凑数。
- [x] **迁完工作流和外接。** `ExecutionEngine` 已调用 `bindGlxWorkflowNode`，仍有旧装配、冻结审阅和发布分支。`WorkflowIntent` 的已建稿 `surface.add`、`creationWorkflow` 的旧序列化须一起迁移。`professionalTools.ts` 仍由引擎动态实例化，常驻 MCP 还加载其中的 `tools.load` 定义与校验。先保留通用发现、任务模式、委派和审批行为，再退旧壳。保留 LangGraph、检查点和恢复。验正式建稿、暂停恢复不重放、未存稿回流、冲突保全和撤权。
- [x] **切换桌面与交付。** 在真实工作区贯通 `renderer/glx/` 的画布、页栏、Office 编辑器与交付对话框。迁走 `FlowLocationWorkspace`、`useInlineFlowEditor`、旧 slide/spatial 选区与 `InteractionEditor → elementAnimationPreviewBus`。长文继续支持 HTML、Markdown 和 Word。`ViewObservationDesktopService`、`authoredDocumentBootstrap`、`export/componentPlatform/{delivery,buildHtml}` 直接引用旧发布器。连同预览、缩略图、观察、导出 worker 改用标准模块和按需读者编译。验拖动热区、状态、相对与固定跳转、媒体字幕、离线运行及零持久回放。
- [x] **最后整批删除。** 查清 `CourseProjectV10 = CourseProjectV11` 别名、旧协议与迁移器、共享 Phaser 宿主、运行时和类型引用，再退旧目录与依赖。同步清理 `vite.player.config.ts`、`build-compiled-player.mjs`、Vite 两个虚拟播放器、`prepare-source-launch.mjs`、生成及样例脚本、`prepare-test-player.ts`、npm 脚本、CI 和 `electron-builder.yml` 的内置组件资源。保留 `htmlPreviewAgentPlugin.ts` 输出及 Electron 预览接线。用干净构建排除旧 dist 兜底。

**保留测试语义。** 已按职责列明[退役项与现役断言](GLX_V2_TEST_MIGRATION.md)，无直接等价验证的项目单列。 逐个把旧夹具或字符串入口换为 v2，记录“原用例 → 接替用例 → 保留断言”。例如 `g20M23HtmlPagination` 仍从字符串打包旧预览路径，`readModelBoundary` 直接读旧 Flow 文件。分别保留真实分页与编辑边界。沿用 `glxWorkspaceLinkTools`、`glxWordToPptTools`、`creationWorkflowEngine20261110`、`g20ExternalMcpService`、`publishedViewActions20261017` 的功能断言。旧容器专属格式断言单列退役理由，保留历史证据与用户原件。改名、转发空壳、跳过测试、缩小扫描范围都不能证明退场。

**完成依据。** 复查源码、字符串、资源与发行清单，既有 `check:legacy-zero` 的历史查询未覆盖本清单。按更新后的 npm 入口完成类型检查、桌面构建、单元与集成回归及 E2E。三基准在真实桌面各沿同一份稿验证，覆盖四原件联动与普通/口令冷开、完整《深蓝之下》、未经整理的外部 22 页稿及断模再编。

## 终局三方对照

[两道新题的三路交付结果](GLX_V2_G27.md)已归档。本节保留执行前的对照约定。

本机可参考 [上次三路方法](../../output/ai-native-ultra/astra-three-edit-1221/METHOD.md) 和 [回执口径](../../output/ai-native-ultra/astra-three-edit-1221/README.md)。该目录的 `independent/{host,client}.cjs` 对应独立 Codex app-server，`internal/{accept,meter}.cjs` 对应桌面内置普通聊天，`acp/{ui,submit}.ts` 对应桌面受管 Codex ACP。旧实验手改已落盘，不能证明未存稿接续。勿直接复跑旧脚本或旧委托。

由独验按[验收约定](ai-native/08-acceptance.md)另取全新同题材料，三路隔离、同档同预算，逐路沿原稿完成首创、人工直编、未保存下 AI 续改、断模再编、交付冷开和他人接手。记录实际可见稿及手动同步步骤，无未保存编辑入口的一路单列差异。逐轮核对首败、重试、总输入、缓存读取、非缓存输入、输出、耗时、质量和接手成本。无账单时金额记未知，前缀相似率和订阅百分比不能折算费用。

只用既有订阅内小额授权，不读取或搬运凭证、不另购额度、不转付费 API。已结或结果未知的请求不重发，遇额度或额外计费风险暂停对应实发。没有真实回执的项目保持未证，G27 不据旧题或模拟结果收口。
