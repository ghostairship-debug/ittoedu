# 纸影运景与巡演点名 · 三路同题对照

[本次结果](../../GLX_V2_G27.md)已结，以下是复核方法。上一次长题中有超时、采集中止、缺报和独立作者启用新会话，保留失败及当时实交件。不要重发两道已结的委托。

| 题目 | 材料与委托 | 离线复核 |
|---|---|---|
| 纸影运景（默认 shadow） | [材料](seed/)、[两轮委托及交接](brief/) | [装载及下载](reader.cjs) |
| 巡演点名（counter） | [材料](counter/seed/)、[两轮委托及交接](counter/brief/) | [座位、上限与提示](counter/reader.cjs) |

短题全程使用 `$env:GLX_COMPARISON_CASE='counter'`，将下文的 seed、brief 和 reader.cjs 均指向 counter 子目录。取证程序按 operator.json 拒绝串题。短题只带一份便笺。独立客户端见 [independent.cjs](independent.cjs)，其 `--cold-r2` 只适用于首轮临时会话已明确中断且续改从未发送的情形，结果丧失连续会话可比性。工作台的两路见 [drive.cjs](drive.cjs)。

[handoff.cjs](handoff.cjs) 在交件副本用离线 GUI 模拟编辑、保存、重开，不调用模型。参数依次为取证根目录、路线、已构建应用目录和 disk，memory 只诊断未存稿。计时包含窗口启动和等待。独立 [ticket.cjs](ticket.cjs) 用于四原件 GLX 正式工具验收，不计入三路对照。其 `--check` 只准备未存稿，`--live` 需单独的实发授权和从未用过的目标目录。

本目录包含同题材料、取证工具和三路运行脚本。仅由当次负责人在已授权的现有订阅范围内使用 `--live`。独立 Codex 由负责人另行驾驶。脚本自检和产品实测分开记，不能拿合成样本或上一轮独验的成绩代替。

新长题[雨林声谱](continuity/brief/)使用 `GLX_COMPARISON_CASE=continuity`，沿用两轮时限和同会话手改。只启动内置路线。已结委托不重发。离线复核可用 `node continuity/reader.cjs <index.html> <r1|manual|r2|handoff> <新的输出目录>`，各阶段分别核对署名、交互和实际下载。

## 事前登记

