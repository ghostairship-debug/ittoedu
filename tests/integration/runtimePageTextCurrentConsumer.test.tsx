// @vitest-environment node
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { teacherEdit, withProject } from './productFollowup/glxFixture'

const html = '<!doctype html><style>body,p{margin:0}p{width:200px;line-height:80px;text-align:center}</style>' +
  '<p id="first">同一文字</p><p id="second">同一文字</p><button id="show">下一步</button>' +
  '<script>document.getElementById("show").onclick=()=>document.getElementById("second").textContent="后来出现"</script>'
const updated = html.replaceAll('同一文字', '全部同文修改')
const files = { 'index.html': html }

const editor = `
  import { useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { GlxSourceEditor } from './src/renderer/glx/GlxSourceEditor'
  function Editor() {
    const [view, setView] = useState(window.initial)
    window.showRevision = setView
    return <GlxSourceEditor {...view} path="index.html" point={{ x:.125, y:.08, width:800, height:500 }}
      onClose={()=>{}} onDirtyChange={()=>{}}
      onCommit={async (next, revision) => setView(await window.commit(next, revision))} />
  }
  createRoot(document.querySelector('main')).render(<Editor/>)
`

async function previewReplacement({ host, initial }: Parameters<Parameters<typeof withProject>[1]>[0]) {
  const session = createGlxProjectSession(host.registry.get(initial.documentId), { actor: 'human' })
  const previews = new Map<string, string>()
  const view = async () => {
    const project = session.snapshot(), revision = session.revision
    const previewUrl = 'https://preview.invalid/' + revision
    previews.set(previewUrl, await renderGlxSource(project, 'index.html', {
      editing: true, mediaUrl: path => path, renderOffice: async () => '',
    }))
    return { source: project.files['index.html'] as string, revision, previewUrl }
  }
  const bundle = await build({ stdin: { contents: editor, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 720 }, offline: true })
  page.setDefaultTimeout(5000)
  let release!: () => void, attempts = 0
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.exposeFunction('commit', async (next: string, revision: number) => {
    attempts++
    await pending
    const project = session.snapshot()
    project.files['index.html'] = next
    await session.commit(project, revision)
    return view()
  })
  await page.route('**/*', route => {
    const body = previews.get(route.request().url())
    return body ? route.fulfill({ body, contentType: 'text/html; charset=utf-8' }) : route.abort()
  })
  await page.setContent('<style>body{margin:0}main{height:100vh}</style><main></main>')
  await page.evaluate(initial => { Object.assign(window, { initial }) }, await view())
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css'))!.text })
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
  const field = page.getByLabel('选中文字')
  expect(await field.inputValue()).toBe('同一文字')
  await field.fill('全部同文修改')
  const code = page.getByLabel('原件源码')
  expect(await code.inputValue()).toBe(html.replace('同一文字', '全部同文修改'))
  await page.getByRole('button', { name: /替换相同文案/ }).click()
  expect(await code.inputValue()).toBe(updated)
  return { page, code, release, attempts: () => attempts,
    refresh: async () => page.evaluate(value => Reflect.get(window, 'showRevision')(value), await view()) }
}

it('submits an explicit same-copy preview once, saves and reopens runnable HTML, and undoes both occurrences', async () => {
  await withProject(files, async fixture => {
    const { page, code, release, attempts } = await previewReplacement(fixture)
    try {
      await page.getByRole('button', { name: '应用修改' }).click()
      await expect.poll(attempts).toBe(1)
      expect(await page.getByRole('button', { name: '正在写入' }).isDisabled()).toBe(true)
      expect(await code.isEditable()).toBe(false)
      expect(await code.inputValue()).toBe(updated)
      expect((await fixture.current()).undoDepth).toBe(0)
    } finally { release() }
    await page.frameLocator('iframe').locator('#second').filter({ hasText: '全部同文修改' }).waitFor()
    expect((await fixture.current()).undoDepth).toBe(1)
    const saved = await fixture.reopen()
    expect(saved.files['index.html']).toBe(updated)
    const exported = await compileDelivery(saved)
    expect(exported.html).not.toMatch(/textOverrides|cw-html-authoring|__cwPageTextOverrides/)
    await page.setContent(exported.html)
    expect(await page.locator('p').allTextContents()).toEqual(['全部同文修改', '全部同文修改'])
    await page.getByRole('button', { name: '下一步' }).click()
    expect(await page.locator('p').allTextContents()).toEqual(['全部同文修改', '后来出现'])
    await fixture.history('undo')
    expect((await fixture.inspect()).files['index.html']).toBe(html)
    expect(attempts()).toBe(1)
  })
}, 30_000)

it('keeps both the pending replacement and a competing human change without a stale write or extra history', async () => {
  await withProject(files, async fixture => {
    const { page, code, release, attempts, refresh } = await previewReplacement(fixture)
    release()
    const manual = html.replace('同一文字', '人工更新')
    await teacherEdit(fixture.host, fixture.initial, project => { project.files['index.html'] = manual })
    await refresh()
    expect(await page.getByRole('alert').innerText()).toContain('源文件已在其他地方改变')
    expect(await page.getByRole('button', { name: '应用修改' }).isDisabled()).toBe(true)
    expect(await code.inputValue()).toBe(updated)
    expect(await code.isEditable()).toBe(true)
    await page.getByRole('button', { name: '返回画布' }).click()
    expect(await code.inputValue()).toBe(updated)
    expect(attempts()).toBe(0)
    expect((await fixture.current()).undoDepth).toBe(1)
    expect((await fixture.inspect()).files['index.html']).toBe(manual)
  })
}, 30_000)
