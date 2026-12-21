# GLX v2 交叉审查

采用本机 Antigravity CLI 的 `gemini-4-neon-xhigh` 和 `--effort xhigh`。第一次无交互命令被权限拦截，回执为空，未计有效审查。随后向独立会话直接提供相关源代码，在本机核对上游调用、反例和修复。Neon 看到的是相应文件片段，未接触个人工程、订阅凭据或整仓历史。下列结论按实际产品路径记录。

## 工程并发与会话回执

- **确认并修复旧版删除。** 页面和区块引用的正文单独保存在工程文件中。用户刚改正文，旧版删除请求仍可能移除对应页面或摆放，导致读者看不到手改。底层原件仍在。新增用例从正式网关建页和区块、改原件、发旧版删除，修复前三条均返回成功。现在 [projectEdit.ts](../../src/core/v2/projectEdit.ts) 比对删页涉及的页正文、子区块原件，删块也比对自身原件。[1j](../../tests/integration/stage1/1jGlxTransactions.test.ts) 验证三种旧删除均拒绝、版本及撤销深度不变，修改别页标题后仍能正常删除。与 1c 合跑 10/10。另以[实际视频挂载的 WebVTT](../../tests/integration/stage1/1iGlxInsert.test.ts)复现“人改字幕后旧请求仍删掉视频”，现也比对字幕原件，并核验冷开保留新字幕。
- **工作流携带文件时的摘要和并发假设不成立。** [workflowExecution.ts](../../src/main/workbench/execution/workflowExecution.ts) 的交付接线和组装节点把操作与文件一同计入操作标识，绑定文档、时期和修订号。[网关](../../src/core/tools/DocumentToolGateway.ts) 和[适配器](../../src/main/workbench/glx/GlxV2ProjectAdapter.ts) 传递并再次核对该版本。没有经过评审假定的无版本锁、无文件摘要调用。
- **单页合并未发现其他改动丢失。** 仅网关原件工具启用 `allowPageMerge`。[GlxSourceTools.ts](../../src/main/workbench/glx/GlxSourceTools.ts) 只改变标记的一个原件，未同批提交其他文件或布局。桌面修改、Office、受管 ACP 均不启用此选项。
- **确认并修复先报版本冲突的问题。** WAV 插入过程中编辑权限发生变化，原先先做规划，用户得到的却是位置已变的提示。另一例在会话适配器中复现停止租约被过期同页冲突遮蔽，普通网关也可能提前拒绝。[文档会话](../../src/core/documents/DocumentSession.ts) 现在先核同一操作已有回执，再按统一条件核对写入状态，最后规划修改。[新增反例](../../tests/integration/stage1/1jGlxWriteAccess.test.ts) 与 1j 合跑 6/6，普通文档相关回归 5/5。

## 受管 ACP 并发与回执

- **确认文件别名、目录与新媒体冲突时未保留提议。** 正式提交校验本来会拒绝错误的组合，问题在于工作副本没有转成可打开的冲突稿。修复前七例失败。[原件路径校验](../../src/core/v2/projectPaths.ts) 现在标出碰撞路径，[合并器](../../src/main/workbench/external/GlxWorkingCopyBridge.ts) 利用同一次校验的结果保留整批外接提议，涵盖路径大小写、Unicode、文件与目录、流式媒体同名，以及删除当前稿新引用的原件。正常格式或授权异常仍按原义上报。流式媒体保留在原稿中，恢复说明指明路径，不重复打包媒体。[真实冲突稿保存与冷开](../../tests/integration/stage1/1hAcpGlxPathConflicts.test.ts)及 1d 共 18/18 通过，下一轮仍可接手。
- **确认临时目录占用会覆盖真实结果。** 在副本释放时模拟 EBUSY，已合并、已建立恢复稿和拒绝授权均被误报为通用失败。[外接服务](../../src/main/workbench/external/ExternalMcpService.ts) 现保留原回执或错误，清理问题单独提示，日志只留运行编号及错误码。[桌面 ACP 回归](../../tests/integration/stage1/1gAcpGlxDesktop.test.ts) 4/4，保留撤销和恢复入口。

## 离线交付与清理

**确认并修复。** HTML 目标已存在导致未发布，恰逢媒体被占用，清理报错会覆盖真正的保存错误，后续文件也不再尝试清理。[交付逻辑](../../src/main/workbench/glx/GlxDelivery.ts) 保留原始失败及发布状态，[媒体导出](../../src/main/workbench/media/glxMedia.ts) 逐项清理本次创建且未被替换的文件，将清理异常另附在原错误上。发布状态未知时不撤掉配套媒体。[1h](../../tests/integration/stage1/1hGlxOfficialDelivery.test.ts) 复现 EBUSY 覆盖 EEXIST，核对用户替换的媒体、外部新增文件、未知发布和常规回滚，定向 4/4 通过。

## 运行记录

前面三份分项审查分别使用独立会话。其后按同样模型和推理档位进行两次复核。以下为本机 Antigravity 回执，不与 G27 的作者用量混算，订阅未给出逐笔费用。无结果的首次工具调用也保留。

| 范围 | 结束状态 | 秒 | 输入 | 输出（含推理） |
|---|---|---:|---:|---:|
| 首次读取请求 | 命令未授权，无结论 | 10.75 | 12,849 | 1,130 |
| 工程事务 | 返回四条 | 579.08 | 21,091 | 89,221 |
| 受管协作 | 返回三条 | 725.50 | 20,570 | 113,017 |
| 离线交付 | 返回一条 | 458.33 | 17,906 | 71,445 |
| 修复后复核 | 五组中四组无异议，另提一条反向操作假设 | 312.38 | 18,060 | 48,047 |
| 补充上下游后复核 | 反向操作前提不成立 | 62.67 | 16,377 | 9,068 |

### 对反向操作的复核

Neon 复核时假设主稿已删原件，外接副本能直接在 deck 或 canvas 中添加对该原件的引用。[原件模型](../../src/core/v2/glxDocumentModel.ts) 把目录、布局、绑定从普通文件中分离。检出不含这三份关系文件，回流也只把普通文件变更叠到当前稿，直接写入 `.guoling` 或任意大小写变体都会被拒绝。[1d](../../tests/integration/stage1/1dExternalAgentWorkingCopyMerge.test.ts) 对检出目录和两种大小写的直接写入均有断言。先前评审没有看到这些上游条件。HTML 内普通引用与工程关系文件是两种不同的数据。

补充上述代码和用例后，Neon 再次核对，确认该假设从受管工作副本不可达。本次审查的八条初始意见中六条确认并修复、两条由实际调用约束排除。修复后提出的一条新假设也已核清。这个结论只针对给定问题和已核范围。
