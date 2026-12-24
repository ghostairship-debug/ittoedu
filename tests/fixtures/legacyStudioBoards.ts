import { makeBoard, makeNode, researchPlan, type Board } from '../../src/renderer/workbench/studio/board'

// These plans may still exist as saved or exported user drafts.
export function legacyBoard(kind: 'research' | 'visual' | 'story' | 'data' | 'app' | 'report'): Board {
  if (kind === 'research') return researchPlan(['城市屋顶花园 降温效果 实地研究', '屋顶花园 维护成本 城市案例'])
  if (kind === 'report') {
    const board = researchPlan(['可重复使用包装 循环次数 生命周期评估', '循环包装 回收物流 试点 成本'], '对比包装回收试点，标明地区、时间和样本口径，未知数字不要估算。')
    const join = board.plan.nodes.at(-1)!
    return makeBoard({ ...board.plan, name: '调研、报告与演示', nodes: [...board.plan.nodes,
      makeNode('docx', '依据核查结论编写含引文、数据表和建议的研究简报，逐项标注来源。', [join.id], '研究简报'),
      makeNode('pptx', '用五页可编辑幻灯片向决策人说明结论、代价与试点方案，附来源。', [join.id], '决策演示')] })
  }
  if (kind === 'app') {
    const spec = makeNode('worker', '定义核心操作、状态转换、空状态与数据保存方式。给出三条可执行的验收步骤。', [], '交互设计')
    const app = { ...makeNode('html', '按上游规格制作响应式单文件 Web 应用，包含键盘操作，离线可用。', [spec.id], '开发应用'), deliver: true }
    const check = makeNode('worker', '核对规格与上游 HTML 候选，逐条检查验收步骤。区分实测与仅阅读代码的判断，给出问题所在和改法。', [spec.id, app.id], '独立复核')
    return makeBoard({ name: '轻应用开发与复核', brief: '做一个专注计时器，可以暂停、重置、修改时长并查看本机历史记录。', nodes: [spec, app, check] })
  }
  if (kind === 'visual') {
    const key = makeNode('image', '雨后的小城，浅灰石桥，水面有一艘暖黄色小船。安静的水彩插画。', [], '确定主视觉')
    return makeBoard({ name: '同一场景的多版构图', brief: '保留船的形状和配色，不添加文字。', nodes: [key,
      makeNode('image', '保留原作的主体，改成清晨的横版全景。', [key.id], '清晨 · 横版'),
      makeNode('image', '拉近镜头，改成黄昏的竖版海报，顶部留白。', [key.id], '黄昏 · 竖版')] })
  }
  if (kind === 'story') {
    const a = makeNode('worker', '为读者设计清楚的叙事线和三个关键场景。给出每个场景的主张与画面建议。', [], '内容策划')
    return makeBoard({ name: '一次策划，多端呈现', brief: '向初中生解释为什么会有四季。', nodes: [a,
      makeNode('html', '根据上游策划制作能拖动季节滑块的单文件互动页面，离线运行。', [a.id]),
      makeNode('pptx', '把上游策划变成五页课堂演示，正文和图示可编辑。', [a.id]),
      makeNode('docx', '配套一份包含思考题和参考答案的可编辑讲义。', [a.id])] })
  }
  const b = makeNode('worker', '核实共同要求中的原始数据与字段，说明缺失项和重复项，列出可验证的明细和合计。', [], '清理与核查')
  return makeBoard({ name: '数据分析', brief: '按月汇总销售变化。以下是演示数据，请在成果中注明。\n日期,品类,销售额\n2026-01-03,书籍,320\n2026-01-08,文具,150\n2026-02-15,书籍,480\n2026-02-19,文具,180', nodes: [b,
    makeNode('xlsx', '将上游数据整理成明细和月度汇总，保留可重算的公式，加入趋势图。', [b.id])] })
}

export function restoreLegacyBoard(workspace: string, kind: Parameters<typeof legacyBoard>[0] = 'research') {
  const data = { active: 'example', items: [{ id: 'example', board: legacyBoard(kind) }] }
  localStorage.setItem('guoling.studio.v1:' + workspace, JSON.stringify(data))
}
