import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseProject } from '../../src/core/v2/guolingProject'
import { deliveryFiles } from '../../src/core/v2/glxDeliveryFiles'
import { glxMaterialLocations, glxMaterialUses, unusedGlxMaterials } from '../../src/core/v2/glxMaterialIndex'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { LessonMaterialRecord } from '../../src/shared/materialExtraction'
import { GlxMaterialsDialog } from '../../src/renderer/glx/GlxMaterialsDialog'
import { lessonItems, materialMatches, prepareFragments } from '../../src/renderer/glx/glxMaterials'
import sharp from 'sharp'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LessonMaterials } from '../../src/main/lessonMaterials'
import { takePendingReveal } from '../../src/renderer/workbench/revealInExplorer'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function fixture() {
  return parseProject({
    manifest: { schemaVersion:2, projectId:'m', title:'素材', entry:'pages/index.html', media:['film.webm'] },
    deck: { pages:[{ id:'a', title:'封面', width:960, height:540, path:'pages/index.html' }], toc:[{ pageIds:['a'] }],
      background:{ image:'bg.svg' } },
    files:{
      'pages/index.html':'<base href="../"><link rel="stylesheet" href="style.css"><script type="module" src="lib/main.js"></script><a href="private.html">链接</a>',
      'style.css':'@import "css/more.css";', 'css/more.css':'.logo{background:url(../logo%202.svg)}',
      'logo 2.svg':'<svg/>', 'bg.svg':'<svg/>', 'lib/main.js':'import "./boot.js"', 'lib/boot.js':'export const a = 1',
      'private.html':'<p>私页</p>', 'narration.vtt':'WEBVTT', 'notes.md':'三叶草', 'abc.txt':'三叶草正文',
      'images.svg':'<svg/>', 'orphan.js':'const choice = `pics/${i}.png`, file = "files/"+n+".txt"', 'pics/1.png':new Uint8Array([1]),
      'files/a.txt':'动态加载',
    },
    canvas:{ blocks:[{ id:'movie', pageId:'a', path:'film.webm', captions:'narration.vtt',
      frame:{ x:0,y:0,w:320,h:180,z:1 } }], cameras:[], states:[{ id:'show',pageId:'a',name:'演示',visibleBlockIds:[] }] },
    bindings:{ links:[] },
  })
}

it('links nested dependencies to their page while protecting hyperlinks and possible script assets from cleanup only', () => {
  const project = fixture(), uses = glxMaterialUses(project)
  expect(uses.get('logo 2.svg')).toMatchObject([{ owner:'css/more.css' }])
  expect(glxMaterialLocations(uses,'logo 2.svg')).toMatchObject([{ pageId:'a' }])
  expect(glxMaterialLocations(uses,'lib/boot.js')).toMatchObject([{ pageId:'a' }])
  expect(uses.get('narration.vtt')).toMatchObject([{ blockId:'movie', pageId:'a' }])
  expect(uses.get('private.html')?.[0].owner).toBeUndefined()
  expect(deliveryFiles(project,new Set(['pages/index.html']))).not.toContain('private.html')
  expect(unusedGlxMaterials(uses).sort()).toEqual(['abc.txt','images.svg','notes.md','orphan.js'])
})

it('places the searched materials as a single batch around the insertion point, preserving visibility', async () => {
  const onEdit = vi.fn(), onSelect = vi.fn(), onClose = vi.fn(), cross = vi.fn()
  const project = fixture()
  const card = render(<GlxMaterialsDialog project={project} pageId="a" stateId="show" point={{ x:400, y:330 }}
    snapshot={{ documentId:'m', epoch:'e', revision:7 } as DocumentSnapshot} onEdit={onEdit} onClose={onClose}
    onCrossProject={cross} track={p => p} onSelect={onSelect} onLocate={vi.fn()} receive={vi.fn()}/>)
  fireEvent.click(card.getByText('从其他工程取材'))
  expect(cross).toHaveBeenCalledOnce()
  fireEvent.change(card.getByLabelText('搜索素材'), { target:{ value:'三叶草' } })
  fireEvent.click(card.getByText('全选结果'))
  fireEvent.click(card.getByText('放入当前页'))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  const [a,b,visibility] = onEdit.mock.calls[0][0]
  expect(a.block.path).toBe('notes.md')
  expect(b.block.path).toBe('abc.txt')
  expect((a.block.frame.x + b.block.frame.x + a.block.frame.w)/2).toBe(400)
  expect(visibility).toEqual({ op:'state.update', stateId:'show', patch:{visibleBlockIds:[a.block.id,b.block.id]} })
  expect(onSelect).toHaveBeenCalledWith([a.block.id,b.block.id])
})

