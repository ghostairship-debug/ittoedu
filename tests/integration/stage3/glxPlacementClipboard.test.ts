// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { buildToc } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const host = `
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useGlxClipboard, finishGlxCut } from './src/renderer/glx/useGlxClipboard'
import { projectDataToGlxModel } from './src/core/v2/glxDocumentModel'

window.desktopAPI = { glx: async input => {
  const result = await window.commit(input)
  return { ...result, model: projectDataToGlxModel(result.project, { kind: 'text', resources: { glx: { media: {} } } }) }
} }
function Editor() {
  const root = useRef(null)
  const [snapshot,receive] = useState(window.initial)
  const [pageId,page] = useState('a')
  const [selected,select] = useState(['badge','box'])
  const [remote,toggle] = useState(false)
  const [transfer,send] = useState()
  const notice = useGlxClipboard({
    root, active:true, pageId, selected, project:snapshot.project,
    snapshot:{...snapshot,documentId:remote?'other':'local',epoch:remote?'two':'one'},
    receive,track:p=>p,onSelect:select,onError:message=>document.body.dataset.error=message,
    onTransfer:send,onLocate:(to,ids)=>{ page(to); select(ids) }
  })
  return <div ref={root} data-revision={snapshot.revision}>
    <button onClick={()=>{page('a');select([])}}>原页</button>
    <button onClick={()=>{page('b');select([])}}>目标页</button>
    <button onClick={()=>select(['badge'])}>单选</button>
    <button onClick={()=>select(['badge','box'])}>全组</button>
    <button onClick={()=>toggle(true)}>另稿</button>
    <button onClick={()=>{finishGlxCut(transfer);toggle(false)}}>已接收</button>
    <input defaultValue="plain"/>
    <div><div className="glx-surface-viewport" tabIndex={0}>
      <div className="glx-surface-page" data-page-id={pageId}>{selected.join(',')}</div>
    </div></div>
    {notice}
    <output>{JSON.stringify(transfer)}</output>
  </div>
}
createRoot(document.querySelector('#editor')).render(<Editor/>)
`

it('剪贴板只接管画布。组合跨页重指，拆开落点时保留原件并可定位，跨稿只请求预选', async () => {
  const pages = ['a', 'b'].map(id => ({ id, title: id, width: 640, height: 360, path: id + '.html' }))
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'demo', entry: 'a.html', title: '示例' },
    deck: { pages, toc: buildToc(pages) },
    canvas: {
      blocks: ['badge', 'box'].map((id, z) => ({ id, groupId: 'group', pageId: 'a', path: 'badge.svg',
        frame: { x: 30, y: 20, w: 50, h: 40, z },
        ...(id === 'badge' && { anchorId: 'box', onClick: { trigger: 'drop', dropBlockId: 'box', back: true } }) })),
      states: [{ id: 'old', pageId: 'b', name: '原样', initial: true, visibleBlockIds: [] }],
      cameras: [{ id: 'detail', pageId: 'a', name: '详情', blockId: 'badge' }],
    },
    bindings: { links: [] }, files: { 'a.html': 'A', 'b.html': 'B', 'badge.svg': '<svg/>' },
  })
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(2500)
    const current = () => ({ project: session.snapshot(), revision: session.revision })
    await page.exposeFunction('commit', ({ baseRevision, operations }: { baseRevision: number; operations: ProjectEditInput['operations'] }) => {
      session.edit({ operationId: String(session.revision), expectedRevision: baseRevision, operations })
      return current()
    })
    await page.route('https://clipboard.test/', route => route.fulfill({ contentType: 'text/html', body: '<div id="editor"></div>' }))
    await page.goto('https://clipboard.test/')
    await page.evaluate(initial => !!Object.assign(window, { initial }), current())
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const viewport = page.locator('.glx-surface-viewport')
    const key = (name: string) => viewport.press('Control+' + name)
    const click = (name: string) => page.getByRole('button', { name }).click()
    const ready = (revision: number) => page.locator('[data-revision="' + revision + '"]').waitFor()
    await key('c')
    await click('目标页')
    await key('v')
    await ready(1)
    const copies = session.snapshot().canvas.blocks.slice(2)
    expect(copies[0]).toMatchObject({ pageId: 'b', anchorId: copies[1].id, onClick: { dropBlockId: copies[1].id } })
    expect(session.snapshot().canvas.states[0].visibleBlockIds).toEqual(copies.map(b => b.id))
    await key('c')
    await key('v')
    await ready(2)
    expect(session.snapshot().canvas.blocks.at(-1)?.frame.x).toBe(54)
    await click('原页')
    await click('单选')
    await key('x')
    expect(session.revision).toBe(2)
    await click('另稿')
    await key('v')
    await click('已接收')
    await page.getByText(/镜头.*仍跟随原件/).waitFor()
    expect(await page.getByRole('button', { name: '移走' }).count()).toBe(0)
    await click('保留原件')
    await key('x')
    await click('目标页')
    await key('v')
    await page.getByRole('alert').waitFor()
    expect(session.revision).toBe(2)
    await click('定位原件')
    await page.locator('[data-page-id="a"]').waitFor()
    await click('全组')
    await key('x')
    await click('目标页')
    await key('v')
    await ready(3)
    const after = session.snapshot()
    expect(after.canvas.blocks.slice(0, 2).map(b => b.pageId)).toEqual(['b', 'b'])
    expect(after.canvas.cameras[0].viewport).toEqual({ x: 30, y: 20, w: 50, h: 40 })
    await key('v')
    await ready(4)
    const repeated = session.snapshot()
    const pasted = repeated.canvas.blocks.slice(after.canvas.blocks.length)
    expect(pasted).toHaveLength(2)
    expect(pasted[0]).toMatchObject({ pageId: 'b', anchorId: pasted[1].id, onClick: { dropBlockId: pasted[1].id } })
    expect(pasted[0].frame.x).toBe(after.canvas.blocks[0].frame.x + 24)
    expect(repeated.canvas.states[0].visibleBlockIds).toEqual([...after.canvas.states[0].visibleBlockIds!, ...pasted.map(b => b.id)])
    expect(repeated.canvas.blocks.slice(0, after.canvas.blocks.length)).toEqual(after.canvas.blocks)
    await click('全组')
    await key('x')
    await click('另稿')
    await key('v')
    await page.locator('output').waitFor()
    expect(JSON.parse(await page.locator('output').innerText())).toMatchObject({
      documentId: 'local', epoch: 'one', baseRevision: 4, pageId: 'b', blockIds: ['badge', 'box'], cut: true,
    })
    const input = page.locator('input')
    await input.selectText()
    await input.press('Control+x')
    expect(await input.inputValue()).toBe('')
    await input.press('Control+v')
    expect(await input.inputValue()).toBe('plain')
    await click('已接收')
    expect(session.revision).toBe(4)
    await click('移走')
    await ready(5)
    expect(session.snapshot().canvas.blocks.some(b => b.id === 'badge')).toBe(false)
    expect(session.undo()).toBe(true)
    expect(session.snapshot().canvas).toEqual(repeated.canvas)
    expect(session.undo()).toBe(true)
    expect(session.snapshot().canvas).toEqual(after.canvas)
    expect(session.undo()).toBe(true)
    expect(session.snapshot().canvas.blocks[0].pageId).toBe('a')
  } finally { await browser.close() }
})
