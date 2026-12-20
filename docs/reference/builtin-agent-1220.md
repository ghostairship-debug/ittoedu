# 内置 Agent 执行与请求前缀专项

在 `5a24b37ed` 的独立工作树实现。离线复原中，正常投影消除了 44 处提前改写。保留原尺寸图片会放大传输量。实发请求数、非缓存输入、创作和续改质量仍待主线集成后独立验收。

## 旧请求说明了什么

证据为 `fc9e82504` 的 `output/ai-native-ultra/astra-three-1220`，仅使用说明和内置组的摘要、计量、请求结构与动作记录。三组均交付。内置组 60 次请求，共输入 2,374,492，缓存 1,030,011，非缓存 1,344,481，输出 31,936。同题外接 Codex ACP 和独立 Codex 的非缓存输入分别为 64,499 和 68,434。旧题不能用来计算本次节省量。

- 首包非缓存 1,534。第 30 至 60 包占非缓存输入的 86.7%。普通入口组装时清空了 `stableSystem`，丢失及时交付指引。历史首包仅记录指令长度 478 字节，缺少正文。现已用普通入口发给本地替身的实际请求体核实指引存在。
- 前 59 轮都有模型工具调用，共 62 个顶层调用，含 19 次 `programmatic.execute`、17 次 `html.observe`、9 次 `file.read`。第 44 至 50 包交替观察桌面与窄屏，共消耗 254,818 非缓存输入。第 45、47、49 包的视口和查询相同。记录不能证明每次观察都多余，也没有显示这 59 轮中有宿主在正常终答后强制续跑。
- 59 对相邻输入中有 44 对首次改动落在历史归档处。首处为推理项 37 次、工具回执 6 次、消息 1 次。例如第 9 包把早先 9,594 字节的推理项连同 245 字节调用和 208 字节结果改写成两段归档。旧的 8 KB 判定计入整条原生封装，短工具操作也会提前触发。旧版还会因后来的不同视口或版本而改变早期画面。

## 复用依据

