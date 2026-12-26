# 一次描述可编辑对象之间的关系

[对照实验](README.md) · [组合示例](../../../../creative-reference/samples/native-composition.md) · [操作说明](../../../../.agents/skills/workbench-usage/references/selection-and-editing.md)

## 选择、表达、执行

用户选中的原生对象提供定位。模型写需要改变的内容、创意和对象之间的关系。软件在已有文档事务中把这次意图变成普通组件、外框、专业数据、原生交互和回执。生成后可以单独改动每项，没有另存一棵供 AI 专用的文档树。

| 场景 | 模型知道的最少信息 | 软件做的工作 | 反例或边界 |
|---|---|---|---|
| 单纯改字 | 已有目标、替换内容 | 继续沿用 text.replace 和范围映射 | 只有文字范围权限时不能借此改整对象 |
| 改本体并加特效 | 现有锚点、专业外观和 CSS | 复用属性路径。框位置由原生布局维护 | 用源码覆盖原生正文会让普通改字变难。纹理贴合字形仍需恰当的 CSS |
| 加衬底或自绘前景 | 相对方位、需要的外扩量和视觉内容 | 独立同级、层序、几何。art 使用已有 Web 组件，装饰不拦截点击 | 自绘图案随外框变化，软件不会把任意代码逆向还原成原生字形或矢量节点 |
| 点击从提示换成结果 | 两组原生内容谁退场、谁出现 | 同一次点击中的原生退出与进入、初始隐藏、动作顺序 | 任意相交不代表要轮换。常显图例也可能和装饰叠放 |
| 接手、复制与导出 | 作者只需改原对象，必要时解除关联 | 复制重接、删除保位、撤销、展示态与离线渲染 | 自由布局的框关系不能代替 Flow 排版、数据公式或 Office 的运行时 |

### 仓库落点

文中用代码标出的旧版源码和测试路径均相对于本文所在目录。在该目录执行 `git show cf2f68dce:../../../../src/core/tools/ComponentComposeTool.ts` 可查看当时的工具定义，替换提交号后的路径可查看其他文件。

1. 工具定义（`../../../../src/core/tools/ComponentComposeTool.ts`）和[文档网关](../../../../src/core/tools/DocumentToolGateway.ts)把 `object.compose` 注册到原执行链。正文仍由既有工具负责，可在一个 batch 中先改字再组合。新建成员返回独立目标，允许后续改稿。示例图表和占位公式会标明来源。给定整对象和容器授权时可以添加同级，单独授予锚点不允许越域移动已有跟随者。写全页交互需要对应权限。
2. 相对插入（`../../../../src/core/course/composeRelativeComponents.ts`）沿用原生插入器。可创建 text、formula、shape、table、chart、input，另有 art（`../../../../src/core/course/composeArtwork.ts`）。父容器必须有可用的自由坐标。上下左右沿锚点局部轴定位，未指定宽度的上下项默认等宽。同一侧多项的 gap 均从锚点边缘算，刻意交替的两项允许共用位置。多项同侧普通重叠给诊断，绝不自动删掉作者内容。
3. 外框关系（`../../../../src/shared/contracts/component-platform/frameLink.ts`）是可选的 frameLink。每个成员引用一个同级锚点，同时保存当前可用的普通外框。按链求值，处理旋转、缩放和无效引用。文档驱动（`../../../../src/core/drivers/courseV10Operations.ts`）在同一次操作里处理跟随、显式人工移动、锁定、删除和状态投影。手工定位某个状态时，其他状态仍可跟随。复制双方重接新身份，单独复制保留当前位置。既有无关联项目仍沿原有外框编辑。
4. 原生点击规则（`../../../../src/core/course/composeReveal.ts`）不引入第二套播放器。只填 `reveal:true` 时点击才出现，`reveal:"until-click"` 的成员先显示再退出。独立的专业对象可继续用原生属性面板编辑。属性面板（`../../../../src/renderer/ui/properties/SlideNativePropertiesPanel.tsx`）仅在有关联时显示跟随类型和解除入口。
5. [首轮目录](../../../../src/core/tools/ToolCatalog.ts)对文字、对象编辑隐藏无关文件操作与工作流，保留当前目标、基础编辑和组合。单文件 project.apply 在首轮只显示相关形态，显式加载后恢复完整签名。读取 edit-content 不再自动引入全部创作工具。显式工作流和按名加载仍可用。工具可见性不扩大授权。没有接入 startAcp 的宿主不再展示不可执行的委派入口。

## 给模型的输入有多大

[测量脚本](methods/capture-tools.ps1)通过 ExecutionEngine、真实选区和本地回放 provider 捕获首轮请求，发出 text.replace。数据为 `JSON.stringify` 的 UTF-8 字节，不是 Token。[原始记录](tool-sizes.json)包含每个工具和消息的大小。

