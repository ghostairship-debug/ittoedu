// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { buildToc, type ProjectData } from '../../../src/core/v2/guolingProject'
import { projectDataToGlxModel } from '../../../src/core/v2/glxDocumentModel'
import { prepareGlxTransfer, type GlxTransferRequest } from '../../../src/core/v2/glxTransfer'
import { GlxTransferDialog } from '../../../src/renderer/glx/GlxTransferDialog'
import type { DocumentSnapshot } from '../../../src/shared/workbench/document'

afterEach(cleanup)

function setup(cut = false, configure?: (source: ProjectData) => void) {
  const pages = ['开场', '推导', '结论'].map((title, i) => ({
    id: 's' + i, title, path: i + '.html', width: 640, height: 360,
  }))
  const frame = { x: 20, y: 10, w: 140, h: 80, z: 1 }
  const source: ProjectData = {
    manifest: { schemaVersion: 2, projectId: 'source', title: '示例', entry: pages[0].path, exportPolicy: 'safe' },
    deck: { pages, toc: buildToc(pages) },
    canvas: { cameras: [], states: [], blocks: [
      { pageId: 's0', id: 'card', name: '读数', path: 'card.html', groupId: 'g1', shared: true, frame },
      { pageId: 's0', id: 'image', name: '图片', path: 'mark.svg', groupId: 'g1', shared: true, frame,
        onClick: { pageId: 's2', trigger: 'drop', dropBlockId: 'area' } },
      { pageId: 's0', id: 'area', name: '落点', path: 'area.html', shared: true, frame },
    ] },
    bindings: { links: [], publicCells: [{ path: 'book.xlsx', sheet: '进度', cells: ['B2'], pages: ['card.html'] }] },
    files: {
      '0.html': '<p>开场</p>', '1.html': '<p>推导</p>', '2.html': '<p>结论</p>',
      'card.html': '<img src="icon.svg"><output>8</output>', 'mark.svg': '<svg/>',
      'icon.svg': '<svg/>', 'area.html': '<p>答案</p>', 'book.xlsx': new Uint8Array([32, 44, 11]),
    },
  }
  const target = [{ ...pages[0], id: 't', title: '目标页' }]
  const project: ProjectData = {
    ...source, manifest: { ...source.manifest, title: '目标稿', projectId: 'target' },
    deck: { pages: target, toc: buildToc(target) }, canvas: { blocks: [], cameras: [], states: [] },
    bindings: { links: [] }, files: { '0.html': '<p>目标页</p>' },
  }
  configure?.(source)
  const model = projectDataToGlxModel(source, { kind: 'text', source: '',
    resources: { glx: { media: {} }, assets: {}, components: {} } })
  const snapshot: DocumentSnapshot = {
    documentId: 'src', epoch: 'a', revision: 7, binding: { kind: 'untitled', suggestedName: '来源.glx' },
    model, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  }
  const api = { list: vi.fn(async () => [{ ...snapshot, documentId: 'dst' }, snapshot]) }
  const onApply = vi.fn(async (_: GlxTransferRequest) => {})
  const initial = cut ? { documentId: 'src', epoch: 'a', baseRevision: 7, pageId: 's0', blockIds: ['image'], cut } : undefined
  const onClose = vi.fn()
  render(<GlxTransferDialog {...{ api, initial, project, onApply, onClose }} scope={{ documentId: 'dst', epoch: 'b', baseRevision: 2 }}
    pageId="t" point={{ x: 70, y: 6 }}/>)
  const user = userEvent.setup()
  return { user, onApply, onClose, source, project }
}

