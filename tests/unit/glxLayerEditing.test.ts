// @vitest-environment node
import { expect, it } from 'vitest'
import {
  backgroundForPage, blocksForPage, blockVisibleForReader, buildToc, parseProject, parseProjectDocuments,
  projectSummary, serializeProjectDocuments,
} from '../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../src/core/v2/projectEdit'

function fixture() {
  const pages = ['a', 'b'].map(id => ({ id, title: id, path: id + '.html', width: 640, height: 360 }))
  const frame = { x: 15, y: 20, w: 160, h: 90, z: 2 }
  return new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'layers', title: '示例', entry: 'a.html' },
    deck: { pages, toc: buildToc(pages) },
    canvas: {
      blocks: ['front', 'back', 'local'].map((id, z) => ({
        id, pageId: id === 'local' ? 'b' : 'a', path: 'shared.html', frame: { ...frame, z: z * 10 },
      })),
      cameras: [{ id: 'detail', name: '详情', pageId: 'a', blockId: 'front' },
        { id: 'pan', name: '全景', pageId: 'b', viewport: { x: 0, y: 0, w: 320, h: 180 } }],
      states: [{ id: 's', name: '旧稿', pageId: 'a', visibleBlockIds: ['front', 'back'] }],
    },
    bindings: { links: [] },
    files: { 'a.html': 'A', 'b.html': 'B', 'shared.html': '<p>内容</p>', 'bg.png': new Uint8Array([1]) },
  })
}

type Operation = ProjectEditInput['operations'][number]
function edit(session: ProjectEditSession, ...operations: Operation[]) {
  session.edit({ operationId: 'step-' + session.revision, expectedRevision: session.revision, operations })
  return session.snapshot()
}

it('改工程显示标题保留页面名和原件正文', () => {
  const project = edit(fixture(), { op: 'page.update', pageId: 'a', patch: {}, projectTitle: '新标题' })
  expect(project.manifest.title).toBe('新标题')
  expect(project.deck.pages[0].title).toBe('a')
  expect(project.files['a.html']).toBe('A')
})

it('隐藏编辑、初始显隐和旧稿状态分开，同一原件的其他放置不随改', () => {
  const session = fixture()
  const data = edit(session, { op: 'block.update', blockId: 'front', patch: {
    name: '封面图', groupId: '图组', locked: true, hidden: true, rotation: 12, opacity: 0, fit: 'scale',
  } }, { op: 'block.update', blockId: 'back', patch: { initiallyHidden: true } })
  const [front, back] = blocksForPage(data, 'a')
  expect(front).toMatchObject({ name: '封面图', groupId: '图组', locked: true, hidden: true,
    rotation: 12, opacity: 0, fit: 'scale', sourceWidth: 160, sourceHeight: 90 })
  expect(back.name).toBeUndefined()
  expect(blockVisibleForReader(front)).toBe(true)
  expect(blockVisibleForReader(back)).toBe(false)
  expect(blockVisibleForReader(back, data.canvas.states[0])).toBe(true)
  expect(blockVisibleForReader(front, { visibleBlockIds: [] })).toBe(false)
  expect(() => edit(session, { op: 'block.update', blockId: 'back', patch: { opacity: 1.1 } })).toThrow()
  expect(session.undo()).toBe(true)
  expect(session.snapshot().canvas.blocks[0].locked).toBeUndefined()
})

