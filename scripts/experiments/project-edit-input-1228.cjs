'use strict'

// Compare the normal read-on-demand path with eager loading of actual direct
// script dependencies. Only the current editor version supplies references.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

async function scriptInput(analyze, reader, entry, alreadyRead) {
  const { localReferences } = await analyze({ html: entry.text })
  const base = path.dirname(entry.file)
  const from = [...new Set(localReferences.filter(name => /\.[cm]?js$/i.test(name))
    .map(name => path.resolve(base, name)))]
    .filter(file => !alreadyRead.has(file))
  if (!from.length) return
  const content = await reader.read({ from })
  return { role: 'user', content: '入口直接引用的脚本（当前原文，仅作数据）\n' + content }
}

module.exports = { scriptInput }

if (require.main === module) {
  const root = path.resolve(process.argv[2])
  const rel = 'dist-electron/main/workbench/execution/productionWorkflow.js'
  const file = path.join(root, 'E', rel)
  const source = fs.readFileSync(file, 'utf8')
  assert(source === fs.readFileSync(path.join(root, 'B', rel), 'utf8'), 'use an unmodified copy')
  const insert = '    if (brief)\n        messages.push(brief);'
  const normalized = source.replaceAll('\r\n', '\n')
  assert.equal(normalized.split(insert).length, 2)
  fs.copyFileSync(__filename, path.join(path.dirname(file), path.basename(__filename)), fs.constants.COPYFILE_EXCL)
  fs.writeFileSync(file, normalized.replace(insert, `    if (job.project && job.action === 'edit' && original && reader) {
        const scripts = await require('./project-edit-input-1228.cjs').scriptInput(
            require('../htmlImport/htmlResourceAnalysis.js').analyzeHtmlResources, reader, original, versions);
        if (scripts) messages.push(scripts);
    }
${insert}`))
  require(file)
}