| 情景 | 工具数 | 工具定义字节 | 消息字节 |
|---|---:|---:|---:|
| 文字选区 | 29 → 15 | 46,370 → 22,610 | 9,329 → 7,653 |
| 整对象 | 31 → 17 | 59,815 → 27,149 | 9,576 → 7,684 |
| 文字选区显式指定 edit-content | 40 → 15 | 87,713 → 22,610 | 18,149 → 16,071 |

每种情景都保留 text.replace 和按需加载，工具定义分别减少 51.2%、54.6%、74.2%。实验作者通过 Codex 使用本地适配器，收到各自版本的短说明。作者没有被直接喂入上表中的请求。因而不能把两组作者 Token 的变化归因于这张表。首轮仍有约 22–27 KB 工具定义，尤其是仅需改字时，仍有进一步收窄的空间。

## 复核方法

- 测试日志（`methods/tests.log` 未入库）覆盖 16 个文件，135 项通过，含网关（`../../../../tests/unit/composeGateway.test.ts`）、非文字锚点与表格（`../../../../tests/unit/composeRelativeComponents.test.ts`）、点击运行时（`../../../../tests/unit/composeReveal.test.ts`）、外框生命周期（`../../../../tests/unit/frameLinkLifecycle.test.ts`）、复制（`../../../../tests/unit/frameLinkCopy.test.ts`）、属性面板（`../../../../tests/unit/frameLinkInspector.test.tsx`）和[工具披露](../../../../tests/integration/focusedToolDisclosure.test.ts)。同时运行主工程与 Electron TypeScript、合同和能力清单一致性检查。属性面板为组件环境验证，未做桌面整窗鼠标拖动走查。
- 扩大到既有定向测试时，发现本轮前的 MCP 断言期待未规范化的 schema 和常驻 GLX 专业工具，另两项旧诊断断言要求对错误参数额外读稿。已按现有公开契约改为校验真实载入签名、具体错误字段和局部修正。宿主实际缺少 startAcp 时仍列出委派能力的问题已修正，并加有无该路由的测试。
- 四组作者的版本脚本为各目录 source 下的 first-N.txt 和 final-N.txt。[共同用法](evidence/quartz/source/run.md)和[新用法](evidence/cobalt/source/run.md)保留当时说明，包括有缺陷的 mount 示例。复用时须返回 update 和 dispose。工具输入、输出和每版耗时见各自 calls.jsonl。作者签名、请求数及累计用量取自本地会话计量事件，[提取脚本](meter/usage.py)仅在原会话环境可重算。未归档私人会话上下文。
- [创作适配器](methods/lab.cjs)以正式文档服务和工具网关操作，在统一初始稿上执行，每次成功后用 GLX 驱动序列化。改前代码用实验开始时的本地工作树副本和原 dist-player，改后按当前编译入口单独打包。基线含当时的未提交成果，仅凭 Git 提交号无法完整还原。适配器只负责方法验证，未通过工作台内置 OAuth 或真实 ACP 请求模型。
- [改稿脚本](methods/reedit/run.ts)在新副本上从文件打开、改名、加宽加高、正式保存、两次撤销重做，再用新的宿主打开副本并单改注解后撤销。所有副本用同一新版编辑宿主，测的是新软件接手新旧作品。[演示脚本](methods/render/run.ts)按文件重建播放器与演示，使用 Chromium 离线模式点击标题中心并记录真实命中、页面对象与请求，同时解包导出的 PPTX。没有对任意屏幕尺寸、连续播放、其他字体或 Office 宿主作推断。
- 直接看证据无需构建。每组目录有 original.glx、changed.glx、play.html、三张 PNG、render.json、reedit.json、resized.json 和 partial.pptx。需要复跑时使用仓库根目录下独立的 output 子目录，将 methods 内容按原相对层级放入其中。reedit/run.ts 的参数为输入 GLX 和全新输出目录，render/run.ts 依次接收 GLX、全新输出目录、源码根目录和对象名“标题”。用 node --import tsx 运行，勿覆盖原始证据。

全仓 `goal-audit` 在 G09.professional-canvas 报告 PptxFileEditor.tsx 与历史受测版本不一致。该文件与本轮开工快照相同。未改动旧验收记录，未将本轮定向通过视作全仓通过。

## 还不能推出的结论

当前新能力覆盖 GLX 的自由布局。图表、形状、表格已有非文字用例，工程间剪贴已验证。没有给 Word、PowerPoint、Excel、Vite 或游戏工程添加一套平行数据结构，也没有宣称这些宿主均已支持跟随。迁移时先确认该宿主怎样保存对象身份、表达局部几何与交互，能否从原生编辑器改回去。对于没有定位能力的连续正文，保留其原生排版。对于无法表达点击的目标格式，应明确展示导出差异。
