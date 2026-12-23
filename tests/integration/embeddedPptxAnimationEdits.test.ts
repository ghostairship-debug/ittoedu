// @vitest-environment node
import { querySlideAnimations } from '@web-ppt/edit-core'
import { disposeOpcPackage } from '@web-ppt/edit-core/opc'
import { openEditor } from '@web-ppt/editor'
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { OfficePackage, descendants, NS } from '../../src/main/workbench/office/officePackage'
import { serializePptxCanvas } from '../../src/renderer/documentFiles/office/serializePptxCanvas'

const submission = { format: 'pptx', id: 'slides.pptx' } as const
const part = 'ppt/slides/slide1.xml'

async function animate(bytes: Uint8Array, indices: number[], durationMs = 500) {
  const session = await openEditor(bytes)
  try {
    const { editor } = session, [slideId] = editor.doc.slideOrder
    const objects = editor.doc.slides[slideId].children
    expect(querySlideAnimations(editor.doc, [slideId]).sourceReadonly).toBe(false)
    editor.exec({ type: 'SetAnimations', slideId, steps: indices.map(i => ({
      target: objects[i], kind: 'entrance' as const, effect: 'fade' as const, trigger: 'click' as const, durationMs, delayMs: 0,
    })) })
    const result = await serializePptxCanvas(editor.doc)
    try { return await projectEmbeddedOffice({ ...submission, bytes, replacement: result.bytes }) }
    finally { if (result.package !== editor.doc.package) disposeOpcPackage(result.package) }
  } finally { session.dispose() }
}

it('reapplies, reorders, retimes and clears PPT object fades without losing opaque content', async () => {
  const ppt = new PptxGenJS(), slide = ppt.addSlide()
  for (const name of ['月面', '地球', '太阳']) slide.addText(name)
  const source = new OfficePackage(await ppt.write({ outputType: 'uint8array' }) as Uint8Array)
  const xml = source.xml(part), extension = xml.createElementNS(NS.slide, 'p:extLst')
  extension.appendChild(xml.createElementNS('urn:other', 'other:keep'))
  xml.documentElement.appendChild(extension)
  source.write(part)
  const first = await animate(source.save(), [0])
  const three = await animate(first.bytes, [0, 1, 2])
  const reordered = await animate(three.bytes, [2, 0], 650)
  const cleared = await animate(reordered.bytes, [])
  for (const [snapshot, order, duration] of [[first, [0], '500'], [three, [0, 1, 2], '500'],
    [reordered, [2, 0], '650'], [cleared, [], '']] as const) {
    if (snapshot.inspection.format !== 'pptx') throw Error('PPT inspection expected')
    const { shapes, animations = [] } = snapshot.inspection.slides[0]
    expect(animations.filter(step => step.kind === 'animEffect').map(step => [step.shapeIds, step.duration]))
      .toEqual(order.map(i => [[shapes[i].shapeId], duration]))
    expect(descendants(new OfficePackage(snapshot.bytes).xml(part), 'urn:other', 'keep')).toHaveLength(1)
  }
  for (const owner of ['sld', 'animEffect']) {
    const original = new OfficePackage(first.bytes), root = original.xml(part)
    descendants(root, NS.slide, owner)[0].appendChild(root.createElementNS('urn:other', 'other:opaque'))
    original.write(part)
    await expect(projectEmbeddedOffice({ ...submission, bytes: original.save(), replacement: three.bytes }))
      .rejects.toThrow('动画、扩展或复杂对象改变')
  }
})