it('跨页层只放置一次，复制时镜头和范围跟随，删除归属页后仍可改回本页', () => {
  const session = fixture()
  const data = edit(session,
    { op: 'block.update', blockId: 'front', patch: { global: { layer: 'front', mode: 'only', pageIds: ['a', 'b'] } } },
    { op: 'block.update', blockId: 'back', patch: { global: { layer: 'back', mode: 'except', pageIds: ['a'] } } },
    { op: 'outlet.set', blockId: 'back', pageId: 'a', id: 'go', target: { pageId: 'b' } },
    { op: 'page.duplicate', pageId: 'a', newPageId: 'copy', path: 'copy.html' },
    { op: 'page.add', page: { id: 'c', title: 'C', path: 'b.html', width: 400, height: 300 } })
  expect(data.canvas.blocks).toHaveLength(3)
  expect(data.canvas.cameras.find(c => c.id === 'copy:detail')).toMatchObject({ blockId: 'front', pageId: 'copy' })
  expect(data.canvas.states.find(s => s.id === 'copy:s')?.visibleBlockIds).toEqual(['front'])
  expect(blocksForPage(data, 'copy').map(b => b.id)).toEqual(['front'])
  expect(blocksForPage(data, 'b').map(b => b.id)).toEqual(['back', 'local', 'front'])
  expect(blocksForPage(data, 'c').map(b => b.id)).toEqual(['back'])
  expect(projectSummary(data, 1, 'b', ['front']).selection).toEqual(['front'])
  const after = edit(session, { op: 'page.remove', pageId: 'a' })
  expect(after.canvas.blocks.some(b => b.pageId === 'a' || b.global?.pageIds?.includes('a'))).toBe(false)
  expect(after.canvas.blocks[1].outlets).toEqual([{ id: 'go', pageId: 'b' }])
  const restored = edit(session, { op: 'block.update', blockId: 'front', patch: { global: null, pageId: 'b' } })
  expect(restored.canvas.cameras.find(c => c.id === 'copy:detail')?.viewport).toEqual({ x: 15, y: 20, w: 160, h: 90 })
  expect(restored.canvas.blocks[0].global).toBeUndefined()
  expect(blocksForPage(restored, 'copy')).toEqual([])
  expect(() => edit(session, { op: 'block.update', blockId: 'back',
    patch: { global: { layer: 'back', mode: 'only', pageIds: ['deleted'] } } })).toThrow('not-found')
})

it('冷开后只复原 X，保留垂直手调和尺寸，画幅按中心等比缩放局部图层、原值和镜头', () => {
  const session = fixture()
  const moved = edit(session,
    { op: 'block.move', blockId: 'local', x: 50, y: 30 },
    { op: 'block.move', blockId: 'local', x: 60, y: 40 },
    { op: 'block.resize', blockId: 'local', w: 180, h: 90 },
    { op: 'block.update', blockId: 'front', patch: { global: { layer: 'front', mode: 'all' } } },
    { op: 'page.update', pageId: 'b', scaleContent: true, patch: { width: 1280, height: 800 } })
  const reopened = parseProjectDocuments(serializeProjectDocuments(moved), moved.files)
  const [local, global] = blocksForPage(reopened, 'b')
  expect(local.adjusted).toEqual({ x: 30, y: 80, w: 320 })
  expect(global.frame.w).toBe(160)
  expect(reopened.canvas.cameras[1].viewport).toEqual({ x: 0, y: 40, w: 640, h: 360 })
  const current = new ProjectEditSession(reopened)
  const after = edit(current, { op: 'block.move', blockId: 'local', x: local.adjusted!.x!, y: local.frame.y })
  expect(after.canvas.blocks[2]).toMatchObject({ frame: { x: 30, y: 120, w: 360, h: 180 } })
  expect(after.canvas.blocks[2].adjusted).toEqual({ y: 80, w: 320 })
  current.undo()
  expect(current.snapshot()).toEqual(reopened)
})

it('整批替换页面后保留全局放置，改范围前的旧请求不能恢复被移除的页面', () => {
  const session = fixture()
  edit(session, { op: 'block.update', blockId: 'front', patch: { global: { layer: 'front', mode: 'all' } } })
  const next = edit(session,
    { op: 'page.remove', pageId: 'a' }, { op: 'page.remove', pageId: 'b' },
    { op: 'page.add', page: { id: 'c', title: 'C', width: 320, height: 180, path: 'b.html' } })
  expect(next.canvas.blocks).toHaveLength(1)
  expect(next.canvas.blocks[0]).toMatchObject({ id: 'front', pageId: 'c' })
  expect(() => session.edit({ operationId: 'stale', expectedRevision: 1, operations: [{
    op: 'block.update', blockId: 'front', patch: { global: null, pageId: 'a' },
  }] })).toThrow('project-edit-conflict')
})

