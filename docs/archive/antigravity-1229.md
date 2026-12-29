# Antigravity 探索与集成归档

2026-12-29 · [历史资料与恢复](README.md) · [三条原始验收记录](antigravity-checkpoints-1229.jsonl)

跨轮缓存、交稿节选、语法诊断和复检时的手改保护已随 `9a1662277` 合入主线。同次复检重复写入的修复见 `ac120b2f2`。以下两项留作后续开发参考，本次整理没有改变产品行为、验收脚本或模型调用策略。

## 1. 验收驱动只在交互需要时取帧

隐藏窗口中播放动画时，驱动持续抓取整个窗口会拖慢主进程。W1C 使用固定模型回复、真实局改和保存，每组 5 次。从回复结束到渲染器收到完成通知的中位数，持续抓帧为 33,746 毫秒，点击发送后停止抓帧为 169 毫秒。[狐狸题的独立测量](file:///D:/Guoling-Acceptance/harness-main-stage2-1229/observer-cost/README.md)也观察到了干扰。历史耗时按原值保留，不能据此推算前台产品的提速幅度。

下次调整[桌面验收驱动](../development-plan/benchmarks/harness-main-stage2-1229.md)时，在选区或点击确实需要时开启订阅，发送后释放，下一轮交互前按需恢复。核对等待期间没有多余的抓帧回调，下一次选区、截图和发送仍然可用。产品预览播放和作者主动复看动画沿用原行为。

本机资料含 [W1C 报告](local/evidence/antigravity-1229/exploration/experiments/open-explore-1229/w1c-host-latency-report.md)、[原始计时](local/evidence/antigravity-1229/exploration/experiments/open-explore-1229/w1c-host-latency/results.json)和[旧驱动补丁](local/evidence/antigravity-1229/exploration/experiments/open-explore-1229/integration-kit/host-latency/release-frames.patch)。旧补丁只覆盖单次释放，多轮交互还需恢复订阅。

## 2. 交稿时区分原有布局和本次新增的退化

N5 样例中，自动返修后探测评分提高，但最小触控尺寸从 32 像素缩到 15.5 像素，行为检查从 45/45 降到 44/45。[松林实测](../development-plan/benchmarks/harness-review-stage2-1229.md)也出现过新增一行后主要按钮只露出上沿、继续滚动仍能操作的情形。

可在[现有观察摘要](../../src/main/workbench/execution/pageDelivery.ts)中利用已取得的改前、改后观察。仅当同一作品、视口和交互状态可比，且能对应到同一控件时，说明新增裁切、遮挡、横向溢出或触控区缩小。原来就能滚动的内容单独说明。缺少可比依据时只报当前观察，不推断成因。沿用现有授权和返修流程，不额外抓帧、自动召模、阻断保存或回滚手改。

本机资料含 [N5 反例及复核](local/evidence/antigravity-1229/exploration/experiments/open-explore-1229/w7a-kit-hardening/SUMMARY.md)和[实验对比实现](local/evidence/antigravity-1229/exploration/experiments/open-explore-1229/integration-kit/guoling-quality-loop/self-heal-gate-v2.mjs)。实验验证的是特定样例的退化检测。

## 本机证据和恢复

| 原工作树 | 原分支与提交 | 保留内容 |
|---|---|---|
| `D:/Guoling-Exploration-1229` | `exp/open-explore-1229` · `de1dfe347` | [探索总报告](local/evidence/antigravity-1229/exploration/experiments/open-explore-1229/FINAL_REPORT.md)、[作品画廊](local/evidence/antigravity-1229/exploration/experiments/open-explore-1229/w6b-audit/MASTER_GALLERY.html)、实验脚本、原始输入输出和截图，共 6,919 个实验文件，含 5,489 个 Git 忽略文件 |
| `D:/Guoling-Integrate-1229` | `feat/cache-and-receipt-1229` · `75ca26f45` | [集成验收日志与配置](local/evidence/antigravity-1229/integration/output/acceptance-cache-review-1229/)、[当时的两份测试](local/evidence/antigravity-1229/integration/tests/integration/) |

本机根目录为 `docs/archive/local/evidence/antigravity-1229/`。验收记录前两条从 `exploration/` 查找，第三条从 `integration/` 查找。原有相对路径及两树各自的检查点与历史文件成对保留。独立验收仍在 [cache-receipt-review-1229](file:///D:/Guoling-Acceptance/cache-receipt-review-1229/README.md)，主线的[合并验证](../../output/cache-receipt-main-1229/merged-tests.log)和[重复写入回归](../../output/review-write-reuse-1229/final.log)留在原处。

用 `git for-each-ref refs/archive/20261229/antigravity/` 查看四个本机恢复点。[引用清单](local/evidence/antigravity-1229/refs.json)中的 `branchRef` 指向原提交，`snapshotRef` 还包含该工作树当时未提交的检查点。需要复原时，在空目录用 `git worktree add --detach <目录> <snapshotRef>` 取出快照，再按[文件清单](local/evidence/antigravity-1229/manifest.json)从对应归档子目录补回 Git 忽略的文件。部分历史脚本写有原工作树绝对路径。共享依赖单独连接，原始实发记录只供查阅，未知结果不重发。

普通克隆只带回归档说明、三条历史记录和已合入的主线历史。本机恢复引用、完整实验和验收文件未上传。
