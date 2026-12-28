'use strict'

// An opt-in experiment on frozen copies. The application never imports this file.
// A shared, executable project original is the only edge between authors.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const preset = {
  lead: ['contract', '你是本工程主创。先只交一份能直接加载的普通 JS 公共原件，提供全局命名空间和可编辑的业务数据。把给同事的必要接口约定写成该文件中的简短注释，随源码保留。明确各文件名与静态加载顺序，状态字段和示例、操作、查询、失败原因、历史及回看、恢复的准确调用和返回形状，绘制接口的容器、尺寸适配、状态参数，以及画面和界面共用的视觉约定。选择小而完备的接口，使另外三人能独立实现并直接连接。除公共原件外，另有 state 负责逻辑和存档，scene 负责场景渲染，interface 负责入口、布局、控件和全部绑定。你不代写这三部分，不交说明文字。'],
  branches: [
    ['state', '只交状态与规则实现原件。独立承担状态演进、可执行性与缘由、历史、撤回、复盘和持久化，履行公共原件的完整约定。没有 DOM 依赖，不交界面或画面。'],
    ['scene', '只交场景绘制原件。让图形、动效与空间关系清楚可读，窄屏也看得清。消费约定的状态及公共数据，不另作规则判定，不交外围控件或入口。'],
    ['interface', '负责入口，交页面、控件、响应式布局和交互绑定。用约定的准确路径与顺序静态加载公共原件和两位同事的实现；全部操作、历史与画面通过约定接口连在一起。不要再写规则或场景实现。若用户需要编辑说明，由你给 delivery-note。'],
  ],
}

async function compose(messages, run, parallel, current, plan = preset) {
  const submit = ([id, brief], upstream = []) => {
    const system = { ...messages[0], content: messages[0].content
      + '\n[preset:' + id + '] 本轮只交你负责的新原件，由软件统一装配。' + brief }
    return run([system, ...messages.slice(1), ...upstream], id)
  }
  const lead = await submit(plan.lead)
  if (!lead || !await current()) return
  const input = lead.parts.map(({ to, body }) => ({ role: 'user',
    content: '主创已交的本版公共原件，直接按此连接。不要重交，也不要从磁盘找尚未装配的同批稿。\n'
      + JSON.stringify(to) + '\n' + body }))
  const drafts = [lead]
  const width = parallel ? plan.branches.length : 1
  for (let i = 0; i < plan.branches.length; i += width) {
    if (!await current()) return
    // Settle issued requests before the existing write owner can see any operations.
    const group = await Promise.allSettled(plan.branches.slice(i, i + width).map(b => submit(b, input)))
    for (const result of group) {
      if (result.status === 'rejected') throw result.reason
      if (!result.value) return
      drafts.push(result.value)
    }
  }
  if (!await current()) return
  return { parts: drafts.flatMap(d => d.parts), note: drafts.findLast(d => d.note)?.note }
}

// Preserve the checked-out author's provider, read loop, continuation, cancellation
// and metering. Intercept only the boundary between drafting and productionOperations.
function instrument(source, parallel) {
  const start = source.indexOf('    async authorProduction(')
  const end = source.indexOf('    async prepareContext(', start)
  assert(start > 0 && end > start)
  const method = source.slice(start, end)
  const loop = method.indexOf('        while (await current())')
  const submit = /return \{ operations: (.+), versions, note \};/.exec(method)
  assert(loop > 0 && submit && method.includes('const parts = [];') && method.includes('let note;'))
  const prefix = method.slice(0, loop).replace('const parts = [];', '').replace('let note;', '')
  const body = method.slice(loop, method.lastIndexOf('    }'))
    .replace(submit[0], 'return { parts, note };')
    .replace("+ ':author' }", "+ ':author' + suffix }")
  const replacement = prefix + `
        const draftNode = async (messages, suffix = '') => {
            const parts = [];
            let note;
            ${body}
        };
        const bundle = job.project && job.action === 'create'
            ? await require('./stateful-project-1228.cjs').compose(messages, draftNode, ${parallel}, current)
            : await draftNode(messages);
        if (!bundle) return;
        const { parts, note } = bundle;
        ${submit[0]}
    }
`
  return source.slice(0, start) + replacement + source.slice(end)
}

module.exports = { compose, instrument, preset }

if (require.main === module) {
  const root = path.resolve(process.argv[2])
  const relative = 'dist-electron/main/workbench/execution/ExecutionEngine.js'
  const original = fs.readFileSync(path.join(root, 'B', relative), 'utf8')
  for (const arm of ['S', 'P']) {
    const target = path.join(root, arm, relative)
    assert.equal(fs.readFileSync(target, 'utf8') === original, true, 'use fresh copies from the same build')
    fs.copyFileSync(__filename, path.join(path.dirname(target), path.basename(__filename)), fs.constants.COPYFILE_EXCL)
    fs.writeFileSync(target, instrument(original, arm === 'P'))
    require(target)
  }
}
