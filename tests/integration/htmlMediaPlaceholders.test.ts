// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { openAuditPreview } from '../helpers/nativePreviewAudit'

it('double-clicking a media placeholder edits the empty video or image, never the preview caption', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    const { events, setEditing } = await openAuditPreview(page, `<body>
      <video width="260" height="140" title="未设置片源"></video>
      <img width="260" height="140" alt="未设置插图">
    </body>`)
    await setEditing(true)
    for (const tag of ['video', 'img']) {
      const overlay = page.locator('[data-html-preview-placeholder="' + tag + '"]')
      const box = await overlay.boundingBox()
      if (!box) throw new Error('Missing visible placeholder for ' + tag)
      const start = events.length
      await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
      const selections = () => events.slice(start).filter(event => event.event === 'targets')
      await expect.poll(() => selections().at(-1)?.intent).toBe('edit')
      const selected = selections().at(-1)?.targets?.[0]
      expect(selected).toMatchObject({ kind: 'image', attributeName: 'src', rawText: '' })
      if (tag === 'video') expect(selected).toHaveProperty('video')
      else expect(selected).not.toHaveProperty('video')
    }
  } finally { await browser.close() }
})
