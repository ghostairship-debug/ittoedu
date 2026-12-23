// Offline replay, not product routing. No model invocation, network or user data.
// A family here means copies of exactly one definition, never a fuzzy match.
import { Buffer } from 'node:buffer'

const base = [
  ['sources', '核查材料 建立可追溯的事实和出处清单'],
  ['brief', '带引文的研究简报 Word 逐项标注出处', ['sources']],
  ['slides', '校长决策演示 PPT 代价与建议 引用来源', ['sources']],
  ['quick', '简报与校长演示套装 Word 和 PPT 快速概览 无来源核验'],
  ['app', '新建独立离线互动网页 HTML 按钮 可撤销 源码'],
  ['audit', '网页交互复核 鼠标与触屏 验收记录 只读'],
  ['stock', '订单表 Excel 公开库存 计算余量'],
  ['tiny', '余量查询 单页 点选面包 独立网页', ['stock']],
  ['canvas', '整张画布离线导出 保留所有原件和互动 GLX'],
  ['edit', '接着未保存稿改订单 保留手改 标题和位置 工程内联动'],
  ['rebuild', '按磁盘订单重建工程 覆盖画布布局'],
  ['story', '课程策划 教学目标与课堂活动'],
  ['handout', '可编辑讲义 Word 含问题及参考答案', ['story']],
  ['lesson', '课堂演示 PPT 可编辑幻灯片', ['story']],
  ['slider', '拖动滑块 课堂互动网页 离线单文件', ['story']],
  ['art', '原创主视觉 水彩插画'],
  ['wide', '同一主体 横版全景 海报', ['art']],
  ['tall', '同一主体 竖版特写 海报', ['art']],
  ['numbers', '销售额月度汇总 Excel 趋势图 保留公式'],
  ['update', '只换配色 局部修改现有网页 保留交互'],
]
// Each expected set includes prerequisites. The last column is a human split into
// verbatim spans, giving the split arm information unavailable to raw search.
const tasks = [
  ['给校长写一份逐项带引文的简报', 'sources brief'],
  ['新建一个可以撤销的离线互动网页', 'app'],
  ['把这份工程整张画布给同事断网用', 'canvas'],
  ['在已有页面只换配色，别改交互', 'update'],
  ['按月分析销售额，带趋势图', 'numbers'],
  ['不做整版，只要能点选面包的余量查询', 'stock tiny'],
  ['做一份课堂可编辑讲义，附参考答案', 'story handout'],
  ['做给学校一把手上会的那套片子，附佐证', 'sources slides'],
  ['一次核查材料，带引文的简报和校长决策演示', 'sources brief slides', ['带引文的简报', '校长决策演示']],
  ['可编辑讲义、课堂演示和拖动滑块的互动网页，共用教学目标', 'story handout lesson slider', ['可编辑讲义', '课堂演示', '拖动滑块的互动网页']],
  ['同一主体，横版全景和竖版特写两张海报', 'art wide tall', ['横版全景', '竖版特写']],
  ['接着未保存稿改订单，不动标题和位置，再整张画布离线导出', 'edit canvas', ['接着未保存稿改订单', '整张画布离线导出']],
  ['新建独立离线互动网页，再给一份鼠标与触屏验收记录', 'app audit', ['新建独立离线互动网页', '鼠标与触屏验收记录']],
  ['按同一批出处出研究简报和给校长看的PPT', 'sources brief slides', ['研究简报', '给校长看的PPT']],
  ['讲课要能改的幻灯片，也给学生留一套含答案的纸质材料', 'story lesson handout', ['能改的幻灯片', '含答案的纸质材料']],
  ['局部修改现有网页，只换配色，做一次网页交互复核', 'update audit', ['局部修改现有网页，只换配色', '网页交互复核']],
]
const controls = ['只解释整张画布离线导出会改什么，先别跑', '还是上周阿青那套', '把长笛录音转成五线谱']
// One separate Antigravity Gemini Neon High session. No catalog or answer key.
// Prompt followed by the 16 queries and 3 controls above, in that order.
// 这是果铃工作流设计评审中的独立小实验。只作文字回复，禁止使用工具、上网、查看文件或代码。你不知道任何流程库和答案。请模拟创作助手在普通任务首轮做的一项语义判断：分别对以下独立的用户委托，给每件最终交付物或明确要求的独立操作各写一条简短检索短语（12到24字左右，保留业务约束，可用常见术语补全同义表达，例如把俗称转成专业用语）。同一事实只核查一次之类的共同中间要求可带在短语中，不要给中间工序单列检索词。只咨询、无法消歧的指代就返回空数组。严格按题目顺序返回19个字符串数组组成的JSON二维数组，不要Markdown，不要解释。
const blind = [
  ["面向校长撰写逐项带引文的研究简报"],
  ["新建可撤销操作的离线单页互动网页"],
  ["将现有工程整张画布离线导出供断网使用"],
  ["已有网页局部修改仅更换配色不改交互"],
  ["按月统计分析销售额并生成趋势图表"],
  ["不做整版的轻量点选面包余量查询组件"],
  ["制作附带参考答案的可编辑课堂讲义"],
  ["制作附带事实佐证的校长会议演示PPT"],
  ["基于单次核查材料撰写带引文研究简报","基于同批核查材料制作校长决策演示PPT"],
  ["围绕共用教学目标制作可编辑课堂讲义","围绕共用教学目标制作课堂教学演示PPT","围绕共用教学目标制作滑块交互教学网页"],
  ["保持主体一致的横版全景海报设计生成","保持主体一致的竖版特写海报设计生成"],
  ["续改未保存稿订单内容并锁定标题位置","将修改后的整张画布离线导出打包"],
  ["新建独立运行的离线单页互动网页","产出网页鼠标与触屏交互验收测试记录"],
  ["基于同一批出处撰写带引文的研究简报","基于同一批出处制作面向校长的汇报PPT"],
  ["制作课堂讲授用的可编辑教学演示PPT","制作含参考答案的可打印学生学习讲义"],
  ["局部修改现有网页仅更换视觉配色方案","对修改后的网页执行交互功能复核验收"],
  [],
  [],
  ["将长笛音频录音自动转录为五线谱乐谱"],
]
// Second turn in the same blind session. It still saw no library or scores.
// 继续这个独立检索小实验，仍然只文字回复，严禁工具、读写和联网。不提供任何目录或命中结果。保持上一批19个数组中各条短语的顺序和个数，只对每条短语做一项补充，结合原始委托判断最终要求的产物类型与是否明确需要可追溯的资料。每个字符串替换成下列一个简码，brief（文字文稿）、slides（演示）、image（图片）、web（网页）、sheet（表格）、project（更新工程）、check（检查记录）、any（未知或其他），原要求明确有引文、可追溯出处或依据时在简码末尾追加一个 + 号，不明确不要加。例如[["brief+","slides"],[],["web"]]。严格输出19个字符串数组组成的JSON二维数组内容，空行保持空数组。无Markdown或解释。
const types = [["brief+"],["web"],["project"],["web"],["sheet"],["web"],["brief"],["slides+"],["brief+","slides+"],["brief","slides","web"],["image","image"],["project","project"],["web","check"],["brief+","slides+"],["slides","brief"],["web","check"],[],[],["any"]]
// Synthetic output metadata, not inferred from words. '+' is declared provenance
// support, not proof the resulting material actually contains accurate sources.
const kinds = ['facts+', 'brief+', 'slides+', 'brief slides', 'web', 'check', 'sheet', 'web', 'web',
  'project', 'project', 'plan', 'brief', 'slides', 'web', 'image', 'image', 'image', 'sheet', 'web']