it('单独取用 PPT 也能看到间接引用的工作簿和 Word，勾选后一起带入', async () => {
  const { user, onApply } = setup(false, source => {
    source.canvas.blocks.push({ ...source.canvas.blocks[0], id: 'show', name: '投影', groupId: undefined, path: 'show.pptx' })
    source.files['show.pptx'] = new Uint8Array([1])
    source.files['report.docx'] = new Uint8Array([2])
    source.bindings.links.push(
      { id: 'count', from: { path: 'book.xlsx', sheet: '进度', field: 'B2' }, to: { path: 'report.docx', field: 'count' } },
      { id: 'report', from: { path: 'report.docx', field: 'count', wordTarget: { kind: 'field', id: 'count' } },
        to: { path: 'show.pptx', field: 'onScreen' } },
    )
  })
  await user.click(await screen.findByRole('checkbox', { name: /投影/ }))
  const include = screen.getByRole('checkbox', { name: /带上关联原件/ })
  expect(include).not.toBeChecked()
  expect(include).toHaveAccessibleName(/report\.docx.*book\.xlsx/)
  await user.click(include)
  expect(screen.getByText(/附带文件与来源中的使用处/)).toHaveTextContent('3')
  await user.click(screen.getByRole('button', { name: '放入对象副本' }))
  expect(onApply.mock.calls[0][0]).toMatchObject({ includeBooks: true, source: { blockIds: ['show'] } })
})

it('选组合展示拖入落点、文件使用处和带表选择，明确替换工程外去向后才能带入', async () => {
  const { user, onApply, source, project } = setup()
  await user.click(await screen.findByLabelText(/组合 1/))
  expect(screen.getByText(/同时带入锚框或拖入目标/)).toHaveTextContent('落点')
  const apply = screen.getByRole('button', { name: '放入对象副本' })
  expect(apply).toBeDisabled()
  await user.click(screen.getByLabelText(/带上关联工作簿/))
  await user.click(screen.getByText(/附带文件与来源中的使用处/))
  expect(screen.getByText('icon.svg')).toBeVisible()
  expect(screen.getAllByText(/开场 · 读数/).length).toBeGreaterThan(0)
  await user.selectOptions(screen.getByLabelText('替换去向 · 结论'), 'to:t')
  await user.click(apply)
  const request = onApply.mock.calls[0][0]
  expect(request).toMatchObject({ includeBooks: true, point: { x: 70, y: 6 }, redirects: { s2: 't' },
    source: { documentId: 'src', baseRevision: 7, pageId: 's0' } })
  const { next } = await prepareGlxTransfer(source, project, request, 'copy')
  expect(next.canvas.blocks.find(b => b.name === '图片')?.onClick).toMatchObject({ pageId: 't', dropBlockId: 'copy-area' })
  expect(next.bindings.publicCells?.[0].path).toBe('imports/copy/book.xlsx')
})

it('剪切预选可调整，失败保留操作；改选多页后按指定顺序建立副本并解除旧跳转', async () => {
  const { user, onApply, source, project } = setup(true)
  expect(await screen.findByRole('checkbox', { name: /图片/ })).toBeChecked()
  await user.selectOptions(screen.getByLabelText('替换去向 · 结论'), 'none')
  onApply.mockRejectedValueOnce(new Error('来源已更新'))
  await user.click(screen.getByRole('button', { name: '放入对象副本' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('来源已更新')
  expect(onApply.mock.calls[0][0].source.cut).toBe(true)
  expect(screen.getByRole('checkbox', { name: /图片/ })).toBeChecked()
  await user.click(screen.getByRole('button', { name: '整页与多页' }))
  await user.click(screen.getByLabelText(/1 · 开场/))
  await user.click(screen.getByLabelText(/2 · 推导/))
  await user.click(screen.getByRole('button', { name: '上移 推导' }))
  expect(within(screen.getByRole('list')).getAllByRole('listitem')[0]).toHaveTextContent('1 · 推导')
  await user.click(screen.getByRole('button', { name: '插入页面副本' }))
  const request = onApply.mock.calls[1][0]
  expect(request.pages).toEqual(['s1', 's0'])
  expect(request.source.cut).toBeUndefined()
  expect(request.source.blockIds).toEqual([])
  expect(request.redirects).toEqual({ s2: null })
  const { next } = await prepareGlxTransfer(source, project, request, 'group', async current => ({
    ...current, bindings: { links: [], publicCells: [{ ...current.bindings.publicCells![0], frozen: { B2: 8 } }] },
  }))
  expect(next.bindings.publicCells?.[0]).toMatchObject({ pages: ['imports/group/card.html'], frozen: { B2: 8 } })
  expect(next.files).not.toHaveProperty(['imports/group/book.xlsx'])
  expect(next.deck.pages.map(p => p.title)).toEqual(['目标页', '推导', '开场'])
  expect(next.canvas.blocks.find(b => b.name === '图片')?.onClick?.pageId).toBeUndefined()
})
