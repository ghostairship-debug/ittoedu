# 通用创作与实时感知集成实测

2026-12-26 · [执行方案](../CREATION_EXECUTION_1226.md) · [本机证据目录](file:///D:/Guoling-Acceptance/creation-integrated-1226/)

**普通聊天已能直接交件、按需编排，当前预览能回传迟到的变化。** 受托内容节点实测一次无工具 API 返回。整件仍可能走多轮工具路径。开放聊天中，单纯返回 HTML 按答复处理，写稿须有明确动作。对照冻结在 `800f9e6c8`，后续改动单列。

## 交出原件与接手

- 当前固定源码预读保留版本，模型可在下一发看到中途手改。取材沿用已有授权和工作稿。材料缺失、二进制、需分页或超出预算时保留按需读取。目标和内容都已确定的独立 HTML 走标准正文，宿主按目标接收。草稿、保存、独立导出分别记账。多目标按实际文件与修订核对，过期导出不抵新稿，缺件不抹去已交件。
- 普通聊天可在空库或关闭复用时请求自主编排，有库仍可选择流程片段。任务和依赖由作者决定，宿主编译和执行。已完成节点可接续，允许修订、退出与原件直改。没有按题材、关键词或模型自动选模板，也没有增加常驻校验作者。见[普通交件](../../../tests/integration/generalCreationHandoff.test.ts)和[中途修改](../../../tests/integration/ordinaryCreationRevision.test.ts)。
- 后续增量支持分别指定纯文本成果，如 CSS、JS 和 Markdown。[多件测试](../../../tests/integration/generalTextHandoff.test.ts)检查每件一次无工具返回。只点名加载编排时只返回该项与恢复通用菜单的入口。这个改动不计入冻结对照。

### 一次作者请求的实际边界

[同一份借还原始记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/mechanism/README.md)用 Luna max 的三个交付方式都在离线 Chrome 390×844 通过筛选、负数、重置与重开等七项实操。输入均无缓存。三个结果不能用来推算整件净收益。

| 方式 | 输入 | 输出含推理 | 作者秒 | 可操作成品 |
|---|---:|---:|---:|---|
| 独立 API | 234 | 4,999 | 91.471 | [裸返回](file:///D:/Guoling-Acceptance/creation-integrated-1226/mechanism/bare/index.html) |
| 一个简化交件动作 | 279 | 4,264 | 78.214 | [动作返回](file:///D:/Guoling-Acceptance/creation-integrated-1226/mechanism/delivery/index.html) |
| 桌面受托作者，工具定义与调用均为零 | 273 | 3,550 | 65.074 | [当前稿](file:///D:/Guoling-Acceptance/creation-integrated-1226/mechanism/host/index.html) |

前两路复用旧适配器。第三路两次主创响应使用回放，真实作者请求 1,095 字节，含调度的运行时间 66.659 秒，未计主创在线生成。另在桌面编辑器将题头改成“本周借还概览”，核对未存状态，保存、冷开、[离线重开](file:///D:/Guoling-Acceptance/creation-integrated-1226/mechanism/continued/index.html)均保留手改。这里不代表普通开放对话只调用一次。

## 授权预览

真实 Electron 用本地可控响应模拟生成中的主创。点击一次约两秒后弹窗，随后抛错。初版没有回传，集成时还修复了事件缺来源、连续运动遮掉弹窗、滚动区外或模态背景误报可见。变更按当前稿、实例与动作归属，主动观察仍可用。关闭后保留截止记录。连续媒体文字更新合并界面刷新，错误即时显示。

| 后续构建实测 | 总请求 | 新增宿主消息 | 弹窗到本地记录 | 异常到本地记录 |
|---|---:|---:|---:|---:|
| [已有后续请求](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/integrated2/next.json) | 4 | 1 | 170 ms | 3 ms |
| [原定结束](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/integrated2/final.json) | 2 | 0 | 170 ms | 3 ms |
| [关自动投递](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/integrated2/control.json) | 4 | 0 | 169 ms | 4 ms |

均无额外唤醒和重放。[首版实测](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/README.md)中第三发新增 669 字节，第四发只保留历史。此项未计真实模型 token。[切版与运动场景](file:///D:/Guoling-Acceptance/creation-1226-live/d3/README.md)验证不把旧事件当作新稿状态。[窄栏实测](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/layout/README.md)中 312 像素宽时预览卡高度由 884 降到 200 像素，展开由 8,510 降到 361 像素，旧异常与最新操作分开。运行无报错不能推出作品体验合格。

### 从真实请求定位的后续修复

1. 首轮八路都列目录并读取两份小文件。本次给的是目录，不擅自把所有目录内容传给模型。对用户明确固定的多份小文本、Markdown、CSV、TSV、JSON，普通聊天现在能同时预读当前内容，沿用总计 8,000 字预算。只给选区、未固定文件、附件和显式材料交接不扩大范围。单表入口照旧。[首发测试](../../../tests/integration/sourceContext.test.ts)覆盖未存手改、超额和缺件。冻结组未固定文件，不能给它追记收益。
2. 四次多步操作中，标题或读数实际可见，却被焦点容器 `main tabindex="-1"` 并入长段，导致后续动作提早停下。按段落与控件自身读取后，[四条原路径](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/readings/README.md)由 0/4 到 4/4 正确匹配。仍保留行内否定和完整文字要求，不以任意子串判定成功。只回放到故障点。
3. Sol 游戏真实回执中连续倒计时每游戏秒约 11 秒。隐藏窗口即使已关闭计时器节流，动画仍可能只有 1–2 帧/秒。[对照复现](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/pace/README.md)后仅对隔离任务预览使用离屏渲染，移除旧的缩放唤醒。又发现每帧重写相同文字会让观察一直等待，现只按真实文本变化重新计时。[合入版实测](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/pace/timer2/next.json)可信点击一次，调整视口前后均约 60 帧/秒，模拟时钟走速分别为墙钟的 100% 和 99.99%，收到秒数和一次迟到的完成消息，截图 680×420，结束时已回收。此项首次在满载下启动超过 52 秒，释放资源后复核通过。该帧率仅代表这一样例。

4. 游戏初交与改版暴露两种交付歧义。其一，源稿已存，另存到已存在的目标被拒，另交不同路径的副本不能替代该目标。现在分列实际已存路径和未写入的另存目标。其二，旧 HTML 导出过期后，作者在同一路径独立改写并保存了当前成品。现在按当前绑定和保存事实承认直接交件，同时明确仍未按新源稿重新导出。没有把不同路径、脏稿或版本不符当成完成。见[判定与反例](../../../tests/integration/creationDeliveryTargets.test.ts)。原对照保留 `partial` 记录，另列可操作结果。

## 真实原件与跨载体

- [雨洪课件工程](file:///D:/Guoling-Acceptance/creation-integrated-1226/course/雨洪实测32.glx)手改题头后同稿更新资料与 JS，保存、冷开并[离线运行](file:///D:/Guoling-Acceptance/creation-integrated-1226/course/雨洪实测32.html)。[两批记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/course/README.md)保留 40 和 32 mm 各自的讲评，改造减量分别为 44 和 35.2 m³。
- [潮汐救援队](file:///D:/Guoling-Acceptance/creation-integrated-1226/game/README.md)沿旧离线稿模拟触控拖航并刹车，返港救回 7 人，选择强化船体。将每级增益从 35 改为 42，重开后耐久从 135 到 142，旧档三关共 14 人和引航章未重领。此项改规则在单文件副本上完成，未用新桌面重导，未测实体手机。
- [表格与办公联动](../../../tests/integration/builtinTableWorkflow.test.ts)用同一未存输入生成 HTML 和独立可编辑工作簿。磁盘值为 5，当前公式 SUM(17,0) 的 17 正确传入，保留 B3*12 公式和格式。受控模型、ExcelJS 和断网 Chromium 覆盖交件，未证明全部办公软件和预览行为。
- [媒体实测](file:///D:/Guoling-Acceptance/creation-integrated-1226/media/README.md)在真实桌面替换本地 WebM，手改字幕，核对 392×846 视口的播放暂停、滚动与模态遮挡。导出调用现有函数，未覆盖全部菜单交互。

## 陌生任务的独立对照

**[查看完整分路成绩、可打开的十二份作品及返修记录](creation-live01-1226.md)。** 34 个阶段均已结账，首交或改版中 3 段按原回执保留为部分完成。课件两组可比较，游戏没有满足严格同质条件的三方组。未证明整体净收益。

[首批账目](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live01.md)按《一百张花笺，该信谁？》和《牧光夜航》两题、Sol 与 Astra 的 high 档分别计量。A 为果铃默认，B 为同构建关闭创作协调的通用 Agent，C 为外部原生 Codex。只把实发请求算入相应路径。初交、同稿手改后改版、必要的一次集中返修分别记录，失败和未验保留。匿名验收看真实操作和画面，不能以作者自报或工具调用次数代替同质结论。
