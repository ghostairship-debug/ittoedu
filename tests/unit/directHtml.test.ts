// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { collectPageFiles, directHtmlFileGuide, directHtmlFiles, directHtmlRepresentation, prepareDirectHtml, linkedWebPages } from '../../src/main/workbench/execution/directHtml'
import { directOutputIssue } from '../../src/shared/workbench/execution'
import type { InputAttachmentReference } from '../../src/shared/workbench/attachments'
import type { ExecutionSendInput } from '../../src/shared/workbench/executionDesktop'

async function imageFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'direct-html-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const materials = new AttachmentService({ directory })
  const attach = async (name: string, bytes: Uint8Array) => {
    const snapshot = await materials.receiveBytes({ name, bytes, source: { kind: 'paste' } })
    return { attachmentId: snapshot.id, representationId: snapshot.representations[0]!.id }
  }
  const png = (background: string) => sharp({ create: { width: 10, height: 8, channels: 4, background } }).png().toBuffer()
  const [red, blue] = await Promise.all([png('red'), png('blue')])
  const attachments = await Promise.all([
    attach('小狗.png', red), attach('笔记.txt', Buffer.from('note')), attach('小狗.png', blue),
    attach('小狗-2.png', red), attach('C:\\图片\\图#1.jpg', red), attach('图_1.png', blue),
  ])
  return { materials, attachments, red, blue, attach, read: vi.spyOn(materials, 'readRepresentation') }
}

it('opens usable chat content without guessing between same-name photos or requiring expired attachments', async () => {
  const { materials, attachments, red } = await imageFixture()
  const source = '<img src="小狗.png"><img src="assets/小狗-2.png"><img src="已过期.png">'
  const expired = { ...attachments[0]!, attachmentId: crypto.randomUUID() }
  const result = await collectPageFiles(source, [...attachments, expired], materials, true)
  expect(result.resources.assets).toEqual({ 'assets/小狗-2.png': new Uint8Array(red) })
  expect(result.missing).toEqual(expect.arrayContaining(['小狗.png', '已过期.png']))
  expect(result.source).toBe(source)
})

it('looks up missing named images only, preferring the current selection and never guessing between older photos', async () => {
  const { materials, attachments, red, blue } = await imageFixture()
  const earlier = vi.fn(async () => [attachments[0]!, attachments[2]!, attachments[3]!])
  const open = (src: string, current: InputAttachmentReference[] = []) =>
    collectPageFiles(src, current, materials, true, undefined, earlier)
  const photo = '<img src="小狗.png">'
  expect((await open(photo, [attachments[2]!])).resources.assets).toEqual({ '小狗.png': new Uint8Array(blue) })
  expect(earlier).not.toHaveBeenCalled()
  const received = await open(photo + '<img src="assets/小狗-2.png">')
  expect(received.missing).toEqual(['小狗.png'])
  expect(received.resources.assets).toEqual({ 'assets/小狗-2.png': new Uint8Array(red) })
  expect(earlier).toHaveBeenCalledTimes(1)
  const held = { ...attachments[2]!, delivery: 'source' as const }
  const old = async () => [attachments[0]!]
  const reference = { ...held, role: 'reference' as const }
  expect((await collectPageFiles(photo, [reference], materials, true, undefined, old)).resources.assets)
    .toEqual({ '小狗.png': new Uint8Array(blue) })
  expect((await collectPageFiles(photo, [{ ...held, role: 'target' }], materials, true, undefined, old)).missing)
    .toEqual(['小狗.png'])
  expect((await collectPageFiles(photo, [], materials, true, undefined,
    async () => [reference, ...await old()])).missing).toEqual(['小狗.png'])
})

