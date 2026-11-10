# HTML 观察消费者 old/new 对照

状态：已完成零模型真实 Chrome 对照。最终 durable job `1794272432622-7e237549` 通过；首跑 `1794272098210-1025d090` 失败完整保留于 `attempt-1/`，未覆写成成功。

## 核心结果

在完全相同的 High 创作离线 HTML 上，旧观察器无法提供三个独立原生页签句柄；新观察器可分别发现、定位并经真实输入操作作者原生页签，实际完成 `0→1→2→0`。

| 验证项 | 旧版 | 新版 |
| --- | --- | --- |
| 原生页签独立句柄 | 0 | 3 |
| 页签 query 结果 | 均为 1280×720 的演示播放视口 | 各自 110×42 的原生对象 |
| 三个 label | 无独立目标 | 01 · 情境、02 · 比较、03 · 建议 |
| 服务操作与真实页面变化 | 不尝试点击不明确目标 | 三次 dispatched/applied；页面索引 0→1→2→0 |

Chrome `157.0.8103.38`，开始 `2026-11-10T01:00:34.727Z`，结束 `2026-11-10T01:00:43.614Z`。模型调用 0，HTTP(S) 请求 0，页面脚本错误 0。每次点击都先由真实 page operation 检验 path/fingerprint 并返回 point，再由 Playwright mouse.click 向 Chrome 发送真实输入；被动前置观察记录三次 `isTrusted=true`、`nativeTarget=true`。没有调用 navigation.go、scene.go 或 player.go；navigation.read 只读取作者原生处理器产生的结果。

## 固定输入与脚本身份

原 HTML：
`output/workflow-reassessment-20261110/explicit-high-creation-5NjWVA/creation-I2iUUe/workspace/雨水去哪儿.html`

开始/结束 SHA256 均为：
`501c8214d2ebb3e3786bc9d3895758a2c3ad66c134a1992705e037c83f015eb5`

大小 9,440,794 字节。作者 HTML、DOM 节点、原生 capture handler、生产 source/dist 均未由此 consumer 改写。

旧模块来源 `dist-electron/main/workbench/observation/HtmlActionPageScript.js`，SHA256：
`22963e767c89d69ff05f1ea6751bdf6528daad646d8b145c7d6217e9f6cb76ad`

新源码来源 `src/main/workbench/observation/HtmlActionPageScript.ts`，SHA256：
`f5904498530eaf56ae44bd6b7cdf2585cbb514ecbd833321f14a9e811b5efb1a`

prepare.ts 固化了旧模块和新源码原字节、exact observe 调用文本及操作函数文本。`scripts.identity.json` 记录的是准备时身份，后续 dist 更新不影响旧版复现。`old-page-script.cjs` / `new-page-script.ts`、`old-observe.js` / `new-observe.js`、`old-page-operation.js` / `new-page-operation.js` 均保留。新源码通过现有 tsx loader 序列化时包含 __name helper；consumer 仅提供局部函数命名 helper，不修改原观察逻辑。

## 首跑失败与唯一 fixture 修正

首跑已确认新旧观察结果差异，但第一次真实点击后，fixture 的 `nativeTarget` 断言失败。原始源码、evidence 和旧/新入口截图完整保留在 `attempt-1/`，对应失败 job `1794272098210-1025d090`。

原因已由最终同次事件的两阶段记录验证：原生组件在 document capture 中处理点击、切换页面并退休旧页的派生 `data-guoling-node-click` 标记；fixture 原先在该 document listener 之后读取标记，因而看到 `nativeTarget=false`。修正仅增加被动 window capture 前置记录，并保留原 document capture 后置记录。三次点击均出现前置 `true`、后置 `false`，两者均为相同坐标的 trusted 事件。真实作者路线继续由独立页索引和 locationId 断言保护，没有删掉或放宽导航与真实输入断言。

## 证据与边界

- `evidence.json`：最终原始服务观察、句柄、page operation 输入/返回、trusted 事件、服务回执、页索引与 locationId、原 HTML 前后哈希。
- `old-entry.png`、`current-entry.png`、`current-step-1-page-1.png`、`current-step-2-page-2.png`、`current-step-3-page-0.png`：来自真实 HtmlActionService image resource 的截图。此结果依据原始回执与页面状态；未把截图文件的存在冒称额外人工视觉审阅。
- `output/execution-checkpoints/1794272432622-7e237549/result.json` 和 `command.log`：最终 runner 通过证据。
- `attempt-1/` 和 `output/execution-checkpoints/1794272098210-1025d090/`：保留首跑失败及其 fixture。

真实部分是 Chrome、未修改原 HTML、旧/新 page operation、HtmlActionService、ObservationImageStore、浏览器输入。context/lease 身份与 frame transport 是明确的 Playwright fixture，限一个 main frame；不声称完整 Electron IPC 端到端、通用 nested-frame adapter、模型端使用验证或整件作品内容验收。服务 receipt 的 goal 仍原样为 unverified；本独立 consumer 仅验证指定作者路线及观察/操作契约。

## 复现

主入口 `consumer.ts`，任务 `task.json`，durable spec `run.spec.json`。任务为 supportOnly。

```text
node scripts/execution-checkpoint.mjs task output/workflow-reassessment-20261110/observer-consumer/task.json
node scripts/execution-checkpoint.mjs run output/workflow-reassessment-20261110/observer-consumer/run.spec.json
```

无需安装依赖，不运行模型，不构建或改写生产 runtime。新的运行会更新根目录 evidence/截图；首跑 `attempt-1/` 保持不变。
