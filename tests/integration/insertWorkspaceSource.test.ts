import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { insertEmbeddedDesign, readEmbeddedDesign } from '../../src/renderer/composition/embeddedDesign'
import { editEmbeddedOffice, insertEmbeddedOffice, readEmbeddedOffice } from '../../src/renderer/composition/embeddedOffice'
import { editEmbeddedWorkbook, insertEmbeddedWorkbook, readEmbeddedWorkbook } from '../../src/renderer/composition/embeddedWorkbook'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import * as draw from '../../src/renderer/workbench/studio/designRender'
import { embeddedSourceVersion, type WorkspaceSourceLink } from '../../src/shared/contracts/component-platform/project'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('inserts a disk original with its link in a single undo step and keeps local changes separate from the adopted revision', async () => {
  const [workbook, doc, slides] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[41]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '周五' }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '出发' }] }),
  ])
  vi.stubGlobal('desktopAPI', { embeddedOffice: projectEmbeddedOffice, embeddedWorkbook: projectEmbeddedWorkbook })
  const h = await createV10StoreHost(createBlankCourseProjectV10()), { kernel, bridge, first } = h
  const center = { x: 505, y: 311 }
  try {
    for (const { format, bytes } of [workbook, doc, slides]) {
      const name = '行程.' + format
      const workspaceLink: WorkspaceSourceLink = { path: '工作区/' + name, mode: 'live', version: resourceContentSha256(bytes) }
      const options = { center, name, bytes, workspaceLink }
      const depth = first.read().undoDepth
      const id = format === 'xlsx' ? await insertEmbeddedWorkbook(kernel, kernel.captureTarget(), options)
        : await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format, ...options })
      const { frame, authoring } = h.model().project.instances[id]
      expect(frame!.transform.slice(4)).toEqual([center.x - frame!.width / 2, center.y - frame!.height / 2])
      const key = (authoring!.officeView ?? authoring!.workbook)!.assetId
      const asset = () => h.model().project.assets[key]
      expect(asset().workspaceLink).toEqual(workspaceLink)
      expect(embeddedSourceVersion(asset())).toBe(workspaceLink.version)
      expect(first.read().undoDepth).toBe(depth + 1)
      await bridge.undo()
      expect(asset()).toBeUndefined()
      expect(h.model().project.instances[id]).toBeUndefined()
      await bridge.redo()
      if (format === 'xlsx') {
        const { binding } = await readEmbeddedWorkbook(kernel, id)
        await editEmbeddedWorkbook(kernel, id, binding, { format, edits: [{ sheet: '报名', cell: 'A1', value: 42 }] })
      } else {
        const { binding, inspection } = await readEmbeddedOffice(kernel, id)
        if (inspection.format === 'docx')
          await editEmbeddedOffice(kernel, id, binding, { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '周六' }] })
        else {
          const slide = inspection.slides[0], shape = slide.shapes.find(s => s.text === '出发')!
          await editEmbeddedOffice(kernel, id, binding, { format: 'pptx', edits: [{ type: 'text', slide: 0,
            shapeId: shape.shapeId, part: slide.part, partVersion: slide.partVersion, text: '集合' }] })
        }
      }
      expect(asset().workspaceLink).toEqual(workspaceLink)
      expect(embeddedSourceVersion(asset())).not.toBe(workspaceLink.version)
    }
    const depth = first.read().undoDepth
    await expect(insertEmbeddedWorkbook(kernel, kernel.captureTarget(), { bytes: workbook.bytes,
      workspaceLink: { path: '实报.xlsx', mode: 'manual', version: '旧版本' } })).rejects.toThrow('来源版本')
    expect(first.read().undoDepth).toBe(depth)
  } finally { bridge.dispose() }
}, 20000)

it('preserves the file encoding and layer identities on a linked design while ordinary imports still get new identities', async () => {
  vi.spyOn(draw, 'designPng').mockImplementation(async () => new File(['preview'], '画布.png', { type: 'image/png' }))
  const h = await createV10StoreHost(createBlankCourseProjectV10()), { kernel, bridge } = h
  const board = { ...newDesign(), layers: [newLayer('text', { text: '集合' })] }
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] }, null, 2))
  const workspaceLink = { mode: 'manual', path: '画布.design.json', version: resourceContentSha256(bytes) } as const
  try {
    const id = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { bytes, workspaceLink })
    const key = h.model().project.instances[id].authoring!.designView!.assetId
    expect(h.first.read().undoDepth).toBe(1)
    const saved = h.driver.load(h.driver.serialize(h.model()))
    if (saved.kind !== 'course-v10') throw new Error('需要 GLX')
    expect(saved.project.assets[key].workspaceLink).toEqual(workspaceLink)
    expect(resourceContentSha256(saved.resources.assets[key])).toBe(workspaceLink.version)
    const current = await readEmbeddedDesign(kernel, id)
    expect(current.board.layers[0].id).toBe(board.layers[0].id)
    for (const options of [{ bytes }, { copyOf: key }]) {
      const copy = await insertEmbeddedDesign(kernel, kernel.captureTarget(), options)
      const item = h.model().project.instances[copy].authoring!.designView!.assetId
      expect(h.model().project.assets[item].workspaceLink).toBeUndefined()
      expect((await readEmbeddedDesign(kernel, copy)).board.layers[0].id).not.toBe(board.layers[0].id)
    }
  } finally { bridge.dispose() }
})
