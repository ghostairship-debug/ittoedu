'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { randomInt } = require('node:crypto')
const assert = require('node:assert/strict')
const scenario = require('./case.cjs')
const root = process.argv[2] && path.resolve(process.argv[2])
assert(root && !fs.existsSync(root), '请输入尚未使用的验收目录')
const repo = path.resolve(__dirname, '../../../..')
const inside = path.relative(repo, root)
assert(path.isAbsolute(inside) || inside.startsWith('..' + path.sep), '独立工作区须放在仓库之外')
fs.mkdirSync(root)
const lanes = ['independent', 'internal', 'acp']
const order = [...lanes], aliases = ['甲', '乙', '丙']
function shuffle(list) {
  for (let i = list.length - 1; i; i--) { const j = randomInt(i + 1); [list[i], list[j]] = [list[j], list[i]] }
}
shuffle(order)
shuffle(aliases)
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
for (const [index, lane] of lanes.entries()) {
  const dir = path.join(root, lane)
  const workspace = path.join(dir, 'workspace')
  fs.mkdirSync(workspace, { recursive: true })
  for (const file of fs.readdirSync(scenario.target('seed'))) fs.copyFileSync(path.join(scenario.target('seed'), file), path.join(workspace, file))
  for (const [round, budgetSeconds] of [['r1', 600], ['r2', 420]]) {
    const target = path.join(dir, round)
    fs.mkdirSync(target)
    write(path.join(target, 'facts.json'), {
      budgetSeconds, state: 'not_started', startedAt: null, firstFeedbackAt: null, firstUsableAt: null,
      deliveredAt: null, verifiedAt: null, endedAt: null, model: null, effort: null, fast: null, client: null,
      firstFailure: null, retries: null, usageComplete: null, invoice: null, source: null,
      manualActiveSeconds: null, manualSyncSeconds: null, independentReviewSeconds: null, quality: null, notes: ''
    })
  }
  write(path.join(dir, 'handoff.json'), {
    alias: aliases[index], actor: null, method: null, startedAt: null, endedAt: null, offlineColdOpen: null,
    locateSeconds: null, editSeconds: null, verifySeconds: null, publishSeconds: null, passed: null, evidence: null
  })
}
write(path.join(root, 'operator.json'), { case: scenario.id, createdAt: new Date().toISOString(), order,
  aliases: Object.fromEntries(lanes.map((lane, i) => [lane, aliases[i]])), actualModel: null, effort: 'high', fast: false })
console.log('仅准备本地材料与空记录，无发送。路线次序', order.join(' → '))