it('retains source locations, escapes text and embeds selected material bytes without relying on an external task folder', async () => {
  const record:LessonMaterialRecord = {
    version:1, id:'source', lessonId:'lesson', title:'讲义.pdf', sourcePath:'lesson/input.pdf', createdAt:1,
    sourceVersion:'s', extractionVersion:'r', format:'pdf', extractorVersion:'1', gaps:[], assets:[],
    fragments:[{ id:'line', kind:'text', text:'<code>正文</code>', locator:{part:'正文',page:2} },
      { id:'photo', kind:'image', assetId:'pic', locator:{part:'插图',page:3} }],
  }
  const read = vi.fn(async () => ({ materialId:record.id, extractionVersion:'r',sourceVersion:'s',readAt:1,
    fragments:record.fragments,assets:[{id:'pic',mime:'image/png',bytes:new Uint8Array([1,2,3])}] }))
  const items = lessonItems([record])
  const result = await prepareFragments(fixture(),items,read)
  expect(read).toHaveBeenCalledExactlyOnceWith(record,['line','photo'])
  expect(result[0].after).toContain('&lt;code&gt;正文&lt;/code&gt;')
  expect(result[1].after).toContain('data:image/png;base64,AQID')
  expect(result[1].after).toContain('来源 · 讲义.pdf · 插图 · 第 3 页')
  expect(materialMatches(items[1],'讲义 插图','图片','')).toBe(true)
  expect(materialMatches({ ...items[1],kind:'音频' },'','音频','medium',31)).toBe(true)
  await expect(prepareFragments(fixture(),items,async () => ({ ...await read(), extractionVersion:'new' }))).rejects.toThrow('材料已更新')
})

it('从课例库检索正文，带出处放入并定位实际存档', async () => {
  const rootPath = await mkdtemp(join(tmpdir(), 'glx-lesson-'))
  try {
    const target = { lessonId:'lesson', rootPath }
    const library = new LessonMaterials(async () => {})
    const body = '图书馆在周六开放。'
    const record = await library.import(target, { title:'通知.txt', original: Uint8Array.from(new TextEncoder().encode(body)), extraction: {
      version:1, extractorVersion:'1', format:'text', fragments:[{ id:'line', kind:'text', text:body,
        locator:{part:'通知',paragraph:3} }], assets:[], gaps:[],
    } })
    vi.stubGlobal('desktopAPI', { lessonMaterials:library, lesson:async () => ({ lessons:[{
      identity:{ lessonId:target.lessonId, normalizedDirectory:rootPath }, manifest:{ title:'图书馆' }
    }] }) })
    const onEdit = vi.fn()
    const card = render(<GlxMaterialsDialog project={fixture()} pageId="a" workspaceDirectory={rootPath}
      snapshot={{ documentId:'m', epoch:'e', revision:7 } as DocumentSnapshot} onEdit={onEdit} onClose={vi.fn()}
      track={p => p} onSelect={vi.fn()} onLocate={vi.fn()} receive={vi.fn()}/>)
    fireEvent.click(card.getByText('课例材料'))
    fireEvent.change(card.getByLabelText('搜索素材'), { target:{value:'周六'} })
    const open = await card.findByText('打开课例原件')
    fireEvent.click(open)
    const destination = takePendingReveal()
    expect(destination).toMatchObject({ open:true, path:rootPath + '/' + record.sourcePath })
    expect(await readFile(destination!.path,'utf8')).toBe(body)
    fireEvent.click(card.getByText('带出处放入当前页'))
    await waitFor(() => expect(onEdit).toHaveBeenCalledOnce())
    expect(onEdit.mock.calls[0][1][0].after).toContain('来源 · 通知.txt · 通知 · 第 3 段')
    expect(onEdit.mock.calls[0][1][0].after).toContain(body)
  } finally { await rm(rootPath, { recursive:true, force:true }) }
})

it('distinguishes same-name bitmaps by pixel dimensions in the list, search and preview', async () => {
  const project = fixture()
  for (const width of [1360, 680]) project.files[width + '/flat.png'] = Uint8Array.from(await sharp({
    create: { width, height: 644, channels: 4, background: '#ffffff' },
  }).png().toBuffer())
  const card = render(<GlxMaterialsDialog project={project} pageId="a"
    snapshot={{ documentId:'m', epoch:'e', revision:7 } as DocumentSnapshot} onEdit={vi.fn()} onClose={vi.fn()}
    track={p => p} onSelect={vi.fn()} onLocate={vi.fn()} receive={vi.fn()}/>)
  const query = card.getByLabelText('搜索素材')
  fireEvent.change(query, { target: { value: 'flat.png' } })
  expect(card.getByLabelText('选择 1360/flat.png')).toBeVisible()
  expect(card.getByLabelText('选择 680/flat.png')).toBeVisible()
  fireEvent.change(query, { target: { value: '1360x644' } })
  expect(card.queryByLabelText('选择 680/flat.png')).toBeNull()
  expect(card.getAllByText('1360 × 644 px · 1360/flat.png')).toHaveLength(2)
  fireEvent.change(query, { target: { value: '680 × 644' } })
  expect(card.getAllByText('680 × 644 px · 680/flat.png')).toHaveLength(2)
})

