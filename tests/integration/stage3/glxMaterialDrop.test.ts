// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { WorkspaceFiles } from '../../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../../src/main/workbench/workspaceFilesDesktopService'
import { compileDelivery } from '../../../src/core/delivery'
import { webLens } from '../../../src/shared/workbench/glxLens'
import type { WorkspaceFilesChange } from '../../../src/shared/workbench/workspaceFiles'
import type { ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { glxOfficeSession, projectModel, roster } from '../../helpers/glxOfficeSession'
import { wavFixture } from '../../helpers/glxMediaResources'
import { launchTestChromium } from '../../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const ui = `
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { modelToProjectData } from './src/core/v2/glxDocumentModel'
import { useGlxImageDrop } from './src/renderer/glx/useGlxImageDrop'
import { GlxMaterialsDialog } from './src/renderer/glx/GlxMaterialsDialog'
import { checkGlxCutDestination, useGlxClipboard, finishGlxCut } from './src/renderer/glx/useGlxClipboard'
function decode(text) { return JSON.parse(text, (key, value) => value?.data && value.type === 'Buffer' ? Uint8Array.from(value.data) : value) }
const fileListeners = new Set()
window.onFiles = event => fileListeners.forEach(listener => listener(event))
window.desktopAPI = {
  onWorkspaceFilesChanged(listener) { fileListeners.add(listener); return () => fileListeners.delete(listener) },
  glx: async input => decode(await window.host(input.files ? { ...input, files: input.files.map(f=>f.name) } : input))
}
function Editor() {
  const [all, update] = useState(decode(window.initial))
  const [tab, open] = useState(0)
  const [picker, show] = useState(false)
  const [selected, onSelect] = useState([])
  const root = useRef(null)
  const snapshot = all[tab]
  const project = modelToProjectData(snapshot.model)
  const props = { root, active: !picker, pageId: 'start', selected, onSelect, snapshot, project,
    receive: next => update(items => items.map((item, i) => i === tab ? next : item)),
    onError: message => document.body.dataset.error = message, track: task => task }
  window.refresh = text => text === 'closed' ? checkGlxCutDestination(snapshot, project, true) : props.receive(decode(text))
  useGlxImageDrop(props)
  const notice = useGlxClipboard({ ...props, onTransfer: async source => {
    const { documentId, epoch, revision: baseRevision } = snapshot
    const next = await window.desktopAPI.glx({ type: 'transfer', documentId, epoch, baseRevision,
      request: { source, pageId: 'start', includeBooks: true } })
    props.receive(next)
    const received = modelToProjectData(next.model).canvas.blocks
    finishGlxCut(source, { documentId, epoch, baseRevision:next.revision, pageId:'start',
      title: '目标稿', blockIds: received.map(b => b.id), placements: JSON.stringify(received) })
  }})
  const { width, height } = project.deck.pages[0]
  return <div ref={root} data-tab={tab} data-count={project.canvas.blocks.length} data-doc={snapshot.documentId}>
    <button onClick={()=>{onSelect([]);open(0)}}>来源</button>
    <button onClick={()=>{onSelect([]);open(1)}}>目标</button>
    <button onClick={()=>show(true)}>取材</button>
    {picker && <GlxMaterialsDialog {...props} selected={[]} onClose={()=>show(false)}/>}
    <div className="glx-surface-viewport" tabIndex={0}>
      <div className="glx-surface-world" data-zoom=".5" style={{transform:'scale(.5)',transformOrigin:'0 0'}}>
        <div className="glx-surface-page" data-page-id="start" style={{width,height}}/>
      </div>
    </div>
    {notice}
  </div>
}
createRoot(document.querySelector('#editor')).render(<Editor/>)
`

it.each(['撤销后重做', '关闭不保存', '保存后关闭', '撤销保存后重做再放弃', '重开删除保存', '改名重开删除保存', '改名回收', '另存重开删除放弃'])('缩放后混拖网页、声音和表格，跨稿剪切后接收方%s', async action => {
  const target = await glxOfficeSession({ 'start.html': '<p>接收</p>', 'extra.txt':'补充' })
  const { host, root } = target
  const source = await host.createGlx(projectModel({ 'start.html': '<p>来源</p>' }))
  const owner = host.registry.get(source.documentId)
  await writeFile(join(root, 'chapter.html'), '<link rel="stylesheet" href="local.css"><button>阅读</button>')
  await writeFile(join(root, 'local.css'), 'button{animation:pulse 3s}@keyframes pulse{from{opacity:.1}}')
  await writeFile(join(root, 'speech.wav'), wavFixture())
  await writeFile(join(root, 'roster.xlsx'), await roster())
  const bundle = await build({ stdin: { contents: ui, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
    plugins:[{name:'workspace-url',setup(builder) {
      builder.onLoad({filter:/pdf\.worker\.min\.mjs$/}, async args=>({contents:await readFile(args.path),loader:'dataurl'}))
    }}] })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(4500)
    const encode = (value: unknown) => JSON.stringify(value, (_, v) => v instanceof Uint8Array ? Buffer.from(v).toJSON() : v)
    await page.exposeFunction('host', async (input: { files?: string[] }) => {
      if ('type' in input && input.type === 'preview') return encode('about:blank')
      if (input.files) input.files = input.files.map(name => join(root, name))
      return encode(await operateGlx(host, undefined!, input))
    })
    await page.route('https://drop.test/', route => route.fulfill({ contentType: 'text/html', body: '<div id="editor"></div>' }))
    await page.goto('https://drop.test/')
    page.on('pageerror', err => console.error(err.message))
    await page.evaluate(initial => { Object.assign(window, { initial }) }, encode([source, target.initial]))
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.locator('.glx-surface-page').evaluate(area => {
      const { left, top } = area.getBoundingClientRect()
      const dataTransfer = new DataTransfer()
      for (const name of ['chapter.html','missing.txt','speech.wav','roster.xlsx']) dataTransfer.items.add(new File([], name))
      area.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, clientX:left+95, clientY:top+67, dataTransfer }))
    })
    const wait = (tab: number, count: number) => page.locator('[data-tab="' + tab + '"][data-count="' + count + '"]').waitFor()
    await wait(0, 3)
    expect(await page.locator('body').getAttribute('data-error')).toContain('missing.txt')
    expect(owner.read().undoDepth).toBe(1)
    const press = (key:string) => page.locator('.glx-surface-viewport').press('Control+' + key)
    await press('x')
    await page.getByText('目标', { exact: true }).click()
    await press('v')
    await wait(1, 3)
    const { frame, id: targetBlockId } = target.snapshot().canvas.blocks[0]
    // The requested centre lies closer than half the frame to the page edge.
    expect([frame.x + frame.w / 2, frame.y + frame.h / 2]).toEqual([190, 134])
    const refresh = (text: string) => page.evaluate(text => (window as typeof window & { refresh(value: string): void }).refresh(text), text)
    if (action.startsWith('撤销')) {
      await target.history('undo')
      await refresh(encode(target.owner.read()))
      await wait(1, 0)
    }
    if (action.startsWith('另存')) {
      await target.save('旧位置.glx')
      await refresh(encode(target.owner.read()))
    }
    if (action === '保存后关闭' || action === '撤销保存后重做再放弃' || action.includes('重开') || action === '改名回收') {
      const saved = await target.save()
      expect(saved.canvas.blocks).toHaveLength(action.startsWith('撤销') ? 0 : 3)
      await refresh(encode(target.owner.read()))
      if (action === '撤销保存后重做再放弃') {
        await target.history('redo')
        await refresh(encode(target.owner.read()))
        await wait(1, 3)
      }
    }
    if (action !== '撤销后重做') {
      const lastView = target.owner.read()
      await host.closeIdleDocument(target.documentId, lastView, true, () => false)
      await refresh('closed')
      // The workspace receives closed before React unmounts the tab.
      await refresh(encode(lastView))
    }
    let file = join(root, '工程.glx')
    if (action.startsWith('改名')) {
      const tree = new WorkspaceFilesDesktopService(action === '改名回收'
        ? new WorkspaceFiles({ trashItem: source => rename(source, join(root, '回收.glx')) }) : host.files)
      const { workspaceId, rootEntryId } = await tree.authorizeRoot(root)
      const changes: WorkspaceFilesChange[] = []
      tree.subscribe(event => changes.push(event))
      const list = await tree.operate({ type: 'list', workspaceId, directoryEntryId: rootEntryId })
      const item = list.entries.find(entry => entry.name === '工程.glx')
      if (item?.status !== 'accessible') throw Error('找不到接收工程')
      const name = '改名后.glx'
      expect(await tree.operate({ type: 'rename', workspaceId, sourceEntryId: item.entryId,
        operationId: randomUUID(), name })).toMatchObject({ status: 'success' })
      if (action === '改名回收') {
        const renamed = await tree.operate({ type: 'list', workspaceId, directoryEntryId: rootEntryId })
        const receiver = renamed.entries.find(entry => entry.name === name)
        if (receiver?.status !== 'accessible') throw Error('找不到改名后的接收工程')
        expect(await tree.operate({ type: 'trash', workspaceId, entryIds: [receiver.entryId],
          operationId: randomUUID() })).toMatchObject({ status: 'success' })
      }
      tree.dispose()
      await page.evaluate(events => {
        const api = window as typeof window & { onFiles(event: WorkspaceFilesChange): void }
        events.forEach(event => api.onFiles(event))
      }, changes)
      file = join(root, name)
    }
    if (action.includes('重开')) {
      const open = async (path = file) => {
        const next = await host.open(path)
        await refresh(encode(next))
        await page.locator('[data-doc="' + next.documentId + '"]').waitFor()
        return next
      }
      // The previous file contains the same placement IDs, but Save As
      // moved the receiving tab to a different location.
      if (action.startsWith('另存')) await open(join(root, '旧位置.glx'))
      const opened = await open()
      const removed = await operateGlx(host, undefined!, { type: 'project', documentId: opened.documentId,
        epoch: opened.epoch, baseRevision: opened.revision,
        operations: [{ op: 'block.remove', blockId: targetBlockId }] })
      await refresh(encode(removed))
      await wait(1, 2)
      await page.getByText('来源', { exact: true }).click()
      await page.getByText(/接收工程未保留全部对象/).waitFor()
      await page.getByText('目标', { exact: true }).click()
      if (action.endsWith('删除保存')) await refresh(encode(await host.saveGlx(opened.documentId)))
      const last = host.registry.get(opened.documentId).read()
      await host.closeIdleDocument(opened.documentId, last, true, () => false)
      await refresh('closed')
      if (action === '另存重开删除放弃') {
        await page.getByText('来源', { exact: true }).click()
        await page.getByText('移走', { exact: true }).click()
        await wait(0, 0)
        await page.getByText('目标', { exact: true }).click()
        await open()
        await wait(1, 3)
        await press('v')
        await wait(1, 6)
        return
      }
    }
    await page.getByText('来源', { exact: true }).click()
    await wait(0, 3)
    if (action === '保存后关闭') {
      await page.getByText('移走', { exact: true }).waitFor()
      return
    }
    await page.getByText(/接收工程未保留全部对象/).waitFor()
    expect(await page.getByText('移走', { exact: true }).count()).toBe(0)
    if (action !== '撤销后重做') return
    await page.getByText('目标', { exact: true }).click()
    await target.history('redo')
    await refresh(encode(target.owner.read()))
    await wait(1, 3)
    await page.getByText('来源', { exact: true }).click()
    await page.getByText('移走', { exact: true }).click()
    await wait(0, 0)
    await page.getByText('目标', { exact: true }).click()
    await host.closeIdleDocument(source.documentId, owner.read(), true, () => false)
    await press('v')
    await wait(1, 6)
    const cold = await target.save()
    expect(cold.canvas.blocks).toHaveLength(6)
    expect(cold.canvas.blocks[3].frame.x).toBe(frame.x + 24)
    expect(cold.manifest.media?.length).toBeGreaterThan(0)
    for (const block of cold.canvas.blocks.filter(b => b.path.endsWith('.html'))) {
      expect(cold.files[block.path]).toContain('阅读')
      expect(cold.files[block.path.replace(/[^/]+$/, 'local.css')]).toContain('@keyframes pulse')
    }
    expect(cold.canvas.blocks.filter(b => b.path.endsWith('.xlsx')).map(b => !!cold.files[b.path])).toEqual([true,true])
    await page.getByText('取材', {exact:true}).click()
    const item = page.locator('.glx-m-row button').filter({ hasText:'extra.txt' })
    const start = (await item.boundingBox())!
    await page.mouse.move(start.x+8, start.y+6)
    await page.mouse.down()
    await page.mouse.move(start.x-22, start.y+8, {steps:4})
    await page.locator('dialog').waitFor({state:'detached'})
    const area = (await page.locator('.glx-surface-page').boundingBox())!
    await page.mouse.move(area.x + 250, area.y + 150, {steps:6})
    await page.mouse.up()
    await wait(1, 7)
    const added = target.snapshot().canvas.blocks.at(-1)!
    expect(added.path).toBe('extra.txt')
    expect([added.frame.x + added.frame.w / 2, added.frame.y + added.frame.h / 2]).toEqual([500, 300])
  } finally { await browser.close() }
}, 25000)

it('同一原件两个放置各有独立视野，改取景不移外框，编辑点击和离线热区一致', async () => {
  const blocks = ['left','right'].map((id, i) => ({ id, path: 'inside.html', pageId:'start', shared:true,
    fit:'scale', sourceWidth:640, sourceHeight:360, frame:{ x:50 + i * 360, y:80, w:320, h:180, z:i } }))
  const draft = await glxOfficeSession({ 'start.html':'<h2>画布</h2>',
    'inside.html':'<button style="position:absolute;left:460px;top:250px;width:40px;height:40px" onclick="this.textContent=42">试</button>',
    '.guoling/canvas.json':JSON.stringify({blocks,states:[],cameras:[]}) })
  const source = `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { GlxObjectProperties } from './src/renderer/glx/GlxObjectProperties'
    import { GlxSurface } from './src/renderer/glx/GlxSurface'
    function App(){
      const [project, set] = useState(window.initial)
      const commit = async operations => set(await window.commit(operations))
      const block = project.canvas.blocks[0]
      return <div style={{display:'grid', gridTemplateColumns:'1fr 260px',height:'90vh'}}>
        <GlxSurface project={project} pageId="start" selected={[]} onSelect={()=>{}} onEdit={commit}
          onOpen={()=>{}} preview={false} onOriginalDoubleClick={(event,path,point)=>{
            document.body.dataset.click=JSON.stringify(point); return true }}
          renderFile={(path,id)=><iframe title={id??'page'} srcDoc={project.files[path]}/>}/>
        <GlxObjectProperties project={project} chosen={[block]} pageId="start" selectedPages={[]}
          forms={{bindForm:()=>({}),commit,drafts:new Map()}} />
      </div>
    }
    createRoot(document.getElementById('editor')).render(<App/>)
  `
  const bundle = await build({ stdin:{contents:source, loader:'tsx', resolveDir:process.cwd()},
    outdir:'out', bundle:true, write:false, jsx:'automatic', define:{'process.env.NODE_ENV':'"production"'} })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({viewport:{width:1360,height:780}})
    page.setDefaultTimeout(3500)
    await page.exposeFunction('commit', async (operations: ProjectEditInput['operations']) => {
      await operateGlx(draft.host, undefined!, { type:'project',documentId:draft.documentId,epoch:draft.epoch,
        baseRevision:draft.session.revision,operations })
      return draft.snapshot()
    })
    await page.setContent('<div id="editor"></div>')
    await page.evaluate(initial=>{Object.assign(window,{initial})},draft.snapshot())
    for (const file of bundle.outputFiles) if (file.path.endsWith('.css')) await page.addStyleTag({content:file.text})
    else await page.addScriptTag({content:file.text})
    await page.getByLabel('网页局部取景').selectOption('2')
    const pad = (await page.getByLabel('取景位置').boundingBox())!
    await page.mouse.move(pad.x + pad.width/2,pad.y + pad.height/2)
    await page.mouse.down()
    await page.mouse.move(pad.x + pad.width - 2,pad.y + pad.height - 2,{steps:6})
    await page.mouse.up()
    await expect.poll(() => draft.snapshot().canvas.blocks[0].webView).toEqual({zoom:2,x:1,y:1})
    const left = (await page.locator('[data-block-id=left]').first().boundingBox())!
    await page.mouse.dblclick(left.x+left.width/2, left.y+left.height/2)
    const point = JSON.parse((await page.locator('body').getAttribute('data-click'))!)
    expect(point.x).toBeCloseTo(.75,2)
    expect(point.y).toBeCloseTo(.75,2)
    const cold = await draft.save()
    expect(cold.canvas.blocks[0].frame).toEqual(blocks[0].frame)
    expect(cold.canvas.blocks[1].webView).toBeUndefined()
    expect(webLens({x:460,y:250,w:40,h:40},1,cold.canvas.blocks[0])).toEqual({x:190,y:150,w:40,h:40})
    await page.context().setOffline(true)
    await page.setContent((await compileDelivery(cold)).html)
    const local = page.locator('[data-block=left]')
    const frame = (await local.boundingBox())!
    await page.mouse.click(frame.x+frame.width/2,frame.y+frame.height/2)
    await expect.poll(() => local.frameLocator('iframe').locator('button').innerText()).toBe('42')
    expect(await page.locator('[data-block=right]').frameLocator('iframe').locator('button').innerText()).toBe('试')
  } finally { await browser.close() }
}, 20000)