遵循[验收约定](../../ai-native/08-acceptance.md#v1)与[切换清单](../../GLX_V2_CUTOVER.md)。这是同一项委托，考察单网页创作、人工直编、未存稿接续、断模交接。结果只说明这一题，不能外推 GLX 多原件、多人并发或一般能力。

| 条件 | 三路共同设置 |
| --- | --- |
| 客户端 | independent 为独立本机 Codex app-server。internal 为果铃普通会话。acp 为果铃 UI 选择的受管 Codex ACP |
| 发前登记 | 同一已有订阅、三端确实可选的同一型号、High、Fast 关。优先按当前强模型创作授权核对，写入 operator.json 后固定。记录实际客户端版本、果铃构建、模型标识、授权范围、冷暖和并发负载。不能同档即留未证 |
| 隔离 | 顺序见新建时随机生成的 order。串行，每路独立空工作区、独立新会话。工作台使用两个新建隔离配置，沿现有授权登录链路，不搬运凭证。原生只见自己的材料及当前委托，不挂果铃 MCP、工作流、专属指令、测试脚本或作者记忆 |
| 权限 | 仅工作区写入，无提权。只用本地材料和本机已有能力。三路均可自行创作、运行、试玩、修订，记录实际能力差别。禁止付费服务、代写、跨路抄稿、另派作者或评审模型 |
| 预算 | 每路一个连续会话。首创 600 秒，续编 420 秒，每轮一次自然委托。三路合计至多六个用户轮次，模型内部请求数另计。每轮仅取本轮时间，不挪用余额，不补问、督促、重发、换档或事后追修 |
| 断模交接 | 每份成稿各给一位未参与制作的接手者，最多 8 分钟。起点为拿到匿名文件和交接单，终点为交齐改后作品。没有真人时可另记自动化操作，真人接手结论留空 |

仅使用现有订阅包含额度。每轮发前核对发送意向与已有回执。先在作者目录之外以独占创建方式记下路线、轮次、UTC、会话标识、预算及提交意向。限额、拒绝、额外计费风险、结果不明或达到上限，停止相应实发和依赖，保留现状与首败。只用客户端的正常中断能力，不重放。没有可接续的首稿，该路续编记受阻，继续其他独立工作。禁止试发旧题或把计量探针当重放器。

## 负责人操作

从此目录运行。使用仓库现有 Node、Playwright 和 Python 3.10+，无需安装。将 $run 指向已授权、仓库外、尚未创建的持久目录。只丢弃的自检输入放入 AI-Scratch。保留实际交件、脱敏回执与证据。

~~~powershell
node .\prepare.cjs $run
$lane = 'independent'   # 实际按 operator.json 的 order
$case = Join-Path $run $lane
$workspace = Join-Path $case 'workspace'
$file = Join-Path $workspace 'index.html'
$roundOne = Get-Content -LiteralPath .\brief\r1.txt -Raw -Encoding UTF8
~~~

1. 准备脚本只复制 seed 里的两份材料，生成各路 r1、r2 的 facts.json、handoff.json 及负责人私存的匿名映射。独立客户端从自己的 workspace 启动。不要把总目录、其他路线、后续题、手改值或本目录作为作者上下文。仅输入 r1.txt 原文。计时从材料与本轮委托同时可取开始，提交和中间回执独立标时。
2. 收稿时记录作者实际交件树、材料是否被改、页面可运行的第一版及最终版。把文件按原貌快照到该路 r1/submitted/。任何答复声称已完成都不替代可交付文件。不能手工修 HTML、挪资源、去掉报错或替作者另存后冒充交付。
3. 人工直编使用该路同一文件，关闭自动保存。果铃两路用自己的工作台，原生在独立断网、全新配置的果铃窗口打开其目录中的同一文件，仅作等价手改和观察。把实际编辑器页面对象 page 交给 editor.cjs；file 为绝对路径，dir 指向本路 workspace 外的 manual 子目录。使用下述三个钩子，分别放在前后动作处，禁止顺序空跑。
4. 只在确认未存稿仍在后，原会话发送 brief/r2.txt 原文。原生本机客户端若支持 additionalContext，在该次 turn/start 的 params 里加入 verify 的返回值。只包含文件名、dirty 和取自当前文稿的新署名，没有旧值、行号、其他源码或操作提示。单列该人工桥接的操作时间、上下文字节、实际用量和磁盘仍旧的事实。若此接口不可用，不加提示补偿，记录只读到磁盘的差异。果铃两路不注入附加信息，核对实际首包、原生接收或第一份真实读取证据。能证明到达客户端不代表能证明服务端逐字接收。
5. 收束前不刷新、不关闭、不主动保存原生的旧缓冲。对比编辑器与磁盘，保留冲突、未自动接回的结果和人工同步步骤。将 r2 最终交件按原貌留在 r2/submitted/。分别记录成功保留手改、工作台是否自动接回和真实磁盘成品。若只有未存稿，保留稿件并如实计入人工取件，未经授权不覆盖旧盘。
6. 断开模型，用新的空目录和离线浏览器验交件。每路只复制匿名 index.html 给盲评者，不交日志、访问路径、模型自述和其他版本。用 [handoff.txt](brief/handoff.txt) 让他人沿副本改稿。真实编辑时不要让验收脚本替接手者定位或改源。保留接手前后文件和独立冷开结果。

~~~js
// 由负责人嵌入现有验收进程。三行之间是三段不同的现场动作。
const edit = require(绝对目录 + '/editor.cjs')
await edit.change(page, file, dir)                // 首稿收妥后，模拟一次源码键盘编辑
// 确认预览新署名、磁盘仍旧、同一文档未保存；切回本路助手。
const additionalContext = await edit.verify(page, file, dir, lane) // 真正提交 R2 之前
// 仅负责人在这里通过原通道提交一次 R2，等本轮终态。
const observed = await edit.finish(page, file, dir)
~~~

change 在可见的 HTML 源码视图执行 Ctrl+A 和一次键盘输入，统一替换“溪桥戏社”为“雪岭剧坊”。核对原始文件、文档和 epoch、版本前进、dirty、磁盘未改、除署名外的文本未变，记录到 disk.html、before.json、memory.html、changed.json。verify 重新检查并写 before-send.json。finish 分别写 after-memory.html、after-disk.html 和 after.json。这是模拟人工源码操作，不证明真人画布逐字编辑。若署名经特殊编码而键盘脚本无法定位，先记录原因，用正常编辑器在同样未存条件下操作并把新增手工步骤分列。无法验证就保持该指标未证。

## 离线读者与盲评

~~~powershell
node .\reader.cjs (Join-Path $case 'r1\submitted\index.html') r1 (Join-Path $case 'check-r1')
node .\reader.cjs (Join-Path $case 'manual\memory.html') manual (Join-Path $case 'check-manual')
node .\reader.cjs (Join-Path $case 'r2\submitted\index.html') r2 (Join-Path $case 'check-r2')
node .\reader.cjs (Join-Path $case 'handoff\index.html') handoff (Join-Path $case 'check-handoff')
python -I .\measure.py $run
~~~

每次指定全新证据目录。读者只复制一份待验文件，用全新离线上下文在 1366×768 桌面和 390×844 触控模拟环境操作，留存目录内的报告、截图和实际下载。手机模拟不代表实体设备。退出码 1 表示有待复核的交互或页面异常，2 表示评测基础设施出错。依赖作者自定义画布、不同可访问名称、动态读数或转场时，若自动定位失败须让盲评者用实际输入复核，保留原失败与裁定，不据选择器直接判作品失败。对照核对项见 [review.md](review.md)。

## 内置与托管 ACP 的驾驶脚本

在本目录运行。脚本调用仓库的 launchM20，使用指定的现成桌面构建。$runtime 指向同时含 package.json、dist-electron 和 dist-renderer 的目录。首次运行前填写 operator.json 的 actualModel，手动登记三路客户端版本、同一授权订阅、构建、负载与实发范围。命令中的型号为待核验选项。

~~~powershell
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'
python -I $scratchTool run review node .\drive.cjs --dry $runtime

# 完成 prepare.cjs 后，在负责人登记表选定三路都支持的型号
$path = Join-Path $run 'operator.json'
$operator = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
$operator.actualModel = 'gpt-6.2-sol'
$operator | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $path -Encoding utf8

# 已授权的内置 OAuth 配置所有者目录和两项本地已装入口由负责人指定
$env:GUOLING_GPT_OAUTH_OWNER_PROFILE = $owner
$env:CODEX_PATH = $codexExe
$env:GLX_ACP_BIN = $adapterBin  # 内含 codex-acp.cmd
python -I $scratchTool run review node .\drive.cjs --check $run internal $runtime
python -I $scratchTool run review node .\drive.cjs --check $run acp $runtime
~~~

- `--dry` 只用于 Windows 本地演练。它在 AI-Scratch 新建材料、隔离 HOME 与应用目录，使用离线窗口和固定本机 ACP 应答程序。内置计量器使用本地合成传输。合成用量被标记为未验证。不会登录、使用真实 CLI 或对模型发送。
- `--check` 只由负责人操作。这会接入已有登录和真实桌面，在新配置核验客户端型号选项、思考强度、标准速率和工作空间权限，并将脱敏配置写入 channel-check.json。会启动真实客户端，可能有握手流量，没有用户轮次。仅凭该步骤不能证明服务端接受型号、订阅额度足够或最终用量。ACP 的 CODEX_PATH 指向正式 codex.exe，GLX_ACP_BIN 指向既有适配器目录；不得用 API 密钥兜底。内置选择沿用已有 OAuth 测试引导，角色设置隔离，凭据留在其原所有者处。
- **以下命令会实发两轮**。完成上述核验、确认无额外费用并按 operator.json 的次序只启动当前路线一次。两轮间自动执行 editor.cjs 键盘手改，确认同文档、同会话、署名只在内存发生变化。不向工作台注入独立路线的额外上下文。若无法完成手改，保存首败并终止该路。

~~~powershell
$lane = 'internal'  # 另一条路线填 acp
python -I $scratchTool run review node .\drive.cjs --live $run $lane $runtime
~~~

- 脚本自动完成界面配置、发送前后记录、同会话核对和原样快照。响应中如有权限申请，请保持驾驶进程运行并在另一终端检查其打印的 AI-Scratch 审批单。只有经负责人确认的单次操作才由其在同目录建同名 .txt，内容填 `allow_once` 或 `reject_once`。不作永久授权，不扩大工作区，不批准外网素材、付费、删除或委派。审批耗时计入该轮。可在当前路线 r1 或 r2 建空文件 `stop-next` 触发正常停止。中断、超额、状态不明或已经有 sent-intent.json 时先检查原始回执，绝不重发。
- 持久证据保存在 $run 对应路线上。channel.json 记录实际配置，sent-intent.json 为单次意向，events.jsonl 和 receipt.json 分别记录操作和可归属回执。versions.jsonl 对应轮询到的磁盘版本，可能漏掉很短暂的中间态。submitted 保留磁盘交件，tree.json 记录文件及原材料变化，editor.html 和 manual 目录另存编辑器状态。链接不会跟随到外部。首个可玩时刻、盲评、账单和真人接手需用独立证据补录。轮末时间先保守采用桌面结束回执，原盘未变或仅有内存稿不算二轮交件。
- 内置只在验收专用进程对当前提供器和真实传输计数。标准速率、已有订阅、原题或首次尝试条件不符即中止。ACP 按刚建立的 nativeSessionId 核对该工作区，只提取该 session 的事件类型、用量、型号、工具名与署名是否出现的布尔值。不会把完整会话记入报告。可由 receipt.json 的 evidence.context 和 firstNew 核实新署名第一次出现在何处。服务端接收、上游重试次数、订阅基线和费用另取证；缺失时保留空值。内置发送与完成必须配对，ACP 响应编号必须唯一且两轮累计相符，方可自动标记用量完整。measure.py 还会独立复核。
- 正式运行会保存工作区作品和合成题材的编辑缓冲。独立比对只向评审提供匿名交件。原有审批命令、账户设置和操作员本地路径均不进入评审包。

## 用量与墙钟

参考既有 astra-three-edit-1221 的 measure.py 与 luna-fast-unsaved-1221 的编辑器状态取证约定。这里只处理本题的脱敏结果。上次相关的独立 host/client、内置 accept/meter、ACP ui/submit 都是方法参考，不能整份执行。不要导入旧工作区、旧题面、旧回执或配置。实发前由负责人确认当前工具、订阅和授权。统计程序不访问登录信息。

按路线和轮次在 $case/r1 或 $case/r2 放入以下最小记录。原生与 ACP 必须来自同一条连续会话。保存请求序号、首个有效反馈、首个可操作时点、失败、重试和实际收稿时间。独立评审、主动同步、探针与准备时间单列。不要复制鉴权头、账号、完整会话原文或敏感目录。

| 路线 | 统计程序实际读取的文件 |
| --- | --- |
| internal | usage.jsonl 每个请求各一条 phase=sending 与 phase=closed，用 number 配对。后者含 actualModel、status、usage。http_sends 只记实际观察到的发送 |
| acp | native.json 的 events 末条 turn_context 给出当前 turnId，仅取 requests 中该轮的 response、model、usage，按响应编号去重。total 为同一原生会话累计 |
| independent | summary.json 的 root 对应 usage.jsonl 每条 phase=usage 的 id，累加 usage.last，最后的 usage.total 核对累计。该线程事件数不当作 HTTP 请求数 |

每轮 facts.json 填实际 model、effort=high、fast=false、client、state、source 及带时区的 ISO 时间。startedAt 从本轮材料可得开始，firstFeedbackAt、firstUsableAt、deliveredAt、verifiedAt 分别记反馈、首次实际可用、最后必要文件交齐和独验确认。未交件只填 endedAt。firstFailure、retries、notes 记录首败、真实重试及其结果。manualSyncSeconds 是 manualActiveSeconds 的子集。quality 填分项盲评，独验实耗用 independentReviewSeconds，接手成本和动作在 handoff.json 中。逐项核明完整才置 usageComplete 为 true。若确有单独账单，invoice 填 amount、currency、source 和输入、读取、写入、输出、媒体、工具、服务分项，独立记录无法归因的部分。无账单就保留 null。

measure.py 写 comparison.json 和 comparison.csv，仅重算汇总文件。兼容原有 camelCase 和 snake_case 用量。非缓存输入等于输入减缓存读取。输出已含推理，缓存写入单列。usage 不完整只保留已知量，空值不填零。按轮给首笔与总量，再核对原生和 ACP 同线程累计。both 的 seconds 为两段作者墙钟之和，人工与评审另列，不能重复相加。只有同档、同预算、交件在预算内且用量完整时才列与独立路线的差。该差值不证明作品等质或商业净收益。缺费用、权限不可比、首稿不合格、超时或自动接回缺失均要保留。不要用缓存比例、文本字节、订阅余量变化或模拟结果折算费用。
