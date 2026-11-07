# 页面与互动配方

`src/core/course/courseRecipeEdits.ts` 的 `RECIPE_CATALOG` 是配方 ID、版本和输入槽位的唯一目录；本目录的 `recipeCatalog.ts` 只重导出它。UI、工具和生成能力说明沿此目录投影。当前正式作者工程为 Project 11，组件为 Component API 5；旧工程在既有读取边界兼容，不以这里的名称改写历史数据。

配方负责组合，独立互动由 `interactionComponentFactory.ts` 负责业务输入、正式数据及 Source 依赖。独立选择、揭示、排序和连续变量使用 `object.insert` 的同名 `choice/reveal/sort/variable` 输入；题干与互动组合继续使用 `surface.recipe`。选项、项目及实例身份由软件生成，普通内容任务无需手写内部 ID 或先建空页面。

内容配方省略 `placement` 或使用 `new-page` 时新增 Slide。选择反馈、逐步揭示、分类/匹配/排序和连续变量支持 `current-page`，向已观察的基础 Slide/Spatial 页插入独立题干与完整互动 Source，保留原对象、页面和人工布局；组合区域可用 `x/y/width/height`。当前页插入按实际局部闭包授权；新增页及授权范围外的共享/全局修改仍需整课权限。背景配方保持单份全局底层，不新增页，省略 placement，并用 `slots.scope` 表达可见范围。

输入表单是临时状态，展开后保存的是正式文字、组件数据、Source、依赖及状态绑定，不保存 Recipe 作者节点。配方的字符串槽位继续兼容；独立互动使用实际数组、数字和布尔值，评分答案、变量关系等业务事实不能由样例默认代替。布局和输入按实际规划诊断处理。

新建选择题使用 v3 数据合同：选项有稳定身份，正确答案引用这些身份，区分评分与非评分以及单选/多选。独立选择发送 `choice.change`；选择配方复用同一数据和运行机制，但为兼容原事件消费者，仅在提交时发送 `answer`，不双发事件。旧索引答案、旧规则及已保存的 Source 按原合同继续读取，不把历史单选规则族作为新配方的创建或识别前提。

排序、揭示和连续变量同样由 API 5 Source 组件及其依赖执行；正式参数继续可编辑，局部 Source 与完整深改入口保留。库资产使用 `asset.use`，显式传条目业务 `inputs`，并可选择 root/local 放置及有意共享的 `stateBindings`；复制时由现有库 owner 保持引用与资源闭包。

`planRecipe` 先核对捕获工程，再调用 `planCourseRecipeEdits`。UI 通过 `kernel.capture(result.edits, target, result.readPaths)` 与 `kernel.editCaptured` 进入 DocumentSession 正式事务，成功后选中 `createdLocationId`。工具及其他入口沿同一规划和 Session writer；Source、依赖、资源与实际 edits 一起提交和保存，规划失败不写工程，提交仍核对当前身份、授权和观察版本。一次逻辑操作只有一个撤销边界；普通内容批量允许可用兄弟项提交，必要候选链失败不提交该链，canonical batch 规划失败则全批不提交。
