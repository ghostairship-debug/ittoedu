// @vitest-environment node
import { expect, it } from 'vitest'
import { OfficePackage, NS, descendants } from '../../src/main/workbench/office/officePackage'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { officeAgentEditContentSchema } from '../../src/shared/workbench/officeFiles'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

function inspect(bytes: Uint8Array) {
  const doc = inspectOfficeContent(bytes, 'docx')
  if (doc.format !== 'docx') throw new Error('缺少文稿')
  return doc
}

it('creates a native comment over styled text, edits and deletes it via the GLX tool without losing the adjacent comment', async () => {
  const path = '讲稿.docx', text = 'The boy is Leo.'
  const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text }, { type: 'paragraph', text: '第二段' },
  ] })
  const h = await glxOfficeSession({ [path]: original.bytes })
  const { call } = await h.gateway()
  await call(path)
  const edit = (...edits: object[]) => call(path, officeAgentEditContentSchema.parse({ format: 'docx', edits }))
  await edit({ type: 'textStyle', index: 0, from: 5, to: 7, style: { bold: true } },
    { type: 'addComment', index: 0, from: 4, to: 7, text: '请解释\n先行词', author: '老师' },
    { type: 'addComment', index: 1, text: '整段批注' })
  const read = (await call(path)).inspection
  if (read?.format !== 'docx') throw new Error('无法读取编辑后的正文')
  expect(read.comments).toMatchObject([
    { index: 0, from: 4, to: 7, author: '老师', text: '请解释\n先行词' },
    { index: 1, from: 0, to: 3, text: '整段批注' },
  ])
  const [first, second] = read.comments!
  expect(read.paragraphs[0].runs?.some(run => run.text === 'oy' && run.style.bold)).toBe(true)
  await edit({ type: 'updateComment', id: first.id, text: '说明先行词' })
  const saved = await h.save()
  expect(inspect(saved.files[path] as Uint8Array).comments).toEqual([{ ...first, text: '说明先行词' }, second])
  await edit({ type: 'deleteComment', id: first.id })
  const result = inspect(h.bytes(path))
  expect(result.comments).toEqual([second])
  expect(result.paragraphs.map(p => p.text)).toEqual([text, '第二段'])
  const pkg = new OfficePackage(h.bytes(path))
  expect([...pkg.relationships(pkg.main()).values()]).toContain('word/comments.xml')
  expect(descendants(pkg.xml('[Content_Types].xml'), '*', 'Override').filter(e => e.getAttribute('PartName') === '/word/comments.xml')).toHaveLength(1)
  for (const marker of ['commentRangeStart', 'commentRangeEnd', 'commentReference'])
    expect(descendants(pkg.xml(pkg.main()), NS.word, marker).map(node => node.getAttributeNS(NS.word, 'id'))).toEqual([second.id])
}, 20000)
