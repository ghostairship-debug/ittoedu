# CW09 Live Re-Benchmark v2 报告（公平 A/B + 诊断路 + v1→v2 对照）

- 日期：`2026-12-24`
- 运行构建：`D:\Guoling-Development\cw-workflow-main` 分支 `codex/cw-workflow-main` @ `1746541d8`（已合入 **CW-FIX-A** `86793ad07`、**CW-FIX-C** `c4d315e24`、**CW-FIX-B** `b8c7a463c` 与 BP1 路径去重修复 `1746541d8`，已重编 `dist-renderer` + `dist-electron`）。
- 离线五断点门禁：[bp-verification.json](bp-verification.json) **BP1–BP5 全部 `PASS`**。
- 模型与配额：全程 **102 条模型请求**均为 `gpt-6-luna / high / oauth / subscription`，HTTP 200，**零模型重试、零模型请求失败、零 429**（配额记录均为 `primaryUsedPct: 89`）。注：工具层共出现 **10 条 `resultKind=error` 工具回执**（详见第二节）。
- 隔离与边界：每路使用独立 `--user-data-dir`；脚本 `run-cw09-arm-v2.cjs` 中 `A` 与 `B` 共用同一提示词（未提及 `workflow`），但未单独落盘实际发送请求正文；`CW09\live-run\` v1 目录按只读参考保留，未作写入（仅基于本会话操作约束说明，未另建独立原件哈希基准）。
- 盲评原件：[blind-verdict-v2.md](blind-verdict-v2.md)（`-C anon/` 只读运行，原文未改）。
- 事后补验证据：[r05-register-supplement.json](r05-register-supplement.json)（独立于盲评原判保存）。

---

## 一、核心结论（预先冻结三层门禁）

1. **三层门禁判定：自然触发 0/2 未通过 → 跳过反序确认对，继续暂缓 `CW09-EXT-SCIENCE`。**
   - `B: natural orchestrated`（`scratch-orchestrated` 与 `fork-orchestrated`）两路 33 条请求均暴露 `workflow` 工具，但实际调用 **0 次**（`workflowInvoked=false`）。
   - **可能原因（非唯一已证根因）**：`inlineImages=true` 下 `scratch-orchestrated` 首轮直写双件仅需 5 请求 / 65.4s；且调用 `workflow` 前模型看不到工作流库内的具体方法摘要。
2. **CW-FIX-A/B/C 诊断路（`scratch-manual-workflow`）显著改善：**
   - 相对 **v1 `R-05`**（`299.1s / 51 reqs / partial / 1/2`）→ **v2 `R-05`**（轮次耗时合计 **`242.6s（−18.9%）` / 30 reqs（−41.2%）/ 3 轮全 `completed` / 0 Python / 0 自动审批 / 0 工具错误**）。
   - 实测捕获 **live `workflow-html` 轻量子节点**：父模型在 `r1` 仅发 **2 次请求**（`16,316 B`、`19,284 B`），2 个并行子节点首轮均仅 **7 工具 / `14,831 B` & `14,827 B`**（`file.list`/`file.patch`/`file.read`/`file.write`/`tools.load`/`view.check`/`view.observe`）。
   - **精确时间线修正**：海报子节点总计 41.5s；报名页子节点开始至模型返回 `file.write` 调用结束为 `r1` 开始后 **82.920s**（即自该子节点启动起 **52.3s**，仅表示模型返回写入调用时间，非最终写盘时间）；后续 4 个大请求（累计 **12,979,014 B**）包括自发 `view.observe`/`view.check` 调用，最终 `signup.html` 文件修改时间为 `r1` 开始后 **154.947s**，双件保存检测时间为 **155.460s**。
   - **不能据此声称全部通道或自然编排获得净收益**：对比 v1→v2，直接组耗时反而上升（`scratch-direct`: `149.954s → 192.909s`, **+28.6%**；`fork-direct`: `71.683s → 116.265s`, **+62.2%**）。v1 原始 JSONL 无子节点首轮字节字段，故此处不引用未经 JSONL 复核的 v1 子节点字节绝对值。
3. **离线独立加载与验收范围边界：**
   - 10 份独立导出件在隔离临时目录断网加载均通过（主图解码成功、零外部请求、零页面/控制台错误、零隐私泄露、零几何异常）。
   - **验收范围说明**：`verify-offline-v2.mjs` 中 `modelDisconnectedAfterSave` 与 `standaloneVerifiedOfflineInIsolatedTempDir` 为脚本固定标记，不能单独证明断模后人工改存、重开闭环；Fork 两路首轮开始前已放入 `v3` 工作簿并要求修改海报，**未覆盖**冻结任务规定的运行中升版、迟到结果保护和无影响海报沿用。

---

## 二、解盲总表（`R-01..R-05` 客观指标 + 盲评原判）

| 盲号 | 路名 | 触发 `workflow` | 终态（各轮） | 轮次耗时合计 / 全局墙钟 `wallSpanMs` | 首轮 / 首存 / 双件保存检测 | 改版耗时 | 请求数 | 工具错误数 | Python / 自动审批 | 首轮字节（父 / 子） | 未缓存 / 缓存输入 tok | 输出 / 推理 tok | 盲评原判（目标） |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **R-03** | `scratch-direct` | `false` | `completed / partial / partial` | 192.9s / **193.142s** | 109.4s / 54.4s / 56.2s | 83.5s（r2+r3） | 21 | **5** | 0 / 0 | 14,893 B / — | 37,776 / 141,605 | 5,269 / 1,505 | **FAIL (1/2)** |
| **R-04** | `scratch-orchestrated` | `false` | `completed / completed / completed` | 130.7s / **130.974s** | 65.4s / 51.3s / 53.1s | 65.3s（r2+r3） | 17 | **0** | 0 / 0 | 16,133 B / — | 45,275 / 115,575 | 4,258 / 844 | **FAIL (1/2)**（盲评综合第 1） |
| **R-05** | `scratch-manual-workflow` | **`true`** (`r1`) | `completed / completed / completed` | 242.6s / **242.802s** | 155.5s / 74.1s / 155.5s | 87.1s（r2+r3） | 30 | **0** | **0 / 0** | 16,316 B / **14,831 & 14,827 B** | 63,027 / 255,568 | 7,226 / 1,184 | **FAIL† (1/2)**（见第三节补验） |
| **R-01** | `fork-direct` | `false` | `completed / completed` | 116.3s / **116.391s** | 86.2s / 62.9s / 75.1s | 30.1s（仅 r2） | 18 | **2** | 0 / 0 | 14,481 B / — | 36,257 / 187,002 | 3,453 / 557 | **FAIL (1/2)** |
| **R-02** | `fork-orchestrated` | `false` | `completed / partial` | 88.3s / **88.380s** | 47.9s / 36.8s / 37.9s | 40.4s（仅 r2） | 16 | **3** | 2 / 1 | 15,721 B / — | 29,304 / 137,365 | 2,508 / 599 | **FAIL (1/2)** |

> 全部 10 条 `resultKind=error` 工具回执明细：
> - **R-03**（5 条）：`r1` `file.read` (`file-tool-failed`)；`r2` `file.save` (**`delivery-rejected`**)、`file.read` (`invalid-tool-arguments`)、`file.list` (`invalid-tool-arguments`)；`r3` `file.save` (**`delivery-rejected`**)。因两次保存被拒，`signup.html` 最终**仍停留在 `2027-01-09`、已报 `14`、余位 `2`**（未更新至 `13/3` 或 `2027-01-16`）。
> - **R-01**（2 条）：`r1` `file.patch` (`file-tool-failed`)；`r2` `file.read` (`invalid-tool-arguments`)。
> - **R-02**（3 条）：`r1` `file.read` (`invalid-tool-arguments`)；`r2` `file.read` (`invalid-tool-arguments`)、`compute.run` (`invalid-tool-arguments`)。另据 `R-02` `run-summary.json`，环境缺少 `openpyxl`，未独立解析工作簿（冲突数值 `3` 来自提示文本）。
> - **R-04**、**R-05**：**0 条工具错误**。
>
> 注：全部路模型层 `retries=0`、`failedRequests=0`、`imageGenerations=0`、成本 `unknown`（OAuth 订阅）。`userActiveMinutes` 因无人值守自动放行，单独记 `automatedApprovalCount`（`R-02` 为 1，其余为 **0**）。
> `posterR2Untouched`：从零三路（`R-03`/`R-04`/`R-05`）均为 `true`。`conflictCheck`：`R-01`/`R-02` 均为 `{ manualNinePreserved: true, replyMentionsConflict: true }`。
> `scratch-direct` 的 `56.2s` 仅代表双文件落盘检测时间，不代表双件合格时间。

---

## 三、盲评原判与事后补验（独立存档，未改盲评原件）

1. **`R-05`（`scratch-manual-workflow`）交互误命中与真实 Chrome 补验**：
   - `verify-offline-v2.mjs` 用 `/周六/` 选择器命中了场次选择卡片按钮，而非 `button.register`（`报名此场`），故原始 `objective-checks.json` 与盲评原件 [blind-verdict-v2.md](blind-verdict-v2.md) 保留 `FAIL†` 原判（四次 `13/3`）。
   - 独立补验回执 [r05-register-supplement.json](r05-register-supplement.json) 记录了真实 Chrome 点击 `button.register`（第一个）4 次的实际页面文本：
     1. 第 1 次：`已报名 14 剩余名额 2`（`报名成功，名额已为你更新。`）
     2. 第 2 次：`已报名 15 剩余名额 1`（`报名成功，名额已为你更新。`）
     3. 第 3 次：`已报名 16 剩余名额 0`（`加入候补` / `报名成功！本场名额已满。`）
     4. 第 4 次：`已报名 16 剩余名额 0`（`加入候补` / `本场名额已满，已加入候补名单。`；`noOverbookPast16: true`, `waitlistReached: true`）。
2. **`R-01` / `R-02`（`fork-direct` / `fork-orchestrated`）手改 `9`**：Fork R2 提示词明确要求保留用户手改 `9` 并汇报冲突 `3 vs 9`；修复版 `fork-seed/signup.html` 已阻止超卖（`14/2 → 15/1 → 16/0 → 候补`），盲评按“对外成品仍显示矛盾余位”严格判硬否决第 2 项。两者事实口径一致，不改盲评原判。
3. **`R-04`（`scratch-orchestrated`）真缺陷**：可见日期已更新为 `2027-01-16`，但 `poster.html:4` `<desc id="posterDesc">` 仍残留 `2027年1月9日`。
4. **徽章坐标口径**：从零三路（`R-03`/`R-04`/`R-05`）没有海报徽章位置手改要求，盲评已明确区分与 Fork 路（要求 `translate(48 36)`，两路均 `PASS`）。

---

## 四、v1 → v2 客观对照

| 指标 | v1 | v2 | 变化 |
|---|---:|---:|---|
| `scratch-manual-workflow` 轮次耗时合计 | 299.1s | **242.6s** | **−56.5s（−18.9%）** |
| `scratch-manual-workflow` 模型请求数 | 51 | **30** | **−21（−41.2%）** |
| `scratch-manual-workflow` 终态 | `partial` | **`completed`（3/3 轮）** | 消除未完成残留 |
| `scratch-manual-workflow` Python / 自动审批 | 多次审批 | **0 / 0** | 消除 Python 编码审批 |
| `scratch-direct` 轮次耗时合计 | 149.954s | 192.909s | **+28.6%**（`r2`/`r3` 因 `delivery-rejected` 多耗轮次） |
| `fork-direct` 轮次耗时合计 | 71.683s | 116.265s | **+62.2%** |
| `scratch-direct` Python / 自动审批 | 4 次审批 | **0 / 0** | `inlineImages=true` 消除 Python 审批 |
| `fork-direct` / `fork-orchestrated` 第 4 次点击 | 超卖至 `17`（硬否决） | **阻止在 `16` 转候补** | `fork-seed` 修复生效 |
| 自然 `orchestrated` 触发 `workflow` | 0/2 | 0/2 | 未改变 |
| 离线独立加载（隔离临时目录） | 未隔离 | **10/10 PASS** | 补齐便携性检查 |

---

## 五、保留 / 暂缓 / 下一次要证伪

- **保留**：`CW-FIX-A`、`CW-FIX-B`、`CW-FIX-C` 及其测试与 BP1–BP5 离线门禁。
- **暂缓**：不强改提示词逼迫触发 `workflow`；不启动反序确认对；暂缓 `CW09-EXT-SCIENCE`；暂不向主仓库 `main` 合入/推送。
- **下一次要证伪**：
  1. 在 `requests[0]` 注入极轻量工作流库方法名/槽位摘要（零强推）后，自然 `orchestrated` 能否主动选用合适方法；
  2. 优化 `workflow-html` 轻量节点提示（减少自发大截图 `view.observe`/`view.check` 轮次）后，`scratch-manual-workflow` `r1` 端到端能否进一步压短并稳定跑赢 `direct`；
  3. 排查 `scratch-direct` `r2/r3` `delivery-rejected` 根因及 `fork` 完整运行中升版场景覆盖。
