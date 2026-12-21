// @vitest-environment node
import { expect, it, vi, onTestFinished } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { strToU8, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { importGlxOriginal, insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { domTextFormatView, domTextStylePatch } from '../../src/renderer/editing/quickbar/domTextFormatting'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { inspectWord } from '../helpers/nativeWordFixture'

vi.mock('electron', () => ({ app: {} }))

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-import-'))
  const host = new DocumentHostService(path.join(root, 'profile'))
  const cold = new DocumentHostService(path.join(root, 'cold-profile'))
  const source = path.join(root, 'source')
  await fs.mkdir(source)
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const reopen = async (documentId: string) => {
    const project = path.join(root, '验收.glx')
    await host.saveGlx(documentId, project)
    await host.operate({ type: 'close', documentId })
    await fs.rename(source, path.join(root, 'source-moved'))
    return cold.open(project)
  }
  return { source, host, reopen }
}

it('imports rich Word into GLX and reopens headings, styles, links, picture, list and merged table without the source directory', async () => {
  const { source, host, reopen } = await workspace()
  const png = await sharp({ create: { width: 20, height: 10, channels: 4, background: '#f3a24b' } }).png().toBuffer()
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
  const docx = zipSync({
    '_rels/.rels': strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': strToU8(`<w:document xmlns:w="${w}" xmlns:r="${r}" xmlns:a="${a}"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>导入标题</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:sz w:val="24"/><w:b/></w:rPr><w:t>小字</w:t></w:r><w:hyperlink r:id="link"><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>大字链接</w:t></w:r></w:hyperlink></w:p>
      <w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="190500" cy="95250"/><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><a:blip r:embed="image"/></pic:pic></wp:inline></w:drawing></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>列表项</w:t></w:r></w:p>
      <w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并单元格</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>乙</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:body></w:document>`),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${w}"><w:style w:styleId="Heading1"><w:rPr><w:sz w:val="60"/><w:b/></w:rPr></w:style></w:styles>`),
    'word/numbering.xml': strToU8(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0"><w:lvl><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`),
    'word/_rels/document.xml.rels': strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="numbering" Type="${r}/numbering" Target="numbering.xml"/><Relationship Id="styles" Type="${r}/styles" Target="styles.xml"/><Relationship Id="image" Type="${r}/image" Target="media/photo.png"/><Relationship Id="link" Type="${r}/hyperlink" Target="https://example.org/lesson" TargetMode="External"/></Relationships>`),
    'word/media/photo.png': png,
  })
  const file = path.join(source, 'first.docx')
  await fs.writeFile(file, docx)
  const imported = await importGlxOriginal(host, { path: file }, async target => target)
  const reopened = await reopen(imported.documentId)
  expect(reopened.dirty).toBe(false)
  const project = modelToProjectData(reopened.model)
  expect(project.canvas.blocks).toHaveLength(1)
  const original = reopened.model.resources.assets[project.canvas.blocks[0].path]!
  const word = inspectWord(original)
  expect(word.paragraphs[0]).toMatchObject({ text: '导入标题', style: { heading: 'Heading1' } })
  const pkg = new OfficePackage(original)
  expect(descendants(pkg.xml('word/styles.xml'), NS.word, 'sz')[0].getAttributeNS(NS.word, 'val')).toBe('60')
  expect(word.paragraphs[1].runs).toMatchObject([
    { text: '小字', style: { fontSize: 12, bold: true } },
    { text: '大字链接', style: { fontSize: 24 }, hyperlink: 'https://example.org/lesson' },
  ])
  const image = word.paragraphs[2].images![0]
  expect(await sharp(Buffer.from(image.dataUrl.split(',')[1], 'base64')).metadata()).toMatchObject({ width: 20, height: 10 })
  expect(word.paragraphs[3].style?.list).toBe('bullet')
  expect(word.tables).toEqual([[['合并单元格'], ['甲', '乙']]])
  expect(word.body?.at(-1)).toMatchObject({ type: 'table', cellProperties: [[{ colspan: 2 }], [{ colspan: 1 }, { colspan: 1 }]] })
})

it('reopens the live Markdown draft with its relative picture and table in author preview and offline HTML', async () => {
  const { source, host, reopen } = await workspace()
  const png = await sharp({ create: { width: 10, height: 8, channels: 4, background: '#ffffff' } }).png().toBuffer()
  const file = path.join(source, 'notes.md')
  await fs.mkdir(path.join(source, 'assets'))
  await fs.writeFile(path.join(source, 'assets', 'picture.png'), png)
  await fs.writeFile(file, '# 磁盘原稿')
  const md = '# 标题\n\n![插图](assets/picture.png)\n\n|项目|数量|\n|---|---|\n|甲|2|\n'
  const { documentId, epoch, revision } = await host.open(file)
  const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: md } } })
  expect(result.status).toBe('applied')
  const imported = await importGlxOriginal(host, { documentId, epoch }, async () => { throw new Error('不要重读磁盘') })
  expect(await fs.readFile(file, 'utf8')).toBe('# 磁盘原稿')
  await host.operate({ type: 'close', documentId, discardDirty: true })
  const project = modelToProjectData((await reopen(imported.documentId)).model)
  const entry = project.manifest.entry
  expect(project.files[entry]).toBe(md)
  const preview = await renderGlxSource(project, entry, { mediaUrl: () => '', renderOffice: async () => '' })
  const delivered = await compileDelivery(project)
  expect(delivered.diagnostics).toEqual([])
  for (const html of [preview, delivered.html]) {
    const { window } = new JSDOM(html)
    try {
      expect(window.document.querySelector('h1')?.textContent).toBe('标题')
      expect(window.document.querySelector('tbody td:last-child')?.textContent).toBe('2')
      const src = window.document.querySelector('img[alt="插图"]')?.getAttribute('src') ?? ''
      expect(src).toMatch(/^data:image\/png;base64,/)
      expect(await sharp(Buffer.from(src.split(',')[1], 'base64')).metadata()).toMatchObject({ width: 10, height: 8 })
    } finally { window.close() }
  }
})

it('keeps Chinese TXT as editable source and projects both lines into the reader', async () => {
  const { source, host } = await workspace()
  const file = path.join(source, 'notes.txt'), contents = '中文第一段\r\n中文第二段'
  await fs.writeFile(file, contents)
  const authorize = vi.fn(async (target: string) => target)
  const imported = await importGlxOriginal(host, { path: file }, authorize)
  expect(authorize).toHaveBeenCalledWith(file)
  const project = modelToProjectData(imported.model)
  expect(project.files[project.manifest.entry]).toBe(contents)
  const { window } = new JSDOM((await compileDelivery(project)).html)
  try { expect(window.document.querySelector('pre')?.textContent).toBe('中文第一段\n中文第二段') }
  finally { window.close() }
})

it('steps each actual CSS text size independently of the default size', () => {
  const sizes = [18, 28, 40].map(size => {
    const style = { 'font-size': size + 'px' }
    return domTextStylePatch(style, false, domTextFormatView('文字', style, false), { fontSizeStep: 1 })['font-size']
  })
  expect(sizes).toEqual(['20px', '32px', '44px'])
})

it('inserts 128 paragraphs with section nesting in a single undoable operation', async () => {
  const { source, host } = await workspace()
  const { documentId, epoch, revision } = await host.createGlx(createGlxModel({ title: '批量' }))
  const session = host.registry.get(documentId), file = path.join(source, '批量.html')
  const paragraphs = Array.from({ length: 128 }, (_, i) => '<p>正文' + i + '</p>')
  const html = '<section><h2>开头</h2>' + paragraphs.slice(0, 4).join('') + '</section>' + paragraphs.slice(4).join('')
  await fs.writeFile(file, html)
  const snapshot = await insertGlxFile(session, file, { epoch, pageId: 'start', baseRevision: revision })
  expect(snapshot.revision).toBe(revision + 1)
  expect(snapshot.undoDepth).toBe(1)
  const project = modelToProjectData(snapshot.model)
  expect(project.canvas.blocks).toHaveLength(1)
  const { window } = new JSDOM(project.files[project.canvas.blocks[0].path] as string)
  try {
    const body = window.document.body
    expect(body.querySelectorAll('section > p')).toHaveLength(4)
    expect(body.querySelectorAll(':scope > p')).toHaveLength(124)
    expect([...body.querySelectorAll('p')].map(p => p.textContent)).toEqual(paragraphs.map((_, i) => '正文' + i))
  } finally { window.close() }
  await session.execute({ documentId, epoch, actor: 'human', operationId: randomUUID(),
    baseRevision: snapshot.revision, mutation: { type: 'undo' } })
  expect(modelToProjectData(session.read().model).canvas.blocks).toEqual([])
})