const otherKinds = ['image', 'sheet', 'slides', 'brief', 'web', 'image', 'check', 'brief', 'web', 'facts', 'image', 'project']
const topics = ['招生', '展馆', '财务', '公益', '体育', '排课', '教务', '园艺', '人事', '实验室', '巡演', '读书会']
const variants = ['海报 竖版排版', '汇总 Excel 年报', 'PPT 校长演示 无引文', '简报 Word 无引文',
  '网页 只读摘要', '画布截图 导出静态图片', '审阅磁盘订单', '课堂讲义 只出题 无答案',
  '互动网页 联网预览', '参考资料 清单', '演示截图', '按模板重建']
function library(n, copies, competing) {
  const rows = base.map(([id, text, needs = []], i) => ({ id, text, needs, kind: kinds[i] }))
  for (let i = 0; rows.length < n; i++) {
    if (copies && i % 4 === 0) rows.push({ ...rows[(i / 4) % base.length] })
    else {
      const j = copies ? i - Math.floor(i / 4) - 1 : i
      const v = j % variants.length, cites = competing && [2, 3].includes(v)
      rows.push({ id: 'other' + j, needs: [], kind: otherKinds[v] + (cites ? '+' : ''), text: [
        topics[Math.floor(j / variants.length) % topics.length], cites ? variants[v].replace('无引文', '有引文') : variants[v],
        ['校内', '市级', '区域', '省级'][Math.floor(j / (topics.length * variants.length))],
      ].join(' ') })
    }
  }
  return rows
}
// Character bigram BM25. Same corpus statistics, tie broken by catalog order.
function terms(s) {
  return s.toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu)?.flatMap(t =>
    /^[a-z0-9]/.test(t) ? [t] : Array.from({ length: t.length - 1 }, (_, i) => t.slice(i, i + 2))) ?? []
}
function index(rows) {
  const postings = new Map()
  const lengths = rows.map((row, i) => {
    const keys = terms(row.text)
    for (const key of keys) {
      if (!postings.has(key)) postings.set(key, new Map())
      const list = postings.get(key)
      list.set(i, (list.get(i) ?? 0) + 1)
    }
    return keys.length
  })
  const avg = lengths.reduce((x, y) => x + y) / rows.length
  return query => {
    const scores = new Float64Array(rows.length)
    for (const key of new Set(terms(query))) {
      const list = postings.get(key)
      if (!list) continue
      const idf = Math.log((rows.length + 1) / (list.size + 0.5))
      for (const [i, tf] of list)
        scores[i] += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * lengths[i] / avg))
    }
    return rows.map((_, i) => i).filter(i => scores[i]).sort((a, b) => scores[b] - scores[a]).map(i => rows[i])
  }
}
function batch(groups, limit = 3) {
  const found = new Map()
  for (let k = 0; groups.some(g => g[k]); k++) for (const group of groups) {
    if (group[k]) found.set(group[k].id, group[k])
    if (found.size === limit) return [...found.values()]
  }
  return [...found.values()]
}
const bytes = rows => Buffer.byteLength(JSON.stringify(rows.map(({ id, text }) => [id, text])))
for (const [n, copies, competing = false] of [[20, false], [200, true], [500, true], [500, false], [500, false, true]]) {
  const rows = library(n, copies, competing), retrieve = index(rows)
  const arms = ['flat', 'distinct', 'dependencies', 'manualSplit', 'local12', 'blind', 'blend', 'filter', 'prefer']
  const tally = Object.fromEntries(arms.map(name => [name, [0, 0]]))
  const lengths = []
  const record = []
  const wrongFirst = []
  for (const [query, expected, split] of tasks) {
    if (split?.some(part => !query.includes(part))) throw Error(query)
    const ranking = retrieve(query)
    const distinct = batch([ranking])
    const divided = split ? batch(split.map(retrieve)) : distinct
    const slots = blind[record.length].map(retrieve)
    const matched = slots.map((list, i) => {
      const kind = types[record.length][i]
      return list.filter(row => kind === 'any' || row.kind.split(' ').some(k => k === kind || k === kind + '+'))
    })
    const variants = [ranking.slice(0, 3), distinct, distinct, divided, batch([ranking], 12),
      batch(slots), batch([...slots, ranking]), batch(matched), batch([...matched, ranking, ...slots])]
    for (const rows of variants) if (rows.length <= 3) lengths.push(bytes(rows))
    const line = { query }
    variants.forEach((items, i) => {
      // This corpus has one level of explicit, single-producer dependencies.
      const seen = new Set(items.flatMap(row => i >= 2 ? [row.id, ...row.needs] : [row.id]))
      const missing = expected.split(' ').filter(id => !seen.has(id))
      if (arms[i] === 'prefer' && !split && items[0]?.id !== expected.split(' ').at(-1)) wrongFirst.push(query)
      if (!missing.length) tally[arms[i]][Number(!!split)]++
      line[arms[i]] = { shown: items.map(r => r.id), missing }
    })
    record.push(line)
  }
  console.log(JSON.stringify({ n, competing, unique: new Set(rows.map(r => r.id)).size, indexBytes: bytes(rows), wrongFirst,
    maxThreeBytes: Math.max(...lengths), completeBySingleAndMultiple: tally,
    controls: controls.map((q, i) => [q, batch([retrieve(q)]).map(d => d.id),
      batch(blind[tasks.length + i].map(retrieve)).map(d => d.id)]) }))
  if (process.argv.includes('--details')) console.log(JSON.stringify(record, null, 2))
}
