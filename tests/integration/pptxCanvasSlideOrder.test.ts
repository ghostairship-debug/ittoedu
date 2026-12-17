// @vitest-environment node
import { it, expect } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { openEditor } from '@web-ppt/editor'
import { disposeOpcPackage } from '@web-ppt/edit-core/opc'
import { serializePptxCanvas } from '../../src/renderer/documentFiles/office/serializePptxCanvas'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { NS, OfficePackage, descendants } from '../../src/main/workbench/office/officePackage'

it('saves new and moved slides when each relationship prefix was scoped to its own element', async () => {
  const deck = new PptxGenJS()
  deck.addSlide().addText('原件', { x: 1, y: 1, w: 2, h: 1 })
  const parts = unzipSync(await deck.write({ outputType: 'uint8array' }) as Uint8Array)
  const part = 'ppt/presentation.xml'
  const local = 'xmlns:r="' + NS.officeRelationship + '"'
  parts[part] = strToU8(strFromU8(parts[part]).replace(local, '').replaceAll(' r:id=', ' ' + local + ' r:id='))
  const original = zipSync(parts)
  const session = await openEditor(original, { historyLimit: 0 })
  const editor = session.editor
  let before: Uint8Array = original
  async function save() {
    const result = await serializePptxCanvas(editor.doc)
    try {
      const projected = await projectEmbeddedOffice({ id: 'deck', format: 'pptx', bytes: before, replacement: result.bytes })
      const pkg = new OfficePackage(projected.bytes)
      for (const slide of descendants(pkg.xml(pkg.main()), NS.slide, 'sldId'))
        expect(slide.getAttributeNS(NS.officeRelationship, 'id')).toBeTruthy()
      before = projected.bytes
      if (projected.inspection.format !== 'pptx') throw Error()
      return projected.inspection.slides.map(slide => slide.part)
    } finally {
      if (result.package !== editor.doc.package) disposeOpcPackage(result.package)
    }
  }
  try {
    const base = editor.doc.slideOrder[0]
    const layoutId = editor.doc.slides[base].layoutId ?? editor.doc.layoutOrder[0]
    const added = editor.exec({ type: 'AddSlide', layoutId, at: { after: base } })
    const second = [...added.createdSlides][0]
    editor.exec({ type: 'MoveSlide', id: second, at: { after: null } })
    expect(await save()).toEqual(['ppt/slides/slide2.xml', 'ppt/slides/slide1.xml'])
    editor.exec({ type: 'DuplicateSlide', id: base })
    expect(await save()).toEqual(['ppt/slides/slide2.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide3.xml'])
    const reopened = await openEditor(before)
    try { expect(reopened.editor.doc.slideOrder).toHaveLength(3) } finally { reopened.dispose() }
  } finally { session.dispose() }
})