it('offers original webpages by iframe path and retains only referenced cards and their selected images', async () => {
  const { materials, attachments, red, attach, read } = await imageFixture()
  const card = Buffer.from('<img src="小狗.png"><script>const keepLocal = "本地试算程序"</script>')
  const pages = await Promise.all(['试算.html', 'C:\\路演\\试算.html', '试算-2.html', '题#目.HTM'].map(async (name, i) =>
    ({ ...await attach(name, i === 1 ? card : Buffer.from('<p>备选</p>')), delivery: 'source' as const, role: 'reference' as const })))
  const files = [...pages, attachments[0]!]
  const guide = directHtmlFileGuide(await directHtmlFiles(files, materials))
  expect(guide).toContain('封装进离线网页')
  expect(guide).toContain('<iframe src="assets/试算-3.html"></iframe>')
  expect(guide).toContain('assets/题_目.HTM')
  expect(guide).toContain('图片 1')
  const programGuide = [...(await linkedWebPages(files, materials))!.values()].join('\n')
  expect(programGuide).toContain('<iframe src="试算-2.html"></iframe>')
  expect(programGuide).toContain('离线运行')
  expect(programGuide).toContain('<img src="assets/小狗.png">')
  expect(programGuide).not.toMatch(/路演|试算\.html|题#目|keepLocal|attachmentId/)
  expect(await linkedWebPages(pages.slice(0, 2), materials)).toBeUndefined()
  expect(guide).not.toMatch(/路演|keepLocal|本地试算程序|附件正文|attachmentId/)
  expect(read).not.toHaveBeenCalled()
  const source = '<h1>报名</h1><iframe src="assets/试算-3.html"></iframe>'
  const result = await prepareDirectHtml(source, files, materials)
  expect(result.pageReceipt).toContain('草稿已收录网页附件 试算-3.html')
  expect(result.pageReceipt).toContain('草稿未收录网页附件 试算-2.html')
  expect(result.source).toBe(source)
  expect(result.missing).toEqual([])
  expect(result.resources.assets).toEqual({ 'assets/试算-3.html': Uint8Array.from(card), 'assets/小狗.png': Uint8Array.from(red) })
  expect(read).toHaveBeenCalledTimes(2)
})

it('provides data for a custom drawing only when the submitted script refers to the trial', async () => {
  const { materials, attach, read } = await imageFixture()
  const data = { input: 'C3', original: 23, minimum: 23, maximum: 24,
    cells: [{ cell: 'I1', values: ['暂缓', '成行'] }], decision: { threshold: { value: .7 }, numerator: [41, 42], denominator: 60 } }
  const page = '<script type="application/json" data-trial-data>' + JSON.stringify(data) + '</script>'
  const card = { ...await attach('原表.html', Buffer.from(page)), role: 'reference' as const, delivery: 'source' as const }
  expect((await collectPageFiles('<p>自写</p>', [card], materials, true)).resources.assets).toEqual({})
  expect(read).not.toHaveBeenCalled()
  const result = await collectPageFiles('<script src="./原表.js"></script>', [card], materials, true)
  expect(Object.keys(result.resources.assets)).toEqual(['原表.js'])
  expect(new TextDecoder().decode(result.resources.assets['原表.js'])).toContain('"I1":"成行","numerator":42,"denominator":60')
  expect(result.missing).toEqual([])
})

it('accepts HTML only as a whole original reference and never broadens regular source delivery', async () => {
  const { materials, attachments, attach } = await imageFixture()
  const ref: InputAttachmentReference = { ...await attach('卡片.htm', Buffer.from('<b>标题</b>')), delivery: 'source', role: 'reference' }
  const input: ExecutionSendInput = { workspaceId: 'space', conversationId: 'user', submissionId: 'page', expectedRevision: 0,
    text: '组合网页', documents: [], directOutput: 'html', attachments: [ref], mode: 'queue' }
  expect(directOutputIssue(input)).toBeUndefined()
  const original = await materials.readSnapshot(ref.attachmentId)
  expect(directHtmlRepresentation(original, ref)?.kind).toBe('text')
  expect(directHtmlRepresentation({ ...original, derivedFrom: original.id }, ref)).toBeUndefined()
  expect(directHtmlRepresentation(original, { ...ref, delivery: 'inline' })).toBeUndefined()
  const text = attachments[1]!
  expect(directHtmlRepresentation(await materials.readSnapshot(text.attachmentId), { ...ref, ...text })).toBeUndefined()
  const region = { mode: 'rectangle' as const, capturedAt: 0, viewport: { width: 2, height: 2 },
    crop: { x: 0, y: 0, width: 1, height: 1 }, candidates: [] }
  const blocked: InputAttachmentReference[] = [{ ...ref, role: undefined }, { ...ref, role: 'target' }, { ...ref, region },
    { ...ref, representationId: 'original-image' }, { ...ref, representationId: 'original-file' }]
  for (const item of blocked) expect(directOutputIssue({ ...input, attachments: [item] })).toBeTruthy()
  expect(directOutputIssue({ ...input, directOutput: undefined, attachments: blocked })).toBeUndefined()
})

it('keeps original bytes for the referenced frozen images without claiming other files of the same name', async () => {
  const { materials, attachments, red, blue, read } = await imageFixture()
  const links = await linkedWebPages(attachments, materials)
  expect([...links!.keys()]).toEqual([attachments[3]!.attachmentId, attachments[5]!.attachmentId])
  expect((await directHtmlFiles(attachments, materials)).map(item => item.path)).toEqual([
    'assets/小狗.png', 'assets/小狗-3.png', 'assets/小狗-2.png', 'assets/图_1-2.png', 'assets/图_1.png',
  ])
  expect(read).not.toHaveBeenCalled()
  const source = '  <!doctype html>\r\n<style>body{background:url(assets/小狗-2.png)}</style>\r\n'
    + '<img src="./assets/小狗-3.png?v=1"><img src="assets/未选.png"><img src="../other.png">\n'
  const result = await prepareDirectHtml(source, attachments, materials)
  expect(result.source).toBe(source)
  expect(result.resources.assets).toEqual({ 'assets/小狗-2.png': Uint8Array.from(red), 'assets/小狗-3.png': Uint8Array.from(blue) })
  expect(read).toHaveBeenCalledTimes(2)
  expect(result.missing).toEqual(['assets/未选.png', '../other.png'])
  const original = await prepareDirectHtml('<img src="小狗-2.png"><img src="小狗.png">', attachments, materials)
  expect(original.resources.assets).toEqual({ '小狗-2.png': Uint8Array.from(red) })
  expect(original.missing).toEqual(['小狗.png'])
})

it('resolves a dynamic directory only among selected images in that directory', async () => {
  const { materials, attachments, red, blue, attach, read } = await imageFixture()
  const selected = [...attachments.slice(0, 3), { ...await attach('独立页面.html', Buffer.from('<p>备选</p>')),
    delivery: 'source' as const, role: 'reference' as const }]
  const page = '<script>const P="assets/";target.innerHTML=`<img src="${P+file}">`;</script>'
  const other = await prepareDirectHtml(page.replace('assets/', 'elsewhere/'), selected, materials)
  expect(other.resources.assets).toEqual({})
  expect(other.missing).toEqual(['elsewhere'])
  expect(read).not.toHaveBeenCalled()

  const result = await prepareDirectHtml(page, selected, materials)
  expect(result.source).toBe(page)
  expect(result.missing).toEqual([])
  expect(result.resources.assets).toEqual({ 'assets/小狗.png': Uint8Array.from(red), 'assets/小狗-2.png': Uint8Array.from(blue) })
  expect(read).toHaveBeenCalledTimes(2)
})

it('keeps the source inside a single HTML fence and leaves surrounding prose out', async () => {
  const page = '<!-- 保留 -->\r\n  <main>正文</main>\r\n<script>document.title = "网页"</script>'
  const result = await prepareDirectHtml('说明\r\n```HTML\r\n' + page + '\r\n```\r\n结束', [])
  expect(result).toEqual({ source: page, resources: { assets: {}, components: {} }, missing: [] })
})

it('declines empty, explanatory and ambiguous replies', async () => {
  const fenced = '```html\n<main>网页</main>\n```'
  for (const reply of [' \n ', '<html><body>  </body></html>', '请用 <main> 表示正文。', '```html\n仅说明\n```', fenced + '\n' + fenced])
    await expect(prepareDirectHtml(reply, [])).rejects.toThrow(/网页/)
})
