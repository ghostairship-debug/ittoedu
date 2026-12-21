// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { buildToc } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const host = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GlxSurface } from './src/renderer/glx/GlxSurface'
import './src/renderer/styles/variables.css'

function App() {
  const [{project, revision}, update] = useState(window.initial)
  const [selected, onSelect] = useState([])
  const [view, setView] = useState({preview:false})
  window.view = setView
  window.updateProject = update
  return <div style={{height:'100vh'}} data-revision={revision}>
    <GlxSurface project={project} pageId="one" selected={selected} onSelect={onSelect}
      onEdit={async operations => update(await window.saveBatch({operations, expectedRevision:revision}))}
      onError={error => document.body.dataset.error=error} {...view}
      onOpen={(path, point) => document.body.dataset.open=JSON.stringify({path, point})}
      renderFile={(path,id) => <iframe title={id ?? 'page'} srcDoc={project.files[path]}/>}/>
  </div>
}
createRoot(document.getElementById('root')).render(<App/>)
`

it('edits grouped geometry in one transaction and runs real iframe controls at the new position', async () => {
  const pages = [{ id: 'one', path: 'index.html', title: '对齐与拖动', width: 840, height: 400 }]
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'surface', title: '测试画布', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) }, bindings: { links: [] },
    canvas: {
      blocks: ['a', 'b'].map((id, i) => ({ id, path: 'card.html', pageId: 'one',
        frame: { x: 40 + i * 160, y: 60 + i * 40, w: 120, h: 80, z: i + 1 } })),
      cameras: [{ id: 'focus', name: '局部', pageId: 'one', blockId: 'a' }],
      states: [{ id: 'only-a', name: '单张', pageId: 'one', initial: true, visibleBlockIds: ['a'] }],
    },
    files: { 'index.html': '<body style="margin:0">底图</body>',
      'card.html': '<body style="margin:0"><button style="width:100%;height:100%" onclick="this.innerText=event.isTrusted?1:0">点我</button>' },
  })
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'out', write: false, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 888, height: 490 } })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    const current = () => ({ project: session.snapshot(), revision: session.revision })
    await page.exposeFunction('saveBatch', (input: Omit<ProjectEditInput, 'operationId'>) => {
      session.edit({ ...input, operationId: 'test-' + session.revision })
      return current()
    })
    await page.route('https://canvas.test/', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><body style="margin:0"><div id="root"></div>' }))
    await page.goto('https://canvas.test/')
    await page.evaluate(initial => Object.assign(window, { initial }) && true, current())
    await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
    const ready = (revision: number) => page.locator('[data-revision="' + revision + '"]').waitFor()
    const drag = async (x: number, y: number, dx: number, dy: number) => {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 4 })
      await page.mouse.up()
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const view = (preview: boolean, cameraId?: string, stateId?: string) => page.evaluate(
      args => (window as any).view(args), { preview, cameraId, stateId })
    const block = (id: string) => page.locator('[data-block-id="' + id + '"]')
    await ready(0)
    expect(await block('a').boundingBox()).toMatchObject({ x: 64, y: 84, width: 120, height: 80 })
    await page.mouse.dblclick(124, 124)
    expect(JSON.parse((await page.locator('body').getAttribute('data-open'))!)).toMatchObject({
      path: 'card.html', point: { x: .5, y: .5, width: 120, height: 80 },
    })
    await drag(40, 50, 340, 190)
    await button('顶对齐').click()
    await ready(1)
    expect(session.snapshot().canvas.blocks.map(b => b.frame.y)).toEqual([60, 60])
    await button('组合').click()
    await ready(2)
    const group = session.snapshot().canvas.blocks.map(b => b.groupId)
    expect(group[0]).toBeTruthy()
    expect(group[1]).toBe(group[0])
    await page.mouse.click(50, 300)
    await drag(124, 124, 400, 0)
    await ready(3)
    expect(session.snapshot().canvas.blocks.map(b => b.frame.x)).toEqual([440, 600])
    // Resize around the opposite corner. Both items move/resize in one undo.
    await drag(744, 164, 70, 20)
    await ready(4)
    expect(session.snapshot().canvas.blocks.map(b => [b.frame.x, b.frame.w, b.frame.h])).toEqual([[440, 150, 100], [640, 150, 100]])
    expect(session.undoDepth).toBe(4)
    session.undo()
    await page.evaluate(value => (window as any).updateProject(value), current())
    await ready(5)
    await view(true)
    await block('b').waitFor({ state: 'hidden' })
    const hit = page.frameLocator('iframe[title=a]').locator('button')
    await page.mouse.click(84, 104)
    expect(await hit.innerText()).toBe('点我')
    await page.mouse.click(500, 100)
    expect(await hit.innerText()).toBe('1')
    await view(true, 'focus')
    await page.waitForFunction(() => document.querySelector('[data-block-id=a]')!.getBoundingClientRect().width > 600)
    expect(await hit.innerText()).toBe('1')
    await view(false)
    await block('b').waitFor({ state: 'visible' })
    await button('取消组合').click()
    await ready(6)
    await page.mouse.click(60, 300)
    await page.mouse.click(500, 120)
    await button('置于顶层').click()
    await ready(7)
    const [a, b] = session.snapshot().canvas.blocks
    expect(a.frame.z).toBeGreaterThan(b.frame.z)
    await button('缩小').click()
    await drag(485, 149, 40, -80)
    await ready(8)
    expect(session.snapshot().canvas.blocks[0].frame).toMatchObject({ x: 490, y: -40 })
    await page.keyboard.press('Delete')
    await ready(9)
    expect(session.snapshot().canvas.blocks.map(b => b.id)).toEqual(['b'])
    expect(await page.locator('body').getAttribute('data-error')).toBeNull()
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 25_000)
