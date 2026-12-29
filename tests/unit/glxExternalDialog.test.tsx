// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseProject } from '../../src/core/v2/guolingProject'
import { GlxExternal } from '../../src/renderer/glx/GlxExternal'
import { glxExternalCommandSchema, type GlxExternalCommand as Command, type GlxExternalSession as Session,
  type GlxExternalReview as Review, type GlxExternalResult as Result } from '../../src/shared/workbench/glxExternal'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const project = parseProject({
  manifest: { schemaVersion: 2, projectId: 'test', title: '外改测试', entry: 'index.html' },
  deck: { pages: [{ id: 'a', title: 'a', path: 'index.html', width: 960, height: 540 }], toc: [{ pageIds: ['a'] }] },
  files: { 'index.html': '首页', 'A.xlsx': Uint8Array.of(1) },
  canvas: { blocks: [], states: [], cameras: [] }, bindings: { links: [] },
})
const scope = { documentId: 'doc', epoch: 'e', baseRevision: 2 }
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(button(name)) }) }
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const base: Session = { sessionId: 'pack', revision: 1, version: 'current', origin: '交出.zip', linked: false, paused: false, pending: 0 }

async function setup(reply: (command: Command, revision: number) => Result) {
  const calls: Command[] = []
  const undo = vi.fn(async () => {})
  const receive = vi.fn()
  vi.stubGlobal('desktopAPI', { glx: async ({ command, baseRevision }: { command: Command; baseRevision: number }) => {
    calls.push(glxExternalCommandSchema.parse(command))
    return reply(command, baseRevision)
  } })
  const ui = (baseRevision: number) => <GlxExternal scope={{ ...scope, baseRevision }} project={project} path="index.html" hasDraft
    onClose={vi.fn()} onReceive={receive} track={promise => promise} onUndo={undo} />
  const view = render(ui(2))
  await screen.findByText(/草稿仍在编辑器中/)
  return { calls, undo, receive, advance: (revision: number) => view.rerender(ui(revision)) }
}

it('offers a scoped checkout with an entry and reviews it as a ZIP with the matching baseline', async () => {
  const { calls } = await setup(command => ({ sessions: command.action === 'checkout' ? [{ ...base, bundleEntry: 'index.html' }] : [] }))
  await click('原件与依赖 ZIP')
  change('一并取出', 'A.xlsx')
  await click('取出原件与依赖')
  expect(calls.at(-1)).toEqual({ action: 'checkout', version: 'current', sourcePath: 'index.html', dependencies: true, additionalFiles: ['A.xlsx'] })
  await click('对照返回 ZIP')
  expect(calls.at(-1)).toEqual({ action: 'review', sessionId: 'pack' })
})

it('keeps the selected historical version when refreshing a stale preview and leaves the link live on cancellation', async () => {
  const item: Session = { ...base, sourcePath: 'A.xlsx', origin: '预约.xlsx', linked: true, hasBaseline: true,
    versions: [{ id: 'old', at: 1730000000000 }] }
  const { calls, advance } = await setup((command, revision) => ({
    sessions: [item],
    review: command.action === 'pin' ? { sessionId: item.sessionId, pin: true, reviewId: 'pin-' + revision,
      versionId: command.versionId, revision, items: [{ id: '0', kind: 'changed', path: 'A.xlsx', choices: ['returned'], suggested: 'returned' }],
      dependencies: [] } : undefined,
  }))
  await click(/预约.xlsx/)
  change('固定到哪一版', 'old')
  await click('固定到所选版本')
  advance(3)
  await click('重新核对')
  await click('取消固定')
  expect(calls.slice(1)).toEqual([
    { action: 'pin', sessionId: 'pack', versionId: 'old' },
    { action: 'pin', sessionId: 'pack', versionId: 'old' },
    { action: 'unpin', sessionId: 'pack', reviewId: 'pin-3' },
  ])
  expect(button('暂停跟随')).toBeDefined()
})

it('keeps a checkout baseline, recovers deferred work against the latest revision and undoes only that apply', async () => {
  const review: Review = { sessionId: base.sessionId, reviewId: 'r2', revision: 2, dependencies: ['theme.css'], items: [
    { id: 't', path: 'index.html', kind: 'conflict', base: '标题', local: '本地手改', returned: '新标题',
      choices: ['local', 'returned', 'defer'], suggested: 'defer' },
    { id: 'a', path: 'photo.png', kind: 'added', choices: ['returned', 'defer'], suggested: 'returned' },
    { id: 'd', path: 'data.csv', kind: 'missing', returned: '失联数据', choices: ['returned', 'copy', 'defer'], suggested: 'defer' },
  ] }
  const { calls, advance, undo, receive } = await setup((command, revision) => {
    const sessions = [{ ...base, pending: 3 }]
    if (command.action === 'inspect') return { sessions: [] }
    if (command.action === 'checkout') return { sessions: [base] }
    if (command.action === 'apply') return { sessions: [base], snapshot: { revision: 4, undoDepth: 1 } as Result['snapshot'] }
    return { sessions, review: { ...review, revision, reviewId: 'r' + revision } }
  })
  await click('完整工程 ZIP')
  await click('取出完整工程')
  expect(calls.at(-1)).toEqual({ action: 'checkout', version: 'current' })
  await click('对照返回目录')
  expect(calls.at(-1)).toEqual({ action: 'review', sessionId: 'pack', directory: true })
  expect(screen.getByText('本地手改')).toBeDefined()
  await click('暂不合回')
  expect(receive).not.toHaveBeenCalled()
  await click('继续核对 3 处未合回手改')
  advance(3)
  expect(screen.queryByRole('button', { name: /^确认处理/ })).toBeNull()
  await click('重新核对')
  await click('采用外改')
  change('搜差异与未合回手改', '失联数据')
  await click('另留副本')
  change('新副本在工程内的位置', '恢复/data.csv')
  await click('确认处理 3 项')
  expect(calls.at(-1)).toEqual({ action: 'apply', reviewId: 'r3', decisions: [
    { id: 't', choice: 'returned' }, { id: 'a', choice: 'returned' }, { id: 'd', choice: 'copy', path: '恢复/data.csv' },
  ] })
  expect(receive).toHaveBeenCalledTimes(1)
  advance(4)
  await click('撤销本次合回')
  expect(undo).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('撤销本次合回')).toBeNull()
})

it('uses the chosen upstream workbook and version, pauses and guards removal of deferred changes', async () => {
  const workbooks = ['表1', '表2'].map(name => ({
    documentId: 'other', epoch: '2', sourcePath: name + '.xlsx', title: '季度.glx', dirty: true,
  }))
  const { calls } = await setup(command => command.action === 'inspect' ? { sessions: [], upstreams: workbooks }
    : { sessions: [{ ...base, linked: true, sourcePath: 'A.xlsx', paused: command.action === 'pause', pending: 1 }] })
  await click('关联来源')
  change('工程内原件', 'A.xlsx')
  const select = screen.getByLabelText('从哪里更新') as HTMLSelectElement
  change('从哪里更新', select.options[2].value)
  change('首次采用的版本', 'current')
  await click('关联所选原件')
  expect(calls.at(-1)).toEqual({ action: 'link', sourcePath: 'A.xlsx', version: 'current',
    upstream: { documentId: 'other', epoch: '2', sourcePath: '表2.xlsx' } })
  await click('暂停跟随')
  expect(button('恢复跟随')).toBeDefined()
  await click('断开并保留当前稿')
  await click('保留记录')
  expect(calls.at(-1)).toEqual({ action: 'pause', sessionId: 'pack' })
})
