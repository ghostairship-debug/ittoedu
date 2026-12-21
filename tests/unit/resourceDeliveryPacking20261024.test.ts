// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { createResourcePoolSerializer, restoreSerializedResourcePool, serializeResourcePool } from '../../src/shared/serializedResourcePool'
import { projectCompiledHtmlPreviewAssets } from '../../src/main/workbench/htmlPreview/compiledHtmlPreviewAssets'

afterEach(() => vi.restoreAllMocks())
const artifact = (extra: Record<string, unknown>) => ({ format: 'compiled-course-v2', ...extra })

it('pools encoded script literals with data URLs and restores Unicode source and adjacent offsets exactly', async () => {
  const encoded = Buffer.from(Uint8Array.from({ length: 24579 }, (_, index) => index * 19 % 251)).toString('base64')
  const input = artifact({
    html: `中文🌊<script>const bytes=Uint8Array.from(atob("${encoded}"), c=>c.charCodeAt(0));</script>`,
    webPrograms: { one: { source: `atob('${encoded}');/* 原稿 */atob("${encoded}")` }, two: { source: `const original="${encoded}";` } },
    font: `data:font/ttf;base64,${encoded}`,
    untouched: 'A'.repeat(100),
  })
  const before = structuredClone(input), packed = serializeResourcePool(input)
  expect(input).toEqual(before)
  expect(packed.pool!.content).toEqual([encoded])
  expect(JSON.stringify(packed.data)).not.toContain(encoded)
  expect(restoreSerializedResourcePool(structuredClone(packed.data), packed.pool)).toEqual(before)
})

it('does not invent a pool for unique encoded bodies or duplicate short ordinary source literals', () => {
  const input = { unique: 'A'.repeat(4096), short: ['abc123', 'abc123', 'A'.repeat(1023), 'A'.repeat(1023)], source: ['atob("AQID")', 'atob("AQID")'] }
  const result = serializeResourcePool(input)
  expect(result.data).toBe(input)
  expect(result.pool).toBeUndefined()
})

it('reuses source scans across wrappers while recomputing each payload and recognizing source edits', () => {
  const pass = createResourcePoolSerializer()
  const original = 'A'.repeat(2048), updated = 'B'.repeat(2048)
  const author = { html: `<p>作者🌊</p><script>atob('${original}')</script>` }
  const matches = vi.spyOn(String.prototype, 'matchAll')
  const first = pass({ project: { author }, instance: author })
  expect(first.pool?.content).toEqual([original])
  expect(matches).toHaveBeenCalledTimes(1)

  const single = { author }
  expect(pass(single)).toEqual({ data: single })
  const moved = { selected: [author, author] }
  const packed = pass(moved)
  expect(restoreSerializedResourcePool(structuredClone(packed.data), packed.pool)).toEqual(moved)
  expect(matches).toHaveBeenCalledTimes(1)

  author.html = `<script>/* 改稿 */ atob('${updated}')</script>`
  const changed = pass(moved)
  expect(changed.pool?.content).toEqual([updated])
  expect(restoreSerializedResourcePool(structuredClone(changed.data), changed.pool)).toEqual(moved)
  expect(matches).toHaveBeenCalledTimes(2)
})

it('restores passive assets of imported HTML without reviving the old player', () => {
  const uri = 'data:image/webp;base64,' + Buffer.from([9, 7, 5, 3]).toString('base64')
  const source = `<img src="${uri}">`
  const original = artifact({ course: { assets: { a: { url: uri }, b: { url: uri } } }, html: source })
  const { data, pool } = serializeResourcePool(original)
  expect(pool).toBeDefined()
  const json = (id: string, value: unknown) => `<script type="application/json" id="${id}">${JSON.stringify(value)}</script>`
  const html = json('course-data', data) + json('course-resource-pool', pool)
  const projected = projectCompiledHtmlPreviewAssets(html, id => `courseware-preview://lease/token/_asset/${id}`)
  expect(projected.assets.size).toBe(1)
  expect(projected.source).not.toContain('id="course-resource-pool"')
  const dom = new JSDOM(projected.source)
  const received = JSON.parse(dom.window.document.getElementById('course-data')!.textContent!)
  expect(received.course.assets.a.url).toBe('courseware-preview://lease/token/_asset/a')
  expect(received.course.assets.b.url).toBe(received.course.assets.a.url)
  expect(received.html).toBe(source)
  expect(projected.assets.get('a')!.bytes).toEqual(new Uint8Array([9, 7, 5, 3]))
  dom.window.close()
})
