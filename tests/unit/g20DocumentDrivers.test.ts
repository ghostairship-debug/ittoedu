// @vitest-environment node
import { glxDocumentDriver } from '../helpers/glxDocumentDriver'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { describe, expect, it } from 'vitest'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { TextDriver } from '../../src/core/drivers/TextDriver'

const md = new MarkdownDriver()
const text = new TextDriver()
describe('G20 pure document drivers', () => {
  it('preserves Markdown BOM, CRLF, references, HTML and unsupported syntax without rendering', () => {
    const source = '\uFEFF# 中文 😀\r\n\r\n[ref]: assets/a.png\r\n![a][ref]\r\n<div>raw</div>\r\n\r\n$$unfinished\r\n'
    const bytes = new TextEncoder().encode(source)
    const model = md.load(bytes)
    expect(model).toMatchObject({ kind: 'markdown', source })
    expect(md.serialize(model)).toEqual(bytes)
    expect(() => md.load(new Uint8Array([0xc3, 0x28]))).toThrow()
  })

  it('applies UTF-16 splices with owned attachment bytes and refuses stale or split-scalar ranges', () => {
    const initial = md.load(new TextEncoder().encode('甲😀乙'))
    const attachment = new Uint8Array([1, 2, 3])
    const result = md.apply(initial, { type: 'markdown.splice', from: 1, to: 3, text: '丙', resources: { assets: { 'images/a.png': attachment }, components: {} } })
    attachment[0] = 9
    expect(result).toMatchObject({ source: '甲丙乙' })
    expect(result.resources.assets['images/a.png']).toEqual(new Uint8Array([1, 2, 3]))
    expect(initial).toMatchObject({ source: '甲😀乙' })
    for (const [from, to] of [[-1, 0], [0, 8], [1, 2], [1.5, 3]]) {
      expect(() => md.apply(initial, { type: 'markdown.splice', from, to, text: '' })).toThrow()
    }
    expect(() => md.apply(initial, { type: 'markdown.replace', source: 'ok', resources: { assets: { '../x': new Uint8Array([1]) }, components: {} } })).toThrow()
    expect(() => md.apply(initial, { type: 'markdown.replace', source: 'ok', resources: { assets: { 'images/a.png': attachment, images: attachment }, components: {} } })).toThrow('冲突')
  })

  it('round-trips plain text bytes, splices source, retains valid attachments, and rejects invalid UTF-8', () => {
    const source = '\uFEFF甲乙\r\n丙'
    const bytes = new TextEncoder().encode(source)
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    expect(bytes.at(-1)).not.toBe(0x0a)
    const model = text.load(bytes)
    expect(model).toMatchObject({ kind: 'text', source, resources: { assets: {}, components: {} } })
    expect(text.serialize(model)).toEqual(bytes)
    expect(text.apply(model, { type: 'markdown.replace', source: '丁' })).toMatchObject({ kind: 'text', source: '丁', resources: { assets: {}, components: {} } })
    const spliced = text.apply(model, { type: 'markdown.splice', from: 1, to: 2, text: '戊' })
    if (spliced.kind !== 'text') throw new Error('text splice')
    expect(spliced.source).toBe('\uFEFF戊乙\r\n丙')
    const attached = text.apply(model, { type: 'markdown.replace', source: 'ok', resources: { assets: { a: new Uint8Array([1]) }, components: {} } })
    expect(attached.resources.assets.a).toEqual(new Uint8Array([1]))
    expect(() => text.validate({ kind: 'text', source: 'a', resources: { assets: { '': new Uint8Array([1]) }, components: {} } })).toThrow()
    expect(() => text.load(new Uint8Array([0xc3, 0x28]))).toThrow(expect.objectContaining({ code: 'TEXT_ENCODING_UNSUPPORTED', message: '不是 UTF-8 编码的文本文件' }))
    expect(() => text.apply(model, { type: 'markdown.splice', from: 0, to: 0, text: '\uD800' })).toThrow()
  })

  it('round-trips standard originals in GLX and keeps failed edits off the original', async () => {
    const driver = await glxDocumentDriver()
    const initial = createGlxModel({ title: 'A', files: { 'pages/one.html': Buffer.from('<p>正文</p>'), 'assets/attachment.bin': Uint8Array.from([1, 0, 255]) } })
    const next = driver.apply(initial, { type: 'markdown.replace', source: JSON.stringify({ ...JSON.parse(initial.source), title: 'B' }) })
    const loaded = await driver.load(await driver.serialize(next))
    expect(JSON.parse(loaded.source).title).toBe('B')
    expect(Buffer.from(loaded.resources.assets['pages/one.html']!).toString()).toBe('<p>正文</p>')
    expect(Array.from(loaded.resources.assets['assets/attachment.bin']!)).toEqual([1, 0, 255])
    const incomplete = structuredClone(next.resources)
    delete incomplete.assets['pages/one.html']
    expect(() => driver.apply(next, { type: 'markdown.replace', source: next.source, resources: incomplete })).toThrow()
    expect(JSON.parse(initial.source).title).toBe('A')
    expect(next.resources.assets['pages/one.html']).toBeDefined()
  })
})
