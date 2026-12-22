# GLX v2 GitHub Actions 失败与复验

**Stage 1 的 863 项失败中，829 项在 0B 已有同文件、同题名的失败记录。两轮共同失败的文件有 296 个，合并去重后有 351 个。** 另 34 项在 0B 没有相同失败记录，其中 17 项所在文件根本未进入 0B 的测试范围。两轮都没有给出一份改造前、同范围、全部通过的对照，无法由此确定新增产品回归的数量。

## 远端运行

两轮的 `test` 作业在 Linux 上按各自提交差异选取输入，执行第 12 步 `Run affected product tests` 中的 `vitest related --run`。两轮的 Player、Renderer、Electron 构建步骤均通过。以下数字可在各作业原始日志搜索 `Test Files`、`Failed Suites` 和 `Unhandled Errors` 核对。

| 运行与提交范围 | 测试文件通过 / 失败 / 跳过 | 用例通过 / 失败 / 跳过 | 另报套件失败 | 未处理异常 |
| --- | ---: | ---: | ---: | ---: |
| [0B](https://github.com/ghostairship-debug/ittoedu/actions/runs/50866736842) · [测试日志](https://github.com/ghostairship-debug/ittoedu/actions/runs/50866736842/job/157003004368) · `925535889 → 0bc3481cd` | 951 / 332 / 11 | 6,559 / 888 / 36 | 4 | 14 |
| [Stage 1](https://github.com/ghostairship-debug/ittoedu/actions/runs/50872801851) · [测试日志](https://github.com/ghostairship-debug/ittoedu/actions/runs/50872801851/job/157024076564) · `0bc3481cd → bc5cecf78` | 889 / 315 / 11 | 6,181 / 863 / 42 | 5 | 14 |

套件初始化失败计入失败文件。未执行的用例、未处理异常都不能再累加到失败用例数。两轮的类型检查和独立验证也都失败。

- [0B 类型检查](https://github.com/ghostairship-debug/ittoedu/actions/runs/50866736842/job/157003003914)和 [Stage 1 类型检查](https://github.com/ghostairship-debug/ittoedu/actions/runs/50872801851/job/157024076604)均报 `pptxMaterialDiagram.spec.ts(37,27) TS2339`。仅检查 `sections` 无法保证结果包含 `nextCursor`。[当前用例](../../tests/e2e/pptxMaterialDiagram.spec.ts#L36)先排除媒体分支再读图像分页游标。
- [0B 独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50866736842/job/157003004026)和 [Stage 1 独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50872801851/job/157024076492)均为 `NI08: unverified`。日志明确要求对工作流、Vitest 配置、依赖清单及相关验证输入做独立审批。本文没有该审批已完成的证据。

## 哪些失败是两轮共有的

| 按测试文件路径对照 | 文件数 | 0B 失败用例 | Stage 1 失败用例 |
| --- | ---: | ---: | ---: |
| 两轮均失败 | 296 | 836 | 838 |
| 仅 0B 失败，Stage 1 同文件通过 | 10 | 11 | 0 |
| 仅 0B 运行且失败 | 26 | 41 | 未运行 |
| 仅 Stage 1 失败，0B 同文件通过 | 8 | 0 | 8 |
| 仅 Stage 1 运行且失败 | 11 | 未运行 | 17 |
| 去重合计 | 351 | 888 | 863 |

296 个共同失败文件中，829 项失败用例的题名相同，另有 7 项只在 0B 失败、9 项只在 Stage 1 失败。同名只能确认此前也报错，不能证明两轮根因相同。

**Stage 1 独有的 34 条失败记录**可进一步核对。

- 上轮同文件通过的 8 项中，7 项报临时目录清理 `ENOTEMPTY`，涉及 `g20M23HtmlTextDocument`、`k0SlideLightPort`、`coreExperienceLightControls`、`coreExperienceViewLifecycle`、`g20FlowAudioPicker`、`timedR1MediaSourceIdentity`、`historyResourceOwnership`。另 1 项是 [auditAllSaveFiles](../../tests/unit/auditAllSaveFiles.test.ts#L147) 的冷启动保存证明。旧测试在第二次 `readFile` 后模拟外部修改，版本改用流式读取后次数不再可靠。现按实际读到的稿件触发，并断言注入发生、脏稿可恢复、原保存基线及外部改动均保留。
- 上轮同文件已有其他失败的 9 项均报 `ENOTEMPTY`。因此这 34 项里共有 16 项首条错误指向目录清理，无法据此判定全部业务断言已通过。
- 上轮未运行文件的 17 项中，2 项缺《票房联动》样本，1 项缺 Flow 的历史验收稿，2 项 Flow 浏览器测试超时。其余 12 项分别涉及附件请求体 3 项、性能断言 2 项、编辑器控件查询 2 项、近期工程确认、统一画布接口、创作脚本、文档驱动、历史修订各 1 项。缺少同范围前测，新增与否未知。

## 863 项按首条诊断分类

逐项取 Vitest 的首条错误，以表中先后顺序只归一类。分类说明实测症状，未追到具体产品或夹具改动的根因保持未知。

| 日志特征 | 0B | Stage 1 |
| --- | ---: | ---: |
| 明示 `unsupported-tool` 或 `invalid-tool-arguments` | 101 | 101 |
| 目录清理 `ENOTEMPTY` | 21 | 24 |
| 文件、产物或可执行程序缺失 `ENOENT` | 5 | 6 |
| 浏览器加载 `boolbase/index.js` 时缺默认导出 | 10 | 10 |
| Vitest 测试或钩子超时，以及 `TimeoutError` | 54 | 54 |
| Testing Library 元素查询失败 | 19 | 20 |
| JavaScript 类型、引用或语法错误，含页面执行 | 66 | 55 |
| 其余 `AssertionError` | 563 | 546 |
| 其他错误 | 49 | 47 |
| 合计 | 888 | 863 |

两轮各有 66 项首条诊断明确为未注册工具，分别是 `project.read` 36 项、`project.list` 25 项、`artifact.save` 和 `image.status` 各 2 项、`delegate.resume` 1 项。另有 35 项明确报工具参数或可用范围错误。未将只出现 `expected ...`、超时或普通异常的案例推定为同一原因。

**专项与套件初始化**可直接从 [Stage 1 作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50872801851/job/157024076564)搜索文件名。

- 1a–1d 分别通过 9、1、6、8 项。1e 通过 6 项，另 2 项在复制 `星河剧场 · 票房联动.glx` 时失败。1f 的 [原始启动代码](https://github.com/ghostairship-debug/ittoedu/blob/bc5cecf7883629276faad7a3b83cad39de7f22bc/tests/integration/stage1/1fHostWiringAndChromeCheck.test.ts#L13-L29)只查两个 Windows 路径，Linux 上初始化失败，2 项跳过。六个文件共 30 项通过、2 项失败、2 项跳过。
- 两轮另有相同的 4 个套件失败。一个在 Linux 启动 `electron.exe` 时缺少可执行文件，三个无法加载 `virtual:compiled-player-bundle`。可查 `creationNavigationEvidence20261111`、`g20M24DeliveryAcceptance`、`g20DocumentExportRenderer` 和 `x1MixedDelivery`。

计数时按文件汇总行中的失败数核对明细，使用相对路径、完整层级题名及同名参数用例的出现次数配对。保留 `htmlNativeProgramContract20261110` 的同名参数用例，归并同一用例随后出现的清理或钩子错误。0B 和 Stage 1 的用例明细分别有 891 和 868 行 `FAIL`，其中 3 行和 5 行是重复报错。多条用例共用错误块时，各自记录该块的诊断。两轮逐文件小计均与 Vitest 汇总相符。

## 本地 Windows 复验

以下为 2026-12-22 本机 Vitest 4.1.10 工作树记录。远端两次运行的结论仍为失败。

| 记录 | 文件通过 / 失败 / 跳过 | 用例通过 / 失败 / 跳过 | 耗时 |
| --- | ---: | ---: | ---: |
| `current.log` 第 4402–4405 行，全量 1,499 个文件 | 1,470 / 22 / 7 | 8,726 / 28 / 18 | 1,635.88 秒 |
| `again.log` 第 229–232 行，仅复验上述 22 个失败文件 | 22 / 0 / 0 | 386 / 0 / 1 | 94.25 秒 |

两份对应的 `current-details.json` 和 `again-details.json` 显示，复验文件集合与首轮失败集合完全相同。原 28 项失败中，27 项同名通过，另 1 项在 [g20M17BenchmarkClosure](../../tests/unit/g20M17BenchmarkClosure.test.ts#L324) 拆为可解析与未解析目标两个用例并均通过。复验仍跳过 `workflowIntentNative20261110` 的独立幻灯片留档重组案例。两份报告不能相加，也不能证明最终版本整套一次全绿。

本地 `current.log` 第 700、2503、3067 行分别记录保存审计 15/15、1e 8/8、1f 2/2。现有 [票房测试装配](../../tests/helpers/ticketProject.ts) 和 [浏览器定位](../../tests/helpers/launchTestChromium.ts) 可核对。MCP 往返测试首次报 `EBUSY`，位置在删除浏览器临时目录，见 `current.log` 第 3794–3795 行，复验通过见 `again.log` 第 30 行。

将本地复验结果覆盖同路径首轮结果，再对照远端用例题名及[迁移与退役清单](GLX_V2_TEST_MIGRATION.md)，得到以下追踪结果。

| 远端失败用例 | 本地同路径同题名通过 | 同路径未匹配原题名 | 原文件已退役 | 合计 |
| --- | ---: | ---: | ---: | ---: |
| 0B | 448 | 246 | 194 | 888 |
| Stage 1 | 441 | 242 | 180 | 863 |

351 个远端失败文件里，本地记录覆盖 246 个原路径，另 105 个全部列入退役清单。共同失败的 296 个文件中，216 个有本地同路径记录，80 个退役。同名通过无法保证两版断言完全相同，未匹配原题名和已退役的用例均不计作原用例通过。实际产品验收范围见[集成验收表](GLX_V2_INTEGRATION.md)。

## 正式切换后的 Linux 全量运行

提交 `3f592cf34` 的[工作流](https://github.com/ghostairship-debug/ittoedu/actions/runs/50928356887)通过了类型、合同及字体检查。[产品全量作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50928356887/job/157214572246)运行 1,563.08 秒，1,461 个文件通过、25 失败、13 跳过。用例 8,670 通过、31 失败、74 跳过。另有一个套件无法初始化和一项未捕获异常。

| 远端现象 | 失败用例数 | 复核和处理 |
| --- | ---: | --- |
| ACP 取消安装超时 | 1 | 原来只停止 POSIX 外层进程。隔离脚本复现外壳退出后子进程仍可写文件并占用管道。改用独立进程组，Windows 继续按本次进程树取消，检查未发布候选版本和移除临时安装目录。 |
| Linux 找不到 `electron.exe` | 5，另 1 个套件 | 4 个文件从已安装的 Electron 包取平台可执行文件，保留真实 Electron、Chromium 与沙箱。 |
| 移除临时目录时 `ENOTEMPTY` | 11 | 10 份测试存在未关闭的文档或冷开宿主。清理前按正式关闭路径等候恢复索引写完。 |
| 直接套用 Windows 路径、文件名、下载及任务预期 | 8 | 区分便携启动入口和大小写。非 Windows 任务准备失败后核验失败回执及不可执行。只在测试内模拟 Windows 的 Python 下载与终止进程分支。 |
| 中文竖排、嵌套文档坐标和 SVG 手势 | 3 | 用仓内中文字体及浏览器实测几何校验换列、裁剪、缩放和拖动。 |
| 5,000 条保存历史恢复、联动选区、《深蓝之下》加载超时 | 3 | 分别给真实历史恢复和 20 幕离线包完整 load 留出时间。联动等待 Excel 结果 41 和 Word 原文，再用键盘选中 40，检查选区和替换预览。未减少读写、逐幕、交互或媒体断言。 |

图表面板另有一项未捕获异常。测试现等待 React 提交结束、确认按钮恢复并卸载组件。Windows 首次单项排查中，隔离工作流保存曾间歇遇到 `EPERM`，未定位占用方，未改动生产写盘策略。之后本机同一轮复验上述 25 个文件及图表，共 26 个文件、157 项全部通过，耗时 77.15 秒。另用 Edge 跑两项 GLX 场景和保存历史共 6/6。三份类型配置和 Electron 增量构建通过。未把 Windows 的结果折算为 Linux 全量通过。

[独立验证 NI08](https://github.com/ghostairship-debug/ittoedu/actions/runs/50928356887/job/157214572233)已读到受保护的 `validation-baseline`，原始日志列出 1,296 项需独立审批的验证输入。基线维护者须审查相关改动、更新批准的基线并复验。本次未改受保护分支，也没有用产品测试代替独立审批。

## 切换后的第一次 Linux 关联复验

提交 `936293848` 的[关联作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50935611274/job/157239024126)覆盖上述 26 份文件，其中 24 份通过。全部 471 份文件中 462 通过、4 失败、5 跳过，2,783 项通过、4 项失败、8 项跳过。ACP 取消、真实 Electron、图表、保存历史和上一轮 11 项清理错误均通过。类型检查通过，[NI08](https://github.com/ghostairship-debug/ittoedu/actions/runs/50935611274/job/157239024100)仍要求独立审批，本次选择了 35 项输入。

- Linux 的只读文本框按键后选区仍为空。程序设选区在本机不能触发相同的 React 行为，双击还可能多选尾空格。改为按实际字宽拖选数字，同时查验原生选区、替换预览和改后的原件。
- 《深蓝之下》即使等待 60 秒仍未收到顶层 load，尚不能确认由哪个子资源阻塞。改按场景核验 20 幕子文档和全部图像就绪、187 个对象和 9 个反馈对象、嵌套交互、视频解码起播及离页暂停，并从视频幕实点页内按钮回航线。额外检查无联网请求。
- Vite 取消后 `kill(pid, 0)` 能找到进程号，原日志没记录进程状态。Linux 回执后立即读取进程状态，只接受已消失、僵尸或死亡。运行、睡眠及未识别状态都失败。其他系统仍要求立即返回 ESRCH。
- T02 的只读技能测试退出时未关闭文档，出现同类目录清理错误。补上关闭，也关闭了工作流测试中的主宿主与冷开宿主。它们都晚于前述 Windows 覆盖保存，不能据此解释偶发的 EPERM。

这四个文件的本机相关测试均通过。另外复验了工作流的 3 个 Electron 场景、ACP 安装的取消、超限和超时。后两轮 [Neon 审查](GLX_V2_NEON_REVIEW.md#linux-全量核查后的两轮补审)结论与本次变更一起登记。此处仅报告已经收到的各轮结果，后续 Linux 结果以对应提交的 Actions 回执为准。

## 第二次 Linux 关联复验

提交 `cb4074235` 的[关联作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50938402395/job/157248304985)中，237 个文件通过、1 失败、5 跳过，1,920 项通过、1 失败、8 跳过。联动、T02、Vite 停止、ACP 取消及两项新增错误原因测试均通过。类型检查通过。[NI08](https://github.com/ghostairship-debug/ittoedu/actions/runs/50938402395/job/157248305069)列出 8 个需独立审批的输入。每次选择的范围不同，前轮的清单不会因此自动获批。

余下一项是《深蓝之下》，Linux 无头 Edge 中达到用例总时限，日志无法区分卡在渲染、交互还是退出。继续使用同一作品、断网和原交互断言，在 Linux CI 现有的 Xvfb 中启动桌面 Edge，并记录编译、解析、场景、交互、解码等耗时。本机 Windows Edge 159.0.4402.72 解析完成在第 9.00 秒，20 幕交互结束在第 12.87 秒。以上时间均自该测试开始计算。

[Linux 桌面 Edge 的后续记录](https://github.com/ghostairship-debug/ittoedu/actions/runs/50940456788/job/157255295398)显示 `dca1c2d48` 编译完成用时 9.32 秒，主文档解析在第 12.52 秒完成，随后在子文档和图片的首次就绪检查未能返回，到总时限仍无脚本错误。这与 Windows 相同版本 Edge 的结果不同。H.264 场景继续使用完整离线包和同一组断言，在已安装正式 Chrome 的 Linux 机器上优先选择与本机一致的 Chrome，仍可通过 `GUOLING_TEST_BROWSER_CHANNEL=msedge` 指定 Edge。选择另一浏览器的结果不计作 Linux Edge 通过。

## 无硬件加速时的离线读者

[Chrome 对照作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50941511252/job/157258812858)中，`0dd0961ff` 的 Linux Chrome 159 也停在主文档解析之后。浏览器收到了 75 次框架导航，Windows 硬件加速下记录到 81 次。另有一项 HTML 剪贴板测试在重做后复用旧选框，已改为等待新选框、当前输入框的完整原文选区和格式工具可用。Windows 常规及延迟回执复验均通过。

在 Windows Chrome 使用 `--disable-gpu --disable-accelerated-2d-canvas` 后，同一个离线包也在 120 秒超时。后台 20 幕中有多层动画画布。仅在诊断副本中阻止隐藏幕动画，2.12 秒即可加载和跳转。直接把 `content-visibility:hidden` 放在整幕上会让其余 19 幕的画布初始化为 0×0。改为仅作用于隐藏幕或隐藏块的 iframe 后，20 幕均为 1600×900，加载和跳转耗时 2.07 秒。正式修复保留原动画及作者脚本，只在[合成读者外层样式](../../src/core/delivery/index.ts)控制隐藏的 iframe。

[2c](../../tests/integration/stage2/2cBenchmark2BlueDescent.test.ts)恢复等待完整 load，固定使用软件渲染，逐幕检查画布尺寸。CI 恢复无头 Edge。Windows 软件渲染下从编译到完成交互，Chrome 13.87 秒、Edge 14.13 秒。Edge 中 2a、2c 和正式交付合计 23 项通过。以上秒数包含生成工程与编译，不能当作单独的网页加载时间。

更新 Electron 构建后，[桌面完整基准](../../tests/e2e/glxStage3Blue.spec.ts)在 Windows 再次通过，用时 1.9 分钟。实走桌面编辑、保存、冷开、独立网页交付、断网导航和真实视频播放。

[恢复无头 Edge 后的 Linux 作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50944056793/job/157267311950)在 `08c6de246` 共通过 2,326 项用例，含《深蓝之下》两项及 HTML 剪贴板。读者编译于第 22.14 秒完成、完整加载在第 28.55 秒、导航完成于第 47.99 秒。另 8 项跳过，唯一失败是 `htmlDocumentExport` 退出时移除仍在写入的日志目录。补上与其他用例相同的宿主关闭步骤后，本机该文件 8/8 通过。

逐文件对照从 `3f592cf34` 到 `08c6de246` 的六轮 Linux 作业。出现过失败或未捕获异常的 30 个文件中，除上述 HTML 导出测试外，其他 29 个文件均已有后续 Linux 通过记录。[独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50944056793/job/157267311962)没有放行，不能把多次关联复验合称为一次全量通过。

[第七轮 Linux 关联作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50946491416/job/157275389723)在 `9fc3cde56` 已通过，含 HTML 导出 8/8。至此上述 30 个文件均有后续 Linux 通过记录。[独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50946491416/job/157275389533)对本轮选中的 7 个输入仍缺独立审批。历史输入的审批范围另计。

## Windows 整仓复验

在 `9fc3cde56` 运行 Vitest，1,491 个文件通过、3 失败、7 跳过。用例 8,772 通过、4 失败、18 跳过。四个失败项的证据如下。

- [计数器](../../tests/unit/architectureFlowAttachment20261024.test.ts)移动后读到 0，日志未记录首次点击结果。延迟注册程序处理函数 1,200 毫秒后重现，原点击时处理函数尚未安装。现等待函数就绪，只点击一次，返回编辑和移动前分别核对计数为 1。保留移动、历史、依赖改变和重开的全部断言，常规和延迟注册两种验证均通过。
- [关闭取消](../../tests/unit/documentFileSession.test.ts)和[增量历史](../../tests/unit/documentIncrementalHistory20261022.test.ts)有三项在清理时出现 `ENOTEMPTY`。两处残留绑定索引文件，另一处事后已空。现在退出时关闭热、冷宿主并等待各自的延迟索引任务完成，再释放测试目录。两文件 36/36 通过。
- 另行运行的桌面独立副本用例，在两次应用启动共用 60 秒的总时限下，第二次打开前超时。首个应用启动占 14.64 秒。给双进程完整流程 120 秒，保留交互与冷开断言，复验耗时 58.5 秒。
- [空白创建并立即编辑](../../tests/integration/stage0b/0b3OfficeMountAndBlankTransition.test.ts)在并行运行时 5.15 秒失败。相同断言在负载下耗时 6.21 秒通过，按该文件其他跨宿主测试使用 15 秒时限。与浏览器保护用例一同运行，22/22 通过。

整仓运行期间，编辑器和交付的产品代码与测试有先后变动。该次运行出现的列表、嵌套输入框失败均另用新进程复验，不能把运行中的不同版本合并计为同一提交的整仓通过。

在固定提交 [07cc843b3](https://github.com/ghostairship-debug/ittoedu/commit/07cc843b32293475c4e5601d99395daff666a6e7) 重新执行 Windows 全仓 Vitest，4 个进程耗时 1,013.51 秒。**1,495 个文件通过、7 个跳过，8,794 项通过、0 失败、18 项跳过。** 启动和结束提交相同，运行期间未改动测试或产品源码。18 个跳过项含真实计算、外接服务、历史格式导入等，不计通过。本机逐文件计数和跳过明细保存在 `D:\Guoling-Acceptance\glx-v2-windows-20261222\07cc843b3.json`。

第十四轮审查提出的两处改动在该次整仓之后另行合入。修正后，相关列表和编辑器 43/43、桌面组合用例 1/1、三份 TypeScript 通过。没有将新增两条断言计入上面的整仓数字。

## 统一编辑与读者交互的 Linux 复验

[07cc843b3 的产品作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50954618245/job/157302403815)通过 5,482 项、跳过 28 项。唯一失败来自 [g20ObservedFileCommit](../../tests/integration/g20ObservedFileCommit.test.ts) 清除日志目录时的 `ENOTEMPTY`。现与其他文件一样，先关测试文档、等索引写完再删目录。保留人工改稿冲突及非重叠合并断言，Windows 4/4 通过。

[试算图表](../../tests/unit/refreshTrialFigure.test.ts) 5 项虽过，两次测试过早关闭网页，导致排队中的图表刷新访问已销毁的文档。现在确认图表显示 80.0% 和 68.3% 后再关闭，本机 5/5 通过且无该异常。[独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50954618245/job/157302403870)另列 69 项待审输入，只有 3 项由本次提交直接修改，其余为相对受保护基线的差异。

[a1b147b87 的产品作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50958028251/job/157313715780)覆盖 909 个文件。上述两份文件分别为 4/4、5/5，试算图表没有再报错。新增的两条列表覆盖反例连同已有用例 42/42 通过。总计 5,374 项通过、28 项跳过、4 项失败。[独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50958028251/job/157313715687)对本轮所选输入另列 8 项待审。

这次出现失败的四个文件在上一轮均通过。按失败位置检查得出以下结果。

- Markdown 资源随文件移动和多标签页两例在结束后删除临时目录时出现 `ENOTEMPTY`。同样等文档宿主关闭后才删除目录，两份文件在 Windows 共 7/7 通过。
- [选择图片](../../tests/unit/htmlImageResults.test.tsx)在搜索框已显示、缩略图组件尚未开始读取时，检查到的读取次数为 0。改为确认首屏四张缩略图和筛选出的旧图已经显示，再检查准确读取次数、原图选择和切换工作区立即撤去旧图片。Windows 6/6 通过。
- [真按键剪切粘贴](../../tests/integration/htmlSelectionShortcutsBrowser20261025.test.ts)在连续粘贴后未得到第二条撤销记录。Linux 原始日志不足以区分原因。Windows 将剪切后的字段定位回执延迟 1.25 秒，可复现原先 1 秒检查失败。另在剪切写入期间改变窗口大小，即使等 5 秒也不会提交第二次写入。两种情形分别处理，保留真实连续按键，等待目标段落显示后逐字符校验，再核对主进程撤销深度。桌面控制器已修正同一字段重新测量后丢失版本绑定的问题。常规、延迟定位、嵌套页面样式写入时调整窗口三种浏览器运行均通过。另有控制器、拖动和 HTML 轻编辑专项 50/50 通过。

[0d6b77056 产品作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50961596666/job/157325375153)通过 239 项、失败 2 项。上轮两份目录清理与缩略图分别 5/5、2/2、6/6。剪切粘贴的首段通过，在嵌套页等待第二段文字失败。另一个失败来自工作区树的定位用例。该处先显示展开与选中，待路径解析后才报告工作范围并滚动。用例现等后两项完成再核对参数，保留前面的选中和展开检查。[独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50961596666/job/157325375487)列出当次范围的 15 个输入。

嵌套预览旧批次盖过新版本定位的问题，在浏览器隔离重现。解决方式和其他回执次序见[窗口变化后剪切与粘贴](GLX_V2_NEON_REVIEW.md#窗口变化后剪切与粘贴)。包含工作区树的 6 个文件 Windows 85/85，三份 TypeScript 配置通过。

[4a42ea865 的 Linux 产品作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50963127041/job/157330394963)通过，关联范围 286 个文件通过、4 跳过，2,046 项通过、7 跳过。包含工作区树 15/15、HTML 交互协议 26/26 和真实按键剪切粘贴 1/1。[类型检查](https://github.com/ghostairship-debug/ittoedu/actions/runs/50963127041/job/157330394991)也通过。[NI08](https://github.com/ghostairship-debug/ittoedu/actions/runs/50963127041/job/157330395205)列出 26 个输入，其中 2 个由本次提交更改。历次所选范围不同，数量变化不代表历史输入已获批准。

[ffb40d4e0 的产品作业](https://github.com/ghostairship-debug/ittoedu/actions/runs/50965103571/job/157337014471)在修正旧定位异常和换段粘贴后通过 231/231，[类型检查](https://github.com/ghostairship-debug/ittoedu/actions/runs/50965103571/job/157337014403)通过。[NI08 独立验证](https://github.com/ghostairship-debug/ittoedu/actions/runs/50965103571/job/157337014424)仍未通过。本次列出 13 个相对受保护基线有差异的输入，其中 1 个由本次提交修改。仍需独立维护者审核验证输入，批准后更新受保护基线并复验。

## 独立验证只审批核心标准

[59554b567](https://github.com/ghostairship-debug/ittoedu/actions/runs/50967856362) 的类型检查与产品测试 112/112 通过。旧基线的 NI08 另列 15 个验证输入，当次提交没有改过其中任何一个。旧程序把随产品变化的测试和依赖都当作验收标准，正常迭代也会反复要求人工审批。

按本次授权，独立审核只覆盖三组核心行为及执行它们的程序。[文档会话](../../tests/unit/g20DocumentSession.test.ts)验证保存、恢复和历史，[同名段落定点编辑](../../tests/integration/g20MarkdownRepeatedSelection.test.ts)验证目标与换行，[GLX 事务](../../tests/integration/stage1/1jGlxTransactions.test.ts)验证冲突、失败回滚、撤销与保存冷开。执行入口、检查器、导入边界、Vitest 配置和公共测试初始化仍受保护。普通单元及集成测试随产品作业运行。产品作业继续按实际改动运行关联测试或整仓测试，独立作业不再维护一份普通测试路径表。普通测试和依赖清单不再要求逐文件审批。独立工具与候选产品按各自的锁文件安装，依赖变化仍会使旧的复用证据失效。

未参与实现的审查者核对了三组断言、检查器、导入边界、工作流和独立运行环境。拟用于受保护分支的独立快照 `4bcd247c4` 相对 `e2260ab54` 只更新上述文件中有差异的 8 份，包含执行环境的两份 npm 清单。未把整条主线复制为可信版本。本机独立安装并通过目录联接调用后，三组行为 25 项通过，导入边界扫描 1,204 份源文件、6,640 条引用，未报告违规。[检查器专项](../../tests/unit/ni08TrustedValidation.test.ts)与工作流专项共 17 项通过，覆盖普通测试改名、候选专有依赖导入、删改核心断言、替换检查器和实际跳过用例。
