# 通用架构收口与 1229 本机体验版

2026-12-29 · [新版入口](file:///D:/果铃体验版-1229/启动果铃体验版.lnk) · [使用说明](file:///D:/果铃体验版-1229/先读我.txt) · [事先固定的题目与验收方法](file:///D:/Guoling-Acceptance/harness-closeout-1229/criteria.md) · [逐发计量](file:///D:/Guoling-Acceptance/harness-closeout-1229/audit.json)

## 两处修正

[排查记录](file:///D:/Guoling-Acceptance/harness-closeout-1229/diagnosis.md)及[代码和用例](file:///D:/Guoling-Acceptance/harness-closeout-1229/final.patch)。同一版本的视图事实才会随请求发送，未发现冷开丢弃用户选区的证据。此前单页自动引用也会触发长稿索引，使相同操作因预览就绪时间不同而改变供料。现在保留页面事实，在原稿超过 24,000 且不超过 64,000 个 UTF-16 单元时，单页摘要本身不再切掉全文。实际选区、元素、带原文的多页定位、同版改动位置及超长稿仍支持索引补读。整稿可能更贵，未承诺降本。未加等待、主会话工具、分流规则或额外检查。

两次真实误传都是对路径同时查词并指定起止区间。把已有约束放到共用 read 的 find 字段说明。仍保留合法的目标引用加单一起点，运行时不丢弃参数或猜选操作。没有新加模型指令或验证轮。模型仍可能填错。

## 陌生题结果

开工版 8090d5c32 加上述改动，一次构建。两份全新工作区，使用内置订阅 gpt-6.2-sol high default，四次自然发送。时间自真实点击至入口文件最后修改时间及工作台交回，写盘时间不等于可交互时间。AU = 未缓存输入 + 缓存输入 × 5% + 全部输出 × 5，非账单。研发另行断网操作，不计入模型完成时间。没有重用老题调参或做版本排名。

| 任务 | 路径 | 入口落盘 / 交回秒 | 未缓存 / 缓存 / 输出 | 全角色 AU |
|---|---|---:|---:|---:|
| 三种种子首创 | 委托、作者交稿、主会话复检答复 | 249.979 / 256.757 | 2,277 / 0 / 12,390 | 64,227.00 |
| 未存署名时改大标题 | 主会话查词、直写、复检答复 | 5.043 / 7.419 | 3,209 / 1,894 / 111 | 3,858.70 |
| 同会话增加豌豆 | 委托、作者交稿、主会话复检答复 | 112.376 / 116.295 | 13,917 / 2,226 / 5,440 | 41,228.30 |
| 集市工程与独立页 | 委托、作者交稿、主会话补查两次后答复 | 421.691 / 440.759 | 5,017 / 3,213 / 16,211 | 86,232.65 |

**单页。** [原题](file:///D:/Guoling-Acceptance/harness-closeout-1229/single.json)和[第一次保存](file:///D:/Guoling-Acceptance/harness-closeout-1229/single/initial/artifact/index.html)。[改标题前后](file:///D:/Guoling-Acceptance/harness-closeout-1229/single/edit/result.json)显示，源码编辑器已把署名改成“小满观察队”，发送前 dirty 为真，磁盘仍是“青禾自然社”。主会话仅 find 一次，局改大标题并收件，保存后 dirty 为假。与首稿相比只有 h1 和人工署名变化，浏览器页签仍是原题名，符合只改页面大标题的要求。后续[四种植物](file:///D:/Guoling-Acceptance/harness-closeout-1229/single/change/artifact/index.html)首发委托，作者收到单页当前页事实和完整现稿，包含手改与新标题。首创和联动的作者分别用 247.412 秒和 109.610 秒，未补读。两轮主要时间都花在保存前。三次点击后等待合计 380.471 秒，共 109,314 AU，不含轮间人工操作。

[三种首稿](file:///D:/Guoling-Acceptance/harness-closeout-1229/seed-review/original.json)手机触摸和四种终稿[桌面](file:///D:/Guoling-Acceptance/harness-closeout-1229/seed-review/wide.json)、[竖屏](file:///D:/Guoling-Acceptance/harness-closeout-1229/seed-review/mobile.json)断网操作，通过逐个错答、提示、重试、解释、计数、集齐、重玩。手机[第一屏](file:///D:/Guoling-Acceptance/harness-closeout-1229/seed-review/mobile-start.png)可完成首题，需要下滚到其他题。三章不提前完成，[第四章](file:///D:/Guoling-Acceptance/harness-closeout-1229/seed-review/mobile-done.png)正常结束。插画有引导性，豌豆图中展示了弹出的豆子。

**多文件。** [原题](file:///D:/Guoling-Acceptance/harness-closeout-1229/project.json)从另一空目录开始，主会话一次指定分件和独立页。作者耗时 418.533 秒。三份[工程原件](file:///D:/果铃体验版-1229/我的作品/小小集市/)按 style.css、market.js、index.html 落盘，软件在点击后 422.135 秒确认[独立页](file:///D:/果铃体验版-1229/离线交件/逛集市.html)导出。主会话按回执两次查词后答复，没有重写。断网打开[分件入口](file:///D:/Guoling-Acceptance/harness-closeout-1229/market-review/source.json)和[隔离单文件](file:///D:/Guoling-Acceptance/harness-closeout-1229/market-review/solo.json)，两次都逐步核对数量、金额、余额和禁用状态。总价 0→7→14→17→10→20，余额不够时加号禁用，数量为零不能减，未花完不能结账。结账后[小票](file:///D:/Guoling-Acceptance/harness-closeout-1229/market-review/solo-receipt.png)三行各一份共 20，重开后归零并可再买。未发现外部请求或脚本异常。

[机械观察](file:///D:/Guoling-Acceptance/harness-closeout-1229/market-review/alerts.json)报三个加号可见 30%，另报三处“枚”裁切。[相同视口复看](file:///D:/Guoling-Acceptance/harness-closeout-1229/market-review/observed.png)，1282×722 确须下滚；三个 1×1 的 span 与供读屏的商品单位一致，可见的总价和余额单位完整。两次查词耗 9.269 秒。未据此调整规则或作品。手机[首屏](file:///D:/Guoling-Acceptance/harness-closeout-1229/market-review/solo-start.png)固定显示购物篮，需下滑操作竹笛。

## 交付与边界

[本机目录](file:///D:/果铃体验版-1229/)独立于 1228，Windows x64 未签名，未安装或发行。首次共享依赖打包遗漏传递依赖且复制失败，弃用。用完整依赖副本和同一编译产物重新[打包](file:///D:/Guoling-Acceptance/harness-closeout-1229/package/receipt.json)。[独立启动](file:///D:/Guoling-Acceptance/harness-closeout-1229/package/setup/identity.json)与[快捷方式参数](file:///D:/Guoling-Acceptance/harness-closeout-1229/package/shortcut.json)启动通过。将示范署名从“小满观察队”双击改成“果铃观察队”，[保存](file:///D:/Guoling-Acceptance/harness-closeout-1229/package/demo/final.json)、退出、[冷开](file:///D:/Guoling-Acceptance/harness-closeout-1229/package/cold/opened.json)均正确。[导出](file:///D:/Guoling-Acceptance/harness-closeout-1229/package/cold/export.json)提示静态无法确认所有依赖，[单独拷出断网实操](file:///D:/Guoling-Acceptance/harness-closeout-1229/seed-review/exported.json)通过。未迁移登录，订阅实发在同源编译的隔离应用内，未在日常包中登录。浏览器为 Edge 桌面和 390×844 触摸仿真，未验真机。

共 14 发均有计量，4 次发送的等待合计 821.230 秒，195,546.65 AU。各题首次均完成主要动作，样本不足以估计普遍成功率或降本。保留轻量直改、按需委托和分层复检，主要问题是两次从零创作分别等了四分多钟和七分多钟。Electron 构建、类型检查和改后 15 项聚焦检查通过。改前旧 ordinaryToolSupply 套件另有 40 项失败，32 项首个失败涉及工具菜单、声明或提示，余下 8 项涉及观察、手改或审批，未全部归因。未跑全库。临时目录回收日志轮换有占用提示，未影响交付。旧样本额外存档一次读空的原因仍未查明。本轮未调题、未动动画分支，停止等待确认。
