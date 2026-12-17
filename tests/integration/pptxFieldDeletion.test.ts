// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { openEditor } from '@web-ppt/editor'
import { serializeEditDoc } from '@web-ppt/edit-core/save'
import { copyPptxObjects, deletePptxObjects } from '../../src/renderer/documentFiles/office/pptxCanvasCommands'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { validateOfficeCandidate } from '../../src/main/workbench/office/officeCandidate'
import { NS, OfficePackage, descendants } from '../../src/main/workbench/office/officePackage'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { inspectPptx } from '../../src/main/workbench/office/pptxContent'

it('saves a cut field owner and another canvas edit without silently losing retained fields or unknown extensions', async ({ onTestFinished }) => {
  const deck = new PptxGenJS(), slide = deck.addSlide()
  slide.addText('41', { x: 1, y: 1, w: 2, h: 1 })
  slide.addText('57', { x: 1, y: 2, w: 2, h: 1 })
  let original = await deck.write({ outputType: 'uint8array' }) as Uint8Array
  for (const [index, paragraph] of inspectOfficeFields(original).paragraphs.entries()) {
    original = applyOfficeFields(original, { type: 'bind', paragraphId: paragraph.id, start: 0,
      text: paragraph.text, value: paragraph.text, source: { path: '名单.xlsx', sheet: '人数', cell: 'F' + (index + 1), mode: 'live' } }).bytes
  }
  const [first, second] = inspectOfficeFields(original).fields
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'pptx-cut-'))
  onTestFinished(() => fs.rm(home, { recursive: true, force: true }))
  const root = path.join(home, 'workspace'), file = path.join(root, '报名.pptx')
  await fs.mkdir(root)
  await fs.writeFile(file, original)
  const host = new DocumentHostService(path.join(home, 'owner')), office = new OfficeFileService(host)
  await host.files.registerRoot(root)
  const opened = await office.bindWorking(file, true)
  const session = await openEditor(original, { historyLimit: 0 })
  try {
    const editor = session.editor, slideId = editor.doc.slideOrder[0]
    const [cut, kept] = editor.doc.slides[slideId].children
    editor.select({ kind: 'elements', ids: [cut], enteredGroup: null })
    expect(copyPptxObjects(editor, slideId)).toBeTruthy()
    deletePptxObjects(editor, slideId)
    editor.exec({ type: 'SetXfrm', id: kept, x: 210 })
    const { bytes } = await serializeEditDoc(editor.doc)
    const accepted = await office.commitCandidate(opened, bytes, 'pptx', { expectedVersion: opened.fileVersion })
    const saved = await office.saveWorking(accepted.binding)
    const reopened = await fs.readFile(file)
    expect(inspectOfficeFields(reopened).fields).toEqual([second])
    expect(inspectPptx(new OfficePackage(reopened)).slides[0].shapes[0].frame?.x).toBeCloseTo(157.5)
    const undo = await office.moveHistory(saved, 'undo')
    expect(inspectOfficeFields(await office.readWorking(undo.binding)).fields).toEqual([first, second])

    const stripped = applyOfficeFields(original, { type: 'unlink', id: first.id })
    expect(() => validateOfficeCandidate(original, stripped.bytes, 'pptx')).toThrow('扩展或复杂对象改变')
    const mixed = new OfficePackage(original), part = 'ppt/slides/slide1.xml', xml = mixed.xml(part)
    const list = descendants(xml, NS.drawing, 'extLst')[0]
    list.appendChild(xml.createElementNS(NS.drawing, 'a:ext')).setAttribute('uri', 'urn:third-party')
    mixed.write(part)
    expect(() => validateOfficeCandidate(mixed.save(), bytes, 'pptx')).toThrow('扩展或复杂对象改变')
  } finally { session.dispose() }
}, 20_000)
