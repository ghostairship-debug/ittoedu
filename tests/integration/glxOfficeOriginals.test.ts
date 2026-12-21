// @vitest-environment node
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it('embeds real workspace Word and PPT originals, shares their views and edits through project tools', async () => {
  const { root, session, epoch, owner, initial, gateway, save } = await glxOfficeSession({})
  const [word, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '报名须知' }, { type: 'paragraph', text: '周四截止' }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '报名' }, { title: '行程安排' }] }),
  ])
  await Promise.all([writeFile(join(root, '通知.docx'), word.bytes), writeFile(join(root, '说明.pptx'), deck.bytes)])
  for (const file of ['通知.docx', '说明.pptx']) {
    const filename = join(root, file)
    await insertGlxFile(owner, filename, { epoch, pageId: 'start', baseRevision: session.revision })
    await unlink(filename)
  }
  const project = session.snapshot()
  const [doc, slide] = project.canvas.blocks
  expect(doc.path).toMatch(/通知\.docx$/)
  expect(slide.path).toMatch(/说明\.pptx$/)
  project.canvas.blocks.push({ ...doc, id: '副视图', frame: { ...doc.frame, z: 3 } })
  await session.commit(project, session.revision)
  const { call } = await gateway()
  expect((await call(doc.path)).inspection).toMatchObject({ paragraphs: [{ text: '报名须知' }, { text: '周四截止' }] })
  const deckInfo = (await call(slide.path)).inspection
  if (deckInfo?.format !== 'pptx') throw Error('需要演示文稿')
  expect(deckInfo.slides[1].shapes.some(s => s.text === '行程安排')).toBe(true)
  await call(doc.path, { edits: [{ type: 'replaceText', oldText: '周四截止', text: '周五截止' }] })
  expect(owner.read().undoDepth).toBe(initial.undoDepth + 4)
  const saved = await save()
  expect(Object.keys(saved.files).filter(f => /\.(docx|pptx)$/.test(f))).toHaveLength(2)
  const views = saved.canvas.blocks.filter(b => b.path === doc.path)
  expect(views).toHaveLength(2)
  for (const item of views) {
    expect(inspectOfficeContent(saved.files[item.path] as Uint8Array, 'docx')).toMatchObject({
      paragraphs: [{ text: '报名须知' }, { text: '周五截止' }],
    })
  }
}, 40000)
