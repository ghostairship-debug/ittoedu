# 创作参考入口

这里按当前内容、行为和编辑需求链接既有方法与实现；作品版本、用途与证据统一见[作品导航](../docs/creative-production/README.md)。已有操作入口或明确创意时直接工作；只有需要参考时才读取相关局部，没有可靠匹配可以零候选，不增加一轮专门的候选评审。

## 按问题选择

| 当前需要 | 参考入口 | 可以复用什么 | 适用边界与已有证据 |
|---|---|---|---|
| 常规图文、分栏、对齐或保留内容重新构图 | 当前工具目录的 `object.insert`、`media.insert`、`object.layout` | 可编辑原生内容与已有布局操作 | 已有目标直接使用；具体支持范围和参数以本轮工具定义及回执为准，无需先找整作模板。 |
| 章节定位、演示前后步或内容中的跨页跳转 | 当前导航能力、`teacher.ensure`、`interaction.update` | 宿主已有导航状态与动作 | 复用已有控制台与正式目标；按实际设计增加导航，不另写一套页面状态。 |
| 局部状态变化、共享变量或镜头聚焦与返回 | 当前状态/镜头能力；需要示例时用 `asset.search` 查询“状态切换”或“镜头导航” | 已有状态、镜头与可编辑示例的关系 | 先按本作状态归属选择；示例适用才采用，不复制其整页视觉或对象身份。需要定义时按当前目录精准展开。 |
| 在共享计算中保留作者输入和深度编辑，或在 Source 内嵌原生文字 | [生产力与 ACP 实证](../docs/development-plan/20261028-productivity-acp/RESULT.md) | 原生表格保存作者输入、Runtime 维护派生状态、图表 get/subscribe；Source 内部原生文字沿原编辑器修改 | 按内容需要选择，不复制实例 ID、整作或新模板；范围及失败记录见来源。 |
| 判断正文、图片和共享动态效果怎样分工 | [Runtime-first 方法](../docs/creative-production/works/coffee-journey/runtime-first-system-20261025/METHOD.md) | 状态归属、构图、生命周期及视觉连续性的判断方法 | 高频共享状态可放在同一程序，独立内容按实际编辑需要保留边界；不规定原生比例或 Runtime 比例。 |
| 连续滚动或数值变化时，背景色保持连续且能反向变化 | [连续阶段背景](../docs/creative-production/works/coffee-journey/runtime-first-system-20261025/assets/continuous-background/README.md) | 零主题素材的 API5 组件，或其中的 `runtime-core.js` 插值与事件绘制函数 | 正式检索、跨工程插入、参数及源码依赖迁移、滑杆联动和离线运行已验。它只绘制背景，不负责正文对比、章节或布局；静态图文和硬切场景可以不用。 |
| 找到已验证的背景、连续变量配方及其操作前提 | [现有资产短索引](../docs/creative-production/works/coffee-journey/runtime-first-system-20261025/ASSET_INDEX.md) | 沿现有资产库查找和采用可靠实现 | 复用现有身份、版本和资源服务。配方的默认排版是采用验证，不是新作艺术方向。 |
| 用原生正文串联各自独立的科学实验 | [听见形状的方法](../docs/creative-production/works/sound-shapes/README.md) | 预测—操作—解释、图形语义边界、原生正文与局部程序分工 | 按状态关联决定程序边界，完整声学内容按题材需要参考。 |
| 观察持续主体、章节导航和局部实验怎样共同推进 | [咖啡的设计与实现](../docs/creative-production/works/coffee-journey/design/v08-runtime-first/final-20261025/README.md) | 设计关系、必要连续状态和可编辑结构 | 章节、素材与场景源码服务原题材；研究或改造使用副本，不据此固定新作结构。 |
| 在同一位置比较恰好两条同轴数列，并解释当前差值 | [同轴双曲线读数器](../docs/creative-production/works/sound-shapes/assets/paired-trace/README.md) | 线性插值、同轴读数、差值及自然宽度绘制 | 特定机制，已有温度题材迁移证据；仅在本需求吻合时读取。没有声明 `asset.use.inputs`，采用后修改 `.modules/scenario.js`；不承担拟合、预测、累计计算或任意图表。 |
| 理解完整 HTML 正式采用与后续局改的得失 | [城市夜线的采用与交付记录](../docs/development-plan/20261026-product-execution/RESULT.md) | 识别源内容问题、采用损耗与返工，选择完整程序或独立页面的现有入口 | 原始 H/G0 与返工 G1 分开记账；保存成功不等于作品合格，修后结果不代表首次生成成功。 |

## 查找、采用和修改

- 需要方法或案例时，使用现有 `file.search` / `file.grep` 查本目录及链接中的资料，再用 `file.read` 读取必要内容。这是仓库内参考文件，不是新的 Skill 注册表。
- 需要可执行组件时，沿现有 `asset.search` 查询，例如“连续阶段背景”或“连续变量联动”；身份和版本以实际返回为准。确认适合后使用 `asset.use`。未安装的组件按其说明，通过现有 `asset.import` 导入源目录中的归档。
- 参数、正文和源码修改沿当前工程的 `project.list`、`project.read` / `project.apply` 及既有对象操作完成。目标路径和身份由软件返回；不要从案例复制实例 ID，也不要改完外部整作后覆盖正在共编的工程。
- 案例只作设计参考也可以。采用成本高于直接实现，或者主题、互动和编辑需求不同，直接原创；不用为每个未采用候选撰写评估。

Markdown 链接相对本文件；用文件工具读取时按实际位置解析。独立安装的可读范围以宿主返回的真实参考入口为准；作品导航明确标为“仓库工程证据”的 GLX、交付记录与根目录研究不属于随附参考包。修改案例或反馈前先复制到当前工作区，保留原件。

## 证据与反馈

采用证据按具体用法、版本与条件理解，一次成功不提升为通用推荐。保留来源中的背景归属、宿主尺寸、共享状态和未验范围；作品身份与用途不在本页重复维护。

采用或拒用的经验写回对应来源的既有反馈位置；现有背景与方法使用 [FEEDBACK.md](../docs/creative-production/works/coffee-journey/runtime-first-system-20261025/FEEDBACK.md)。只记录能够改变下一次选择的信息：实际任务、用了或拒绝什么、必要改造、失败原因及编辑/保存/交付结果。这里不新增评分体系、自动上传、资产 ID 或另一份资源台账。
