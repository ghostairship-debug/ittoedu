# 果铃工作台下一代架构可执行实施方案（RFC v4 · 冻结基线）

**GLX v2 是现行作者工程格式。** 第一至五章保留 2026 年 12 月 21 日冻结的架构原则、工程关系、编辑和交付边界。实现入口见[工程定义](../../src/core/v2/guolingProject.ts)、[编辑事务](../../src/core/v2/projectEdit.ts)、[容器驱动](../../src/core/drivers/GlxV2Driver.ts)与[读者编译器](../../src/core/delivery/index.ts)。[旧容器、播放器和私有组件栈已退场](GLX_V2_CUTOVER.md)。

**Stage 0A 至 Stage 4 已结束。** 第六至九章记录切换前的依赖、实施、验收口径与当时的假设。Stage 1、2 的局部验证曾漏掉正式入口，最终范围见[集成修复与产品验收](GLX_V2_INTEGRATION.md)。[三路实测](GLX_V2_G27.md)包含超时失交，尚未证明普遍收益。

**接手和授权。** 先查[当前状态](CURRENT_STATUS.md)与[当前用户动作](NEXT_EXECUTION.md#active-frontier)。执行以用户最新指令、[开发治理](../../DEVELOPMENT.md)、[仓库入口](../../AGENTS.md)与[操作参考](WORKING_PROTOCOL.md)为准。历史分工、模型额度和阶段勾选不启动新任务，也不授权重发已结请求。

**历史来源。** 冻结前的 Git 基线为 `2541a96b6`，当时已完成普通 12 工具静态化、检查点热文件缩减、MCP 正文去重与 ACP 原生会话授权透传。下文退场源码路径及旧行号均按该提交追溯。原始方案和当时的执行约定保存在 `0e690dcb6:docs/development-plan/GLX_V2_EXECUTABLE_PLAN.md`。

---

### 原位再编辑补充决定

2026-12-23 用户确认编辑与编排两个视角。以下四项保留当时经 Codex 与 Antigravity 交叉复核的设计范围，独立于第七章的历史实施记录。各项已验证范围见[当前状态](CURRENT_STATUS.md)。

1. 预览与写回使用同一份未存原件。保持放置身份与运行现场，补全画布首拖、原位改字、撤销保存和冷开。点击图片、强调、完成后跳转要能由界面或源码反复修改并带到断网读者。仅明确的跨放置出口存工程关系。原件保有程序和动画。
2. 日常工作台整合文件、画布、图层、页带、原位工具和 AI。默认引用跟随全作、页和对象，允许多次引用与调整。上下文选择不缩小授权范围，明确锁定的悬浮卡才限制当次改写。
3. 拖改编排、全局范围、镜头与互动动画，联动原件及数据，核对作者设计的无键盘路径。新作不预设导航和命名状态。旧 v2 状态保持读写和播放。现场观察只用于定位。
4. 标准长文、图形媒体、来源复用、程序与 Office 合回和交付。保留专业原件往返，暂缓独立排印、非编混音、专用翻页笔、专业贝塞尔工具和章节母版协议。不开通用脚本逆向或私有题型系统。

## 一、已冻结的产品与架构硬原则（不再重开方向辩论）

1. **内外分离（零 AI 负担 × 商业保护）**：工作台内部受控工作区采用干净标准文件，AI 与编辑器零私有格式负担；外部存盘 `.glx v2` 与导出的读者 HTML 由软件在打包/导出边界自动施加保护，AI 全程无感知。
2. **工程格式统一为 GLX v2。** 旧 `course-v10/v11` 容器、私有组件体系和播放器已移除，不承担旧工程的长期双轨读写。
3. **放弃私有积木体系，主攻“标准 HTML → 可视化直编映射”**：单个页面内部全面拥抱标准 HTML / CSS / JS 与开放生态，将研发投入聚焦于高覆盖、确定性、可逆的人类直接编辑映射。
4. **彻底废除持久 DOM 覆盖回放脚本**：终止所有新增 `domTextOverrides` / 35 KB 回放贴纸写入；通过确定性源码写回、轻量标准创作原则与按需 AI 一次性整理源码解决编辑问题。
5. **完整保留画布级与页面级一等能力**：自由画布、多原件组合/共享原件与独立副本、跨文件数据联动、页面管理、目录管理、空间镜头统一进同一工作台。已有页面命名状态兼容，新增页内变化按原程序和真实动作处理。
6. **保留 Office 高精度定点编辑、Univer 无头计算与 LangGraph 工作流编排。** 工作流中的工程读写已迁至 GLX v2 与 `project.edit`。
7. **不限制强模型表达力，不建私有创作协议**：沿用现有 [ExecutionEngine.ts](../../src/main/workbench/execution/ExecutionEngine.ts) 轻量创作建议，禁止发明 `data-gl-*` 私有标记、强制拆块或常规自动返工。
8. **按具体操作划分 L1 / L2 / L3，绝不重建庞大 AST 逆向引擎**：软件沉淀通用、可复用的标准映射，遇到复杂动态程序按需交由 AI 整理源码，不追求任意野 HTML 的 100% 逆向覆盖。
9. **首期 `.glx v2` 授权策略（用户已拍板）**：默认免密应用封装槽 + 可选作者口令保护槽；首期不建账号系统与云端 DRM 平台。
10. **“模型再强十倍”价值边界**：创意设计、技术选型、复杂编码与源码整理交给 AI；即时可逆的人类高频直编、多原件跨文件联动事务、统一当前稿与人机三方合并、高精度 Office 引擎、商业级封装交付由软件确定性承担。

---

## 二、总体架构与六层职责边界

> **旧格式样件。** 迁移前对 `docs/creative-production/works/light-boundary/production/票房联动/星河剧场 · 票房联动.glx` 的测量显示，旧 `project.json` 总计 1,991,750 B，其中 `source-guoling.web`（963,035 B）与 `source-guoling.html-program`（963,053 B）两份软件运行时定义占 **96.7%**，页面实例为 31,515 B，Office 原件按哈希存于 `resources/sha256/`。v2 工程只保存作品所需内容、原件与工程关系。

```text
          人类自由画布 / 页面直编操作              内置 Agent / 受管外接 Agent / 工作流
                      │                                           │
                      └─────────────────────┬─────────────────────┘
                                            ↓
                   【层 3 · 统一当前稿与编辑事务层（复用 DocumentSession）】
               单实例会话 · 多窗口共享 · 未保存缓冲 · 撤销重做 · 加密恢复日志 · 三方合并
                                            │
                ┌───────────────────────────┴───────────────────────────┐
                ↓                                                       ↓
  【层 1 · 受控标准内容工作区】                              【层 2 · 工程关系层（.guoling/）】
  index.html / pages/*.html / css / js                     manifest.json（身份、入口、导出策略）
  data/*.json *.csv                                        deck.json（页面、稳定 ID、目录、导航）
  originals/*.xlsx *.docx *.pptx                           canvas.json（画布块、共享引用、镜头、状态）
  assets/media/（不可变媒体句柄引用 + .vtt）                bindings.json（跨原件联动与试算配置）
                │                                                       │
                └───────────────────────────┬───────────────────────────┘
                                            │  【层 4 · 软件可重建缓存（.guoling/cache/）】
                                            │  缩略图、定位索引、预计算快照（随时可删重建）
                    ═══════════════ 软件自动边界（AI 零感知）═══════════════
                ┌───────────────────────────┼───────────────────────────┐
                ↓                           ↓                           ↓
     【层 5 · 受保护 .glx v2】      【层 6 · 防扒读者交付物】       【标准原件导出】
     信封加密 + 64KB 分块 AEAD      按需交付编译器 + esbuild 安全压缩  原样输出 .xlsx / .docx /
     防外人/未授权 Agent 明文直读    剥离 .guoling/ 与原 Excel 公式   .pptx / 媒体（含显式源码）
     增量保存复用未变加密媒体分块    可选防复制/水印 + 无头自检
```

### 六层铁律

1. **一处内容只有一个事实源**：文本、代码、数据与 Office 原件只归**层 1** 持有；**层 2（`.guoling/`）只存文件/区块级与页面级工程关系，绝不存第二份可编辑正文副本，绝不重建百级细粒度私有组件与动画状态机**。
2. **实时有效稿 ≠ 立即覆盖磁盘原件**：所有人类 L1/L2 即时编辑与 AI 修改实时进入**层 3 当前有效稿与撤销事务**；是否正式落盘覆盖原文件严格遵循用户的手动保存与自动保存设置。
3. **新 `.glx` 零软件源码冗余**：作者工程只存作品内容、必要资源与工程关系；编辑期由工作台提供运行能力，读者交付期由按需交付编译器装配必需运行逻辑。

### `.guoling/` 四文件职责边界

| 文件 | 唯一职责 | 严格禁止放入的内容 |
| --- | --- | --- |
| `manifest.json` | `schemaVersion: 2`、工程 ID、标题、主入口、加密/导出默认配置 | 任何 DOM 补丁、软件组件源码 |
| `deck.json` | 页面顺序、页面稳定 ID（独立于页码）、章节目录树、导航策略（尊重作者自写导航） | 页面 HTML 正文拷贝 |
| `canvas.json` | 自由画布原件块几何/层级/分组、共享原件引用 vs 独立副本、空间镜头 `cameras`、已有命名状态 `states`、块的稳定出口与目标 | 网页内部百级文字/形状节点、内部交互状态机 |
| `bindings.json` | 跨原件数据联动（Excel 单元格/具名区域 → Word 字段 / PPT 字段 / HTML 参数）、行列位移追踪、Univer 预计算试算声明 | 未公开工作表全量明文数据 |

---

## 三、受保护 `.glx v2`、跨设备授权、文档生命周期与大媒体全链路

### 3.1 信封加密与三类交付物（诚实安全边界）

采用标准 **信封加密（Envelope Encryption）**：每个 `.glx v2` 生成独立随机 256-bit **文件数据密钥（DEK）**，使用 Node/Electron 原生 OpenSSL `node:crypto` 的 **AES-256-GCM 分段认证加密（64 KiB 分块）**，严禁自研密码算法。文件头仅维护 `keySlots[]`：

| 产品交付物 | 密钥槽 / 构建机制 | 面向对象与流转体验 | 诚实保护边界 |
| --- | --- | --- | --- |
| **普通 `.glx` 工程（默认）** | **槽 1 · 应用封装槽**（应用级包装密钥包裹 DEK） | 作者自用、同事自由协作；任何装有果铃的电脑均可**免账号、免密码、离线双击直开编辑** | 防直接改 `.zip` 解压、防普通工具与外部通用 Agent 读盘扒源；**无法阻止持有该文件的果铃用户在果铃内查看与编辑，也不承诺防御客户端二进制逆向** |
| **口令保护 `.glx` 工程（可选）** | **槽 2 · 作者口令槽**（移除槽 1，仅保留 `scrypt` 派生 KEK 包裹 DEK） | 限制接收人的商业/协作交付，离线附口令打开 | **真正密码学级离线防盗**；不建云托管，口令遗忘无法找回 |
| **读者 HTML / 网页包** | **按需交付编译器 + `esbuild` 安全档** | 最终消费者，浏览器直接离线运行 | 剥离 `.guoling/`、注释与原始 Excel 公式（仅留预计算查表），压缩混淆；纯前端运行无法绝对防专业逆向，但大幅抬高顺手抄改门槛 |
| *（远期预留）账号/机构槽* | *槽 3 · 票据包装槽* | *未来商业版权分发* | *容器正文零改造成本，首期不建账号与 DRM 云平台* |

### 3.2 复用现有文档生命周期与全盘明文残留治理

**禁止平行新建第二套文档生命周期系统**，直接在既有骨架上新增 `.glx v2` 驱动与流式接口：
- 复用 `src/main/index.ts`（单实例）、[DocumentHostService.ts](../../src/main/workbench/DocumentHostService.ts)（同路径复用）、`DocumentRegistry.ts`（并发打开/保存协调）、[DocumentSession.ts](../../src/core/documents/DocumentSession.ts)（固定版本保存、未存稿、撤销栈）、`documentJournal.ts`（版本冲突检测、临时文件与原子替换）、`DocumentInputRecovery.ts`（崩溃恢复）。
- 同一 `.glx` 路径由主进程唯一 `DocumentSession` 持有，多窗口共享该会话；区分可重建缓存、未保存稿、未决保存与可清理残留。
- **全盘明文残留核查清单（不漏路径、不误用 Windows 权限）**：
  - 受控工作目录位于当前 OS 用户私有 `userData` 会话目录下，正常关闭立即擦除，启动扫描孤儿残留自动清理（**注：Windows 下 Node `0700` 不提供真实 ACL 隔离，按 Windows 用户目录隔离 + 加密落盘策略落实**）；
  - 针对受保护 `.glx` 的持久化辅助路径必须一并核查并按文档 DEK 加密或限域隔离：`documentJournal`、`DocumentInputRecovery`、[executionRunCheckpoint.ts](../../src/main/workbench/execution/executionRunCheckpoint.ts)、[ChangeReviewStore.ts](../../src/main/workbench/review/ChangeReviewStore.ts)。

### 3.3 大媒体全链路去整包拷贝改造

切换前的导入、文档保存和导出曾多次整包复制。旧导出实现见 Git 提交 `2541a96b6` 的 `src/renderer/export/componentPlatform/buildHtml.ts#L118`。现行路径见[附件导入](../../src/main/workbench/attachments/AttachmentService.ts)、[文档保存](../../src/core/documents/DocumentSession.ts)、[媒体读取](../../src/main/workbench/media/GlxMediaRangeProtocol.ts)与[读者媒体交付](../../src/core/delivery/media.ts)。对照[真实视频实测](GLX_V2_MEDIA_EVIDENCE.md)区分流式读取、分块复用和实际写盘量。
- **统一句柄抽象**：大媒体在文档模型、撤销栈、IPC 间只传递不可变句柄 `MediaBlobRef { digest, size, mime, chunkSize: 65536, storageRef }`，严禁将大二进制驻留内存状态树或跨 IPC 拷贝。
- **全链路**：
  1. **导入**：64 KiB 流式读取 + 流式哈希 + 流式分块落盘；
  2. **画布预览与随机播放**：主进程受控只读协议支持 HTTP `Range`，按播放偏移仅解密命中的 64 KiB AES-GCM 块流式吐给 `<video>`/`<audio>`；
  3. **AI 引用**：仅传路径、元数据、抽帧缩略图或按需片段快照；
  4. **编辑与撤销**：裁剪起止时间、`.vtt` 字幕与几何调整均为轻量元数据，撤销栈零大媒体拷贝；
  5. **保存与增量复用**：未变化加密媒体分块直接字节级复用（零解密、零重加密）；**不空口承诺毫秒级，也不把“免重加密”等同于“免整包写盘”**。
- **150 MiB 视频硬实测验收项**（全部采集真实数值，超标再针对性优化落盘策略）：
  1. 首次打开耗时与主进程 RSS 峰值；
  2. 首次保存耗时与内存峰值；
  3. 仅修改一句标题后二次保存的耗时与**实际写入磁盘总字节数**；
  4. 视频任意进度条随机拖拽起播响应；
  5. 导出离线读者包时的**内存峰值与媒体实际播放验证**。

### 3.4 复合工程按需交付编译器与防扒读者 HTML

旧播放器依赖见 Git 提交 `2541a96b6` 的 `src/renderer/export/componentPlatform/delivery.ts#L79-L187`。v2 由[交付编译器](../../src/core/delivery/index.ts)按作品需要装配。
- **单页普通 HTML**：零额外运行壳，直接经 `esbuild` 安全档输出。
- **复合 `.glx` 工程**：新增极简**按需交付编译器**，根据 `.guoling/{deck,canvas,bindings}.json` 仅按实际用到的能力生成标准 Web 运行逻辑——页面顺序与固定跳转、画布块布局与共享原件视图、空间镜头与已有页面状态、放置出口、Excel 开放数据与预计算试算、媒体与 `.vtt` 字幕——彻底接替旧播放器，不强行塞入未使用的运行时代码。
- **`esbuild` 安全防扒策略**：
  - **默认安全档**：剥离 `.guoling/` 编辑元与注释、剥离原 Excel 公式与未公开工作表，启用 `minifyWhitespace + minifySyntax + minifyIdentifiers`；**默认严禁 `mangleProps`**，避免破坏动态属性访问、反射与第三方脚本；
  - **可选增强档**：按作者开关附加基础防选防拷贝、可见/隐形水印及受控额外混淆，**强制通过无头加载自检**（零运行报错、核心交互挂载正常），失败则自动回退安全档并提示。

---

## 四、AI 能力接口：工程关系、Office 定点编辑、外接同稿与缓存修复

### 4.1 固定核心工具 + 空白新建跃迁机制（消除循环依赖）

- **常驻普通核心。** [ordinaryTools.ts](../../src/core/tools/ordinaryTools.ts) 定义 12 项静态核心工具。`file.write(mode="create")` 支持创建标准空 `.glx` 工程与 `.xlsx`、`.docx`、`.pptx` 原件。
- **按真实授权对象固定挂载专业子集（绝不按聊天关键词分诊，绝不复活 `additional_tools`）**：
  - 打开复合 `.glx` 工程 → 固定挂载 `project.edit`（1 项）；
  - 存在已授权 Office 草稿 / 选区卡 / 含 Office 原件的工程 → 固定挂载 `office.inspect` + `office.edit`（2 项）。
- **空白会话从零新建的无缝接续（消除循环依赖）**：
  - 同一任务可以先新建工程再建 Office，也可以反过来。首次打开、创建或在工程内新增获授权的原件时，只补上缺少的工具，已有工具顺序不变。只读原件只提供查看能力。
  - 多个 GLX 同时在任务中时，工程编辑用 `project` 选择已授权工程，保存和导出用 `target`。单工程沿用原有调用。

### 4.2 AI 操作 `.guoling/` 工程关系：`project.edit` 协议与五条硬约束

- **读**：会话上下文注入精简工程摘要（页表、当前页区块边界与尺寸、选区、镜头）；按需复用 `file.read(source="project", section="deck|canvas|bindings")`，不新增读工具。
- **写。** 单一原子批量工具 `project.edit` 需要 `operationId`、`expectedRevision` 与 `operations[]`。下列五类是冻结时的结构操作。现行[输入定义](../../src/core/v2/projectEdit.ts)还包含放置出口 `outlet.set`、路线 `route.set`、工作簿公开范围 `workbook.publish` 等操作。
  - `page`（`add / move / duplicate / remove / update`）
  - `block`（`place / move / resize / group / ungroup / duplicate / remove`）
  - `camera`（`add / update / remove`）
  - `state`（`add / update / remove`）
  - `binding`（`link / unlink / update`）
- **五条硬约束**：
  1. **统一工具定义。** [ProjectFileTools.ts](../../src/core/tools/ProjectFileTools.ts) 只挂载面向已授权 GLX v2 工程的结构编辑工具，旧同名文本工具已退场。
  2. **真原子事务 + 幂等 + 并发保护**：基于 [DocumentSession.ts](../../src/core/documents/DocumentSession.ts) 串行提交与版本校验，整批全成或全回滚（**严禁部分成功**）、重试按 `operationId` 幂等返回原结果、不冲突并发放行、同目标并发报冲突、**源码提取 + 工程关系修改合并为一次可撤销操作**；
  3. **明确 `shared: true` 语义**：默认共享同一原件（源码/数据同步），各自保留独立 `frame` 几何与独立临时运行状态；跨实例同步运行状态须显式走数据绑定或标准 Web 逻辑；
  4. **自由 HTML 按需提取**：首稿绝不强迫 AI 预先拆块；当用户要求复用普通 HTML 中的某块内容（如第 8 页压力实验）时，由 AI 按需将其提取为独立标准 HTML/JS 模块，并在同一原子事务中建立原页与目标页的共享引用；
  5. **空间感知与防膨胀**：操作前提供目标页尺寸与现有块边界，事务回执如实报告越界/重叠（由 AI 决定重排、缩尺或用状态切换，不粗暴禁止合理叠加）；**严禁向 `project.edit` 塞入网页内部样式、公式、动画与交互状态机**，持续核算 Schema 字节数、首轮成功率与总调用数。

### 4.3 Office 高精度定点编辑接入

- **读与存统一。** [AgentFileService.ts](../../src/main/workbench/execution/AgentFileService.ts) 按真实权限返回 Office 原件的可写范围。`file.read` 读取原件，`file.save` 保存当前 Office 草稿或另存副本。
- **定点修改双工具**：按 4.1 规则挂载强类型精简 `office.inspect`（`trial` 试算、`find` 跨表查找、`preview` 印样、`packagePart` 读取）+ `office.edit`（合并常规局部编辑、深度对象/XML 部件编辑与新建），直连既有高精度 Office 引擎与单事务跨文件联动。[ExecutionEngine.ts](../../src/main/workbench/execution/ExecutionEngine.ts) 的 Office 变更审查已解除对 `active.professional` 的依赖。

### 4.4 外接原生 Agent 与人类未存稿同稿协同（Stage 1 落地）

- 外接原生 Agent（受管 Codex / ACP 等）在多文件 `.glx` 工程中拿到的标准工作副本**必须包含当前 `DocumentSession` 中的全部未保存手改**，允许其自由使用原生文件、搜索、终端与构建工具；
- `.guoling/` 工程关系由宿主事务独占管理，外部不得绕过直接改写；
- 外部改动回流时，宿主对照 Agent 实际读取的基稿自动执行三方合并回当前有效稿，同处冲突保留双方并提示，绝不静默覆盖人工手改，完整保留撤销栈与共享原件关系。

### 4.5 跨轮图片折叠与 Prompt Cache 根治

- **历史问题。** 切换前，`ResponsesTurn.ts` 在轮末调用 `observationWindow(messages)`，改动已发送的历史图片消息，破坏后续轮次前缀。现行实现见[回合管理](../../src/main/workbench/execution/ResponsesTurn.ts)与[图片投影](../../src/main/workbench/execution/ExecutionModelImageProjection.ts)。
- **修复原则**
  1. 首次发图前完成必要性筛选、分辨率与裁剪控制；
  2. 移除 `rememberResponsesTurn` 对已发 `messages` 的原地改写，保持已发历史不可变，仅保留 `latest` 画面指纹；
  3. `extendResponsesTurn` 仅对新追加 `suffix` 做重复截图去重；
  4. 逼近 [ExecutionEngine.ts](../../src/main/workbench/execution/ExecutionEngine.ts) 上下文或传输预算上限时，一次性集中压缩并建立新的稳定前缀；旧原图继续按 `file.read(source="history")` 按需回读；
  5. 当时的旧断言见 Git 基线中的 `tests/integration/publishedViewActions20261017.test.ts`。内置 Responses 与受管 ACP 分开核验，按实际回报记录 `cached_tokens`、非缓存输入与总上下文。没有金额回报时，不从共同前缀比例推算费用。

---

## 五、标准 HTML 可视化直编映射与各分域边界

### 5.1 HTML 直编映射（按操作分级，无持久回放）

- **L1（确定性改源，实时进入有效稿与撤销栈）**：
  - 静态 HTML 文本、模板/配置字面量（扩展 [programTextBindings.ts](../../src/shared/html/programTextBindings.ts) 与 [HtmlJsxTextEditor.tsx](../../src/renderer/documentFiles/html/HtmlJsxTextEditor.tsx)，覆盖通用 JS 模板字符串定位，如 22 页长稿第 84 行）；
  - 样式、主题 CSS Custom Properties（`--color-*`）、常见 CSS `transition`/`@keyframes` 节奏参数；
  - 视觉拖动/缩放直接写入标准 CSS（[htmlRegionTargets.ts](../../src/renderer/documentFiles/html/htmlRegionTargets.ts)），**热区同步仅在可证明命中随元素变换时成立（Canvas 自绘、独立透明热区、SVG 坐标变换与事件代理须按真实点击验收，无法证明不得假装同步）**；
  - LaTeX 纯文本源码与图片替换。
- **L2（数据与原件联动）**：编辑 JSON / CSV / Excel / Word / PPT 原件即时刷新画布；重复渲染列表（`items.map`）支持定向改单项数据/实例参数且在重排后仍定位准确。
- **L3（源码直达 + 按需 AI 整理）**：复杂逻辑或无可靠来源的第三方野 HTML，诚实标注并跳转源码；在线提供“AI 一次性整理源码”，**整理后必须经软件重新映射与真实断模操作验收（不采信模型口头声明，也不承诺被后续重写后永久可编）**。

### 5.2 分域实施边界（Phase 1 必做 vs 明确延后）

下表记录冻结时的一期范围。已切换的实现以当前源码为入口，退场路径按 Git 提交 `2541a96b6` 追溯。

| 领域 | 一期范围与迁移结果 | 当时延后或不做 |
| --- | --- | --- |
| **Excel 联动与试算** | Excel 保留规则源。[Univer 计算](../../src/main/workbench/office/xlsxHeadlessCalculation.ts)与[读者试算](../../src/core/delivery/workbook.ts)负责计算和预计算查表。[跨原件联动](../../src/core/v2/guolingLinkage.ts)保留行列位移追踪、Word 与 PPT 联合刷新、冲突保护与单步撤销。旧实现为 `src/shared/workbench/workbookRuntime.ts`、`src/core/course/embeddedWorkbook.ts#L483-L529` 与 `src/core/course/embeddedOffice.ts#L379-L424`。 | 首期不自研轻量 Excel 公式求值器，大范围连续多参数待真实场景再评估。 |
| **LaTeX 数学公式** | 单一事实源仅存纯 LaTeX（`.md` 存 `$...$`/`$$...$$`，编辑态 `.html` 只存纯 LaTeX 不存双份预渲染 DOM）；编辑态 `katex` 0.18.7 渲染，读者导出时预渲染；撤除 [math.ts](../../src/shared/document/math.ts) 13 构型硬拦截，接通 [LatexFormulaAuthoringEditor.tsx](../../src/renderer/ui/LatexFormulaAuthoringEditor.tsx)。 | Word `.docx` 双向 OMML 转换。 |
| **长文排版** | 富排版/图文浮排/分栏归 HTML；Markdown 保持纯净标准 `.md`；Word 保持真 `.docx`；旧 `src/renderer/ui/FlowWorkspace.tsx` 已退场；打印走 `@media print` / Chromium Print-to-PDF。 | Markdown 私有绕排语法；InDesign/Paged.js 级印刷分页引擎。 |
| **音视频与设计画布** | 复用提交 `3509b4313` 音视频原件与片段基础，将 [storyboardStorage.ts](../../src/renderer/workbench/studio/storyboardStorage.ts) 与 [designStorage.ts](../../src/renderer/workbench/studio/designStorage.ts) 从 IndexedDB 迁入受控工作区标准文件（媒体句柄 + `.vtt` 字幕 / `.svg`）；提供单片段轻量裁剪与 `.vtt` 对轴。 | 多轨 NLE 剪辑、多音轨混音/闪避包络、缩放波形轨与复杂硬件转码管线。 |
| **工作流编排** | 保留 `WorkflowStudio`、[LangGraphWorkflowHost.ts](../../src/main/workbench/execution/LangGraphWorkflowHost.ts) 与 `RunStoreCheckpointSaver.ts` 调度恢复骨架；[WorkflowIntent.ts](../../src/core/tools/WorkflowIntent.ts) 与 [creationWorkflow.ts](../../src/main/workbench/execution/creationWorkflow.ts) 已迁至 `.glx v2` 和 `project.edit`，旧 `course-v10`、`project.apply` 和 `CourseV10Driver` 调用已退出。 | 不在本次重构中重做全新工作流产品形态（另立后续专项完善）。 |
| **统一工作台 UI** | [WorkspaceStart.tsx](../../src/renderer/lessonWorkspace/view/WorkspaceStart.tsx) 与 [OfficeCreateMenu.tsx](../../src/renderer/lessonWorkspace/view/OfficeCreateMenu.tsx) 的原 14 个入口收拢为自然语言创作、打开作品、导入原件与资料。[交付界面](../../src/renderer/glx/GlxDeliveryDialog.tsx)区分读者包、普通或口令 `.glx` 与纯原件。旧入口为 `src/renderer/ui/TopToolbar.tsx` 与 `src/renderer/app/CourseExportSettingsDialog.tsx`。 | — |

---

## 六、精确摘核、改造与退场源码清单（按能力而非按目录名）

以下为切换前的依赖快照，源码位置按 Git 提交 `2541a96b6` 查阅。迁移后的入口和已移除范围见[旧栈退场清单](GLX_V2_CUTOVER.md)。退役测试与缺少等价验证的行为见[测试迁移清单](GLX_V2_TEST_MIGRATION.md)。

| 能力群 | 已核实关键源码路径 | 处置动作 | 退出 / 验收标准 |
| --- | --- | --- | --- |
| **HTML 预览与选区代理** | `src/player/htmlPreview/htmlPreviewAgent.ts`、`src/components/web/{authoringDom,nestedAuthoringDom,ownedDocumentAuthoring,authoringFrame}.ts`、`workbookCaption`、`paintHit`、`src/shared/html/htmlFrameAuthoring.ts`、`scripts/htmlPreviewAgentPlugin.ts`、`scripts/build-electron.mjs:43`、`scripts/prepare-source-launch.mjs`、`vite.renderer.config.ts`、`src/main/ipc.ts`、`src/main/workbench/workbenchToolServices.ts` | **提取并脱耦旧 `component-platform` schema/geometry**，维持 `html-preview-agent.iife.js` 供预览与 Agent 共用 | 脱旧 `src/player/` 其余代码与 `course-v10` 独立构建通过 |
| **持久回放清除** | `src/player/lightEdit/domTextOverrides`、`src/components/web/{authoredDocumentBootstrap,contentRealmImplementation}.ts`、`src/shared/html/htmlAuthoringRecords.ts`、`src/renderer/composition/programOriginal.ts`、`HtmlSourceEditService`、`htmlTextDrafts`、`htmlSourceEdits`、`htmlRewrite`、`componentBuiltinSources.json` | **切断全部新持久覆盖写入与函数 `toString()` 注入**；仅留编辑期临时选区与手势辅助 | 新保存/导出 HTML 零 `domTextOverrides` 与覆盖回放脚本 |
| **JSX/Vue 与模块编译** | `viteJsxText.ts`、`viteVueText.ts`、`src/components/web/moduleGraph.ts`、`core/course/jsxData`、`authoredDocumentBootstrap.ts` 对 `core/publish/.../compiledScript` 的依赖 | **抽出纯标准模块解析与编译能力**，剥离 `ComponentInstance` 与旧发布编译包装 | 独立 HTML 与多页工程脱旧 `core/publish` 正常预览和导出 |
| **Office 跨原件联动事务** | `src/core/course/{embeddedWorkbook,embeddedOffice,embeddedSourceLink,embeddedOfficeFields,embeddedDesignFields,webWorkbookFields}.ts`、`src/main/workbench/{workspaceLinks,workspaceEmbeddedReferences}.ts` | **脱离 `CourseProject/ComponentEdit` 改接 `.guoling/bindings.json` + `DocumentSession`**；改造 `workspaceLinks*` 经授权工程读取接口取代直接 `unzipSync` 读旧 `project.json` | 完整保留插行位移追踪、共享原件、Word→PPT 联合刷新、冲突保护与单步撤销 |
| **文档会话、大媒体与加密容器** | `DocumentHostService.ts:647`、`DocumentSession.ts:711`、`AttachmentService.ts:171-204`、`DocumentResources`、`documentJournal.ts`、`DocumentInputRecovery.ts`、`executionRunCheckpoint.ts:102`、`ChangeReviewStore.ts:49`、`buildHtml.ts:118` | **原位升级为流式分块 AEAD 加密 `.glx v2` + `MediaBlobRef` 句柄 + 加密恢复/快照治理** | 150 MiB 视频 5 项实测过关；关闭清理残留、磁盘辅助路径无未控明文泄漏 |
| **Agent 核心、工程/Office 工具与缓存** | `ordinaryTools.ts`、`ProjectFileTools.ts:19`、`AgentFileService.ts:696-710,792-900`、`ExecutionEngine.ts:796,4457,5194`、`ResponsesTurn.ts:46-103`、`ExecutionModelImageProjection.ts:25-46`、`ExternalMcpService.ts:676`、`AcpPageContext.ts:15`、`ExecutionDesktopService.ts:442` | 补空白新建跃迁；落地 `project.edit` 并替旧同名；按需固定挂 `office.inspect/edit`；修复 `observationWindow` 前缀；落地外接 Agent 未存稿工作副本与三方合并 | 纯网页维持 12 工具；空白可建 GLX/Office；Office 定点精准；前缀稳定 |
| **工作流消费者迁移** | `WorkflowIntent.ts:104-124`、`creationWorkflow.ts:315`、`LangGraphWorkflowHost.ts`、`RunStoreCheckpointSaver.ts`、`WorkflowStudio.tsx` | **保留 LangGraph 调度与恢复**，将旧 `course-v10` / `project.apply` / `CourseV10Driver` 消费点迁到 `.glx v2` + `project.edit` | 删除旧栈前实测走通新工程工作流建稿、改页、交付、冷开 |
| **Stage 4 硬切口退场项** | `courseProjectV10Archive.ts`、旧 `src/player/` 播放器与运行时、旧 `src/core/course/` 与 `src/core/publish/` 剩余文件、旧 `src/components/` 与 `src/core/components/` 私有组件库、`componentBuiltinSources*`、`src/renderer/phaser/`、`FlowWorkspace.tsx`、约 35 个旧课件工具、`professionalTools.ts` 遗留壳、旧生成钩子 | **已切换现役消费者，旧栈物理删除** | 编译、三基准与[三方实测结果](GLX_V2_G27.md) |

---

## 七、可执行分阶段实施清单（Stage 0A → Stage 4）

> **历史实施记录。** 2026 年 12 月 22 日的 Stage 0 使用本地作品与确定性验证，未新增模型费用。后续小额实测仅获当批既有订阅范围内的授权。勾选记录当时的完成情况，测量值与源码位置对应各阶段版本。

### Stage 0A · 五项核心产品假设快验（零模型费用、不搞大搬家）

利用现有代码、既有真实作品与确定性原型，用最低成本验证整套架构能否立住：

- [x] **0A-1 · 重复数据列表单项修改与重排**：修改 `items.map` 渲染列表中单项文案/样式，重新排序后仍准确命中原对象，不串改兄弟项。（实证：`src/shared/html/v2/listItemBinding.ts`、`tests/integration/stage0a/0a1ListItemReorder.test.ts` **34/34 passed**，干净上下文终审 PASS WITH NOTES）
- [x] **0A-2 · 拖动交互元素热区同步**：拖动真实交互元素后，经重绘与状态切换，**实点验证新位置可点击、旧位置失效、位置不回跳**；验证无法证明变换链时的诚实降级提示。（实证：`src/shared/html/v2/dragHitSync.ts`、`tests/integration/stage0a/0a2DragHitSync.test.ts` **42/42 passed**，含 6 条真实 Headless Chrome 实点与 `+10px` 命中转移测试，干净上下文终审 PASS WITH NOTES）
- [x] **0A-3 · 人机交叉修改合并**：用户未保存位移与文字修改，在 AI（先用已有真实修改结果做确定性离线验证）重构父层结构后仍完整保留，且人/AI 修改可分别撤销。（实证：`src/shared/html/v2/coeditThreeWayMerge.ts`、`tests/integration/stage0a/0a3CoeditMergeUndo.test.ts` **91/91 passed**，含 CSS `all` 双向冲突、空自定义属性与 round-trip 守卫）
- [x] **0A-4 · 零回放脚本保存冷开**：在不写入任何新持久回放脚本前提下，验证真实源码修改（含 22 页外部原稿第 84 行 JS 模板字符串全链路映射实测）、保存、换环境冷开后反复断模直编。（实证：`src/shared/html/v2/templateStringSourceMap.ts`、`tests/integration/stage0a/0a4ZeroReplayColdReopen.test.ts` **16/16 passed**，22 页原稿 A→B→C→D 零回放膨胀，干净上下文终审 PASS WITH NOTES）
- [x] **0A-5 · `project.edit` 最小事务原型双测（基于《深蓝之下》，仅内存/沙箱事务，不提前做重容器和 UI）**：（实证：`src/core/v2/projectEditPrototype.ts`、`tests/integration/stage0a/0a5ProjectEditDual.test.ts` **17/17 passed**，Schema 7,619 bytes，干净上下文终审 PASS）
  - 组一（已有独立原件）：完整执行调序（第 8 页→第 5 页）、共享引用到第 12 页（含空间重叠提示与布局调整）、新增聚焦镜头、错误整批回滚、幂等重试、一次撤销、冷开；
  - 组二（自由普通 HTML 原稿，零预设标记与区块 ID）：按需提取局部压力实验为独立标准模块，并在一次原子事务中建立双页共享引用，原页与新页均正常运行且可一次撤销。

**Stage 0A 结果。** 0A-1 至 0A-5 留有原型运行与实点证据，据此转入 0B。原型范围与后续正式入口的结果分别记录。

### Stage 0B · 确定性底层摘核与执行层修复（可多线并行）

- [x] **0B-1 · 摘核解耦**：按第六章依赖表抽出 HTML 预览选区代理、JSX/Vue 标准模块编译与 Office 跨原件联动计算核心，剥离旧 `component-platform` / `CourseProject` 强耦合，更新 `build-electron.mjs` 等构建脚本。（实证：`src/shared/html/preview/` 16 文件 + `src/shared/html/modules/` 7 文件 + `src/core/office/linkage/` 8 模块，直接零禁区引用；`tests/unit/stage0b/0b1aPreviewAndModuleDecouple.test.ts` 等 **11/11**、`tests/integration/stage0b/0b1bOfficeLinkageCore.test.ts` 及 10 个 `embedded*` 回归 **39/39**；间接类型引用 `htmlInlineImageStyle.ts→flowBilateralLayout.ts`、`officeFields.ts→project.ts` 记入 Stage 4 清场）
- [x] **0B-2 · 跨轮图片 Prompt Cache 修复**：改造 `ResponsesTurn.ts:80` 与 `ExecutionModelImageProjection.ts:25-46`（已发历史不可变 + 仅新后缀去重 + 预算阈值集中重建），核查并同步受影响旧单测。（实证：`ExecutionEngine.ts` 已接 `compactObservationWindow` 预算重建钩子，`tests/integration/stage0b/0b2PromptCachePrefix.test.ts` 及相关投影单测全绿，校准 `tests/integration/ordinaryToolSupply.test.ts:2273-2282`）
- [x] **0B-3 · Office 按需固定挂载 + 空白新建跃迁**：修复 `AgentFileService.ts:900` 的 `writable: false`，实现 `office.inspect` / `office.edit` 按真实授权对象固定挂载与 `file.write(mode="create")` 空白跃迁接续，解耦 `ExecutionEngine.ts:5194` 变更审查。（实证：`tests/integration/stage0b/0b3OfficeMountAndBlankTransition.test.ts` 等 6 套件含 `unifiedOfficeEngine.test.ts`、`unifiedOfficeAgentFiles.test.ts` 全绿，修复符号链接 `lstat` 顺序与 `officeCard` 兼容，校准 `unifiedOfficeEngine.test.ts:97-105`）
- [x] **0B-4 · 治理同步与现场收口**：更新 `docs/development-plan/NEXT_EXECUTION.md` 治理基调指向本方案；核查并回收已合入主线的遗留临时工作树 `c4a5`。（实证：`c4a5` 已确认 17 文件全部合入 `main` 并从 `git worktree list` 注销、删除 `codex/guoling-acp-session-1221` 分支；仅剩系统句柄占用的空目录）

### Stage 1 · 受保护 `.glx v2` + 大媒体流式 + 跨原件画布联动 + 外接同稿

- [x] **1-1 · 加密 `.glx v2` 与生命周期集成**：在 `DocumentHostService / DocumentRegistry / DocumentSession / documentJournal` 上实现 `.glx v2` 驱动、信封加密（槽 1 + 槽 2）、受控会话工作区与全部明文残留点加密/清理。（实证：`src/core/glx/{crypto,container,auxiliary,workspace}.ts`、`src/core/drivers/GlxV2Driver.ts`、`src/main/workbench/glx/GlxV2ProjectAdapter.ts`；`1aEncryptedContainerAndPlaintext.test.ts` **9/9 passed**，含槽 1/槽 2 `scrypt` 移除槽 1、篡改/调序/截断 fail-closed、孤儿会话清理、四条辅助持久化路径哨兵零明文泄漏，既有文档/崩溃/日志/会话回归 **80/80 passed**）
- [x] **1-2 · 大媒体全链路流式改造**：以 `MediaBlobRef` 取代 `Buffer.concat` 与整包 `Uint8Array`，实现 64 KiB 分块 AEAD、主进程 HTTP `Range` 播放协议与增量保存复用未变分块，跑通 150 MiB 视频 5 项实测。（实证：`src/main/workbench/media/GlxMediaRangeProtocol.ts`、`src/main/workbench/attachments/AttachmentService.ts`；`1bLargeMediaStreaming150MB.test.ts` 真实 150 MiB 随机流 5 项实测：导入 `1,072ms/+76.0MB`、首存 `703ms/+10.6MB`、冷开 `187ms/+2.35MB`、改标题二存 `1,157ms/+16.99MB` 且 **2,400/2,400** 媒体块零重加密复用、逻辑写盘 **157,824,256 B**（诚实记录完整原子替换写盘，物理局部写盘为后续优化项）、5 次随机 Range 响应头 `0.34–13.85ms` 仅解密 `1–3` 块、流式导出 `587ms/+74.58MB` 且 SHA-256 一致）
- [x] **1-3 · 工程关系与跨原件联动落地**：落地 `.guoling/{manifest,deck,canvas,bindings}.json`、`project.edit` 正式版（清除旧同名 `ProjectFileTools.ts:19`）、Office 跨原件联动事务（含改造 `workspaceLinks*` 经授权工程接口读取）。（实证：`src/core/v2/{guolingProject,projectPaths,projectDirectory,projectEdit,guolingLinkage,guolingLinkageTargets}.ts`、`ProjectFileTools.ts` 正式 `project.edit` Schema **8,622 B**、`ExecutionEngine.ts` 授权 GLX v2 固定挂载且纯网页维持 12 工具；`1cProjectEditAndLinkage.test.ts` **6/6 passed**、`workspaceEmbeddedReferences.test.ts` **4/4 passed**、`projectFilesSpacesRoundTrip.test.ts` 已校准 **4/4 passed**）
- [x] **1-4 · 外接原生 Agent 同稿工作副本**：实现受管外部 Agent 读取含未存手改的标准工作副本、禁止绕过 `.guoling/`、修改回流按基稿三方合并。（实证：`src/main/workbench/external/GlxWorkingCopyBridge.ts`、`ExternalMcpService.ts`、`AcpPageContext.ts`；`1dExternalAgentWorkingCopyMerge.test.ts` **8/8 passed**，含未存手改完整物化、`.guoling/`/`.GUOLING/` 大小写与硬链接拒收、冲突保留双方与撤权清理）
- [x] **1-5 · 按需交付编译器与 `esbuild` 安全防扒导出**：实现复合工程读者包基础交付编译（画布块、共享原件、Excel 预计算试算）与默认安全档 / 可选增强档无头自检。（实证：`src/core/delivery/{index,html,workbook}.ts` 零 `mangleProps`、零 `domTextOverrides`、零旧播放器依赖；`1fHostWiringAndChromeCheck.test.ts` **2/2 passed (1.4s)** 含真实 Headless Chrome 安全档/增强档/水印/防复制/交互点击验收，且增强档自检失败自动回退安全档）
- [x] **1-6 · 基准 1 验收 + 初期小额模型顺手度验证**：通关 **基准 1（《票房联动》+ 开放日有限参数试算）**；2026 年 12 月 22 日的小额实测记录了 `project.edit` 与 `office.edit` 的首轮准确率与上下文开销。后续已在桌面真实会话[调用两种正式工具并保存复核](GLX_V2_INTEGRATION.md#真实模型调用与桌面工具)。原模块实证（`1eDeliveryCompilerAndBenchmark1.test.ts` **8/8 passed** 真实四原件复制临时目录实测 Excel `135→160 / 10,800→12,800` → Word/PPT/HTML 同步刷新、独立副本保持 `10,800`、单步撤销恢复各自初值、开放日参数 `1/2/3→40/69/98`；本地订阅 `codex exec --skip-git-repo-check -s read-only` 1 轮核验（14s）：`project.edit` 8,622 B 与 `office.edit` 1,550 B 首轮均 **100% 合法通过真实 Zod** 且 `project.edit` 直接应用至 `ProjectEditSession`（`revision: 1`, `["p3","p1","p2"]`）；真实回报用量：`input_tokens: 24,560`, `cached_input_tokens: 11,392`, `cache_write_input_tokens: 0`, `output_tokens: 292`, `reasoning_output_tokens: 8`）

### Stage 2 · 页面级能力 + HTML 直编映射收口 + 富媒体与工作流迁移

- [x] **2-1 · 页面级能力与读者编译补齐**：落地页面增删/复制/真实调序（稳定 ID 固定跳转 + 相对翻页）、目录树管理、空间镜头、页面级命名状态，并补齐按需交付编译器对上述能力的读者端装配。（实证：`src/core/v2/{guolingProject,projectEdit,htmlLocation}.ts`、`src/core/delivery/{index,html,navigation}.ts`；`2aPagesCamerasStatesAndDelivery.test.ts` **10/10 passed**，`project.edit` Schema **9,240 B**，按需裁剪零 `domTextOverrides`/零 `mangleProps`）
- [x] **2-2 · HTML 直编映射完整收口**：固化 L1/L2/L3 诚实分级、通用模板字符串定位、CSS 主题变量与动效直编、AI 一次性整理源码后软件重映射+断模验真链路，彻底清除所有新持久回放写入路径。（实证：`src/shared/html/v2/{directEditFacade,cssThemeAndMotionEdit,organizeRemapVerify,documentWrites,legacyReplay,templateStringSourceMap}.ts`、切断 `htmlAuthoringRecords.ts`/`programOriginal.ts`/`authoredDocumentBootstrap.ts`/`contentRealmImplementation.ts` 持久回放写入并在 `src/core/delivery/html.ts` 接入 `legacyReplay` 剥离守卫；`2dHtmlDirectEditAndZeroReplay.test.ts` **9/9 passed**；遗留外围 `RuntimePageText.tsx`/`SandboxComponentRuntime.ts` 等已随 Stage 4 清理）
- [x] **2-3 · 公式、长文与音视频迁移**：落地 KaTeX 单源编/导（解除 `math.ts` 13 构型拦截）；将 `storyboardStorage` / `designStorage` 从 IndexedDB 迁入受控工作区标准文件 + `.vtt` 轻量裁剪。（实证：`src/shared/document/math.ts`、`src/renderer/ui/LatexFormulaAuthoringEditor.tsx`、`src/renderer/workbench/studio/{storyboardStorage,designStorage}.ts`；`2eKatexAndWorkspaceMediaMigration.test.ts` **8/8 passed**、`sharedDocumentMath.test.ts` **26/26 passed**）
- [x] **2-4 · 工作流旧消费者迁移**：将 `WorkflowIntent.ts`、`creationWorkflow.ts` 迁至 `.glx v2` 与 `project.edit`，实测跑通新工程工作流建稿、改页、交付与冷开。（实证：`src/core/tools/WorkflowIntent.ts`、`src/main/workbench/execution/{creationWorkflow,workflowExecution}.ts` 保留 `LangGraphWorkflowHost.ts`/`RunStoreCheckpointSaver.ts` 不动；`2bWorkflowMigrationToGlxV2.test.ts` **3/3 passed**，真实 LangGraph 暂停恢复 4 节点各派发 1 次无重放、rev `0→1`、撤销深度 `1`、保存 `dirty: false`、全新宿主冷开保留；产品默认入口 `ExecutionEngine.ts` `bindGlxWorkflowNode()` 已接通并通过 2b 正式入口测试）
- [x] **2-5 · 基准 2 与 3 实测**。完整《深蓝之下》离线读者 25,503,156 B。独立作者的 22 页原稿 31,161 B，真实模型一次整理增加 206 B，可定位目标从 501/711 到 517/711。CSS 的 340 项按源码定位统计，未逐项在桌面点验。早期的读者子集和内置样稿不计入这两项结果。详见[实际作品、交互和断模复验](GLX_V2_INTEGRATION.md#作品实测范围)。

### Stage 3 · 统一极简工作台 UI 壳

桌面依据见[集成验收表](GLX_V2_INTEGRATION.md#作品实测范围)。下列文件名标明切换前的入口，现役界面在 `renderer/glx/`。

- [x] **3-1 · 三入口与统一自由画布界面**：重构 `WorkspaceStart.tsx` / `OfficeCreateMenu.tsx` 14 入口为 3 入口；清理 `TopToolbar.tsx` 等旧课件术语与三表面割裂，退场 `FlowWorkspace.tsx`。
- [x] **3-2 · 三出口交付中心**：重构 `CourseExportSettingsDialog.tsx`，清晰区分 **普通 `.glx` / 口令保护 `.glx` / 防扒读者 HTML / 纯原件** 及对应诚实安全提示。
- [x] **3-3 · UI 端到端回归**：在全新统一界面下完整重跑基准 1–3 桌面端核心操作流。

### Stage 4 · 硬切口遗产清场 + 终局三方真实对照

[切换依据](GLX_V2_CUTOVER.md) · [测试迁移与退役](GLX_V2_TEST_MIGRATION.md) · [构建与复验](GLX_V2_INTEGRATION.md#合并后本机复核) · [三路结果及限制](GLX_V2_G27.md)

- [x] **4-1 · 硬切口物理删除旧栈**：确认全部现役消费者（含工作流、外接链接、预览与导出）均已迁移通过后，按第六章表一次性物理删除旧 `course-v10/v11` 私有容器、旧播放器、旧私有组件库、Phaser、Flow、约 35 个旧课件工具、遗留 `professionalTools.ts` 与旧构建钩子。类型检查和独立安装构建已通过。Windows 固定提交全仓回归 8,794 项通过、0 失败、18 项跳过。Linux 产品作业见[运行记录](GLX_V2_CI.md)。按用户决定取消 NI08 独立审批，核心回归并入产品作业。
- [x] **4-2 · 终局全新题三方外部对照（遵循既有订阅额度与小额边界）**：原生 Codex vs 果铃内置 vs 受管 ACP，完成连续首创、人工直编、未存手改下 AI 续改、断模再编与交付冷开，按真实用量（`cached_tokens` / 非缓存输入）、耗时、质量与接手成本核算。订阅未提供金额，未换算 API 费用。G27 本轮完成两组实测，长期普遍收益和真实陌生人交接仍未证实。

---

## 八、三大核心验收基准（拒绝只测预先适配样板）

| 基准 | 验证对象 | 必须通过的核心动作 |
| --- | --- | --- |
| **基准 1 · 多原件画布协同与加密交付** | 《票房联动》+ 社区开放日试算材料 | 自由画布同屏摆 Excel/Word/PPT/HTML；框选拖动对齐分组；共享原件 vs 独立副本；双击 Office 定点深编，改 Excel 一格同步更新 Word/PPT/HTML（单步撤销）；拖动交互元素实点热区同步；读者防扒 HTML 离线试算且无原公式/无 `domTextOverrides`；普通 `.glx` 与口令 `.glx` 冷开再编；150 MiB 视频 5 项流式与写盘实测。 |
| **基准 2 · 页面级能力 + 富内容** | 《深蓝之下》 | 页面增删、复制、真实调序（相对前进按新序、固定跳转仍达原目标）；目录管理、空间镜头漫游、页面级状态；第 8 页压力实验与第 18 页三选项标准 HTML 交互保留且可直编；LaTeX 单源编导、工作区媒体裁剪与 `.vtt` 字幕；AI 重做视觉保留人工决定与交互；复合读者包离线完整运行。 |
| **基准 3 · 未经优译外部原稿** | 1 份外部 AI 自然生成的 22 页长稿（**不做预先优译**） | 分三段独立量化：① 原稿直开通用直编率；② 遇绕代码时 AI 一次性整理成本与软件重映射验证；③ 转正后彻底断模反复改字/调序/冷开/撤销，零 35 KB 回放膨胀。 |

---

## 九、全程必须盯死的 3 个核心成败假设（防漂移自检）

1. **可视化直编如何避免持久回放和全面逆向解析？** Stage 0A 五项原型检验了单项操作。[正式作品实测](GLX_V2_INTEGRATION.md#作品实测范围)另列来源定位覆盖率与未逐项点验的范围。
2. **内置 Agent 在续改中能否追平原生 Codex？** [G27 对照](GLX_V2_G27.md)保留实际交付、耗时、调用和用量。缓存前缀稳定性本身不能证明整件省工。
3. **跨原件联动与工作流迁移是否保住原有行为？** [集成验收](GLX_V2_INTEGRATION.md)记录迁移后的正式路径，[测试迁移清单](GLX_V2_TEST_MIGRATION.md)另列缺少等价验证的行为。
