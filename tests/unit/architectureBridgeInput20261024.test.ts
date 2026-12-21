// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { glxWorkspaceBrowser } from '../helpers/glxWorkspaceBrowser'

it('keeps real GLX input on B while A commits late, then undoes, saves and opens B in a new session', async () => {
  const { ids: [a, b], host, page, active, controls, source, open, reopen, errors } = await glxWorkspaceBrowser(
    ['Document A', 'Document B'].map(title => createGlxModel({ title, files: { 'index.html': Buffer.from(title) } })))
  const contents = (id: string) => modelToProjectData(host.registry.get(id).read().model).files['index.html']
  let release: (() => void) | undefined
  controls.before = async input => {
    if (input.type === 'source' && input.documentId === a) await new Promise<void>(resolve => { release = resolve })
  }
  const type = async (text: string) => {
    await page.keyboard.press('End')
    await page.keyboard.insertText(text)
  }
  await open()
  await type(' A pending')
  await active.getByRole('button', { name: '应用修改' }).click()
  await expect.poll(() => !!release).toBe(true)
  await page.getByRole('button', { name: '文档2' }).click()
  await expect.poll(() => active.getAttribute('data-document-id')).toBe(b)
  await open()
  await type(' B continued')
  expect(await source.inputValue()).toBe('Document B B continued')
  release!()
  await expect.poll(() => contents(a)).toBe('Document A A pending')
  expect(await active.getAttribute('data-document-id')).toBe(b)
  expect(await source.evaluate(input => input === document.activeElement)).toBe(true)
  await type(' after ACK')
  const expected = 'Document B B continued after ACK'
  await active.getByRole('button', { name: '返回画布' }).click()
  await expect.poll(() => contents(b)).toBe(expected)
  await active.getByTitle('撤销', { exact: true }).click()
  await expect.poll(() => contents(b)).toBe('Document B')
  await active.getByTitle('重做', { exact: true }).click()
  await expect.poll(() => contents(b)).toBe(expected)
  const reopened = await reopen(b)
  expect(modelToProjectData(reopened.model).files['index.html']).toBe(expected)
  await open()
  expect(await source.inputValue()).toBe(expected)
  expect(contents(a)).toBe('Document A A pending')
  expect(errors).toEqual([])
}, 30_000)
