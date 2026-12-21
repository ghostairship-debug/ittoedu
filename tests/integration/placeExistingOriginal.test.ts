// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it('places viewless originals and extracts the latest values without dropping external fields', async () => {
  const [book, doc, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[22]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '报名 22 人' }, { type: 'paragraph', text: '东站集合' },
    ] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '第一页' }, { title: '第二页' }] }),
  ])
  const external = { path: '车站.xlsx', sheet: '行程', cell: 'B1', mode: 'live' as const }
  const marked = applyOfficeFields(doc.bytes, { type: 'bind', paragraphId: 'p1', start: 0, text: '东站', value: '东站', source: external })
  const notice = await projectEmbeddedOffice({ id: 'notice', format: 'docx', bytes: marked.bytes,
    fieldEdit: { type: 'bind', id: 'count', paragraphId: 'p0', start: 3, text: '22', value: '22' } })
  const spreadsheet = '报名.xlsx', word = '通知.docx', slides = '简报.pptx'
  const scope = await glxOfficeSession({ [spreadsheet]: book.bytes, [word]: notice.bytes, [slides]: deck.bytes }, {
    links: [{ id: 'count', from: { path: spreadsheet, field: 'A1', sheet: '报名' }, to: { path: word, field: 'count' } }],
  })
  const extract = async (path: string, destination = path) => {
    const output = join(scope.root, destination)
    await exportGlxOriginal(scope.owner, scope.owner.read(), path, output)
    return readFile(output)
  }
  const original = inspectOfficeContent(await extract(spreadsheet), 'xlsx')
  expect(original).toMatchObject({ sheets: [{ cells: [expect.objectContaining({ cell: 'A1', value: 22 })] }] })
  const paths = [spreadsheet, word, slides]
  await applyProjectEditToSession(scope.owner, { operationId: 'place-originals', expectedRevision: scope.session.revision,
    operations: paths.map((path, z) => ({ op: 'block.place', block: { id: 'item-' + z, path, pageId: 'start', shared: true,
      frame: { x: 90, y: 120 + z * 150, z, w: 240, h: 140 } } })) }, { actor: 'human' })
  expect(scope.snapshot().canvas.blocks.map(block => block.path)).toEqual(paths)
  expect(scope.snapshot().canvas.blocks[0].frame).toMatchObject({ x: 90, y: 120 })
  const stale = scope.owner.read()
  await scope.edit(spreadsheet, [{ sheet: '报名', cell: 'A1', value: 27 }])
  await expect(exportGlxOriginal(scope.owner, stale, word, join(scope.root, '过期.docx'))).rejects.toThrow()
  const revision = scope.session.revision
  const taken = await projectEmbeddedOffice({ id: 'taken', format: 'docx', bytes: await extract(word) })
  expect(taken.fieldInfo!.paragraphs.map(p => p.text)).toEqual(['报名 27 人', '东站集合'])
  // Source extraction keeps the actual document, including internal field
  // markers. Only external markers carry a source inside the Office file.
  expect(taken.fieldInfo!.fields).toHaveLength(2)
  expect(taken.fieldInfo!.fields.find(field => field.source)?.source).toEqual(external)
  expect(taken.fieldInfo!.fields.find(field => field.id === 'count')?.value).toBe('27')
  const ppt = inspectOfficeContent(await extract(slides), 'pptx')
  if (ppt.format !== 'pptx') throw Error('缺少 PPT 原件')
  expect(ppt.slides.map(s => s.shapes.map(shape => shape.text).join(''))).toEqual(['第一页', '第二页'])
  expect((await scope.links(word)).fields).toHaveLength(2)
  expect(scope.session.revision).toBe(revision)
}, 30000)
