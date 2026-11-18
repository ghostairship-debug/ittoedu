import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const base = path.resolve('output/creation-remediation-20261111/performance')
const read = async name => JSON.parse(await fs.readFile(path.join(base, name), 'utf8'))
const latest = async label => { const ref = await read(label + '-latest.json'); return { file: ref.result, value: JSON.parse(await fs.readFile(ref.result, 'utf8')) } }
const before = await latest('before'), after = await latest('after-final'), counts = await latest('baseline-counts')
const historical = await read('historical-candidates.json'), timeline = await read('original-timeline.json')
const sum = (rows, fn) => rows.reduce((total, row) => total + fn(row), 0)
const stage = (rows, name) => rows.every(row => row.performance?.phases.some(phase => phase.name === name))
  ? sum(rows, row => row.performance.phases.find(phase => phase.name === name).milliseconds) : null
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const relative = filename => path.relative(base, filename).replaceAll(path.sep, '/')
const metric = (ref, baseline) => ({
  wallMs: ref.value.totals.wallMs,
  logicalFiles: sum(ref.value.rows, row => row.sealed.files), logicalBytes: sum(ref.value.rows, row => row.sealed.logicalBytes),
  sealedEntities: sum(ref.value.rows, row => row.sealed.physicalEntities), sealedEntityBytes: sum(ref.value.rows, row => row.sealed.physicalBytes),
  dataWriteBytes: ref.value.totals.writeBytes, dataReadBytes: ref.value.totals.readBytes,
  moduleParses: ref.value.totals.parseCalls, moduleHits: ref.value.totals.parseCacheHits,
  mediaParses: baseline ? sum(counts.value.rows, row => row.parserCounts.mediaEntryParses)
    : sum(ref.value.rows, row => row.performance.io.mediaParseCalls),
  mediaHits: baseline ? 0 : sum(ref.value.rows, row => row.performance.io.mediaParseCacheHits),
  observedPeakRss: Math.max(...ref.value.rows.map(row => row.peakRss)),
  phasesMs: Object.fromEntries(['sourcePreparation', 'sourceBindings', 'materialization', 'dependencyAnalysis', 'sealing', 'receiptSettlement']
    .map(name => [name, stage(ref.value.rows, name)])),
  readMs: baseline ? null : sum(ref.value.rows, row => row.performance.io.readMs),
  hashMs: sum(ref.value.rows, row => row.performance.io.hashMs), hashBytes: sum(ref.value.rows, row => row.performance.io.hashBytes),
})
const physical = async (ref, roots = [ref.value.directory]) => {
  const entities = new Map(); let logicalFiles = 0, logicalBytes = 0
  const walk = async directory => { for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name)
    if (entry.isDirectory()) await walk(filename)
    else if (entry.isFile() && (filename.includes(path.sep + 'copies' + path.sep) || filename.includes(path.sep + 'artifacts' + path.sep))) {
      const stat = await fs.stat(filename, { bigint: true })
      logicalFiles++; logicalBytes += Number(stat.size); entities.set(`${stat.dev}:${stat.ino}`, Number(stat.size))
    }
  } }
  for (const directory of roots) await walk(directory)
  return { logicalFiles, logicalBytes, physicalEntities: entities.size, uniqueEntityBytes: [...entities.values()].reduce((a, b) => a + b, 0) }
}
const originalJobs = path.resolve('output/limited-creation-20261110-v2/24pages-YGQsyF/creation-X5e7nm/profile/workbench-v2/delegation/jobs')
const originalArtifactRoots = [], originalCopyRoots = []
for (const row of historical.results) {
  const jobRoot = path.join(originalJobs, hash(row.jobId)), stateBytes = await fs.readFile(path.join(jobRoot, 'state.json'))
  assert.equal(hash(stateBytes), row.stateSha256)
  originalArtifactRoots.push(path.join(jobRoot, 'artifacts')); originalCopyRoots.push(JSON.parse(stateBytes).copyRoot)
}
const fixedGroups = await Promise.all([1, 2, 3, 4, 5].map(async n => ({ group: n, sources: await read(`fixed-input/group-${n}.json`) })))
const runtime = []
for (const group of fixedGroups) {
  const copies = group.sources.filter(source => source.modelRole === 'standard-runtime' && source.name.endsWith('/implementation.view.js'))
  const digests = new Map()
  for (const source of copies) {
    const bytes = await fs.readFile(path.join(base, 'fixed-input/bytes', source.digest)); assert.equal(hash(bytes), source.digest)
    digests.set(source.digest, bytes.length)
  }
  runtime.push({ group: group.group, copies: copies.length, digestCount: digests.size,
    logicalBytes: sum(copies, source => digests.get(source.digest)), uniqueBytes: [...digests.values()].reduce((a, b) => a + b, 0),
    distinctSources: new Set(copies.map(source => source.source)).size, digests: [...digests.keys()] })
}
const comparison = { schemaVersion: 1, modelRequests: 0, originalInputsUnchanged: true,
  sources: { before: relative(before.file), after: relative(after.file), oldParserCounterReplay: relative(counts.file),
    originalTimeline: 'original-timeline.json', historicalRead: 'historical-candidates.json', baselineSource: 'baseline-source.json' },
  before: { ...metric(before, true), physical: await physical(before) },
  after: { ...metric(after, false), physical: await physical(after) },
  runtime, runtimeDistinctDigests: new Set(runtime.flatMap(row => row.digests)).size,
  oldCounterReplayWallMs: counts.value.totals.wallMs,
  historicalLogicalFiles: sum(historical.results, row => row.logicalFiles),
  historicalLogicalBytes: sum(historical.results, row => row.verifiedBytes),
  historicalOriginalPhysical: { sealed: await physical(before, originalArtifactRoots),
    copiesAndSealed: await physical(before, [...originalArtifactRoots, ...originalCopyRoots]) },
  originalT1Qualified: null,
  physicalBoundary: 'Unique (dev,ino) entities and their stat.size contents, not filesystem allocation clusters. Only copies/ and artifacts/ data; state/JSON reports excluded.',
  timingBoundary: 'Five sequential isolated fixed-input service runs, no model; not original root elapsed time or qualified T1. Nested stage times are not additive. No OS-cache normalization or whole-process sampling guarantee.',
}
assert.equal(comparison.before.physical.logicalFiles, comparison.after.physical.logicalFiles)
assert.equal(comparison.before.physical.logicalBytes, comparison.after.physical.logicalBytes)
assert.equal(comparison.before.dataReadBytes, comparison.after.dataReadBytes)
assert.equal(comparison.historicalLogicalFiles, 1923)
assert.equal(comparison.runtimeDistinctDigests, 4)
assert.equal(sum(runtime, row => row.copies), 446)
assert.equal(comparison.before.mediaParses, 1342)
const fmt = value => value.toLocaleString('en-US'), sec = value => value === null ? '未记录' : (value / 1000).toFixed(3)
const b = comparison.before, a = comparison.after, pct = (old, current) => ((1 - current / old) * 100).toFixed(2)
const lines = [
  '# F：原轨迹分段、候选物理去重与解析复用', '',
  '## 结论与适用范围', '',
  `五组固定来源的真实 snapshot Job 顺序总墙钟从 **${sec(b.wallMs)} s** 变为 **${sec(a.wallMs)} s**（本机这两次样本减少 ${pct(b.wallMs, a.wallMs)}%）。封存区实际物理实体从 **${fmt(b.sealedEntities)}** 降到 **${fmt(a.sealedEntities)}**，唯一实体内容字节从 **${fmt(b.sealedEntityBytes)} B** 降到 **${fmt(a.sealedEntityBytes)} B**（减少 ${pct(b.sealedEntityBytes, a.sealedEntityBytes)}%）。结果来自文件系统 dev:ino 与真实 read/write/link 操作，不是缩短 manifest 或在统计上折叠文件。`, '',
  '这是候选资源服务的零模型固定输入对照，不能换算成旧 root 运行或新的合格首版 T1。原样本仍保留其不合格结论；未重新生产、修改原 GLX、重新保存原成果或改写旧候选。', '',
  '## 1. 原 24 页时间线', '',
  '来源：original-timeline.json，保留原 records/accounting SHA、事件或节点索引。producer 结束采用原 run.end 事件；不采用可能被后续父任务结算更新的 updatedAt。并发区间按交集/并集计算，不累加重叠工作量。', '',
  '| 原窗口 | 总时长 | 已证实成分 | 解释与缺失字段 |',
  '|---|---:|---|---|',
  '| root 接收 → 首 producer 节点 | 117.331 s | 父 provider in-flight 114.217 s；明确工具执行 0.805 s；请求准备 0.233 s；其他/未分派 2.076 s | provider 区间含网络、服务端、模型与流式输出，旧字段不能进一步拆分。不能称为软件启动时间。 |',
  '| 末 producer 原 run.end → saved | 76.689 s | 下表六个不重叠区段 | 旧 candidate 没有逐次读/复制/哈希/解析记录，字段明示 null；新测量不能倒填旧轨迹。 |',
  '| saved → DocumentHost 解锁通知 | 21.319 s | 父 provider in-flight 20.633 s；明确工具执行 0.088 s；请求准备 0.115 s；其他/未分派 0.483 s | 末 provider terminal → 解锁仅 44 ms。旧 writer stop/settle 子阶段与 UI paint 时间没有记录，不能把 21 秒都称为 writer 清理。 |', '',
  '| 末 producer 后的连续区段 | 秒 |', '|---|---:|',
  ...timeline.postProduction.map(row => `| ${row.name} | ${sec(row.milliseconds)} |`), '',
  '原保存相对 root 接收为 353.881 s，解锁为 375.200 s，root run.end 为 375.201 s。原必要内容/原生编辑/动作质量未全部满足，因此合格首版 T1 = null。新 Engine 的保存前后详细测量由主线补充，本 F 只增加原 snapshot Job 的阶段和 IO 事实。', '',
  '## 2. 固定输入与真实物理变化', '',
  `原五候选共 ${fmt(comparison.historicalLogicalBytes)} B / 1923 个逻辑文件。通过原 GLX、原 production 回执与正式 ComponentProjectFileCoordinator/captureCreationCandidate 生成固定输入；1918 个非 manifest 文件的字节与原候选逐个 SHA/长度一致。新 manifest 包含当前捕获解释字段，固定输入总量为 ${fmt(b.logicalBytes)} B；前后读取同一 fixed-input/group-*.json 及摘要字节库，因此 manifest 差异不参与前后优化归因。`, '',
  `另直接只读 stat 原五候选留存文件：原 artifacts 为 ${fmt(comparison.historicalOriginalPhysical.sealed.physicalEntities)} 个不同物理实体 / ${fmt(comparison.historicalOriginalPhysical.sealed.uniqueEntityBytes)} B；连同原 copies 为 ${fmt(comparison.historicalOriginalPhysical.copiesAndSealed.physicalEntities)} 个实体 / ${fmt(comparison.historicalOriginalPhysical.copiesAndSealed.uniqueEntityBytes)} B。它们仍保持原貌。下表是同一等价固定输入在新目录中执行前后的物理变化。`, '',
  '| 范围 | 前 | 后 |', '|---|---:|---:|',
  `| 封存逻辑文件 / 字节 | ${fmt(b.logicalFiles)} / ${fmt(b.logicalBytes)} B | ${fmt(a.logicalFiles)} / ${fmt(a.logicalBytes)} B |`,
  `| 封存物理实体 / 内容字节 | ${fmt(b.sealedEntities)} / ${fmt(b.sealedEntityBytes)} B | ${fmt(a.sealedEntities)} / ${fmt(a.sealedEntityBytes)} B |`,
  `| copies + artifacts 逻辑文件 / 字节 | ${fmt(b.physical.logicalFiles)} / ${fmt(b.physical.logicalBytes)} B | ${fmt(a.physical.logicalFiles)} / ${fmt(a.physical.logicalBytes)} B |`,
  `| copies + artifacts 唯一物理实体 / 内容字节 | ${fmt(b.physical.physicalEntities)} / ${fmt(b.physical.uniqueEntityBytes)} B | ${fmt(a.physical.physicalEntities)} / ${fmt(a.physical.uniqueEntityBytes)} B |`,
  `| 本次真实数据写入 | ${fmt(b.dataWriteBytes)} B | ${fmt(a.dataWriteBytes)} B |`,
  `| 本次真实数据读取 | ${fmt(b.dataReadBytes)} B | ${fmt(a.dataReadBytes)} B |`, '',
  '物理内容字节为每个不同 dev:ino 的 stat.size 之和，未宣称 NTFS 分配簇或压缩后磁盘占用。原 raw result.totals.physical 还遍历了五份 group JSON；本 comparison.json 明确只统计 copies/ 与 artifacts/，排除状态与报告文件。读取和逐路径权限/摘要核验保留，没有把读取消除误写为去重成果。', '',
  '| 原工作组 | 全逻辑文件 | Runtime implementation 副本 → 同 Job 实体 | 全封存实体 前 → 后 | 墙钟 前 → 后 (s) |',
  '|---|---:|---:|---:|---:|',
  ...runtime.map((row, index) => `| ${index + 1} | ${before.value.rows[index].sealed.files} | ${row.copies} → ${row.digestCount} | ${before.value.rows[index].sealed.physicalEntities} → ${after.value.rows[index].sealed.physicalEntities} | ${sec(before.value.rows[index].wallMs)} → ${sec(after.value.rows[index].wallMs)} |`), '',
  `原 446 份 implementation.view.js 合计 ${fmt(sum(runtime, row => row.logicalBytes))} B，只有 4 种摘要；source 名称不同，单按 source+version 去重无法命中。实际按已由 Coordinator builtinSource 证明的 standard-runtime 身份、版本、MIME、解释扩展名、显式 moduleBindings、digest 与逐字节相等建立捕获内等价。446 份真实缩为 **${sum(runtime, row => row.digestCount)} 个同 Job 物理实体**。没有跨 Job 共享，因此不是全局 4 个实体；446 个 wrapper 仍各自保留不同绑定，逻辑路径、原 source/version、moduleBindings 和相对导入不变。`, '',
  '## 3. 两层解析计数与阶段耗时', '',
  `模块导入层已有缓存：前后均 ${b.moduleParses} 次实际分析、${b.moduleHits} 次命中。此前大开销在媒体依赖的 Acorn AST + closure proof：旧实现实测 ${b.mediaParses} 次，新实现 ${a.mediaParses} 次，捕获内命中 ${a.mediaHits} 次。两种优化分别报告：磁盘 hardlink 节省实体/写入，纯 AST/proof 缓存节省重复解析；资源读取、根目录授权、绑定和重写仍逐路径执行。`, '',
  `旧解析次数来自独立复测 ${relative(counts.file)}，目标四个原文件由 git show 1aa5be3e 加四个整数观测计数器构建；baseline-source.json 记录原文件/插桩/产物 SHA。旧媒体 entry parses 和 proof calls 均 1342，post-rewrite validation parses 为 0。该计数复测墙钟另记 ${sec(counts.value.totals.wallMs)} s，未替换最初 ${sec(b.wallMs)} s 的 before 记录。计数不是用新命中数倒推。最终 after 完整覆盖直接 HTML 分支；较早 after-6N4Mly 的媒体计数漏列直接 HTML 四次，原记录保留。`, '',
  '| 原工作组 | 旧媒体解析 / proof | 新媒体实际解析 | 新媒体命中 | 模块实际解析（前后相同） |',
  '|---|---:|---:|---:|---:|',
  ...after.value.rows.map((row, index) => `| ${index + 1} | ${counts.value.rows[index].parserCounts.mediaEntryParses} | ${row.performance.io.mediaParseCalls} | ${row.performance.io.mediaParseCacheHits} | ${row.performance.io.parseCalls} |`), '',
  '| 分段（五组顺序合计） | 前 (s) | 后 (s) | 计量边界 |', '|---|---:|---:|---|',
  ...['sourcePreparation', 'sourceBindings', 'materialization', 'dependencyAnalysis', 'sealing', 'receiptSettlement'].map(name =>
    `| ${name} | ${sec(b.phasesMs[name])} | ${sec(a.phasesMs[name])} | ${name === 'sourceBindings' ? '包含在 materialization 内' : name === 'dependencyAnalysis' ? '包含在 sealing 内' : name === 'receiptSettlement' ? '原 Job 终态保存结算；原子文件写 owner 不变' : '阶段墙钟'} |`),
  `| 原数据读操作累计 | 未记录 | ${sec(a.readMs)} | 原始 before 仅记字节，未倒填读耗时 |`,
  `| SHA256 累计 | ${sec(b.hashMs)} | ${sec(a.hashMs)} | 与阶段重叠，不能再次相加；含去重身份证明 |`, '',
  `哈希字节由 ${fmt(b.hashBytes)} B 增为 ${fmt(a.hashBytes)} B，因为去重也要证明内容相等。RSS 每 25 ms 采样的观测峰值为前 ${fmt(b.observedPeakRss)} B、后 ${fmt(a.observedPeakRss)} B；长同步 CPU 段可能阻止采样，不能当作 OS 精确最大内存。没有清空 OS 缓存、独占机器或将单轮结果泛化为稳定 SLA。阶段有嵌套，不能把所有表格时间相加。`, '',
  '固定输入的 Coordinator 来源捕获在首次准备阶段完成；上述计时从 startSnapshot 开始。表中 sourcePreparation 是向原 Job owner 交付已准备来源的端口调用，不代表真实创作中重新读取文档、准备运行材料或截图的全部耗时。materialization 包含绑定、目录、去重证明、复制/链接和只读设置；本次该段未变快，主要墙钟收益来自 dependencyAnalysis。', '',
  '## 4. 权威、恢复与失败路径', '',
  '- 使用原 DelegationJobService 的 copy/artifact 根、state.json、TaskSource/manifest 和 readArtifact 权限 owner；没有新的仓库、授权、模型可写指标或 live 文件引用。',
  '- 新 snapshot 首次写入 wx 后设为只读，再创建同 Job 的 hardlink；普通可写执行副本不共享这些实体。冷读取沿原 manifest 摘要和长度检查，file path/source/version 不因物理共享消失。',
  '- 文件系统不支持 hardlink 时使用独立 wx 写入，并在真实计数中报告未共享。真实 EXDEV 故障注入回归通过。',
  '- 删除一个逻辑 alias 时该入口读取失败，其他完好 alias 可读；强制 chmod 后损坏共享实体时所有 alias 都被原封存 digest 核验拒绝。这是完整性检测，不声称操作系统管理员无法改字节。',
  '- mid-materialization 取消会清理自己拥有的部分 copy/artifacts，不动别的 ready Job；ready 后 late cancel 不得触发清理。两条都使用真实 Job 实测。',
  '- 相同 JS 文本在不同相对目录分别引用不同图片时，缓存与不缓存输出逐项相同；显式不同 moduleBindings、版本、loader、作者来源身份、跨 run 与跨 Job 边界均有回归。',
  '- 原历史五 Job 全 1923 个逻辑文件实际读取/hash；冷恢复与原 candidate 相同，跨 run 读取被拒绝，原 state SHA 均未变。没有把新候选替换历史候选。', '',
  '验证：targeted-results.json 36/36；final-targeted-results.json 14/14（新增物理存储7条 + HTML遍历/组件导入相关7条）。最终五组 before/after 每一文件均真实 SHA/长度核对，真实冷服务恢复成功。', '',
  '## 5. 复现入口', '',
  '```text',
  'node scripts/execution-checkpoint.mjs run output/creation-remediation-20261111/performance/baseline-build-spec.json',
  'node scripts/execution-checkpoint.mjs run output/creation-remediation-20261111/performance/baseline-counts-spec.json',
  'node scripts/execution-checkpoint.mjs run output/creation-remediation-20261111/performance/after-final-spec.json',
  'node scripts/execution-checkpoint.mjs run output/creation-remediation-20261111/performance/historical-spec.json',
  'node scripts/execution-checkpoint.mjs run output/creation-remediation-20261111/performance/final-targeted-spec.json',
  'node scripts/execution-checkpoint.mjs run output/creation-remediation-20261111/performance/summary-spec.json',
  '```', '',
  'before 首次捕获固定输入使用独占 wx；现有 fixed-input 不覆盖。重复比较使用 baseline-counts 和 after-final，都会生成新目录。所有后台工作通过持久 execution-checkpoint supervisor；无真实模型、无全量构建、无 commit。', '',
  '源码：DelegationJobService.ts、frozenSnapshotFiles.ts、snapshotCaptureMetrics.ts、delegationArtifactClosure.ts、componentSourceClosure.ts，以及 htmlImport 的 extractHtmlResources/types/readHtmlClosure。E 原样本必要条件另在 necessary-original 目录报告，不混入这组性能计量。', '',
]
await fs.writeFile(path.join(base, 'comparison.json'), JSON.stringify(comparison, null, 2) + '\n')
await fs.writeFile(path.join(base, 'RESULT.md'), lines.join('\n'))
process.stdout.write(JSON.stringify({ report: path.join(base, 'RESULT.md'), before: comparison.before, after: comparison.after }) + '\n')
