# 第五轮实现及证据

[回到结论和作品](README.md) · [对照页](对照.html) · [实验时的按需用法](../../../../output/q17/rollback/experiment/.agents/skills/workbench-usage/references/selection-and-editing.md) · [换题材时的构思](visual-transfer.md)

> 2026-12-14 归档说明：第五轮实现已从主工作区撤回。下文为实验时的源码路径和验证结果。复查请用本机 [回滚清单](../../../../output/q17/rollback/files.json) 对照同目录 experiment 下的实验版文件，勿把本文当作当前能力说明。

## 谁决定什么

作者决定视觉中心是什么、该借用什么、什么必须亲自绘制、内容怎样变化。软件掌管可复用数据、图层装配、真实字形测量、状态差异、目标与提交。没有引入按题材选样式的分类器，也没有把视觉得分变成保存条件。

| 实际场景 | 模型提供 | 软件执行 | 已知边界 |
|---|---|---|---|
| 主体跨越整页，标题继续改 | 自绘 SVG 或 HTML，指定 canvas | 读实际根页画幅，插入独立置底、点击穿透的 Web 画层 | 仅自由幻灯片。跟随锚点的衬底用 behind，canvas 不随标题改框 |
| 图案像油墨一样进入文字或底板 | 透明图元、单元尺寸、底色或渐变和希望的裁剪 | 编码纹理、生成 CSS、处理遮挡的原生底色及已有样式，保存为已有组件属性 | 不能逆向提取任意截图的几何结构。显式指定实色填充可能遮住效果 |
| 跨工程借材质 | 已观察原生对象的句柄，指定 paint | 读取只读来源，按目标文字或普通外框转换裁剪，消除旧样式冲突 | 转移内联材质，不复制正文、版式和行为，不建立实时双向数据绑定。外部依赖无法自足时给诊断 |
| 改字、加独立装饰、替换提示 | 已有锚点、可选 text、局部增量和显隐关系 | 复用文字范围映射、样式、相对外框、规则和一次撤销 | 不代替用户决定正文。普通改字仍直接 text.replace |
| 点击后看稿 | 需要看的对象和动作 | 捕获真实渲染，给交叠文字、位置及同页点击产生的短文字差异 | 只在确有证据时回传。Canvas/图片内部的文字和非文字遮挡仍需看实图 |

实际入口为 [ComponentComposeTool.ts](../../../../output/q17/rollback/experiment/src/core/tools/ComponentComposeTool.ts)、[DocumentToolGateway.ts](../../../../output/q17/rollback/experiment/src/core/tools/DocumentToolGateway.ts)、[画层放置](../../../../output/q17/rollback/experiment/src/core/course/composeArtwork.ts)、[纹理生成](../../../../output/q17/rollback/experiment/src/core/tools/composePaint.ts)、[跨工程转移](../../../../output/q17/rollback/experiment/src/core/tools/courseInstanceEdits.ts)和[样式投影](../../../../output/q17/rollback/experiment/src/shared/componentPaintStyle.ts)。操作仍经原文档事务和权限检查。组授权不能向整页写入背景，部分选中文字不会因为组合样式而丢掉范围。

## 三项设计选择的反例

1. **看见形状并不等于理解内容。** 实验里文字准确性失误与可见行碰撞同时发生。只指出叠字，模型会修叠字，仍可能保留不该出现的文案。现在在组合中可一次指定 text；对已有完整对象加层且未指定正文，网关回报当前正文短摘录。若手动设置绝对外框移除了跟随关系，明确回报解绑。原文未变时保留混合格式。这些回执在四稿冻结后加入，不能逆算为作者已读。
2. **文本框相交不代表字压字。** 两份跨题材原型最初触发四条误报。实际逐对象显隐后比对可见像素，《褶皱》相距 26、24 行，《回声》相距 84、87 行。改为按 DOM Range、实际字体测量和可见裁剪计算局部墨迹，在这两件上均为零。上轮真实叠字样本仍检出 10.3 CSS px，对照画面实交约 10 像素。[褶皱](probe/ink-strata.json) · [回声](probe/ink-echo.json) · [真实压字](probe/ink-wheat.json)。验证脚本才做显隐差分，产品不会反复改动文档截图。无法可靠估算字形时仍使用保守范围。
3. **两张实图可能被模型读成同一张。** 新的同页点击回执 visibleTextChange 在已有采样中比较新增与消失的可见文字，每侧最多三条、每条 48 字，排除编辑区与输入控件。未报告不证明画面没变。重叠项可在 quickFacts.issues 和多步检查中看到。探针、交互采样和压缩回执分别见 [visualCompositionProbe.ts](../../../../output/q17/rollback/experiment/src/shared/visualCompositionProbe.ts)、[HtmlActionDesktopPort.ts](../../../../output/q17/rollback/experiment/src/main/workbench/observation/HtmlActionDesktopPort.ts)、[HtmlActionService.ts](../../../../output/q17/rollback/experiment/src/main/workbench/observation/HtmlActionService.ts)、[modelToolResult.ts](../../../../output/q17/rollback/experiment/src/core/tools/modelToolResult.ts)。核心变化靠浏览器测量，不新增模型请求。正式集成测试使用真实 Chromium 和播放器，用 Playwright 适配 Electron 通信。未做整窗桌面验收。

