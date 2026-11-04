// @vitest-environment node
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { xlsxCalculationInputs } from '../../src/main/workbench/office/xlsxCalculationInputs'

it('keeps inline images in the editor while exposing only their identity and geometry to the Agent', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'office-projection-'))
  try {
    const base = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Image caption' }] })
    const image = await applyOfficeContent(base.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertImage', after: 0,
      name: 'pixel.png', mime: 'image/png', width: 20, height: 20,
      base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lYQAAAAASUVORK5CYII=' }] })
    const filename = path.join(root, 'image.docx'); await fs.writeFile(filename, image.bytes)
    const host = new DocumentHostService(path.join(root, 'owner')), office = new OfficeFileService(host), files = new AgentFileService(host)
    const binding = await office.bindWorking(filename, true)
    const editor = await office.inspect(binding, 'docx')
    expect(editor.inspection.format === 'docx' && editor.inspection.paragraphs.flatMap(p => p.images ?? []).some(image => image.dataUrl.startsWith('data:image/png;base64,'))).toBe(true)
    const exposed = await files.executeOffice({ runId: 'projection', workspaceRoot: root, permission: 'workspace' }, 'office.inspect', { path: filename }, 'read')
    expect(JSON.stringify(exposed)).not.toContain('data:image/')
    expect(JSON.stringify(exposed)).toContain('pixel.png')
    expect(JSON.stringify(exposed)).toContain('"width":20')
    expect(JSON.stringify(editor.inspection)).toContain('data:image/png;base64,')
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}, 15000)

it('treats calculation settings and display precision styles as inputs without recalculating ordinary formatting', async () => {
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[1.234]] }] })
  const pkg = new OfficePackage(created.bytes), main = pkg.xml(pkg.main()).documentElement
  let calc = children(main, NS.sheet, 'calcPr')[0]
  if (!calc) { calc = main.ownerDocument!.createElementNS(NS.sheet, 'calcPr'); main.appendChild(calc) }
  const sheet = pkg.xml('xl/worksheets/sheet1.xml'), cell = descendants(sheet, NS.sheet, 'c')[0]!
  const ordinary = xlsxCalculationInputs(pkg); cell.setAttribute('s', '1')
  expect(xlsxCalculationInputs(pkg)).toBe(ordinary)
  calc.setAttribute('fullPrecision', '0'); const display = xlsxCalculationInputs(pkg)
  expect(display).not.toBe(ordinary)
  cell.setAttribute('s', '2'); expect(xlsxCalculationInputs(pkg)).not.toBe(display)
  const beforeIteration = xlsxCalculationInputs(pkg); calc.setAttribute('iterate', '1'); calc.setAttribute('iterateCount', '100')
  expect(xlsxCalculationInputs(pkg)).not.toBe(beforeIteration)
  const beforeCacheFlag = xlsxCalculationInputs(pkg); calc.setAttribute('fullCalcOnLoad', '1')
  expect(xlsxCalculationInputs(pkg)).toBe(beforeCacheFlag)
})