it('identifies checked materials outside the preview filter and returns to the visible one after clearing', async () => {
  const project = fixture(), onEdit = vi.fn()
  project.files['清晨/观察图.svg'] = '<svg/>'
  project.files['黄昏/观察图.svg'] = '<svg/>'
  const card = render(<GlxMaterialsDialog project={project} pageId="a"
    snapshot={{ documentId:'m', epoch:'e', revision:7 } as DocumentSnapshot} onEdit={onEdit} onClose={vi.fn()}
    track={p => p} onSelect={vi.fn()} onLocate={vi.fn()} receive={vi.fn()}/>)
  const query = card.getByLabelText('搜索素材')
  const insert = card.getByRole('button', { name: '放入当前页' })
  fireEvent.click(card.getByLabelText('选择 清晨/观察图.svg'))
  fireEvent.change(query, { target: { value: '黄昏' } })
  expect(insert).toHaveAccessibleDescription(/将放入.*清晨\/观察图.svg.*不在当前结果中/)
  fireEvent.click(card.getByLabelText('选择 黄昏/观察图.svg'))
  expect(insert).toHaveAccessibleDescription(/将放入 2 项.*1 项不在当前结果中/)
  fireEvent.click(card.getByText('清空勾选'))
  expect(insert).toHaveAccessibleDescription(/将放入.*黄昏\/观察图.svg/)
  expect(insert).not.toHaveAccessibleDescription(/不在当前结果中/)
  fireEvent.click(insert)
  await waitFor(() => expect(onEdit).toHaveBeenCalledOnce())
  expect(onEdit.mock.calls[0][0]).toMatchObject([{ block: { path: '黄昏/观察图.svg' } }])
})

it('requires a decision on the actual unused files and does not delete on cancel', async () => {
  const glx = vi.fn(async () => null)
  vi.stubGlobal('desktopAPI',{ glx })
  const card = render(<GlxMaterialsDialog project={fixture()} pageId="a"
    snapshot={{ documentId:'m', epoch:'e', revision:7 } as DocumentSnapshot} onEdit={vi.fn()} onClose={vi.fn()}
    track={p => p} onSelect={vi.fn()} onLocate={vi.fn()} receive={vi.fn()}/>)
  fireEvent.click(card.getByRole('button',{ name:/未用 ·/ }))
  expect(card.queryByLabelText('选择 narration.vtt')).toBeNull()
  fireEvent.click(card.getByLabelText('选择 abc.txt'))
  fireEvent.click(card.getByText('清理所选'))
  fireEvent.click(card.getByText('取消'))
  expect(glx).not.toHaveBeenCalledWith(expect.objectContaining({ type:'materials' }))
  fireEvent.click(card.getByText('清理所选'))
  fireEvent.click(card.getByText('确认清理'))
  await waitFor(() => expect(glx).toHaveBeenCalledWith(expect.objectContaining({ type:'materials', remove:['abc.txt'],baseRevision:7 })))
})

it('searches Office body text on demand using the current draft and reuses it across queries', async () => {
  const project = fixture()
  project.files['问卷.xlsx'] = new Uint8Array([1])
  const glx = vi.fn(async ({ type }) => type === 'office' ? {
    inspection:{ format:'xlsx', sheets:[{name:'统计',cells:[{cell:'B7',value:0.17,display:'17%'}]}] },
  } : 'about:blank')
  vi.stubGlobal('desktopAPI',{ glx })
  const card = render(<GlxMaterialsDialog project={project} pageId="a"
    snapshot={{ documentId:'m', epoch:'e', revision:7 } as DocumentSnapshot} onEdit={vi.fn()} onClose={vi.fn()}
    track={p => p} onSelect={vi.fn()} onLocate={vi.fn()} receive={vi.fn()}/>)
  expect(glx.mock.calls.some(([q]) => q.type === 'office')).toBe(false)
  fireEvent.change(card.getByLabelText('搜索素材'), { target:{ value:'统计 17%' } })
  await card.findByLabelText('选择 问卷.xlsx')
  fireEvent.change(card.getByLabelText('搜索素材'), { target:{ value:'17%' } })
  expect(glx.mock.calls.filter(([q]) => q.type === 'office')).toEqual([[{
    type:'office', action:'office.inspect', documentId:'m', epoch:'e', baseRevision:7, input:{ path:'问卷.xlsx' },
  }]])
})
