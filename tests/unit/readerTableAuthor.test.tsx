// @vitest-environment node
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { programSession } from '../helpers/glxProgramSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('authors one HTML answer cell, reopens it and keeps reader input out of the GLX source and history', async () => {
  const path = 'index.html'
  const blank = '<td id="answer"></td>'
  const answer = '<td id="answer"><input aria-label="理由补充" autocomplete="off"></td>'
  const original = '<!doctype html><table><tr><td>理由</td>' + blank + '<td></td></tr></table>'
  const editable = original.replace(blank, answer)
  const h = await programSession({ [path]: original })
  const manual = (source: string) => operateGlx(h.host, {} as BrowserWindow, {
    type: 'source', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, path, source,
  })

  await manual(editable)
  expect(h.snapshot().files[path]).toBe(editable)
  expect(h.owner.read().undoDepth).toBe(1)
  expect((await h.history('undo')).files[path]).toBe(original)

  const { version } = await h.file('read', { path })
  await h.file('patch', { path, expectedVersion: version, oldText: blank, newText: answer })
  const reopened = await h.save()
  expect(reopened.files[path]).toBe(editable)
  const html = (await compileDelivery(reopened)).html
  const revision = h.session.revision
  const browser = await launchTestChromium()
  try {
    const reader = await browser.newPage()
    reader.setDefaultTimeout(6000)
    await reader.setContent(html)
    const cells = reader.locator('table tr td')
    expect(await cells.count()).toBe(3)
    expect(await cells.first().innerText()).toBe('理由')
    expect(await reader.getByRole('textbox').count()).toBe(1)
    const field = cells.nth(1).getByRole('textbox', { name: '理由补充' })
    await field.fill('因为有两组相同的证据')
    expect(await field.inputValue()).toBe('因为有两组相同的证据')
    expect(await cells.last().innerText()).toBe('')
    expect(h.session.revision).toBe(revision)
    expect(h.owner.read()).toMatchObject({ dirty: false, undoDepth: 1 })
    expect(h.snapshot().files[path]).toBe(editable)

    const next = await browser.newPage()
    await next.setContent((await compileDelivery(await h.save())).html)
    expect(await next.getByRole('textbox', { name: '理由补充' }).inputValue({ timeout: 6000 })).toBe('')
    await manual(original)
    await next.setContent((await compileDelivery(await h.save())).html)
    expect(await next.getByRole('textbox').count()).toBe(0)
    expect(await next.locator('table td').count()).toBe(3)
    expect((await h.history('undo')).files[path]).toBe(editable)
  } finally {
    await browser.close()
  }
}, 30000)
