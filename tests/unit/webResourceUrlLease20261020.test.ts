// @vitest-environment node
import { resolveObjectURL } from 'node:buffer'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileHtml } from '../../src/core/delivery/html'
import { decorateHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'
import { installHtmlBlobCapture } from '../../src/shared/html/preview/htmlBlobCapture'

function capture() {
  // Keep Node's native Blob storage and isolate the URL methods per window.
  class LocalURL extends URL {}
  const realm = { Blob, URL: LocalURL } as unknown as Window & typeof globalThis
  const owner = installHtmlBlobCapture(realm, html => '<!-- preview -->' + html)!
  return { owner, LocalURL }
}

it('retains earlier preview versions until release and leaves authored HTML URLs to their owner', async () => {
  const { owner, LocalURL } = capture()
  const original = LocalURL.createObjectURL(new Blob(['<p>Original</p>'], { type: 'text/html' }))
  try {
    const entry = owner.entries.get(original)!
    const first = await entry.ready
    const changed = owner.project(entry, '<p>Changed</p>')
    expect(await resolveObjectURL(first)!.text()).toBe('<!-- preview --><p>Original</p>')
    expect(await resolveObjectURL(changed)!.text()).toBe('<p>Changed</p>')
    owner.release(entry, first)
    owner.release(entry, first)
    expect(resolveObjectURL(first)).toBeUndefined()
    expect(await resolveObjectURL(changed)!.text()).toBe('<p>Changed</p>')
    owner.dispose()
    owner.dispose()
    expect(resolveObjectURL(changed)).toBeUndefined()
    expect(await resolveObjectURL(original)!.text()).toBe('<p>Original</p>')
    expect(LocalURL.createObjectURL).toBe(URL.createObjectURL)
  } finally { owner.dispose(); URL.revokeObjectURL(original) }
})

it('keeps duplicate content in separate windows and releases only the revoked HTML projection', async () => {
  const first = capture(), second = capture()
  const shared = new Blob(['<p>Shared</p>'], { type: 'text/html;charset=utf-8' })
  const a = first.LocalURL.createObjectURL(shared), b = second.LocalURL.createObjectURL(shared)
  const unrelated = first.LocalURL.createObjectURL(new Blob(['untouched'], { type: 'image/svg+xml' }))
  try {
    expect([...first.owner.entries.keys()]).toEqual([a])
    expect([...second.owner.entries.keys()]).toEqual([b])
    const left = await first.owner.entries.get(a)!.ready, right = await second.owner.entries.get(b)!.ready
    first.LocalURL.revokeObjectURL(a)
    expect(resolveObjectURL(left)).toBeUndefined()
    expect(resolveObjectURL(a)).toBeUndefined()
    expect(await resolveObjectURL(right)!.text()).toContain('<p>Shared</p>')
    first.owner.dispose()
    expect(await resolveObjectURL(unrelated)!.text()).toBe('untouched')
    expect(await resolveObjectURL(b)!.text()).toBe('<p>Shared</p>')
  } finally {
    first.owner.dispose(); second.owner.dispose()
    URL.revokeObjectURL(a); URL.revokeObjectURL(b); URL.revokeObjectURL(unrelated)
  }
})

it('retains the native parser order of unrelated authored JSON and scripts after preview and delivery', async () => {
  const leading = '<!doctype html><html><head data-author="head">'
  const tail = '<script type="application/json" id="payload">{"text":"保持原文"}</script></head>'
    + '<body><script>window.first = document.getElementById("payload").textContent;</script></body></html>'
  const html = decorateHtmlFrameAuthoring(leading + tail, 'window.preview=true')
  expect(html.endsWith(tail)).toBe(true)
  const delivered = await compileHtml(html)
  expect(delivered).not.toContain('cw-html-frame-bootstrap')
  for (const source of [html, delivered]) {
    const { window } = new JSDOM(source, { runScripts: 'dangerously' })
    try {
      expect(window.document.head.dataset.author).toBe('head')
      expect(JSON.parse(window.first)).toEqual({ text: '保持原文' })
      expect(window.preview).toBe(source === html ? true : undefined)
    } finally { window.close() }
  }
})
