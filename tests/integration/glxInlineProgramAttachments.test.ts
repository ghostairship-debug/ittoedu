// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { exportGlxOriginal, prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { inlineProject } from '../helpers/glxInlineSource'

it('uses only the selected Excel attachment and publishes only the chosen cell after a cold open', async () => {
  const { root, host, materials, begin, reads, reopen } = await inlineProject()
  const books = await Promise.all([4, 12].map(async value => materials.receiveBytes({ name: '余位.xlsx', source: { kind: 'paste' },
    bytes: await createXlsx({ operation: 'create', format: 'xlsx', sheets: [{ name: '活动', rows: [[value, '未公开的姓名']] }] }) })))
  const create = await begin([{ attachmentId: books[0].id, representationId: 'original-file', delivery: 'source', role: 'reference' }])
  const content = '<!doctype html><title>余位</title><output></output>' +
    '<script>document.querySelector("output").textContent=workbook.sheet("活动").cell("A1")</script>'
  const apply = (attachmentId: string) => create({ content, workbook: { attachmentId, sheet: '活动', read: ['A1'] } })
  await expect(apply(books[1].id)).rejects.toMatchObject({ code: 'not-authorized' })
  expect(host.registry.listIdentities()).toHaveLength(0)
  expect(reads).toEqual([])
  const { session, diagnostics, filename } = await apply(books[0].id)
  expect(diagnostics).toBeUndefined()
  expect(reads).toEqual([books[0].id])
  const original = await materials.readOriginal(books[0].id)
  const { project, snapshot, live } = await reopen(session.documentId, filename)
  const path = 'originals/余位.xlsx'
  expect(project.bindings.publicCells).toEqual([{ path, sheet: '活动', cells: ['A1'] }])
  expect(project.files[project.manifest.entry]).toBe(content)
  const extracted = await exportGlxOriginal(live, snapshot, path, join(root, '取出.xlsx'))
  expect((await readFile(extracted)).equals(original.bytes)).toBe(true)
  const reader = await prepareGlxReader(live, snapshot, { profile: 'safe' })
  const html = new TextDecoder().decode(reader.bytes)
  expect(html).not.toContain('未公开的姓名')
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('output')!.textContent).toBe('4')
    expect(() => window.workbook.sheet('活动').cell('B1')).toThrow(/未开放/)
  } finally { window.close() }
})

it('keeps referenced unambiguous images with the source and diagnoses unresolved images without replacing the draft', async () => {
  const { materials, begin, reopen } = await inlineProject()
  const attach = async (name: string, background: string, width: number) => {
    const bytes = await sharp({ create: { width, height: 9, channels: 4, background } }).png().toBuffer()
    const photo = await materials.receiveBytes({ name, bytes, source: { kind: 'paste' } })
    return { attachmentId: photo.id, representationId: 'original-image', delivery: 'inline' as const, role: 'reference' as const }
  }
  const attachments = await Promise.all([attach('lake.png', '#926642', 18), attach('unused.png', 'orange', 30),
    attach('ambiguous.png', 'red', 21), attach('ambiguous.png', 'blue', 24)])
  const create = await begin(attachments)
  const content = '<img src="./lake.png"><img src="ambiguous.png"><img src="missing.png"><button onclick="this.hidden=true">探索</button>'
  const { session, filename, diagnostics } = await create({ content }, '湖上.glx')
  expect(diagnostics).toEqual(expect.arrayContaining([expect.stringContaining('missing.png'), expect.stringContaining('ambiguous.png')]))
  const { project } = await reopen(session.documentId, filename)
  expect(Object.keys(project.files).sort()).toEqual(['index.html', 'lake.png'])
  expect(project.files[project.manifest.entry]).toBe(content)
  expect(await sharp(project.files['lake.png'] as Uint8Array).metadata()).toMatchObject({ format: 'png', width: 18, height: 9 })
})