| 依据 | 在果铃复用的机制与边界 |
| --- | --- |
| [Codex 执行循环](https://openai.com/index/unrolling-the-codex-agent-loop/)与[增量判定源码](https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/codex-rs/core/src/client.rs#L1999-L2030) | 有工具调用时执行并回传结果，正常终答收尾。比较请求时同时看非输入属性、旧输入和原生输出。现有 HTTP 适配器继续发送完整历史。增量传输依赖服务端会话及确认，不能套用 Rust WebSocket 客户端。 |
| [Codex 历史规范化](https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/codex-rs/core/src/context_manager/history.rs#L1427-L1436)、[压缩边界](https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/codex-rs/core/src/compact.rs#L755-L857)及[公开压缩协议](https://developers.openai.com/api/docs/guides/compaction/) | 原生工具组和回执成对保留或退休。在实际压力下建立可复用边界，保留当前输入和最近工作。沿用本地日志、来源回读和已有摘要服务，跨供应商不引入专属压缩端点或服务端状态依赖。 |
| [Gemini CLI 追加重试信息](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/core/src/core/geminiChat.ts#L1169-L1172) | 动态事实放在尾部，维持系统说明稳定。沿用果铃已有恢复路径，未引入其自动提示策略或 SDK。 |
| [提示缓存协议](https://developers.openai.com/api/docs/guides/prompt-caching/)与[Codex 会话路由](https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/codex-rs/core/src/client.rs#L884-L892) | 工具定义、图像及其细节参数都影响前缀。直接复用 `providerSessionAffinity.ts`，受支持的官方 API 使用 `prompt_cache_key`，用户参数优先。ChatGPT OAuth 沿用限定作用域的 `session-id`。其他接入不加猜测字段。路由提示不保证命中，实际命中只看服务回执。 |

[Codex 许可](https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/LICENSE)和 [Gemini CLI 许可](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/LICENSE)均为 Apache-2.0。本次复用通用策略，直接调用仓库现有协议实现、预算器、图像处理与授权网关。未复制上游源码、引入新依赖或要求安装外部 Agent。

## 合并边界

- [ExecutionEngine.ts](../../src/main/workbench/execution/ExecutionEngine.ts) 的启动、工具刷新和 `prepareContext` 负责指引、已披露工具、状态变化和工作流输入。首次 GLX 提示跟在完整工具回执之后。新版本追加变化，显式重读仍返回请求的正文。旧句柄、旧版本或笔记不能授权写入。
- 同文件的 `preparePayload`、`prepareContext`、`reduceRejectedInitialPayload` 与请求失败处理按适配器实际序列化结果计量。以上轮有效用量校准新增输入，保留已接受的压缩边界。明确拒绝的 HTTP 413 按字节缩小，窗口错误按上下文处理。首包显式附件可退为来源引用，保留宿主事实。未知结果不按拒绝重试。
- 同文件的终答路径及 `saveInitialCreatedCourses` 保留首次 GLX 保存与真实失败回执，去掉收尾时强制观察、因旧待办要求模型再检查的循环。运行中任务、工作流、截断和已接收的用户调整仍按各自状态处理。恢复时 `sameScopelessOperation` 对缺少目标范围的旧编辑比较实际载荷，换句柄或包装为批量不能重放同一修改。有范围的操作仍按真实目标区分。
- [ExecutionContextProjection.ts](../../src/main/workbench/execution/ExecutionContextProjection.ts) 日常投影保留原生调用、回执、已读页和观察。只有压缩才按整组归档，沿用单条交付预算和 `context.read`。压缩后保留当前节点及依赖，原日志不改。
- [ExecutionModelImageProjection.ts](../../src/main/workbench/execution/ExecutionModelImageProjection.ts) 和 `deliverObservationRound` 对默认网页布局预览首次生成有标记的 WebP 工作图，沿用原尺寸上限，连同说明更小时才采用。后续切换视口不改旧图。日志原图可回读，显式原图和高细节不走该有损策略。[OpenAI 图像协议](https://developers.openai.com/api/docs/guides/images-vision/)接受 WebP，其他兼容服务仍取决于实际支持。

主树集成还将同一预览处理用于普通 GLX 画面，明确裁剪、原图、高细节与专门评审沿原路径。旧任务的无范围未知写入比较排除不改变操作的依赖项，省略格式不能证明是另一笔替换。小窗口放不下完整摘要时，恢复记录保留全文，发包使用能容纳的节选。详见[同稿交付和恢复实测](../../output/ai-native-ultra/builtin-main-1220/主树集成.md)。

本专项不改编辑器、原生映射、外接 ACP、项目检查点或主线交付配置。合并时优先核对上述共享函数，再由原主验证当前稿交付。

## 离线对照与局限

在仓库根目录运行以下命令，参数指向保留的内置组回执目录。脚本只读数据，将动作参数作为字符串交给投影和 Responses 序列化器，不调用模型或执行工具。

```powershell
node --import tsx scripts/compare-builtin-prefix.ts 'D:\果铃工作台\output\ai-native-ultra\astra-three-1220\internal'
```

| 相邻对及字节累计 | 旧实测 | 旧投影复原 | 新投影复原 |
| --- | ---: | ---: | ---: |
| 输入纯追加 | 15/59 | 15/59 | 59/59 |
| 同时沿用原工具及指令 | 13/59 | 13/59 | 56/59 |
| 输入项累计字节 | 118,572,512 | 137,814,716 | 860,408,353 |
| 其中图像字段字节 | 108,811,451 | 128,192,320 | 835,368,664 |

对照用相同数据和序列化器，旧投影取自 `5a24b37ed`，复现 44 个首次改写位置。新投影沿用第 5、7、31 包的工具变化。回执缺少完整正文、签名和截图，按字段长度构造替身，未模拟原图处理、窗口降级、模型选择或服务端缓存。最后一包输入项从实测 6,047,359 字节变为未处理替身的 66,158,424 字节。表中累计字节反映保留全部工作图的传输风险，不能换算 token 或命中率。

独立的 1280 × 720 渐变与小字合成样图，PNG 69,175 字节，工作图 12,116 字节，带说明的整条消息从 92,345 降到 16,996 字节。局部查看可辨 12 与 16 像素文字，有轻微色差。样图无法推算历史截图的压缩比。

离线验证覆盖实际适配器出包、普通聊天不写稿、授权编辑和并发修改、GLX 首存与失败、停止及恢复、过期与未知操作、原图回读、20,000 窗口、413、工作流压缩及 OAuth 会话隔离。使用定向 Vitest 场景、本地替身及 TypeScript 检查。未做产品实发。独验应以新题同时核对可运行可续改的交付、真实回执用量、模型主动观察次数、宿主续跑原因及实际请求体量。
