# 2026-12-19 · Ultra 主开发窗口交接

**先做开放日未存稿的发送与接手。** 用[完整启动语](AI_NATIVE_RECURSIVE_GOAL.md#launch)开始。Ultra 亲自做这一段的设计、实现和集成。另派原生子智能体在独立副本检查助手改源后能否当场再试玩。检查旧回执只为避免覆盖、重做或重发。后续按实际结果决定次序。

## 停派边界与现场

2026-12-19 本机 16:59:10 发出停派。原指挥复核和两项在途任务均已交回。17:14:46 线程结束，服务报告 `idle`、`success`、`next=[]`，未新增任务，未决实发列表为空。产品开发仍未完成。最后的产品代码提交为 `ef2f3777d`，已推送 `origin/main`。随后为本次方案与交接文档提交。

- 外部工作目录为 `D:\IndependentTrials\langgraph-codex-20261219-01`。相对该目录，`director\runs\01a28d63` 的 `STOP`、`events.jsonl`、`book.json` 和每项 `returned.json` 可回查原运行。2027、2028 是前序宿主。保留历史记录、原工作树和未合候选。不要执行旧图的 start、dispatch 或 resume，不删停派标记。果铃内部运行与编辑工作流照常保留。
- `t6 recoverCoastLayout` 和 `t7 sendSelectedSession` 未派。最后的 [c4 建议](../../output/ai-native-director/01a28d63/c4/direct/report.md)只作线索，未应用它的提案。`retryPageInTask` 没有被派出。原队列不代表有人执行或结果已通过。
- 本机 `output` 中保存实证。现有 `EXECUTION_CHECKPOINT.json` 包含本地任务进度，保留真实差异，不还原、不随便夹带提交。核对时以普通 `goal-audit` 和实物为准。最近一次提交的时间不能代替候选的受验修订。

## 首要交接 · 普通发送只交出了文字

1. 用 `output/ai-native-r09/complete-L9jkUb/workspace/index.html` 的独立副本。先承接[手改及选区证据](../../output/ai-native-continuous/01a28be4/w3/t3/accept1/report.md)。[新会话独验](../../output/ai-native-director/01a28d63/t1/accept1/report.md)已复现两次。点“星光工坊”只有同名文字。改点“东门”、发送后选西门，交回的仍是东门文字，但缺网页及可用的读取能力。看同目录 `request-1.json`、`request-2.json`、`timeline.json`。这是已合主干的结果，尚未证明 W3 候选有相同问题。
2. **先保全候选。** 外部工作目录下 `outer\runs\01a28be4\w3\t1` 中，`returned-1.json` 的 `snap` 列出基线 `e3d432aff`、工作树 `wt` 和十项实际差异。`delivery\7318e2a4-862d-4ccc-95b0-7c0f99786e38.patch` 为完整补丁。在 `ef2f3777d` 上用 `git apply --check` 确认可应用，未合入。九改一增，含新增的 `tests/integration/ordinaryToolSupply.test.ts`。不要只取普通 `git diff`，不要叠加旧 `seed.patch`。用独立副本核当前差异和实际可接续范围，原树保持原样。
3. 对照 [W3 本地独验](../../output/ai-native-continuous/01a28be4/w3/t1/accept1/report.md)。已能在首答前读到排期，两种禁改只回信，授权后一次写入并可撤销。原例 I15 卡在实发前，候选没有正式合回。新版选区、目录首问与 W3 共用 `ordinaryReply.ts`、`ExecutionEngine.ts`，由一个人负责合并与复验，避免用旧候选覆盖新改动。先确认缺的是分流、选区归属、当前稿读取能力中的哪一项。纯文字讨论、明确只改文字、权限、撤销与已有成功例继续保留。不要靠追加词表或暴露全部工具来处理。
4. 先用当前版本真实入口和隔离回放证明助手能区分发送时的同名场次并读到副标题和位置两处未存手改。随后沿同一稿走实际规则修改、保存、冷开、只交 GLX 给下一位同事续改、家庭仅凭第二次导出断网使用。外部条件未满足时仍可修本地确定性缺口。只有实际完成的步骤能签收，不把独立样件的成功拼在一起。

## 其余分支的位置

- **助手试玩与人工预览分别验。** [公开计数页独验](../../output/ai-native-director/01a28d63/t2/accept1/report.md)先发现只打开目录时助手没有文件内容或读取工具。补报入口后能改脚本，但原任务再次点击仍是 2、3，重载后才是 7、14。首问问题交上面的共享写入者。同任务复看走 `TaskHtmlPreview.ts`、`HtmlActionService.ts` 的实际消费路径，不把人手动重载当成助手通过。
- **人工预览已交付。** `t4 showSavedScriptChange` 六文件已验收并推送 `ef2f3777d`。[同版独验](../../output/ai-native-director/01a28d63/t4/accept1/report.md)确认保存被引用脚本后原标签保留 2 件并提示仍运行旧版，选择重载后为 0 → 7 → 14。导出件独立离线可用，改批量至 3 后为 0 → 3 → 6。复用这条证据，单独核对助手的消费路径。
- **海报到原表的独立分支已通过。** [t5 实证](../../output/ai-native-director/01a28d63/t5/accept1/report.md)从修订 45 的 `output/ai-native-l5/data-handoff/live.glx` 在副本中追到 `场次!B3`，21 改为 22。撤销、恢复、冷开和通知联动通过。东门按原表严格小于规则四人可报、五人候补。西门按小于等于规则两人可报。动线复点已区分两门。无真实登记。证据目录含 `live.glx`、`家长通知.docx`、`上午场.html`，勿将这份稿并入开放日连续交付的成绩。
- **PPT 与 G19。** `b8ae3fa39` 已修冷开。[调序工程独验](../../output/ai-native-director/01a28d63/t3/accept1/report.md)从修订 1 到 2，冷开及取出件均为 11、76、33，另一人续改到 11、72、33。PPTX 有跨页跳转，离线网页只证单页步骤。任务 `AI-NATIVE-UD01A28D63-W2-chartFromEmbeddedDeck` 已登记。核对 `G19.office` 因 `PptxFileEditor.tsx` 变化需要的换证范围，能复用就不重跑。
- **旧课接手。** `t6` 原料为 `output/ai-native-l5/routes/module-after.glx` 修订 53。另取副本验证能否排开被裁的人数提示、被挡记录表并保住交互。未做完的内容按用户影响排序。

## 纠偏、对照与收口

- 这是首次启用[独立纠偏](AI_NATIVE_RECURSIVE_GOAL.md#course-review)。原图的指挥回件不能算本次独立纠偏。从新窗口实际接手时开始记时。首个重要模块交回、同因再次失败或连续开发约一小时，哪个先到就派一次。重点检查哪个真实反例已交回父稿、独立对照还有何缺口、开发是否在等无关验收、是否又让模型承担软件职责。新窗口在现有任务记录里回填处置与复验结果。
- **12 月 19 日实发快照。** W3 的 I15 本次零实发。果铃 OAuth 工作区与 Codex 余量查询工作区不同，当时因无法核实剩余额度暂停。12 月 20 日起按[现行费用边界](AI_NATIVE_RECURSIVE_GOAL.md#model-scope)由独验接续，不再要求余额证明或开发工作区匹配。首败与历史请求保留，禁止反复试发或改账号绕过。
- **外部比较仍待证。** 此次外部调度记录无合格的新双组配对。按[第八章](ai-native/08-acceptance.md)同步准备。核对公开入口、同档同权、预算和版本，条件满足即由独立验收者组织陌生题首创、连续两次各改自己的稿、异类迁移。作者与开发不看封存题、后续题和盲评答案。保留原生工具、试玩和返修，费用、失败与额外帮助完整计入。裸 API 单列。不能因无关模块未完而推迟已就绪的对照。
- 按停派时的审计，G02、G09、G11、G14、G15、G16、G19、G22–G27 共 13 项未完或需要换证。其中 G19 是旧受测文件变化提示，不能直接判成功能失败。保留 J01–J06 和 LG01 的 A1-A2、I15、J06 接续承诺。历史五件原物、独占前台的中文选词、无排版组件的隔离环境、复杂作品的质量和成本按相关任务核验。参见[旧承诺与恢复边界](ai-native/10-decisions.md#goals)。
