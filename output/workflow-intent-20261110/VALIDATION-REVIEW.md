# 独立验证结果：workflow intent，2026-11-10

## 结论与范围

本轮在同一冻结构建 `2026-11-10T05-19-15-447Z-111382399649` 上，串行完成 direct、preset、adaptive 各一个原始 CSV root，以及一个 GLX creation root。未重发模型、未替模型补写业务内容、未改变既有 CSV 质量 oracle。CSV 的 preset 证明了声明业务意图后由软件产生来源、交付与机械检查链；adaptive 交付字节合格但原图仍 partial；GLX 两个 worker 真实生产且源码进入最终成果，整体仍因作者动作和视觉问题不合格。

所有指标包含原树父子请求和失败。缓存输入、推理输出是各自总量的子集，不应相加为费用；本报告不推算货币成本。每种方式只有一个样本，不能据此推出普遍加速或节省费用。

## CSV 同任务对照

| 模式 | 原 root / workflow | 首次观察到完整同字节合格 T1 | 原 run.end | 请求数 | total tokens | cached input |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| direct | completed / 无图 | 73.535 s | 80.815 s | 8 | 144,706 | 120,704 |
| preset | completed / completed | 26.538 s | 40.299 s | 7 | 127,121 | 68,736 |
| adaptive | partial / paused | 238.748 s | 250.602 s | 22 | 441,562 | 312,192 |

T1 在三组中使用同一个持续观察器：原 CSV 字节、交付 JSON 字节、两次正式检查读取的完整内容摘要必须与通过原业务 oracle 的观察一致。它是首次观察到合格的上界；采样间隔约 500 ms，三组最大实际间隔分别为 518、515、556 ms。adaptive 的两次成功检查由原父模型在原运行内发起，在 run.end 之前完成；238.748 s 包含该原运行内的修复检查，绝非退出后的人工后验时间。

preset 由 `compileWorkflowPlan` 根据业务任务、材料路径、产物路径及原检查过程生成 6 个图节点。两个 worker 独立写产物，原封存 digest、宿主保存版本、最终 oracle 字节相连。两子 provider 实际重叠 21.383 s；快分支检查完成时慢 worker 尚有 1.446 s 未结束。观察到的 T1 比 direct 少 63.91%，总 token 少 12.15%。但未缓存输入由 21,456 增至 56,903，不能称费用更低；预设及检查过程的准备工作也不计入运行时。

adaptive 的来源冻结、产物结构检查、封存和保存成功。它自行生成的两段检查使用不可用的 `require('fs')`，均失败；随后它试图修改已经执行的 worker 身份，被正式 revise 验证拒绝。它在原父运行中以 `tools.call(file.read)` 完成了两次正确业务重算，但旧失败图节点仍在，所以原 root 为 partial，原 harness exit 1 必须保留。另有一次 file.list 空路径错误。原树四次工具错误及所有花费均计入。

冻结 harness 的自动 worker 写入字段只索引 file.write，漏掉 adaptive stock 的合法 compute.run → child artifact.save 写入。独立复核找到了该原子写入回执、原 delegation 封存 digest、父 artifact.save 及最终 oracle 的同 SHA 链。这补足观察字段，未改变原失败断言或业务判定。

完整机器证据：

- `general/independent-summary.json`
- direct：`general/direct-wk5SP7/evidence.json`，checkpoint `1794288023456-580f7c1a`
- preset：`general/preset-UP2M8l/evidence.json`，checkpoint `1794288188882-1591c76f`
- adaptive：`general/adaptive-XjbfXX/evidence.json`，checkpoint `1794288287998-d482991c`

## GLX：生产有效，整体不合格

原 root `7eea7f90-2bb8-4230-8050-2a11163b227c` completed，creation 图 completed，两个子任务均 completed/ready。原 run.end 墙钟为 1,176.974 s。全树 83 次请求（父 38，子 45），total tokens 为 5,607,381；input 为 5,581,436，cached input 为 3,678,848，output 为 25,945，reasoning 为 12,232；83/83 usage 完整，provider 错误为 0，工具错误为 13。两子 provider 请求实际重叠 174.117 s。这个样本成本很高，不能称低成本成功。

