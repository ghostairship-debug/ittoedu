# 编辑回归按用户动作复核

网页在独立标签和 GLX 画布都能编辑。两边共享来源识别，提交、保存和读者交付仍走各自的文档会话。调试时先选与改动有关的一行。用户能看到的结果已经在同一实现上验证过，就沿用该证据。

| 动作 | 能揭示回退的结果 | 现役用例，路径相对 tests |
| --- | --- | --- |
| 双击动态文字、重绘或排序 | 只改变指定栏的指定记录。另一个同名项和同编号的侧栏保持原样。重绘后点击仍能打开正确详情 | [来源及重绘](../../tests/integration/nightHtmlPages20261213.test.ts)、[桌面与离线](../../tests/e2e/htmlRepeatedEditing.spec.ts)、[GLX 画布](../../tests/integration/stage3/glxSourceEditor.test.ts) |
| 拖动控件、调整框大小、旋转 | 以未拖动副本作对照。改宽后原稿照常排版，手动位移仍是固定局部像素。热区随动，默认不吸附。按住真实手柄移过角度，抬起后核对内容及一次撤销 | [自由位移](../../tests/integration/stage0a/0a2RelativeDrag.test.ts)、[八向手柄](../../tests/integration/stage3/glxInlineResize.test.ts)、[地图热区](../../tests/integration/stage3/glxCanvasRecord.test.ts)、[离线 CSS 优先级](../../tests/integration/glxLiveStyle.test.ts) |
| 选中可定位区域 | 先有虚线，点击变实线。可定位的动态读数仍能选给 AI。不可旋转时没有旋转手柄。单击不让原作品跳转 | [选中与直接编辑](../../tests/integration/stage3/glxInlineFormat.test.ts)、[局改与插入](../../tests/integration/stage3/glxContextEditing.test.ts) |
| 改程序生成的静态文字 | 同文标题和页签可各改一处。切换、排序或复用节点后只改原来那条。外部脚本覆写同文占位符时不写回占位符。改回原文，最后一条覆盖及其读取代码同时消失 | [文字来源](../../tests/unit/liveLiteral.test.ts)、[复用与移除](../../tests/unit/liveEdit.test.ts)、[外部记录](../../tests/integration/stage3/glxSourceEditor.test.ts) |
| 离线首次运行与返回 | 观察真正执行的脚本、首次切页是否少一步、输入和暂停状态、打印页完整性。单测准备时间与真实可见时间分别记录 | [离线页](../../tests/integration/stage3/glxReaderLoading.test.ts)、[打印](../../tests/integration/stage3/glxPrint.test.ts)、[进度](../../tests/integration/stage2/readerProgress.test.ts) |
| 导入连续网页、分页、撤销及恢复单项 | 只有独立内容成为多页。共享样式、表单和跨节链接不丢失。可在离线页进入第二页。恢复同文原句不撤掉分页 | [正式导入](../../tests/integration/coreExperienceHtmlImport.test.ts)、[分节桌面](../../tests/e2e/glxStage3External.spec.ts) |
| 导入脚本演示、翻到试算页、改标题并调序 | 保留同一程序。22 幕可定位，改后列表同步，重开时标题和页码正确，实际点加号后由 50% 变成 51% | [页带](../../tests/unit/glxInnerPages.test.tsx)、[影展桌面](../../tests/e2e/glxStage3External.spec.ts) |
| 选词格式、双侧绕排及窄屏 | 未选文字、同名图形和链接不变。右侧文字仍归原段，能继续编辑，图文不重叠 | [格式](../../tests/integration/stage3/glxInlineFormat.test.ts)、[正文](../../tests/integration/stage3/glxArticleLayout.test.ts) |
| 修改子页和组件 | 再次操作仍只改同一实例。能区分源文件、局部副本、组件默认值和一次调用 | [iframe](../../tests/unit/htmlFrameSourceEdit.test.ts)、[调用](../../tests/unit/jsxCallText.test.ts)、[影子树](../../tests/integration/nightHtmlPages20261213.test.ts) |
| 未存的网页模块参与离线构建 | 选择当前稿后，离线副本可见新字，交互仍有效。原文件和旧发布目录保持原样。选已有构建应读到旧稿 | [Vite 与 React](../../tests/integration/htmlFreshViteBuildExport.test.ts)、[桌面导出](../../tests/e2e/htmlProjectBuild.spec.ts) |

