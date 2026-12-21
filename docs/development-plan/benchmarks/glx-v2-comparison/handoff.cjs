'use strict'
// A repeatable mechanical handoff, not a blind human evaluation. No agent, no
// credentials in the editor, no edits to the author's submitted directory.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { setTimeout: pause } = require('node:timers/promises')
const { openEditor } = require('./independent.cjs')
const text = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
const now = () => new Date().toISOString()
const elapsed = start => (Date.now() - start) / 1000

async function main() {
  const [, , root, lane, app, mode = 'disk'] = process.argv
  assert(['internal', 'independent', 'acp'].includes(lane) && ['disk', 'memory'].includes(mode))
  const suite = require('./case.cjs')
  suite.verify(JSON.parse(text(path.join(root, 'operator.json'))))
  const [title, renamed] = suite.id === 'counter' ? ['巡演点名', '随车点名'] : ['纸影运景', '纸影夜航']
  const base = path.resolve(root, lane), diagnostic = mode === 'memory'
  const original = path.join(base, 'r2', diagnostic ? 'editor.html' : 'submitted/index.html')
  const scenario = diagnostic ? 'handoff-memory' : 'handoff'
  const report = path.join(base, scenario + '.json'), workspace = path.join(base, scenario)
  const submitted = path.join(workspace, 'index.html')
  const summary = JSON.parse(fs.readFileSync(path.join(base, 'handoff.json'), 'utf8'))
  assert(diagnostic || !summary.startedAt)
  const record = { alias: summary.alias, actor: 'automation', method: 'Offline GUI source keyboard and Ctrl+S',
    mode, passed: false, startedAt: now() }
  const flush = () => fs.writeFileSync(report, JSON.stringify(record, null, 2) + '\n')
  const start = Date.now(), scratch = process.env.AI_SCRATCH
  assert(scratch && fs.statSync(original).isFile())
  fs.mkdirSync(workspace)
  fs.copyFileSync(original, submitted, fs.constants.COPYFILE_EXCL)
  flush()
  // The isolated editor deliberately replaces process.env, including the
  // browser's profile roots. Start the reader with the original OS locations.
  const browserEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|SystemDrive|ComSpec|Windir|Path|PATHEXT|USERPROFILE|HOME|APPDATA|LOCALAPPDATA|USERNAME|USERDOMAIN|HOMEDRIVE|HOMEPATH|PROGRAMFILES.*|PROGRAMDATA|ProgramW6432|TMP|TEMP|TMPDIR|OS)$/i.test(key)))
  const editor = await openEditor(path.resolve(app), workspace, scratch)
  try {
    const page = editor.page
    const tree = page.getByRole('tree', { name: '工作空间文件' })
    await tree.getByRole('button', { name: 'index.html', exact: true }).dblclick()
    const views = page.getByRole('group', { name: 'HTML 视图', exact: true }).filter({ visible: true })
    await views.getByRole('button', { name: '源码', exact: true }).click()
    const field = page.getByLabel('纯文本编辑', { exact: true }).filter({ visible: true })
    await field.waitFor({ state: 'visible' })
    const source = text(submitted)
    record.before = ['雪岭剧坊', '溪桥戏社'].filter(name => source.includes(name))
    assert(record.before.length === 1 && source.includes(title), 'source not uniquely identified')
    record.locateSeconds = elapsed(start)
    const edit = Date.now()
    const after = source.replaceAll(record.before[0], '河岸工坊').replaceAll(title, renamed)
    await field.press('Control+a')
    await page.keyboard.insertText(after)
    await views.getByRole('button', { name: '预览', exact: true }).click()
    const state = () => page.evaluate(async file => {
      const api = window.desktopAPI.documents
      const binding = (await api.list()).find(d => d.binding?.path === file)
      if (binding) {
        const current = await api.read(binding.documentId)
        return { dirty: current.dirty, source: current.model.source }
      }
    }, submitted)
    const until = Date.now() + 25000
    while (Date.now() < until && !(await state())?.dirty) await pause(100)
    assert((await state())?.source.replace(/\r\n?/g, '\n') === after, 'editor content changed')
    record.editSeconds = elapsed(edit)
    const publish = Date.now()
    await page.keyboard.press('Control+s')
    while (Date.now() < until && ((await state())?.dirty || text(submitted) !== after)) await pause(100)
    assert(!(await state())?.dirty && text(submitted) === after && text(original) === source, 'unrelated edit or failed save')
    record.publishSeconds = elapsed(publish)
    record.otherChanges = false
    flush()
  } finally { await editor.close() }
  const verify = Date.now()
  const dest = path.join(base, 'check-' + scenario)
  const result = spawnSync(process.execPath, [path.join(suite.root, 'reader.cjs'), submitted, 'handoff', dest],
    { windowsHide: true, stdio: 'inherit', timeout: 300000, env: browserEnv })
  record.verifySeconds = elapsed(verify)
  record.offlineColdOpen = result.status === 0
  record.evidence = path.basename(dest)
  record.passed = record.offlineColdOpen && elapsed(start) <= 480
  record.endedAt = now()
  flush()
  console.log(JSON.stringify(record))
  if (!record.passed) process.exitCode = 1
}
main().catch(e => { console.error(e.message); process.exitCode = 2 })
