// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxWorkspaceBrowser } from '../../helpers/glxWorkspaceBrowser'

it('画布文字已出现时不再编译整页，现场拒绝或程序变化时仅取一次新预览', async () => {
  const html = '<!doctype html><main><h1>第一版</h1><input></main>'
  const { ids, host, active, controls, errors } = await glxWorkspaceBrowser([
    createGlxModel({ title:'草稿', files:{ 'index.html':Buffer.from(html) } }),
  ])
  const frame = active.locator('.glx-surface-original iframe[data-edit-revision]')
  const title = frame.contentFrame().locator('h1')
  const field = frame.contentFrame().locator('input')
  const project = createGlxProjectSession(host.registry.get(ids[0]), { actor:'human' })
  const requested: number[] = []
  await title.waitFor()
  controls.before = async input => {
    if (input.type === 'preview') requested.push(input.baseRevision)
  }
  const replace = async (source:string, text:string) => {
    const data = project.snapshot()
    data.files['index.html'] = source
    await project.commit(data, project.revision)
    await expect.poll(() => frame.getAttribute('data-edit-revision')).toBe(String(project.revision))
    expect(await title.innerText()).toBe(text)
  }

  await field.evaluate(input => { (input as HTMLInputElement).value = '保留' })
  await replace(html.replace('第一版','第二版'), '第二版')
  await replace(html.replace('第一版','第三版'), '第三版')
  expect(await field.inputValue()).toBe('保留')
  expect(requested).toEqual([])

  // The running program now owns this node. A static text edit cannot
  // replace it in place, so the source must be read from a fresh document.
  await title.evaluate(el => { el.textContent = '现场值' })
  await replace(html.replace('第一版','第四版'), '第四版')
  expect(requested).toEqual([project.revision])
  expect(await field.inputValue()).toBe('')
  await replace(html + '<script>document.querySelector("h1").textContent = "程序值"</script>', '程序值')
  expect(requested).toHaveLength(2)
  expect(requested[1]).toBe(project.revision)
  expect(errors).toEqual([])
}, 40_000)
