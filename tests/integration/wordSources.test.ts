// @vitest-environment node
import { expect, it } from 'vitest'
import { createDocx, inspectDocx } from '../../src/main/workbench/office/docxContent'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { projectEmbeddedFields } from '../../src/main/workbench/office/workspaceFields'
import { wordSources } from '../../src/shared/workbench/wordSources'

it('reads the complete sentence around an embedded Excel field and follows the marker across paragraph insertions', async () => {
  const bytes = await createDocx({ operation: 'create', format: 'docx', blocks: [
    { type: 'paragraph', heading: 'title', text: '春游说明' },
    { type: 'paragraph', text: '本次春游暂缓。' },
  ] })
  const pkg = new OfficePackage(bytes)
  const target = { kind: 'field' as const, id: 'decision' }
  const marker = projectEmbeddedFields(pkg, { type: 'bind', id: target.id, paragraphId: 'p1', start: 4, text: '暂缓', value: '成行' })
  expect(marker.fields[0].source).toBeUndefined()
  const sources = wordSources(inspectDocx(pkg), marker.fields)
  expect(sources.items).toContainEqual({ target, label: '第 2 段 · 内嵌 Excel 字段所在段', paragraph: 1, value: '本次春游成行。' })
  expect(sources.value(target)).toBe('本次春游成行。')
  expect(sources.value({ kind: 'title' })).toBe('春游说明')

  const sentence = descendants(pkg.xml(pkg.main()), NS.word, 'p')[1]
  const paragraph = sentence.cloneNode(false)
  sentence.parentNode!.insertBefore(paragraph, sentence)
  const inspect = () => wordSources(inspectDocx(pkg), projectEmbeddedFields(pkg).fields)
  expect(inspect().items.find(item => item.target.kind === 'field')).toMatchObject({ paragraph: 2, value: '本次春游成行。' })
  sentence.parentNode!.insertBefore(sentence.cloneNode(true), sentence)
  const ambiguous = inspect()
  expect(ambiguous.items.some(item => item.target.kind === 'field')).toBe(false)
  expect(() => ambiguous.value(target)).toThrow('同一 Excel 字段被复制到多处')
  expect(ambiguous.value({ kind: 'title' })).toBe('春游说明')
})
