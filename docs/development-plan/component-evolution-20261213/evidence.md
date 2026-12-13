# 哪些研究结果改变了方案

[返回总方案](README.md) · [实施与验证](execution.md) · [发布专项](delivery.md)

**本轮有三种证据。** 现有作品和导出物能回答今天做到了什么。源码能解释为什么在某处断开。隔离试算只回答一个技术方向能否走通。三者都不能证明拟议的新产品体验已实现。

## 先看果铃自己的结果

### 速度提升与审美差距同时存在

[同一委托四份成稿](../../creative-production/quality/round3/README.md#L13)中，Astra 使用果铃后全程从 690.2 秒到 512.0 秒，综合中位数从 95.65 到 95.20。Luna 从 233.1 秒到 146.2 秒，综合从 57.40 到 63.78，[审美分项](../../creative-production/quality/round3/README.md#L40)从 6.00 到 5.60。四位评审来自同一模型家族。单题没有证明创作上限稳定提升。累计 Token 混有缓存输入，Luna 果铃组的未缓存输入加输出还增加了 40.3%，不能推断费用更低。

由此选择两条投资线。A1 让模型省掉抄数据、补引用、反复对齐和重做的工作。V1 把已画好的姿势、视线、构图和材质局部交给下一次创作复用，为美术质量提供更好的起点。模型仍负责挑哪一层、放到哪里、如何构成新的意思。[旧稿复用实验](../../creative-production/quality/round3/implementation.md)里紧凑创建请求估算从 14,917 降至 5,941 Token，不能把这个差值当成端到端节省，也不能把原画的创作成本算成零。

### 同一播放器，两个网页为什么差很多

本轮从两份已有离线 HTML 读取内嵌脚本和 `course-data`。按 UTF-8 字节统计，未重新构建。这些是本机输出目录下的历史样本，删除输出目录后可对其他交付件用相同方法复查。

| 现有文件，相对仓库根目录 | 完整 HTML | 内嵌编译播放器 | `builtinFactories` 对象 |
| --- | ---: | ---: | ---: |
| `output/q14/fitflow/AG-replay-psCnDS/standalone.html` | 3,682,104 B | 1,233,185 B | 1,726,893 B |
| `output/q15/glx/replay-PojLoT/standalone.html` | 1,396,289 B | 1,233,185 B | 2 B，空对象 |

第一份包含形状、文字和组的工厂。形状与文字各带一份 Zod 相关代码，文字还含 KaTeX。整个工厂对象约占该 HTML 的 46.9%。[内置源码生成](../../../scripts/generate-component-builtin-sources.ts#L15)按不同入口分别打包，[发布编译](../../../src/core/publish/componentPlatform/compileCoursePlayback.ts#L54)按组件键选用和去重。两者解释了为什么能排除未用组件，却仍会重复包含公共模块。

**研发取舍。** 先确保未用的专业能力不会进入作品。确有体积收益时，用同一件带多种动态组件的作品做一次发布侧对照，只对内置实现尝试共用重复模块或压缩。保留作者可读源码和实例私有状态，不改自编程序的模块身份。验收比较最终文件、首次启动和交互。两份作品内容不同，不能把 2,285,815 字节的差额当作可节省量。也不能由某个 HTML 推算整个桌面安装包。

### 公式计算的两条路线

[独立探针](excel.md)用当前安装的 Univer 1.3.1 在浏览器隔离环境测两条公式。直接移用桌面适配器遇到 Node 模块和渲染生命周期问题，调整试验代码后两组输入能算对。独立压缩脚本约 8.72 MB，gzip 后约 1.97 MB。这里使用的 compiled-player 文件为 1,231,577 B，上表是另外两份历史交付物的内嵌脚本。测量对象不同，不能相加估算成品大小。

- 已列明的少量选项，桌面计算后只交付结果表。读者无需再开工作簿，结果可逐项回对。代价是发布前计算时间、结果表随选项增加、全部可选结果随网页公开。
- 多维组合、连续数值或作者希望读者任意改公式时，预计算可能更慢、更大，甚至改变需求。再比较随作品携带计算代码、保留独立工作簿或让原有程序直接实现已明确的专门算法。没有能满足要求的路径时说明限制，不擅自把连续输入改成几档按钮。

## 从外部实现借哪一部分

| 直接依据 | 有效的机制和代价 | 在果铃的决定 |
| --- | --- | --- |
| [微软对链接和嵌入对象的说明](https://support.microsoft.com/en-us/powerpoint/import-content-from-other-applications-into-powerpoint) | 链接依赖来源仍可访问。嵌入提高可携带性，也增加文件体积 | GLX 先保住所选片段的独立可用性。原稿需要更新时由作者显式采用。若客户需要整本原件继续编辑，单独交原格式 |
| [Excel 的依赖与重算](https://learn.microsoft.com/en-us/office/client-developer/excel/excel-recalculation)与[Univer 计算结果生效接口](https://docs.univer.ai/reference/facade/formula#fformulaoncalculationresultapplied) | 输入改变会影响多级依赖。发起计算与读取新结果有时间差。[果铃现用版本](../../../src/main/workbench/office/xlsxHeadlessCalculation.ts#L102)已有监听与等待 | 复用该计算路径，在同一任务中改输入并等结果真正写回。显式处理默认档，保留算不出的输出位置，避免模型翻译公式和另造计算器 |
| [Vega 信号](https://vega.github.io/vega/docs/signals/) | 信号值可由事件流、调用或上游值改变，图形读取当前值。任意依赖和表达式会使求值顺序更复杂 | 借用“输入改变选择，视图读取当前选择”。B 只写一个选择键，作者数据仍用持久引用。无需引入 Vega 语法或另建求值图 |
| [WordPress 区块绑定](https://developer.wordpress.org/block-editor/reference-guides/block-api/block-bindings/)与[同步区块的覆盖值读取实现](https://developer.wordpress.org/reference/functions/_block_bindings_pattern_overrides_get_value/) | 实现用区块名和属性名查局部覆盖。把可改内容与共享结构分开，命名变化会影响查找 | 沿用实例与格子 ID，明确哪些字段可换、哪些随共享定义升级。显示名和匹配到的一段文字不作跨版本身份 |
| [H5P 内容包](https://h5p.org/documentation/developers/h5p-specification)、[语义字段](https://h5p.org/semantics)与[依赖收集源码](https://github.com/h5p/h5p-php-library/blob/master/h5p.classes.php#L2486-L2510) | 字段描述可生成通用编辑表单。动态、预载、编辑用的依赖分开收集，编辑器的子依赖也会被归为编辑用。复杂演示和图层的直接操作仍需专门界面 | 复用现有专业字段服务于人工与助手。编辑能力按需显示，播放器仅取作品真正使用的实现。不要求作者编写库清单或给每个格子建表单 |
| [Observable Framework 依赖解析](https://github.com/observablehq/framework/blob/main/src/resolvers.ts#L204-L224)与[导入说明](https://observablehq.com/framework/imports#dynamic-imports) | 同时追踪静态和动态引用，另算启动时预载的集合。这样可部署以后才用的模块，又不必都在首屏运行 | 区分“随包带走”和“开场立即执行”。先在现有编译器与播放器优化。单 HTML 已整文件读取，本地 ZIP 还要能双击离线使用 |
| [PDF.js 分页与缩放示例](https://mozilla.github.io/pdf.js/examples/) | 逐页取得视口、缩放后绘制。可以只为选页准备高分辨率图，也会失去原文字选择和无限放大能力 | 首版给读者选页图、公开出处、必要摘引和重点。若读者确需搜索、复制或高倍查看，再评估带文字层或部分 PDF 的成本 |

以上资料说明已有技术如何实现，并不构成引入新运行依赖的决定。评价方案时优先看当前果铃作品的修改成本、可编辑性和真实交付结果。
