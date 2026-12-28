# HTML 预览存档修复与《极光邮局》复验

2026-12-28 · main · [第一阶段原始观察](harness-third-stage1-1228.md) · [旧版复现](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/baseline-1/report.json) · [修复后完整记录](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/current/report.json)

**同一文件两次脚本换版后都能继续，两个目录的同名作品各自保存进度。** 关开文件和重启工作台后结果不变。未命名稿首次“保存并关闭”也能延续进度。本次只修复预览，不改第一阶段的成本和达标判断，第二阶段未启动。

## 从故障到修复

第一阶段两组独立网页都能读回旧记录。工作台二改前有已发报存档，换版后预览来源改变，讲评变成“尚未成功发报”。这次在旧版工作台补验首改，同一文档第 3 关、22 格、横发 12 枚变为第 1 关、0 格，猜想和改答也读不到。[改前](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/baseline-1/01-A-original.png) · [改后](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/baseline-1/02-A-initial.png)

[原预览服务](../../../src/main/workbench/htmlPreview/HtmlPreviewService.ts)用一次性令牌同时确定预览域名和可访问的资源。脚本换版需要新页面，域名随令牌变化，浏览器就切换了 localStorage 存储区。旧数据是否被删除，原观察没有证明。

- 已保存网页按规范化完整路径确定存储来源。未命名稿按文档及本次会话区分。第一次保存成功时，在工作台本机配置中记下文件与草稿来源的关联，避免直接“保存并关闭”时错过交接。关联只含标识，进度由浏览器管理。
- [预览地址](../../../src/main/workbench/htmlPreview/htmlPreviewProtocol.ts)的路径携带独立的随机令牌。重载时轮换令牌，旧入口、相对资源及预览脚本失效。根相对地址由当前来源的有效预览处理，[嵌套页](../../../src/main/security.ts)仍核对所属入口。额外并行标签保持隔离。独立观察、GLX 和导出流程未改。

## 工作台实测

在隔离的 Electron 用户配置中打开 A/index.html。通过作品自己的控件完成解题、猜想、改答、发报和修改草稿。用工作台文档事务依次应用第一阶段 B 组已产出的两版源码，未重新请求模型，未向浏览器存档写入测试数据。B/index.html 直接使用与 A 相同的终稿，存储键均为 `aurora-post-pixel-telegram-v1`。下表的 A、B 指测试文件，和原模型分组无关。

| 操作 | 实际结果 |
| --- | --- |
| A 原稿横发后第一次换版 | 第 3 关、猜想、改答和 22 格图样保留。新讲评显示横 12、竖 24，省 12 枚。[画面](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/current/02-A-initial.png) |
| A 改为同价时竖发，第二次换版 | 横竖各 18 枚，仅竖扫标“本次实发”。两次换版在同一文档、同一会话内完成，修订号 0 → 1 → 2，两次保存均读回 `dirty: false`。[画面](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/current/04-A-followup.png) |
| A 把草稿改成横向 23 格，未再次发报 | 最近成功发报仍为竖向 22 格、18 枚。两次换版都核实来源相同、地址更新，主进程访问前一个入口均返回 404。 |
| 首开 B，再独立横发 | B 是另一来源，初始为第 1 关、0 格、无猜想和发报。横发后仅横扫标实发，费用为 12 枚。[空档](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/current/06-B-blank.png) · [独立发报](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/current/07-B-horizontal.png) |
| 切回两份作品，关开 B，再完全退出并重启 | 重开 B 的文档 ID 已变化。客户端进程 9344 → 70824 后两份文档均为新 ID，各自来源不变。A 保留竖发 18 枚及横向 23 格草稿，B 保留横发 12 枚及 22 格草稿。[A 冷开](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/current/10-A-restart.png) · [B 冷开](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/current/11-B-restart.png) |
| 新建 HTML 网页，从源码编辑器填入终稿，横发后直接关闭标签 | 自动应答原生对话框“保存并关闭”，核对文件落盘和标签清空。重启进程 42416 → 86648，打开新文件，第 3 关、猜想、改答和横发 12 枚均保留。[首存记录](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/first-save-close-1/report.json) · [重启画面](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/first-save-close-1/02-restart.png) |

[一次中途观察](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/verified/report.json)在刚打开 B 时点击讲评，弹窗未出现，等待超时。当时画面在第 1 关，没有取得弹窗内容。最终驱动等文档完成加载、画板建立且预览允许鼠标操作，再用相同点击检查，完整通过。未确定第一次点击未生效的具体原因。

Electron 构建通过。协议、子页、预览生命周期、未命名稿与 CSV 导入的 5 个测试文件共 40 项通过。首存交接改至保存事件后，受影响的生命周期和草稿测试共 24 项通过，含新增的连续另存隔离用例。两轮有重叠。

## 使用边界

本机同一工作台配置、同一文件路径延续进度。另存、复制或移动到其他路径按另一作品打开。外部程序直接覆盖同一路径仍视为原作品换版。作品需自行保存、兼容并读取旧档。仅在页面内存里的临时状态可能随重载消失。未迁移旧版随机来源的历史档，未把运行记录写入源码或交件，未发布或替换已安装应用。

本机复验用 [连续换版驱动](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/verify-lifecycle.cjs) 与 [首存驱动](file:///D:/Guoling-Acceptance/preview-progress-1228/desktop/first-save-close.cjs)。在工作台根目录构建后，以 Node 执行对应脚本，传入构建根目录和新的证据目录名。输入沿用本机留存的第一阶段源码。
