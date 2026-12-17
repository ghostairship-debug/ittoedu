// @vitest-environment node
import { expect, it } from 'vitest'
import { embeddedOffice } from '../../src/main/workbench/office/embeddedOffice'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { applyOfficeFields, hasOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { embeddedOfficeRequestSchema, type EmbeddedOfficeFieldEdit } from '../../src/shared/workbench/embeddedOffice'

it.each(['docx', 'pptx'] as const)('preserves the selected %s text across GLX conversion, editing and extraction', async format => {
  const title = '去年 70%，今年 70%，实报 41。'
  const { bytes } = await applyOfficeContent(undefined, format === 'docx'
    ? { format, operation: 'create', blocks: [{ type: 'paragraph', text: title }] }
    : { format, operation: 'create', slides: [{ title }] })
  const input = { format, id: 'notice' }
  const plain = await projectEmbeddedOffice({ ...input, bytes })
  const p = plain.fieldInfo!.paragraphs.find(p => p.text === title)!
  const edit = (bytes: Uint8Array, fieldEdit: EmbeddedOfficeFieldEdit) =>
    projectEmbeddedOffice({ ...input, bytes, fieldEdit })
  expect(plain.fieldInfo!.fields).toEqual([])
  expect((await edit(bytes, { type: 'extract' })).binding.fileVersion).toBe(plain.binding.fileVersion)

  const source = { path: '季度/门槛.xlsx', sheet: '报名', cell: 'F1', mode: 'manual' } as const
  const external = applyOfficeFields(bytes, { type: 'bind', paragraphId: p.id, start: title.lastIndexOf('70%'),
    text: '70%', value: '70%', source, adoptedVersion: 'outside' })
  const id = external.inspection.fields[0].id
  const linked = await embeddedOffice(embeddedOfficeRequestSchema.parse({ ...input, bytes: external.bytes,
    fieldEdit: { type: 'bind', paragraphId: p.id, id: 'actual', start: title.indexOf('41'), text: '41', value: '43' } }))
  const info = linked.fieldInfo!
  expect(info.fields).toMatchObject([{ id, source }, { id: 'actual', value: '43' }])
  expect(info.fields[1]).not.toHaveProperty('source')
  expect(inspectOfficeFields(linked.bytes).fields).toMatchObject([{ id, source }])
  const mixed = await edit(linked.bytes, { type: 'refresh', values: { actual: '44', [id]: '80%' } })
  const extracted = await edit(mixed.bytes, { type: 'extract' })
  expect(extracted.fieldInfo!.paragraphs[0].text).toBe('去年 70%，今年 70%，实报 44。')
  expect(extracted.fieldInfo!.fields).toMatchObject([{ id, source, adoptedVersion: 'outside' }])
  const detached = await edit(extracted.bytes, { type: 'unlink', id })
  expect(hasOfficeFields(new OfficePackage(detached.bytes))).toBe(false)

  const converted = await edit(mixed.bytes, { type: 'convert', id, value: '75%' })
  expect(inspectOfficeFields(converted.bytes).fields).toEqual([])
  const pkg = new OfficePackage(converted.bytes)
  const slide = converted.inspection.format === 'pptx' ? converted.inspection.slides[0] : undefined
  if (slide) expect(slide.partVersion).toBe(pkg.partVersion(slide.part))
  const xml = Buffer.from(pkg.parts[slide?.part ?? pkg.main()]).toString()
  expect(xml).not.toContain('门槛.xlsx')
  expect(xml).not.toContain('adoptedVersion')
  expect(applyOfficeFields(converted.bytes, { type: 'refresh', values: { [id]: '95%' } }).changed).toBe(false)
  const human = await projectEmbeddedOffice({ ...input, bytes: converted.bytes, content: format === 'docx'
    ? { format, edits: [{ type: 'paragraph', index: 0, text: '去年 70%，今年 85%，实报 44。' }] }
    : { format, edits: [{ type: 'text', slide: 0, shape: 'title', text: '去年 70%，今年 85%，实报 44。' }] } })
  const refreshed = await edit(human.bytes, { type: 'refresh', values: { [id]: '65%', actual: '45' } })
  expect(refreshed.fieldInfo!.fields).toMatchObject([
    { id, value: '85%', lastValue: '75%', conflict: true }, { id: 'actual', value: '45', conflict: false },
  ])
  await expect(edit(refreshed.bytes, { type: 'convert', id, value: '95%' })).rejects.toThrow('手动修改')
  const unlinked = await edit(refreshed.bytes, { type: 'unlink', id })
  const output = await edit(unlinked.bytes, { type: 'extract' })
  expect(hasOfficeFields(new OfficePackage(output.bytes))).toBe(false)
  expect(output.fieldInfo!.paragraphs[0].text).toBe('去年 70%，今年 85%，实报 45。')
}, 15000)
