// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { GlxDeliveryDialog } from '../../src/renderer/glx/GlxDeliveryDialog'
import { GlxInspector } from '../../src/renderer/glx/GlxInspector'
import { GlxSourceEditor } from '../../src/renderer/glx/GlxSourceEditor'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { mergeCoeditHtml } from '../../src/shared/html/v2/coeditThreeWayMerge'

afterEach(cleanup)

const first = '第一组/index.html', second = '第二组/index.html'
const one = '<p id="item">甲</p>', two = '<p id="item">乙</p>'

function project() {
  const blocks = [first, second].map((path, i) => ({
    id: 'card-' + i, pageId: 'start', path, shared: true,
    frame: { x: 20 + 160 * i, y: 30, w: 120, h: 80, z: i + 1 },
  }))
  return new ProjectEditSession(modelToProjectData(createGlxModel({ title: '同名原件', files: {
    'index.html': Buffer.from('<h1>合集</h1>'), [first]: Buffer.from(one), [second]: Buffer.from(two),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })),
  } })))
}

function card(path: string) {
  const result = screen.getAllByTitle(path).find(element => element.tagName === 'BUTTON')
  if (!result) throw new Error('没有找到原件 ' + path)
  return result
}

function setup() {
  const session = project()
  function Inspector() {
    const [selection, select] = useState<string[]>([])
    const [focus, open] = useState<string>()
    const [revision, update] = useState(session.revision)
    const data = session.snapshot()
    return <>
      <GlxInspector project={data} pageId="start" selected={selection} onSelect={select} onOpen={open}
        onCamera={() => {}} onState={() => {}} onError={message => { throw new Error(message) }}
        onEdit={async operations => {
          const result = session.edit({ operationId: 'place-' + revision, expectedRevision: revision, operations })
          update(result.revision)
        }} />
      {focus && <GlxSourceEditor key={focus} path={focus} source={data.files[focus] as string} revision={revision}
        onDirtyChange={() => {}} onClose={() => open(undefined)} onCommit={async (next, expected) => {
          data.files[focus] = next
          update(session.commit(data, expected))
        }} />}
    </>
  }
  render(<Inspector />)
  const button = (name: string) => screen.getByRole('button', { name })
  const choose = (path: string) => fireEvent.click(card(path))
  const edit = async (source: string) => {
    fireEvent.click(button('打开原件'))
    const field = screen.getByRole('textbox', { name: '原件源码' })
    fireEvent.change(field, { target: { value: source } })
    fireEvent.click(button('应用修改'))
    await waitFor(() => expect(button('应用修改')).toBeDisabled())
    await waitFor(() => expect(screen.getByText('源码')).toBeInTheDocument())
  }
  return { session, choose, button, edit }
}

it('selects and edits only the second same-name HTML, and hands its precise path to the delivery dialog', async () => {
  const { session, choose, edit } = setup()
  choose(second)
  expect(card(second)).toHaveAttribute('aria-pressed', 'true')
  expect(card(first)).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByLabelText('工程原件')).toHaveValue(second)
  const changed = two.replace('乙', '乙改')
  await edit(changed)
  expect(session.snapshot().files).toMatchObject({ [first]: one, [second]: changed })
  const root = await mkdtemp(join(tmpdir(), 'glx-selected-original-'))
  // The journal and structuredClone both receive Node byte arrays, while jsdom supplies a different realm.
  const browserBytes = globalThis.Uint8Array
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
  onTestFinished(() => { globalThis.Uint8Array = browserBytes })
  const host = new DocumentHostService(join(root, 'host'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  })
  const model = projectDataToGlxModel(session.snapshot(), createGlxModel({ title: '同名原件' }))
  const snapshot = await host.createGlx(model)
  const live = host.registry.get(snapshot.documentId)
  const output = join(root, '取出.html')
  render(<GlxDeliveryDialog files={Object.keys(session.snapshot().files)} protectedByPassword={false} onClose={() => {}}
    deliver={async request => {
      if (request.type !== 'original') throw new Error('Expected an original')
      return { path: await exportGlxOriginal(live, snapshot, request.sourcePath, output) }
    }} />)
  fireEvent.click(screen.getByLabelText('单个原件'))
  fireEvent.change(screen.getByLabelText('选择原件'), { target: { value: second } })
  fireEvent.click(screen.getByRole('button', { name: '导出原件' }))
  await screen.findByText('已保存到')
  expect(await readFile(output, 'utf8')).toBe(changed)
})

