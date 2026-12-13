# 12 · 本地修复、试验能力与下一步

本页记载首轮状态。实图回传、局改、单页分配、公式填充及可复用笔画已进入本地实现，见[第二轮软件变化](round2/README.md)及[改造实证](round2/leverage/README.md)。

[手册](README.md) · [证据台账](experiment/ledger.md) · [操作示例](10-review-repair.md)

**下一笔开发投入应放在成品实图与局部对象的对应关系。** 本轮有三种典型分歧。模型读得到完整文字，Word 却不一定印得下。图表改了，讲者还在讲旧数。网页能滚到按钮，孩子第一眼却不知道从哪里进入。分别让软件告诉作者哪一页、哪一处实际发生了什么，再由作者决定如何处理。保留已经能用的内容和用户手工修改。

## 已落到源码与 Skill

以下均为本地工作树，未提交、部署、替换安装应用或发布。开发版在研究中分段更新，不能把早期模型结果倒算为最终代码的成绩。

| 真实问题 | 实际接入 | 可以复查的收益与边界 |
|---|---|---|
| 通用任务看不到专业 Skill 名 | [ExecutionEngine](../../../src/main/workbench/execution/ExecutionEngine.ts) 新作入口直接给出按名读取的方法，保留 general 的精简发现和原权限 | [两条实录](09-model-workflow.md)。GA2 先列目录，只看到 3 个通用入口；GB 第一项直接读到完整创作入口。没有增加常驻目录。不能推断总时长或整作质量改善 |
| 未打开的折叠内容出现在结构回执 | [HtmlActionPageScript](../../../src/main/workbench/observation/HtmlActionPageScript.ts) 按关闭的 details 实际绘制状态排除隐藏子项，保留首个 summary | [实图与明细](evidence/chain/README.md)、[Chrome 回归](../../../tests/integration/htmlViewportClipping20261020.test.ts)。覆盖直接文字和嵌套内容，未推断任意自绘控件的语义 |
| 空的多边形裁切装饰牵连整页，吞掉必要的原生题 | [browserCapture](../../../src/main/workbench/contentApply/measurement/browserCapture.ts) 对独立静态裁切装饰收窄共同绘制范围，交叠仍保留共同上下文 | [相同脚本回放](evidence/recovery/README.md)得到 55 个实例、1 个不计分题、2 个顺序状态。实点题和翻页，保留装饰与阴影遮挡[反例](../../../tests/integration/flagshipNativeChoice20261213.test.ts)。原运行仍为 partial，原稿的溢出和揭示逻辑仍由作者负责 |
| 新建 PPT 只能给正文，读不回备注 | [Office 内容定义](../../../src/shared/workbench/officeFiles.ts)和[pptxContent](../../../src/main/workbench/office/pptxContent.ts)允许新建原生柱、条、线图，按关系读取备注正文，不混入页码。修复本地生成图表中 0 写成空白的问题 | [同题 PA、PS](evidence/ppt/README.md)和[原生回归](../../../tests/integration/unifiedOfficeFiles.test.ts)。有正文时分栏，无正文时给图全宽。只支持这些创建类型，未提供任意艺术布局或新的 UI 面板 |
| 强稿散点图的 X 数值无法修改，整簿中任一汇总公式都会阻止改数 | [pptxAdvanced](../../../src/main/workbench/office/pptxAdvanced.ts)按轴读取与定位，沿[原生文件服务](../../../src/main/workbench/office/OfficeContentService.ts)等待内表重算。只放行引用区外可可靠重算的公式 | [实改 11→8](evidence/ppt/axis.json)，[PowerPoint 重开](evidence/ppt/axis-office.json)确认横轴 1、6、8 和 15、5、7。共享源、外链、会覆盖公式或不能安全重算的资料继续保留原件。常规面板仍可能列受限对象。图点修改不自动改正文、标题或备注 |
| 表格中的换行在 Word 印成空格 | [docxContent](../../../src/main/workbench/office/docxContent.ts)新建时把单元格各行写成段落，含空行；读回普通格保留分段，复杂文本框不重复读 | [原文回放](10-review-repair.md)及[合并、嵌套回归](../../../tests/unit/wordProfessionalEditing.test.ts)。多段单元格沿段落位置局改。已有文件只读不重写，不承诺恢复已经丢失的分段 |
| 提示太笼统或示例不完整 | [office-content](../../../.agents/skills/office-content/SKILL.md)用一条可选双栏例说明分发，明确黑白标题、公式编辑的完整层次、颜色承诺和原生 chart。按现有生成器同步[分发清单](../../../artifacts/ai-capabilities/skills/manifest.json) | WS 的标题变黑，U5 正文分栏但丢一个反例。XS 仍有未兑现的蓝色提示。未将“只多写一句”算成事实质量提升 |

### 怎么用现成接口

下面是 `office.create` 的一页内容。上面的题目和下面的数据都能继续修改。把单位写进系列名，模型决定比较的对象；每个系列的值按分类顺序一一对应。