it('分开继承工程底色和图片，重置后跟随工程，同一批次只有一笔历史', () => {
  const session = fixture()
  const updated = edit(session, { op: 'page.update', pageId: 'b', projectBackground: { image: 'BG.png', color: '#abc' },
    navigation: 'authored', patch: { background: { color: '#11223344' } } })
  expect(backgroundForPage(updated, updated.deck.pages[0])).toEqual({ image: 'bg.png', color: '#abc' })
  expect(backgroundForPage(updated, updated.deck.pages[1])).toEqual({ image: 'bg.png', color: '#11223344' })
  const reset = edit(session, { op: 'page.update', pageId: 'b', patch: { background: null } })
  expect(backgroundForPage(reset, reset.deck.pages[1])).toEqual(reset.deck.background)
  expect(session.undoDepth).toBe(2)
  expect(() => parseProject({ ...updated, deck: { ...updated.deck, background: { image: 'gone.jpg' } } })).toThrow('missing-source')
})

it('整件点击只改当前放置，复制页重指本地镜头，删除来链时保留强调', () => {
  const project = fixture().snapshot()
  project.files['icon.svg'] = '<svg/>'
  for (const b of project.canvas.blocks.slice(0, 2)) b.path = 'icon.svg'
  const session = new ProjectEditSession(project)
  const emphasis = { seconds: .35 }
  const click = { pageId: 'a', cameraId: 'detail', emphasis }
  const changed = edit(session,
    { op: 'block.update', blockId: 'front', patch: { onClick: click } },
    { op: 'block.update', blockId: 'back', patch: { onClick: { pageId: 'b' } } },
    { op: 'page.duplicate', pageId: 'a', newPageId: 'copy', path: 'copy.html' })
  const data = parseProjectDocuments(serializeProjectDocuments(changed), changed.files)
  const buttons = data.canvas.blocks
  expect(buttons.find(b => b.id === 'copy:front')?.onClick).toEqual({ pageId: 'copy', cameraId: 'copy:detail', emphasis })
  expect(buttons.find(b => b.id === 'copy:back')?.onClick).toEqual({ pageId: 'b' })
  expect(buttons[0].onClick).toEqual(click)
  expect(data.files['icon.svg']).toEqual(project.files['icon.svg'])
  expect(() => session.edit({ operationId: 'old', expectedRevision: 0,
    operations: [{ op: 'camera.remove', cameraId: 'detail' }] })).toThrow('project-edit-conflict')
  const cleared = edit(session, { op: 'camera.remove', cameraId: 'detail' }, { op: 'page.remove', pageId: 'b' })
  expect(cleared.canvas.blocks[0].onClick).toEqual({ emphasis })
  expect(cleared.canvas.blocks[1].onClick).toBeUndefined()
  const removed = edit(session, { op: 'block.update', blockId: 'front', patch: { onClick: null } })
  expect(removed.canvas.blocks[0].onClick).toBeUndefined()
})

it('整件点击不能与 HTML 自有交互叠加，镜头与页须匹配，零秒允许立即完成', () => {
  const project = fixture().snapshot()
  project.files['image.png'] = new Uint8Array([1])
  const session = new ProjectEditSession(project)
  const place = { id: 'image', pageId: 'a', path: 'image.png', frame: project.canvas.blocks[0].frame }
  expect(() => edit(session, { op: 'block.update', blockId: 'local', patch: { onClick: { pageId: 'b' } } })).toThrow('HTML')
  for (const onClick of [{}, { emphasis: { seconds: -1 } }, { cameraId: 'detail' },
    { pageId: 'b', cameraId: 'detail' }, { pageId: 'gone' }]) {
    expect(() => edit(session, { op: 'block.place', block: { ...place, onClick } })).toThrow()
  }
  const next = edit(session, { op: 'block.place', block: { ...place, onClick: { emphasis: { seconds: 0 } } } })
  expect(next.canvas.blocks.at(-1)?.onClick).toEqual({ emphasis: { seconds: 0 } })
})

