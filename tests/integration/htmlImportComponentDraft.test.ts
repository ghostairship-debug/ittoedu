// @vitest-environment node
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('keeps both a broken module and the usable page editable after import, save and cold reopen', async () => {
  const html = '<p>正文仍然可读</p><script type="module" src="broken.js"></script>'
  const f = await htmlGlxFixture(html)
  const broken = 'export const answer = ;'
  await fs.writeFile(f.file('broken.js'), broken)
  const { documentId } = await f.workflow({ from: 'entry.html' })
  const restored = await f.reopen(documentId)
  expect(restored.files['entry.html']).toBe(html)
  expect(restored.files['broken.js']).toBe(broken)
  const result = await compileHtmlModules({ entry: 'broken.js', files: { 'broken.js': String(restored.files['broken.js']) } })
  expect(result).toMatchObject({ artifact: { diagnostics: [expect.objectContaining({ file: 'broken.js', severity: 'error' })] } })
})
