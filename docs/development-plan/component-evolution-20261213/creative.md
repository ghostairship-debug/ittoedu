# 让题图、设计图层和图解能换题复用

[返回总方案](README.md) · [助手如何表达关系](authoring.md) · [互通现状](../GLX_INTEROP_ASSESSMENT_20261213.md)

**建议先让作者把画好的一部分放进 GLX，下一次能直接改其中一层。** 例如把握住扶栏的手借给行李交接图，拇指在提手后、四指在前。作者能换提手、改袖色、移动整组，原图和另一页都不动。先交付可独立编辑的副本。沿用现有资产库，选定来源后的多处更新单独做。

这是视觉创作专项的研发建议。下列实证均来自既有工作，新增路径待审、待实现。

## 一幅图究竟借什么

[《松开银把手》分层原画](../../../creative-reference/samples/drawings/hands/hands.svg)在同一坐标系中画了两种姿势。[取层示例](../../../creative-reference/samples/drawings/hands/README.md)说明了手和物件的遮挡关系。

![握住时手指遮住磨痕，松开后露出反光和指尖下的间隙](../../../creative-reference/samples/drawings/hands/preview.png)

以[旧印厂轮滑夜的原始委托](../../creative-production/quality/round3/brief.md)为例，提议把下列设计做成一件可改、可播放的作品。

1. **先让观众相信总数。** 开场让四指压在银把手上，左边留给提问。第一张原生图只比两晚独立完成人数，都是 120 人到场，自由场 96 人，跟滑场 69 人。请观众先选一次。
2. **换比较对象，保留视觉线索。** 把橘栏缩成页边记号。下一张图改比同组完成率，旁边保留原始分子和分母。初穿从 6/20 到 50/100，穿过从 90/100 到 19/20。跟滑场分别高 20、5 个百分点。注明报名者自选日期，不能据此断言因果。用图解的两个分支分别展示下周初穿 80 人与穿过 40 人，按组加权后，两场预计完成 60 与 78 人。跟滑场多花 540 元，预计每多一位完成者花 30 元，低于基金上限 32 元。
3. **回到原来的弯道。** 同一景别只换成松手姿势，白线、磨痕和红灯原位，指尖与栏杆之间留一线蓝。读出小满那句“我头一趟是抓着那块亮的，后来我拿它当终点。”不为她编造一个成绩。配色、留白、比较口径和揭示顺序由作者或 AI 决定。
4. **换题后只借动作。** 在另一件作品中，从后向前取 `#closed-thumb`、新画的行李箱提手、`#closed-fingers`。下一步换成 `#open-hand`。两态按原画 960 × 540 的共同基准对齐，提手不跳，背景、地面、栏杆、旧题数据和答题状态都不带过去。也可以只借“总数与分组对照”的图表组合，另选数据和叙事。

[冻结稿回放](../../creative-production/quality/round3/implementation.md)已有 [PPTX](../../creative-production/quality/round3/components/compact.pptx)、[六页印样](../../creative-production/quality/round3/components/compact/contact.png)和[局部取手实图](../../creative-production/quality/round3/components/components/6.png)。同稿复用插画与原生表格后，紧凑请求估算从 14,917 降到 5,941 个 Token，原画制作、选材和模型实际耗时另计。这个结果支持省去重复描图，尚未验证上面的 GLX 交互或跨题改编。

## 本专项先做选层放入当前演示页