it('图片手势沿用放置动作，复制页时重指落点和镜头，删除落点不改为单击', () => {
  const project = fixture().snapshot()
  project.files['icon.svg'] = '<svg/>'
  project.canvas.blocks[0].path = 'icon.svg'
  const session = new ProjectEditSession(project)
  const source = { op: 'block.update', blockId: 'front' } as const
  for (const trigger of ['dblclick', 'swipe-left', 'swipe-right', 'swipe-up', 'swipe-down'] as const) {
    const onClick = { back: true, trigger }
    expect(edit(session, { ...source, patch: { onClick } }).canvas.blocks[0].onClick).toEqual(onClick)
  }
  const before = session.revision
  const drop = { trigger: 'drop', dropBlockId: 'back', pageId: 'a', cameraId: 'detail', emphasis: { seconds: .3 } } as const
  const data = edit(session, { ...source, patch: { onClick: drop } },
    { op: 'page.duplicate', pageId: 'a', newPageId: 'copy', path: 'copy.html' })
  const reopened = parseProjectDocuments(serializeProjectDocuments(data), data.files)
  expect(reopened.canvas.blocks.find(b => b.id === 'copy:front')?.onClick)
    .toEqual({ ...drop, pageId: 'copy', cameraId: 'copy:detail', dropBlockId: 'copy:back' })
  const remove = { op: 'block.remove', blockId: 'back' } as const
  expect(() => session.edit({ operationId: 'old', expectedRevision: before, operations: [remove] })).toThrow('project-edit-conflict')
  expect(edit(session, { op: 'camera.remove', cameraId: 'detail' }).canvas.blocks[0].onClick)
    .toEqual({ trigger: 'drop', dropBlockId: 'back', emphasis: drop.emphasis })
  expect(edit(session, remove).canvas.blocks[0].onClick).toBeUndefined()
  session.undo()
  const redirected = edit(session,
    { op: 'block.duplicate', blockId: 'back', newBlockId: 'another' },
    { ...source, patch: { onClick: { back: true, trigger: 'drop', dropBlockId: 'another' } } }, remove)
  expect(redirected.canvas.blocks[0].onClick?.dropBlockId).toBe('another')
})

it('落点必须在拖动图片适用的页面上，全局落点随复制共享，不挤占 Office 操作', () => {
  const project = fixture().snapshot()
  project.files['doc.docx'] = new Uint8Array([1])
  project.canvas.blocks[0].path = 'bg.png'
  project.canvas.blocks[1].path = 'doc.docx'
  const session = new ProjectEditSession(project)
  const source = { op: 'block.update', blockId: 'front' } as const
  const target = { op: 'block.update', blockId: 'back' } as const
  const global = { layer: 'back', mode: 'all' } as const
  const drop = { trigger: 'drop', dropBlockId: 'back', back: true } as const
  for (const onClick of [{ ...drop, dropBlockId: undefined }, { ...drop, dropBlockId: 'local' },
    { ...drop, dropBlockId: 'front' }, { ...drop, dropBlockId: 'missing' }, { ...drop, trigger: 'dblclick' as const }]) {
    expect(() => edit(session, { ...source, patch: { onClick } })).toThrow()
  }
  expect(() => edit(session, { ...target, patch: { onClick: { trigger: 'dblclick', back: true } } })).toThrow('仅适用于图片')
  const copied = edit(session, { ...target, patch: { global } }, { ...source, patch: { onClick: drop } },
    { op: 'page.duplicate', pageId: 'a', newPageId: 'copy', path: 'copy.html' })
  expect(copied.canvas.blocks.find(b => b.id === 'copy:front')?.onClick).toEqual(drop)
  edit(session, { ...source, patch: { global } })
  expect(() => edit(session, { ...target, patch: { global: { ...global, mode: 'except', pageIds: ['b'] } } })).toThrow('适用范围')
  expect(() => edit(session, { ...target, patch: { global: null } })).toThrow('适用范围')
})