## 避免测试偏离实际操作

一次“改好了”要能指出点到哪段文字、写入哪个来源、切走以后哪个同名对象保持不变。首拖从无选择开始。脚本点到计算编号、点击浮条遮住的字、保存未完成就读磁盘时，先保留失败读数并核实落点与保存状态。修正探针后以相同输入复核。没找到旧控件应记为未测。只检查提交成功或选择框移动会漏掉正文未变的问题。

历史测试按行为合并到上表的现役用例。定位器、内部消息名、旧壳和旧应用菜单已经退出的断言保留在历史里。小范围修改可只跑命中的用例。跨端共享目标、原件写回和运行调度变化时，再分别核实独立网页、导入工程和交付副本。见[127 项原始基线](edit-native-1224/127项复核.csv)及[71 组重新核实和真实作品新旧对照](edit-native-1224/编辑深化复核.md)。

| 本轮新增覆盖 | 应保留的用户结果 | 现役用例 |
| --- | --- | --- |
| 映射、克隆、嵌套记录或独立 JSON 提供内容 | 编辑第二个同名项后，邻项和隐藏状态保持不变。恢复筛选仍改在原项 | [映射](../../tests/unit/mappedTextRecords.test.ts)、[克隆](../../tests/unit/clonedTextRecords.test.ts)、[JSON](../../tests/unit/jsonTextRecords.test.ts)、[模板传参](../../tests/unit/liveTemplateArguments.test.ts) |
| 按钮状态切换、固定面板、旋转装饰 | 修改仅限一次出现的实例，重绘后文案保留，读数继续变化。局部装饰不能遮掉整页命中 | [写入来源](../../tests/unit/observedText.test.ts)、[实例](../../tests/unit/liveEdit.test.ts)、[点击位置](../../tests/unit/visiblePaintHit20261022.test.ts)、[已编译标题](../../tests/unit/compiledTextField.test.ts) |
| 第三方导入、资源不全、显示和保存 | 还能编辑已有内容，明确指出缺图。表格和脚本读取一致，撤销不丢相邻修改 | [缺图](../../tests/integration/glxPartialMediaPreview.test.ts)、[表格](../../tests/integration/readerWorkbookEdit.test.ts)、[历史](../../tests/integration/stage3/liveCaptionHistory.test.ts) |

迁移旧用例时，把目标对象、实际手势、观察结果和应保持不变的相邻内容放到最近的现役场景里。旧版要求的产物格式已经退出时，保留作品行为。改变产品默认值时分开验证默认路径和用户主动开启的路径。例如显式编排的页面沿用作者导航，自动拆开的独立网页需要提供到达后页的方式。

替换定位器时仍要点到用户操作的按钮或原文。桌面测试需要等待跨帧命中就绪时，可观察悬停状态后再点一次。不要为了等待界面重试提交或重复触发作品中的动作。重开要使用新进程或独立文档宿主，离线交互要在交付副本上操作。

## 按改动选择验证

源码定位和边界先用 Vitest 的单文件或用例过滤。只有指针、菜单、跨进程保存、构建或交付这样的集成行为需要对应的浏览器或桌面用例。在独立构建目录执行下面的例子，测试输出使用本机分配的临时目录。

```powershell
node node_modules/vitest/vitest.mjs run tests/unit/observedText.test.ts
node scripts/prepare-source-launch.mjs renderer electron
node node_modules/@playwright/test/cli.js test glxStage3External.spec.ts -g '从画布页带|连续 HTML 分节拆页' --workers=1 --output "$scratch/desktop"
```

上面各行可以单独选择。已有构建与当前修改一致时可复用。没有新增启动、热更新或提交钩子。