| 现有入口和断点 | 建议补的操作 |
| --- | --- |
| [设计画布](../../../src/renderer/workbench/studio/StudioDesign.tsx)已有[文字、矩形、椭圆和图片层](../../../src/renderer/workbench/studio/designBoard.ts)，可编组、[按选区修改和对齐](../../../src/renderer/workbench/studio/designLayerAi.ts)。可导出 PNG 和[带图片的设计 JSON](../../../src/renderer/workbench/studio/designArchive.ts)。助手引用拿到布局快照，里面没有原图字节。 | 先做“将所选图层放入 GLX”。从当前设计稿取选中层与相关图片，目标是指定演示页或其中的容器。文字仍可双击改，几何仍是形状，图片仍可换。选取整板才沿用板面尺寸和背景。 |
| [PPTX 创建工具](../../../src/main/workbench/execution/AgentFileService.ts#L535)已从 `svgFrom`、`sketchFrom` 读画稿。[矢量解析](../../../src/main/workbench/office/pptxVector.ts#L221)能展开本地引用、变换和曲线，结果是逐笔列表。GLX 已能[装配普通 SVG](../../../src/core/tools/ProjectFileTools.ts#L28)，也有[可编辑路径](../../../src/components/shape/data.ts)，两者之间还缺按作者所选图层建组的直接路径。 | 接着让同一操作支持选择 SVG 整图或局部。复用现有几何解析，在展开时保留组、引用出现位置和绘制顺序，再分别供 PPTX 和 GLX 使用。把能表达的路径映射到 `guoling.shape` 的 `pathGeometry`，可独立定位的标注用文字对象。无需作者给每笔命名或经 PPTX 中转。 |

**软件接手的具体工作**

- **保持一套坐标。** 由[原画布绘制逻辑](../../../src/renderer/workbench/studio/designRender.ts)核对中心旋转、翻转、裁切、透明度和前后顺序。按整组外框一次缩放，姿态切换沿用同一锚点。路径换成各自局部坐标。重复引用同一图元时，画面中每个出现位置都能单改。保留作者手定的外框和故意遮挡，仅在指定范围内做测量、对齐或避让。
- **整组移动，逐层修改。** 人工和助手共用[现有插入计划](../../../src/core/course/courseElementInsertPlan.ts)和[工程事务](../../../src/shared/contracts/component-platform/operations.ts)。软件把所需资源和实例树一起交给目标 DocumentSession，组内顺序由 [`childIds`](../../../src/shared/contracts/component-platform/project.ts#L65) 表达。一次插入一次撤销。后续只改袖色走[形状字段](../../../src/components/shape/authoring.ts)，只换文字保留组的位置与层级。落盘后脱离设计画布仍能重开。
- **按能保真的范围拆。** 复杂 SVG 蒙版、组混合或依赖底图的效果若拆开会变样，保留能独立渲染的最小整体及可改源文，其他层照常接入。若目标连整体效果也无法表达，标出具体层和缺失效果，保留原稿，作者可选用静态外观。普通 HTML、SVG、自由绘制和自定义程序照常创作，不强制转层。

## 哪些关系值得继续保留

| 需求 | 现有依据与增量 |
| --- | --- |
| 只换强调色，保留肤色与银色反光 | 现有[项目字体、颜色与 Web 主题](../../../src/shared/contracts/design-v1/theme.ts)和[原生字段批改](../../../src/core/course/courseProductivityEdits.ts#L221)可复用。先让作者在选区指定“强调”作用于哪些填充、线或系列，预览后一次写入。跨题可保留原色或映射目标主题。仅明确关联的角色才参与后续换色，手调色保留。相同色值不代表同一用途。 |
| 改一个导图分支或图解标签 | [Mermaid](../../../src/components/document-block/index.ts#L61) 继续按源文修改。要逐节点拖动、连线和巡游时，先用 [Spatial 的节点引用与关系](../../../src/core/course/courseSpatialEdits.ts#L119)及[现有连线和标签绘制](../../../src/player/componentPlatform/paintSpatialGraph.ts#L33)。作者给出父子、因果或对照关系及阅读方向，软件测字、排未定位节点，改长标签只调相邻分支，保留人工位置和交叉引用。Slide 要连线随动时再扩展端点引用，普通装饰线仍可自由画。 |
| 换数后保留图与标注 | [GLX 图表](../../../src/components/chart/data.ts)已有分类、系列、数据点身份及五类图。[表转图](../../../src/core/tools/courseInstanceEdits.ts#L151)会替换所选表对象。要并列展示且同步更新，图、表和标注应从同一份已选数据取值。作者决定分母、单位、比较轴和强调项，软件维护对应关系、同尺度、标签空间和舍入。新增图种按需要扩展[专业输出](../../../src/components/chart/output.ts)，特殊交互可沿用 Source。现成的 [PPTX 关联回存](../../creative-production/quality/round3/links/README.md)只证明该路径可保护手改。 |
| 跨作品复用与选定更新 | [现有资产工具](../../../src/core/tools/AssetSourceTools.ts#L42)可保存、检索和插入对象，按[实际依赖](../../../src/core/components/library/insert.ts)复制并重绑。现有 `asset.update` 更新组件定义。更新一幅设计的内容还需记录来源选段与上次采用值。设计 JSON 重新导入会重建 ID，不能按同名或图层序号覆盖。只在作者选择更新时对照来源、本地和上次采用值，保留本地位移与文字，双方同改处列明差异。无可靠对应时允许手选替换。 |

这些增量可各自交付。反向把 GLX 选区另存成设计副本时，先接入画布能保真的文字、矩形、椭圆和图片。题图进入讲义或空间页，沿各自阅读顺序、局部图框和世界坐标布局。题图参与判题时，需要把可见属性和答案接到同一份规则上。[三柜回放](../../creative-production/quality/round3/glx/README.md)已验证文字选项装配与离线点击，单改文字不会重算答案，自绘图层联动仍待做。

## 验收看下一次真实修改

- **V1 选层与改稿。** 从设计画布选一组带标题和图片的图层，放入已有手排内容的 GLX。移动整组、改字、换图，撤销后再做，保存并独立重开。图层、裁切、层序、位置和未选邻居都应保留。在正式离线 HTML 对照所选画面。
- **C 的 SVG 选层。** 再以手势图验证可单改前景手指、保留提手遮挡，复用后原作不变。
- **对应输出或互动实际改动后。** 在[正式播放器](../../../src/core/publish/componentPlatform/compileCoursePlayback.ts)断网打开导出的 HTML，实点两态、返回，观察指尖、反光和提手位置。交付 [PPTX](../../../src/renderer/export/componentPlatform/pptx/drawings.ts#L128) 时在 PowerPoint 改一个形状、一个图表数据点并回存，检查画面。[Flow 的 DOCX](../../../src/renderer/export/componentPlatform/document/index.ts#L201)按可映射的图表和形状交付，空间镜头及 PDF 按静态画面评估。输出限制列到对象，不从静态成品推断 GLX 编辑或网页交互已保留。
- **后续增量随做随验。** 在轮滑夜数据中将跟滑场初穿完成数从 50 改为 51，联动总数应为 70，初穿优势为 21 个百分点，另一组仍为 5。手写结论保留并提示复核。拖动一支导图，核对端点和另一支的位置。只更新选中的一处设计，确认其他副本、局部手改和原稿仍在。
