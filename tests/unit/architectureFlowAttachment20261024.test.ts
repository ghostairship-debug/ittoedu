// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { glxPreviewResponse } from '../../src/main/workbench/glx/GlxPreviewProtocol'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxWorkspaceBrowser } from '../helpers/glxWorkspaceBrowser'

it('keeps the running original through GLX placement, history and editing, and refreshes changed dependencies', async () => {
  const block = { id: 'program', path: 'program.html', pageId: 'start', shared: true,
    frame: { x: 50, y: 200, w: 600, h: 180, z: 1 } }
  const model = createGlxModel({ title: '运行状态', files: {
    'index.html': Buffer.from('继续编辑正文。'),
    'program.html': Buffer.from('<button id="counter">Count 0</button><script src="./counter.js"></script>'),
    'counter.js': Buffer.from('let count=0;const button=document.querySelector("button");button.onclick=()=>button.textContent="Count "+(++count)'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
  } })
  const { ids: [id], host, page, active, open, source, reopen, previews, errors } = await glxWorkspaceBrowser([model])
  const port = createGlxProjectSession(host.registry.get(id), { actor: 'human' })
  const program = active.locator('[data-block-id="program"]')
  const frame = program.locator('iframe').contentFrame()
  await active.getByRole('button', { name: '预览', exact: true }).click()
  const counter = frame.locator('#counter')
  // The HTML button can be painted before its dependent script has run.
  await expect.poll(() => counter.evaluate(button => typeof button.onclick === 'function'), { timeout: 5000 }).toBe(true)
  const original = previews.get('program')!.url
  await frame.getByRole('button', { name: 'Count 0', exact: true }).click()
  expect(await counter.textContent(), 'The single preview click must reach the running program').toBe('Count 1')
  await active.getByRole('button', { name: '返回编辑' }).click()
  const retained = async (revision: number) => {
    await expect.poll(() => previews.get('program')).toEqual({ revision, url: original })
    expect(await program.count()).toBe(1)
    expect(await frame.locator('button').textContent()).toBe('Count 1')
  }
  await retained(0)
  const box = (await program.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 8 })
  await page.mouse.up()
  await retained(1)
  const moved = port.snapshot().canvas.blocks[0].frame
  expect(moved.x).toBeGreaterThan(block.frame.x)
  await active.getByTitle('撤销', { exact: true }).click()
  await retained(2)
  expect(port.snapshot().canvas.blocks[0].frame).toEqual(block.frame)
  await active.getByTitle('重做', { exact: true }).click()
  await retained(3)
  expect(port.snapshot().canvas.blocks[0].frame).toEqual(moved)
  await page.setViewportSize({ width: 1000, height: 750 })
  await open()
  await source.press('End')
  await page.keyboard.insertText(' 迁移后续写。')
  await active.getByRole('button', { name: '返回画布' }).click()
  await retained(4)
  const changed = port.snapshot()
  changed.files['counter.js'] = 'document.querySelector("button").textContent="新版本"'
  await port.commit(changed, port.revision)
  expect(glxPreviewResponse(new Request(original))).toBeUndefined()
  await frame.getByText('新版本').waitFor()
  expect(previews.get('program')!.url).not.toBe(original)
  await active.getByTitle('撤销', { exact: true }).click()
  await frame.getByText('Count 0').waitFor()
  expect(glxPreviewResponse(new Request(original))).toBeUndefined()
  const beforeClose = previews.get('program')!.url
  const reopened = await reopen(id)
  expect(glxPreviewResponse(new Request(beforeClose))).toBeUndefined()
  expect(modelToProjectData(reopened.model).files['index.html']).toBe('继续编辑正文。 迁移后续写。')
  await frame.getByText('Count 0').waitFor()
  expect(errors).toEqual([])
}, 30_000)