```json
{"name":"候车观察.pptx","content":{"format":"pptx","slides":[{"title":"六次候车记录","notes":"先让大家找出等得最久和最短的两次。","chart":{"type":"column","categories":["第一次","第二次","第三次"],"series":[{"name":"甲线（分钟）","values":[5,6,7]},{"name":"乙线（分钟）","values":[1,6,11]}]}}]}}
```

用 `office.inspect` 获取所在页和图形，再在 `office.edit` 用 `type:"chartValue"`、`slide`、`shapeId`、`series`、`point` 和 `value`。已有散点图按要改的方向传 `axis:"x"` 或 `axis:"y"`。修改数字后再读屏幕、笔记和嵌入表。直接调用内部 `editPptx` 的实验代码现在要等待 Promise。业务调用者继续走原 Office 服务。

### 实际可以复跑

在有本仓库开发依赖的目录中运行，下列第一条只用所附任务输入和强稿，写新目录，不调模型。打印复核依赖本机 Office，见[原生脚本](experiment/native/README.md)。[模型链路追踪](evidence/chain/README.md)还需要本机保留的私有回执，分发材料只包含脱敏统计。

```powershell
node --import tsx docs/creative-production/quality/experiment/replay.ts
npm run check:ai-capabilities
```

[回放程序](experiment/replay.ts)按 U3、U4、U5、PS 保存下来的调用参数重新生成文档，另作一份仅调整边距的 U3 副本和一份 E 图点改数副本。已运行，回读单元格、备注、图表数值、Y 轴未改和内表四处结果通过。不可把原始脚本回放当成新一次 Luna 成功。

已验证本地 Electron 主进程 TypeScript 编译、生成能力一致性和改动涉及的特定用例。原始样本的 GLX 桌面入口、ACP Office 文件宿主、Office 16 和 Chrome 分开记录。没有全库重跑、完整安装包或其他操作系统验收。仓库已有 `goal-audit` 对 G09 的测试对象版本仍与 PptxFileEditor.tsx 不一致，本轮未改该文件或签收旧目标。

## 还处在试验阶段

**参考库。** [森林电台](evidence/word/M.docx)适合两个人共同排除候选，不适合复杂时间换算。[声音馆](evidence/museum/E.docx)改用时间轴与逐轮核对。[站台](evidence/ppt/E.pptx)适合让同一刻度上的离散点比较波动。[纸桥](evidence/bridge/README.md)适合读者先猜和独立翻开记录。先看读者要干什么、各自能看到什么、改稿需要保住什么。当前手册可按需复制，没有将研究目录加入自动上下文或安装包资产。

**看图修订。** 给 WR 附整页 PNG 需要试验驱动，Office 文件读取回执并不等于实际印样。视觉识别与编辑目标仍需对应。没有启用额外模型自动看稿、付费评审或新确认门。

**强作者投入。** 本轮强稿调用了工作台之外的制作工具。把作者愿意反复调整的图表、试算表、卡片和原生程序留下，供相近项目继承。换页数、换数据或换玩法时，重新判定是否仍适用。只给一次指导的 WH 失败，不能因此强制所有创作常驻两名模型。

## 下一步按用户收益排序

| 优先级与实际损失 | 最小接入点和检验 | 不采用或停止的条件 |
|---|---|---|
| 1 · 用户拿到错误纸页或读不到关键信息 | 复用[Office 预览入口](../../../src/main/workbench/officePreviewDesktopService.ts)、同一版本的 inspect 目标与现有结果图像通路。对需要印刷或明显溢出的作品按需给缩略图、末页和目标段落附近。U1 先查是否从两页变一页，再查四个禁播区间和填写处 | 当前渲染器与 Word 有差异时注明来源。不能定位时仍保留已保存结果。若只是恢复一种错误换行，直接修写入器 |
| 2 · 改数后仍发出旧结论 | 在已有编辑回执列受影响数据源和公式结果。把可见题干、图例、备注交给作者有针对性地核对。用站台 11→8、雾港两期对调测试 | 不按字符串全局替换相同数字，不从数值自动推断因果。无变更的页面不重写 |
| 3 · 普通作品的构图过于雷同 | 沿既有创作参考入口按动作与媒介供给小型可编辑母稿；对照同构和失配案例。用全新用户题确认能否选对、保住人工改动、按时交接 | 参考检索或复制比直接制作更贵且无盲评收益时，停止为该类任务追加参考 |
| 4 · 反复看稿成本高、信息重复 | 以工具成功返回的版本和新的画面为单位，复用未变证据。分开记录缓存读、首个可用稿与最终可修改时间。先试只看变化处 | 若减少观察导致展开后按钮出框、丢内容或漏查末页，应恢复对应实图。不能据本次两个 GLX 样本删掉观察能力 |

这些是下一轮候选。未把手册篇幅、固定数量的变体、截图次数、自动评分或“必须一张图”的要求塞进产品入口。

