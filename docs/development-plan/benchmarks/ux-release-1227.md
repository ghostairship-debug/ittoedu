# 果铃工作台桌面体验专项 · Windows x64 候选版 13

**建议 Windows x64 目录版进入发布准备，可以先在本机试用。** 网页和 GLX 工程两条完整流程在同一打包程序上通过。第 12 版有一个本地子页预览空白的问题，已在第 13 版修复。当前验证范围内，未发现尚能复现的丢稿、错写或主流程交付阻断。

[直接启动](file:///D:/Guoling-Development/ux-release-1227/output/ux-release-1227/启动果铃工作台.cmd)　[完整 ZIP，约 267 MiB](file:///D:/Guoling-Development/ux-release-1227/output/ux-release-1227/果铃工作台-Windows-x64-试用-13.zip)　[五份样稿图解](file:///D:/Guoling-Development/ux-release-1227/output/ux-release-1227/试用图解.html)　[63 组界面对照](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/体验对照.html)　[实操记录](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/README.md)

本机可直接双击“启动果铃工作台.cmd”。使用 ZIP 时先完整解压到可写目录，再运行其中的启动脚本。首页点“打开文件”，从启动脚本旁的“试用样稿”选择“湖岸观察.html”。双击“白鹭归岸”改字，按 Ctrl+Enter 确认，再按 Ctrl+S 保存。点两次“记录一只”到 5，关掉标签再开。标题应保留，计数重新从 3 开始。试用配置在 `profile-13`，打开其他文件后保存会改动实际文件。

## 用户能感觉到的变化

点开一项，按 ← 和 → 在同一步骤的前后画面间切换。各图标注了拍摄时的构建。

[小屏开新稿](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/体验对照.html#02-before)　[Word 查找后翻页](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/体验对照.html#34-before)　[两个观测点](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/体验对照.html#39-before)　[同一文件再次导出](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/体验对照.html#63-before)

- **更快找到稿件。** 重写首页、新建菜单、文件树、标签和编辑工具区的关键交互。按路径区分[同名稿](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/home-r67/01-tabs.png)，搜索未完成时按回车不会误开旧结果。1110 × 623、125% 缩放下，首页能直接点到中心的按钮从 [7 个](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/polish/home-111/01-laptop.png)增加到 [17 个](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/polish/home-112/01-laptop.png)，无需先滚动。
- **改完能接着工作。** 网页预览菜单与平移分层退出。工程试运行按 Esc 回当前页。保存期间[继续打字](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/saveoverlap/README.md)，新内容仍标未保存。[外部合并](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/冲突合并.md)保留作者选择。[Word 跳转后的翻页](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/polish/word-next/README.md)、[长笔记阅读位置](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/polish/restore/README.md)、[分镜撤销](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/polish/undo-control/README.md)都按实际编辑位置处理。
- **助手中断后看得清留下了什么。** 重写对话输入、引用、排队、任务反馈和结果展示的关键部分。响应结果未知时保留已取得的内容，等用户决定是否继续。[中途断流](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/ports/partial/README.md)前首稿已保存。核对后主动继续，只补写第二份，两份稿各写一次。[临时限流等待中点停止](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/ports/stop429/README.md)，随后六秒未再发请求。这两项用开发过程中的源码版实测。

## 候选版 13 实际做过的事

| 操作 | 结果和留存作品 |
|---|---|
| [改网页再交给读者](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/网页与工程.md) | 手改标题，助手仅改北岸，撤销只还原北岸。重做、保存后换进程打开，东岸同名状态未改。可[继续编辑](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/web/b13/继续编辑/湖岸观察.html)，保留相邻资源。工作区外的[单文件成品](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/web/b13/交付/湖岸观察.html)断网计数到 5 |
| [工程另存真实失败](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/project/b13/05-real-failure.png) | 关闭提示后新标题仍在，未保存标记保留。换址重试，新进程重开[工程](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/project/b13/续编/月港交接稿.glx)改题，原件和初稿不变。[读者网页](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/project/b13/仅读者网页/月港清点.html)断网选 4 箱提示还差一箱，选 5 箱完成 |
| [共用脚本，分开取数](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/origin/README.md) | 直接预览、移开原网页后冷开 GLX、普通网页与工程整稿及指定页三份离线交付都读到北湾 37、南湾 45。[第 12 版空白](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/origin/b12-check/01-preview.png) · [第 13 版同稿](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/origin/b13/01-original.png) |
| [手改后换稿再继续](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/ai-edit/恢复改进.md) | 旧选区被拒时未发请求。定位原稿，重选手改文字，辨认并移除旧引用，再作为新消息发送。撤销只去掉新修改，另一稿不变。[同一文件二次导出被拒](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/polish/same-export/README.md)后显示部分完成，保留收件人手改并提示换名 |
| [解压后的五份样稿](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/kit/README.md) | 另验月港改题、水压切换、Word 续写重开。票房数据 156 → 160 时两处联动，上座率 78% → 80%，独立副本仍为 135，撤销恢复。[最终包清单](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/kit/kit-13-final.json) |

正文改名时，原始验收稿的浏览器标签仍沿用原网页题名。试用样稿是单独整理的副本。目录版由自动化在 Windows 离屏操作，系统选址由脚本代选。[启动脚本](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/kit/start1/result.json)在含中文及空格的解压目录中使用离屏副本，另加自动化和断网参数，确认首页输入、退出和配置位置。脚本启动和五份样稿的测试配置预置了模型目录缓存。未验空白配置首次启动时的全部网络行为。

## 性能变化与反例

以下为开发过程中同机、同稿的分项对照，每个读数对应一次给定操作。r 编号是阶段构建，数据不代表所有设备或最终版平均值。

| 条件 | 前 → 后 | 还能观察到什么 |
|---|---|---|
| [25.58 MB 网页，松手至画面到位](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/press-large/README.md)，r108 → r111 | 1,065 → 6 毫秒 | 从宿主收到手势结束开始计时。此前 32 次移动可见 16 个中间位置，后来 31 个，落点后 137 帧无回跳。首个移动发出到文字变化仍需 113 毫秒 |
| [同稿改字五次，再撤销、重做](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/undo-memory/README.md)，r99 → r101 | 437.47 → 232.74 MB | 主渲染器 V8 主动回收后的堆用量。首次撤销仍额外用约 51 MB |
| [14 页工程撤销和重做共 12 步](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/glx-memory/README.md)，r101 → r103 | 整包回读 12 次 → 0 次 | 省去约 208 MB 完整资源读取，仍按步收取增量，逐次核对文字和历史 |
| [1,283 份文件中搜索](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/list/pair.json)，r102 → r103 | 930 → 364、1,203 → 326 毫秒 | 两次不同查询，从输入到首批结果进入列表。早按回车时待结果出现后再按一次 |
| [带大稿的纯文字首问](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/speech-first/README.md)，r104 → r105 | 1,843 → 868 毫秒 | 点击发送到本机服务收到请求头，省去无关的声库枚举。追问 502 → 491 毫秒。未测线上首字时间 |

[一次配对](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/pair0549.md)中，大网页输入读回到可见从 273 增至 344 毫秒。[反序配对](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/pair0701.md)中，首次双击只选中外框，3.8 秒内未进入编辑，原因未确认。第 13 版在 [125% 缩放且未预读](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/performance/first-hit.md)时首次双击成功，打开到读回新字 5.365 秒，断网重开保留新字和 19 张图。两次条件不同。若只选到外框，等工具栏显示“完成编辑”后再双击具体文字，看到光标再输入。

## 发布边界

- [目录版构建记录](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/kit/版本.md)列出程序内的编号和打包方式。独立的[单文件便携版](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/portable/b13/result.json)两次解包运行、保存中文和重开读回通过，两次离屏截图超时。未验证日常前台共存、签名、系统安装升级、其他操作系统或手机真机。
- 助手实测用了本机固定响应和真实工具读写。未实发或付费，无法判断外部服务可用率、未知请求是否计费或生成质量。[Codex ACP](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/ports/acp/README.md)仅验证内存协议。本次没有发布或部署。
- [专项方案](../UX_RELEASE_PLAN.md)按北京时间 2026-12-27 00:08:46 至 10:08:46 安排，共 10 小时，按实际经过时间计，包含并行工作。独立工作树 `D:\Guoling-Development\ux-release-1227`，分支 `codex/ux-release-1227`，基线 `b6729e258`，打包代码 `29acc65691a3`。选择性沿用本机主线已有的交付、资源、适配器等相关修复，保留单独提交。未合并主线或推送。与同机主线 `567ff0bdc` 的[重叠改动说明](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/ports/接续.md)单列了日后整合需辨别的 6 处源码和相关测试。
