# GLX v2 两次 GitHub Actions 失败与本地复验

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