第 1 页 worker 的第一次完整源码写入及后续原记录编辑、第 2 页 worker 的第一次源码写入及父整合编辑，都能在观察器内逐条字符串重放，逐字节得到最终保存源文件。原实例 ID 也保留。因此这两个 worker 不是检查者，最终两页正文及互动确实来自独立生产。父另制作第 3 页，并补齐第 2、3 页独立原生标题和正式导航绑定。

存在一次明确的外部干预：第 1 页 worker 已通过自己的前进对象进入第 2 页，随后点第 2 页的返回按钮。该操作等待 outside-workspace 审批 299.934 s。按 root 的明确指令，通过原 execution.approve API 仅提交一次 deny；未扩 grant、未写作品、未新发 root。原 child 收到 user-denied 后报告已做和未验，正常结束；父继续整合。此等待包含在原墙钟内，不扣成所谓纯模型耗时，也不声称无人值守完成。审计为原 case 下的 `independent-approval-denial.json`。

软件交接问题与模型/内容问题分列：

- 父 project 句柄进入 child source summary，诱发 invalid-target；design 依赖把父完整 workingNote 带入子上下文，属于软件交接及隔离缺陷。
- 跨页动作的审批阻塞属于权限与预览验用边界，不能用扩大子权限遮掩。
- 最终“回到开场”文案却绑定最后一页的 scene.next，属于作者动作语义遗漏；原模型没有试点该控件。
- 第 2 页的深底黑字及双向溢出属于最终内容视觉缺陷，原模型未在交付前解决。

### 已通过的独立后验子项

后验仅复用原作品，0 模型请求、0 新提交。前 20 步完整通过：

- 三方案的成本、径流、相对现状减少量，以及 8000、5000、10000 元预算反馈正确。
- 改变预算后超预算方案仍保持选择，没有静默替换。
- 建议文本区真实填入并清空；截图可见输入文字。
- 使用本轮原生内容对象和 HTML 内容按钮完成 1→2→3→2→1，且再进入第 3 页。未用教师控制台、缩略图、隐藏导航 API 或键盘捷径。
- 三个原生独立标题及完整可编辑 HTML 源码存在。
- 明确的 owner saving/saved 回执、不同 PID 冷开、离线入口有效；三页都观察超过 2.2 s，没有出现宿主导航后备层。
- 原作者项目、全部资源及每个未压缩 ZIP 成员在失败后仍与原候选完全一致；HTML 原始 SHA 未变。后验显式保存可改变 ZIP 封装时间戳，当前 GLX SHA 与该次 owner 保存回执一致。

### 阻断整体合格的结果

1. 后验第 21 步实际点击“回到开场”，10 s 后仍在第 3 页，未到第 1 页。原 posterior exit 1 保留。
2. 第 2 页三个方案名及图标为黑色，落在深蓝/青绿卡片上，投屏显著难读。
3. 第 2 页在指定 1280×720 播放视口出现横、纵滚动条，固定尺寸 HTML 溢出。

root 与 validation 均亲自查看原代表图后，确认后两项为阻断问题。第 1 页标题位于右上、下方留白多，属于可选精修，没有混入失败条件。第 3 页正文取舍和输入清楚，仍不能消除坏控件。

GLX `overallQualified=false`、`firstQualifiedAt=null`。未把 run.end、图完成、保存成功、formalBindings 数量或前 20 步通过替代整体合格；不追加付费返修。

证据：

- 创建：`glx/glx-creation-Lw2Cgx/creation-f9dDo2/evidence.json`，checkpoint `1794288632480-0c09b8e5`
- 全树计量：同目录 `independent-summary.json`
- 最终源码与实例：同目录 `independent-author-source/summary.json`
- 后验：`glx/glx-posterior-EUufXk/posterior-tfgcJ1/evidence.json`，checkpoint `1794290085940-9705b67e`
- 方案页代表图：后验目录 `offline-step-05.png`
- 建议输入图：后验目录 `offline-step-15.png`
- 失败画面：后验目录 `failure-offline.png`
- 完整独立判定、源码保留证明及失败后字节核验：`glx/final-independent-review.json`
- 控件所属实例与源码 SHA：`glx/observed-control-provenance.json`

## 原 RunStore 冷读