## 软件提供给模型的第一屏

[原始测量](methods/descriptor.json) · [回放脚本](methods/capture-tools.ps1) · [按需披露](../../../../output/q17/rollback/experiment/src/core/tools/ToolCatalog.ts)。本地 ExecutionEngine 选区请求，使用模拟 provider 只做一次改字，统计工具数组 JSON 的 UTF-8 字节。消息正文与实际模型会话另计。

| 情况 | 开工前 | 接入新能力后 | 最终 | 数量 |
|---|---:|---:|---:|---:|
| 文字选区 | 22,610 | 23,901 | 21,452 | 15 |
| 文字选区显式带 edit-content | 22,610 | 23,901 | 21,452 | 15 |
| 整对象 | 27,149 | 28,440 | 25,991 | 17 |

最终版本只在精确文字和局部对象任务中省去新增专业图表和表格的数据签名。其他类型仍可直接使用，本体是图表时仍能改其外观。按名载入 object.compose 会恢复完整定义，原解析器、执行与授权不变。常用入口没有装入参考库。上表不能用于声称真实模型的 Token 降幅。

## 实验时间线和复核

- 本轮基线是 2026-12-14 开工前、含未提交工作的源码快照，位于本机 `output/q17/base`。HEAD 为 `e2e65ee50`，单凭 HEAD 不能还原。实验运行壳为 [lab.cjs](methods/lab.cjs)，[渲染](methods/render/run.ts)按两组各自源码编译。[改稿检查](methods/reedit/run.ts)统一使用新版宿主。作者的实际输入和原始结果在各件 source 下。未存储私有对话。模型计量使用 [usage.py](meter/usage.py) 与该机器上的会话头和用量事件。
- 主实验新版先使用 canvas、paint 和可见行交叠提示。作者没有使用内置模型的 OAuth 或 ACP，收到的是短用法说明和运行壳输出。正式看稿的同页文字差异另经宿主集成测试。诊断无名规则时改为显示规则 ID，未改播放器的取消或重复绑定语义。后加的可选正文、最终回执、墨迹收紧及首轮披露优化没有重新计入主实验。
- [追加接手](methods/revision.cjs)以同一份 flint/final.glx 为底稿，参考工程只读。新版正文、材质可复用。旧版两次参数错误，新版一次。新版首次有效稿取 attempts/first-2，不取后来覆盖的 first。原始脚本、调用、extra 目录均保留。两件的点击已测，改框测试只对主实验四份进行。
- [旧稿受控副本](ablation/README.md)的全图顺序由 [映射](pairs-key.json)确定，1 为原图，2 为退场版。全图票 [一](pairs/vote1.json)、[二](pairs/vote2.json)、[三](pairs/vote3.json)，局部票 [一](pairs/local1.json)、[二](pairs/local2.json)、[三](pairs/local3.json)。局部图由原截图按相同视口坐标裁出，见[复核脚本](methods/local.cjs)。两轮读图存在可证伪错误，不能替代程序行为证据。
- 打开[离线对照页](对照.html)即可检查，也可以直接下载原件。脚本为实验快照，路径以仓库下 `output/q17` 的原目录为准，不能在归档目录直接覆盖运行。复核时把方法文件放回同层级的独立输出目录，保持相对依赖。计量与归档不能据当前文件创建时间反推重试前的初稿时点。

## 验证范围

[定向套件](methods/suite.log)原有 11 文件 55 项通过，随后增加两项回归并按影响范围重测，[正文与撤销](methods/body.log)和[能力披露](methods/scope.log)都通过。去重后共 57 项。TypeScript 主工程、Electron 和能力清单检查通过。另有[对照页浏览器验证](methods/gallery.log)。全仓 goal-audit 仍停在既有 G09 PptxFileEditor.tsx 历史受测版本不符，本轮未改该文件。未打包、部署或提交。