it('edits the current source behind two canvas references and undoes the revision for both', async () => {
  const { session, choose, button, edit } = setup()
  choose(first)
  fireEvent.click(button('共享引用'))
  await waitFor(() => expect(session.snapshot().canvas.blocks).toHaveLength(3))
  const values = () => {
    const data = session.snapshot()
    return data.canvas.blocks.map(b => data.files[b.path])
  }
  expect(values()).toEqual([one, two, one])
  await edit('<p>更新</p>')
  expect(values()).toEqual(['<p>更新</p>', two, '<p>更新</p>'])
  expect(session.undo()).toBe(true)
  expect(values()).toEqual([one, two, one])
  expect(session.undo()).toBe(true)
  expect(values()).toEqual([one, two])
})

it('keeps an independent same-page copy separate from the selected shared owner', async () => {
  const { session, choose, button, edit } = setup()
  choose(first)
  fireEvent.click(button('新增独立副本'))
  await waitFor(() => expect(session.snapshot().canvas.blocks).toHaveLength(3))
  const copy = session.snapshot().canvas.blocks[2]
  expect(copy.shared).toBe(false)
  expect(copy.path).not.toBe(first)
  expect(button('共享引用')).toBeDisabled()
  await edit('<p>副本手改</p>')
  expect(session.snapshot().files).toMatchObject({ [first]: one, [second]: two, [copy.path]: '<p>副本手改</p>' })
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[copy.path]).toBe(one)
})

it('keeps an unfinished local draft visible if the same source changed before applying', () => {
  const session = project()
  const editor = () => <GlxSourceEditor path={first} source={session.snapshot().files[first] as string}
    revision={session.revision} onClose={() => {}} onDirtyChange={() => {}} onCommit={async (next, revision) => {
      const data = session.snapshot()
      data.files[first] = next
      session.commit(data, revision)
    }} />
  const { rerender } = render(editor())
  const field = screen.getByRole('textbox', { name: '原件源码' })
  fireEvent.change(field, { target: { value: '<p>本地改</p>' } })
  const next = session.snapshot()
  next.files[first] = '<p>外部更新</p>'
  session.commit(next, session.revision)
  rerender(editor())
  expect(screen.getByRole('alert')).toHaveTextContent('源文件已在其他地方改变')
  expect(screen.getByText('应用修改')).toBeDisabled()
  expect(field).toHaveValue('<p>本地改</p>')
  expect(session.snapshot().files[first]).toBe('<p>外部更新</p>')
  fireEvent.click(screen.getByText('还原输入'))
  expect(field).toHaveValue('<p>外部更新</p>')
})

it.each(['第一组/index.html', '第二组/index.html'])('merges only %s against its own initial source and undoes in one step', path => {
  const session = project()
  const current = session.snapshot(), base = current.files[path] as string
  const local = patchHtmlAuthoringRecords(base, {
    item: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0, attributes: { id: 'item' } }],
      baseline: path === first ? '甲' : '乙' }, overrides: { style: { color: 'blue' } } },
  })
  const external = base.replace(/甲|乙/, '返回稿')
  current.files[path] = local
  session.commit(current, session.revision)
  const result = mergeCoeditHtml({ base, human: local, ai: external })
  expect(result.status).toBe('merged')
  const updated = session.snapshot()
  updated.files[path] = result.html
  session.commit(updated, session.revision)
  expect(session.snapshot().files[path]).toMatch(/color:\s*blue.*返回稿/)
  expect(session.snapshot().files[path === first ? second : first]).toBe(path === first ? two : one)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[path]).toBe(local)
})