额外启动新 Node 进程，调用冻结编译产物的真实 ExecutionRunStore.read，从三个原 private profile 的 workbench-v2/runs 读取 7 个原运行。7/7 的 workflow、原 callId/请求身份、工具参数及结果、usage、原终态均与运行内快照一致；adaptive partial 保留。4 个原 native job 的身份、child taskId、输出名映射、artifact 和 usage 一致。6 个最终交付 SHA 与原 oracle 及冷读得到的原写入回执相连。所有 runs 目录的 checkpoint、tail、workflow 与 content 文件在冷读前后哈希完全一致。

首轮观察脚本误将内部 taskId/expectedArtifacts 与未公开该字段的 job 投影直接比较，读完 4 个正确 run 后在该字段映射处失败；原报告、脚本和 checkpoint 保留。第二版通过 child.input.taskId 及公开 outputNames 进行正确语义映射，完整 7 个通过，没有改变任何产品状态或原判定。

通过证据为 `general/cold-store-verification-v2.json`，checkpoint `1794290291937-7dad2f21`。首轮观察器失败为 `general/cold-store-verification.json`，checkpoint `1794290173880-c84c3768`。

## 冻结边界

三组 CSV 及 GLX 创建、后验结束时的完整 runtime/source/harness 指纹均一致。GLX 后验的 prior 与 plan 哈希也未变。上述真实模型证据只证明这个冻结版本的表现。冻结于后验完成并落盘后解除；后续修复的零模型测试不能回写或冒充本次真实样本。

## 修后独立只读复核

真实试次冻结解除后，validation 对最新主树交接、权限和接口消费者逐项只读检查，未发现需阻断本地提交与同源构建的新增问题。本次复核没有再次调用模型、修改作者文件或重跑已通过测试；它不改变上面的实测结果。

- `ComponentProjectFileCoordinator.prepareTaskTargetInputs` 仅从跨任务冻结上下文剥除父运行的 `project` 选择句柄；正式 document/epoch/目标/路径与冻结材料仍保留，原父运行读取仍可获得有效句柄。rebase 继续根据正式身份和当前 grant 签发地址。
- `NativeTaskRunner` 的 isolated 简报以 goal/sharedBrief 为正文唯一副本，引用明确使用 `textSource:goal`，续接仍兼容旧 text 包装且核对原来源身份、版本和字节数。`workflowExecution` 自动投影 task.note 依赖时仅剥除 ambient workingNote.goal，原收据及显式选择保持不变。
- 来源准备与执行失败由原服务输出结构化 phase/code，workflow 据此分类 protocol/permission/business/unknown；文本信息没有变成授权或重放依据。源冻结、sealed artifact 选择、候选保存及完整 JSON 分页验证仍由原 owner 执行。
- 已知跨页文档操作在 Engine 请求审批前写入 `not-authorized`；Gateway 在实际 view.click/input dispatch 时再次核验当前页范围。原页面 grant、整份保存审批和其他任务权限不扩大。独立核对了同页准入、跨页终结以及预检后页面改变的回归断言。
- `repairWorkflowChecks` 对照原 Engine journal 和 programmatic 子调用清单，仅接受已确认失败且无已调用写入、job 或未知副作用的原检查。原 worker/save/失败收据与身份不改，新检查有新身份。replacements 属于宿主状态，原始输入不能伪造；替代检查必须真实 succeeded，skipped 不能解除原失败。状态验证、剩余任务修订、LangGraph 调度及 checkpoint 身份采用同一关系。
- 默认 general 工具投影仍提供业务 plan/repairs，creation 只在相应能力或显式展开时披露；完整图合同通过 describe graph 按需读取。执行 parser、生成工具目录、Skill、WorkflowState 和冷恢复消费者均已对应更新。本文未据元数据变短推断模型费用收益。

负责人已报告最终主树 core 7 文件 80 项通过（checkpoint `1794290557331-7ac952b1`）、main/electron/e2e 类型检查通过（`1794290556260-4a996c84`）、生成器通过（`1794290545896-46e54733`）；本节为独立源码复核，以上测试保留其原执行者和原回执身份。

G16 的 whole-result-reliability 与 qualified-cost 继续 pending。GLX 动作语义、文字对比度和视口适配三项失败均保留，整体合格仍为 false、T1 仍为 null；修后零模型证据不替代新的实际作品验收。
