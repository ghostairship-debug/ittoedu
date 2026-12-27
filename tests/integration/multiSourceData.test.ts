// @vitest-environment node
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('reuses one current CSV in several modules, a cold GLX original and an independent page', async () => {
  const html = `<!doctype html><button>查看</button><output></output>
    <script type="module">
      import rows from './data/站点.csv'
      import {label, list} from './scripts/details.js'
      document.querySelector('button').onclick = () => {
        document.querySelector('output').textContent = [rows === list, rows[0].code, label(), rows[0].__proto__].join('|')
      }
    </script>`
  const f = await htmlGlxFixture(html)
  await fs.mkdir(f.file('data'))
  await fs.mkdir(f.file('scripts'))
  const file = f.file('data/站点.csv')
  const disk = 'code,name,__proto__\r\n003,旧站,备注'
  const name = '雨,湾</script><i>仍为数据</i>'
  const current = 'code,name,__proto__\r\n005,"' + name + '",原值'
  await fs.writeFile(file, disk)
  await fs.writeFile(f.file('scripts/details.js'), `import list from '../data/站点.csv'; export {list}; export const label=()=>list[0].name`)
  const table = await f.host.open(file)
  const edit = await f.host.internalAPI.dispatch({ documentId: table.documentId, epoch: table.epoch,
    baseRevision: table.revision, operationId: 'change-row', actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  expect(edit.status).toBe('applied')
  const { documentId, epoch, revision, binding } = await f.host.open(f.sourcePath)
  if (binding.kind !== 'file') throw new Error('Expected a saved entry')
  const capture = await f.host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion })
  expect(capture.closure.localReferences).toContain('data/站点.csv')
  const standalone = join(f.root, 'show.html')
  await fs.writeFile(standalone, await preparePortableHtml(capture, [], { readerProfile: 'uncompressed' }))
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  const page = await f.offline(project)
  for (const file of [undefined, standalone]) {
    if (file) await page.goto(pathToFileURL(file).href)
    await page.getByRole('button').click()
    expect(await page.locator('output').textContent()).toBe('true|005|' + name + '|原值')
    expect(await page.locator('i').count()).toBe(0)
  }
  expect(await fs.readFile(file, 'utf8')).toBe(disk)
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(html)
})
