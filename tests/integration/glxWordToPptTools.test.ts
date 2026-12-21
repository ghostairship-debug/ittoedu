// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { programSession, block } from '../helpers/glxProgramSession'

it('uses observed Word targets in a PPT selection and updates Excel → Word → PPT in one history entry', async () => {
  const [book, word, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[23, 42]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', heading: 'title', text: '春游通知' }, { type: 'paragraph', text: '周五出发' },
      { type: 'paragraph', text: '报名人数待定。' },
    ] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
      { title: '封面' }, { title: '提醒（待填）' }, { title: '结束' },
    ] }),
  ])
  const pkg = new OfficePackage(word.bytes), part = pkg.main()
  descendants(pkg.xml(part), NS.word, 'p')[1].setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '0011ABCD')
  pkg.write(part)
  const xlsx = '报名.xlsx', doc = '通知.docx', ppt = '投影.pptx'
  const h = await programSession({ [xlsx]: book.bytes, [doc]: pkg.save(), [ppt]: deck.bytes })
  expect(await h.project([
    { op: 'block.place', block: block('doc', doc) }, { op: 'block.place', block: block('ppt', ppt) },
  ])).toMatchObject({ kind: 'read' })
  const inspect = async (path: string) => (await h.call(path, undefined, { links: true })).links!
  const readWord = async () => {
    const { links } = await h.call(ppt, undefined, { links: { path: doc } })
    if (!links || !('word' in links)) throw new Error('需要 PPT 的 Word 可选来源')
    return links
  }
  const document = await inspect(doc)
  const excel = { path: xlsx, sheet: '报名', cell: 'A1', mode: 'live' }
  const bound = (await h.call(doc, { field: { action: 'bind', paragraphId: document.paragraphs[2].id,
    start: 4, text: '待定', source: excel } })).links!.fields[0]
  const { word: choices, sourceVersion } = await readWord()
  expect(choices).toContainEqual(expect.objectContaining({ target: { kind: 'title' }, value: '春游通知' }))
  const paragraph = choices.find(item => item.target.kind === 'paragraph' && item.value === '周五出发')!.target
  expect(paragraph).toEqual({ kind: 'paragraph', paraId: '0011ABCD' })
  const field = choices.find(item => item.target.kind === 'field')!.target
  expect(field).toEqual({ kind: 'field', id: bound.id })
  const from = (target: typeof field) => ({ kind: 'docx', path: doc, mode: 'live', target })
  const at = (await inspect(ppt)).paragraphs.find(p => p.text === '提醒（待填）')!
  const linked = (await h.call(ppt, { field: { action: 'bind', paragraphId: at.id, start: 3,
    text: '待填', source: from(paragraph), sourceVersion } })).links!.fields[0]
  expect(linked).toMatchObject({ from: { path: doc, wordTarget: paragraph }, value: '周五出发' })
  const check = async (value: string) => {
    const texts = (await inspect(ppt)).paragraphs.map(p => p.text).filter(Boolean)
    expect(texts).toEqual(['封面', '提醒（' + value + '）', '结束'])
  }
  await h.call(doc, { edits: [{ type: 'paragraph', index: 1, text: '周六出发' }] })
  await check('周六出发')
  const relink = { action: 'relink', id: linked.id, source: from(field) }
  expect(await h.tool('office.edit', { path: 'project:' + ppt,
    content: { format: 'pptx', field: { ...relink, sourceVersion } } })).toMatchObject({ kind: 'error' })
  const updated = await readWord()
  await h.call(ppt, { field: { ...relink, sourceVersion: updated.sourceVersion } })
  await check('报名人数23。')
  await h.call(xlsx)
  const depth = h.owner.read().undoDepth
  await h.call(xlsx, { edits: [{ sheet: '报名', cell: 'A1', value: 26 }] })
  expect(h.owner.read().undoDepth).toBe(depth + 1)
  expect((await inspect(doc)).paragraphs[2].text).toBe('报名人数26。')
  await check('报名人数26。')
  await h.history('undo')
  await check('报名人数23。')
  // The Word original is still the source of a visible PPT after its own block is removed.
  expect(await h.project([{ op: 'block.remove', blockId: 'doc' }])).toMatchObject({ kind: 'read' })
  await inspect(doc)
  await h.call(doc, { field: { action: 'relink', id: bound.id, source: { ...excel, cell: 'B1' } } })
  await check('报名人数42。')
  const opened = await h.save()
  const slides = inspectOfficeContent(opened.files[ppt] as Uint8Array, 'pptx')
  if (slides.format !== 'pptx') throw new Error('需要 PPT 视图')
  expect(slides.slides[1].shapes.some(shape => shape.text === '提醒（报名人数42。）')).toBe(true)
  expect(opened.bindings.links).toContainEqual(expect.objectContaining({
    from: { path: doc, field: bound.id, wordTarget: field }, to: { path: ppt, field: linked.id },
  }))
  await h.call(ppt, { field: { action: 'relink', id: linked.id, source: from(paragraph) } })
  await h.call(doc, { edits: [{ type: 'paragraph', index: 1, text: '周日出发' }] })
  await check('周日出发')
  await h.call(ppt, { field: { action: 'unlink', id: linked.id } })
  expect(h.snapshot().bindings.links.some(link => link.to.path === ppt)).toBe(false)
  await h.call(doc, { edits: [{ type: 'paragraph', index: 1, text: '周一出发' }] })
  await check('周日出发')
}, 40000)