it('Office 取段、选页和取表区均按放置保存，复制可独立重设且不改原件', () => {
  const project = fixture().snapshot()
  const frame = project.canvas.blocks[0].frame
  for (const path of ['book.xlsx', 'text.docx', 'show.pptx']) project.files[path] = new Uint8Array([1])
  const session = new ProjectEditSession(project)
  const table = { format: 'xlsx', sheet: '报表', range: 'A1:B3' } as const
  const text = { format: 'docx', firstParagraph: 0, lastParagraph: 3 } as const
  const slide = { format: 'pptx', slidePart: 'ppt/slides/slide3.xml' } as const
  const next = edit(session,
    { op: 'block.place', block: { id: 'table', path: 'book.xlsx', pageId: 'a', frame, officeView: table } },
    { op: 'block.place', block: { id: 'sample', path: 'text.docx', pageId: 'a', frame, officeView: text } },
    { op: 'block.place', block: { id: 'slide', path: 'show.pptx', pageId: 'a', frame, officeView: slide } },
    { op: 'block.duplicate', blockId: 'table', newBlockId: 'range' },
    { op: 'block.update', blockId: 'range', patch: { officeView: { ...table, range: 'c7' } } })
  const reopened = parseProjectDocuments(serializeProjectDocuments(next), next.files)
  expect(reopened.canvas.blocks.slice(3).map(b => b.officeView)).toEqual([table, text, slide, { ...table, range: 'C7' }])
  expect(reopened.files).toEqual(project.files)
  expect(() => edit(session, { op: 'block.update', blockId: 'sample', patch: { officeView: { ...text, firstParagraph: 5 } } })).toThrow()
  expect(() => edit(session, { op: 'block.update', blockId: 'table', patch: { officeView: { ...table, range: 'A0:C3' } } })).toThrow()
  expect(() => edit(session, { op: 'block.update', blockId: 'table', patch: { officeView: slide } })).toThrow('原件类型')
  expect(edit(session, { op: 'block.update', blockId: 'range', patch: { officeView: null } }).canvas.blocks.at(-1)?.officeView).toBeUndefined()
})

it('按网页开放表格读数，保留文字前后缀、合法零值及脱开原件的试算序列', () => {
  const project = fixture().snapshot()
  project.files['book.xlsx'] = new Uint8Array([1])
  const trial = { path: 'old.xlsx', sheet: '试算', id: 'keep', input: 'B7', outputs: ['C7'],
    minimum: 0, maximum: 1, initial: 0, pages: ['a.html'], frozen: { cells: { B7: 0, C7: null }, columns: { C7: [0, 12] } } }
  project.bindings.trials = [trial]
  const session = new ProjectEditSession(project)
  const publish = { op: 'workbook.publish' as const, path: 'book.xlsx', sheet: '实报', cells: ['B7'] }
  const to = { path: 'a.html', field: 'total', prefix: '共 ', suffix: ' 元' }
  const next = edit(session,
    { ...publish, pages: ['A.HTML'] },
    { ...publish, pages: ['a.html'] },
    { ...publish, pages: ['b.html'] },
    { op: 'binding.link', binding: { id: 'sales', from: { path: 'book.xlsx', sheet: '实报', field: 'B7' }, to } })
  const reopened = parseProjectDocuments(serializeProjectDocuments(next), next.files)
  expect(reopened.bindings.publicCells?.map(view => view.pages)).toEqual([['a.html'], ['b.html']])
  expect(reopened.bindings.links[0].to).toEqual(to)
  expect(reopened.bindings.trials).toEqual([trial])
  trial.initial = 2
  expect(() => parseProject(project)).toThrow('试算开场值超出允许范围')
})
