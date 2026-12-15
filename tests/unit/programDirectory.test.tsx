import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useProgramLocations, type ProgramPlace } from '../../src/renderer/course/programLocations'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { ScenePanel } from '../../src/renderer/ui/ScenePanel'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

vi.mock('../../src/renderer/course/programLocations', () => ({ useProgramLocations: vi.fn() }))

const places: ProgramPlace[] = [
  { kind: 'section', id: 'chapter', title: '回信', texts: [] },
  { kind: 'scene', id: 'window', parentId: 'chapter', title: '值班窗', texts: ['撑开伞'] },
  { kind: 'scene', id: 'eaves', parentId: 'chapter', title: '屋檐下', texts: ['撑开伞'] },
  { kind: 'scene', id: 'ending', parentId: 'window', title: '灯下的回信', texts: ['在站台等了很久，末班车七点到。'] },
  { kind: 'trial', id: 'trial', title: '试算', texts: ['合计 68.3%'], detail: 'H1:I4 · 输入 C3 · 原值 23' },
]
const store = useEditorStore.getState

async function fixture() {
  const host = await createV10StoreHost({
    schemaVersion: 11, id: 'story', title: '故事', revision: 0, rootIds: ['story', 'last'], entry: { rootInstanceId: 'story' },
    definitions: {
      program: { id: 'program', role: 'content', implementation: { kind: 'source', language: 'javascript', source: 'export default { mount() {} }' } },
      slide: { id: 'slide', role: 'content', implementation: { kind: 'builtin', key: 'guoling.container.slide' } },
    },
    instances: {
      story: { id: 'story', definitionId: 'program', name: '雨天的十分钟', data: {}, childIds: ['nested'] },
      nested: { id: 'nested', definitionId: 'slide', name: '插图', data: {}, container: { kind: 'slide' }, childIds: [] },
      last: { id: 'last', definitionId: 'slide', name: '总结', data: {}, container: { kind: 'slide' }, childIds: [] },
    },
    assets: {}, global: { underlay: [], overlay: [] },
  }, undefined, false)
  await store().connectCourseDocuments(host.api)
  const activate = vi.fn(async () => {})
  vi.mocked(useProgramLocations).mockReturnValue({ places, currentId: 'window', busy: false, activate, marks: [], setMarks: vi.fn(), sharedPlaces: () => [] })
  const ui = render(<ScenePanel />)
  return { host, activate, ui }
}
afterEach(() => { cleanup(); store().courseBridge.dispose() })

it('locates hidden and revised program text by its own route, keeping shared results distinct from real pages and containers', async () => {
  const { host, activate, ui } = await fixture()
  const directory = within(screen.getByRole('region', { name: '程序目录' }))
  const search = directory.getByRole('searchbox')
  expect(directory.getByRole('button', { current: 'location' })).toHaveTextContent('值班窗')
  expect(screen.getByRole('button', { name: '插图' })).toBeEnabled()
  expect(screen.getAllByRole('button', { name: /^拖动/ })).toHaveLength(2)
  expect(directory.getAllByRole('button')).toHaveLength(places.length)
  fireEvent.change(search, { target: { value: '撑开伞' } })
  expect(directory.getAllByRole('button')).toHaveLength(2)
  fireEvent.click(directory.getByRole('button', { name: /屋檐下/ }))
  expect(activate).toHaveBeenCalledWith('eaves', '撑开伞')
  fireEvent.change(search, { target: { value: '末班车七点到' } })
  const hit = directory.getByRole('button')
  expect(hit).toHaveTextContent('回信 › 值班窗')
  expect(hit).toHaveTextContent('末班车七点到')
  fireEvent.contextMenu(hit)
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(activate).toHaveBeenCalledWith('ending', '末班车七点到')
  vi.mocked(useProgramLocations).mockReturnValue({ places, currentId: 'ending', busy: false, activate, marks: [], setMarks: vi.fn(), sharedPlaces: () => [] })
  ui.rerender(<ScenePanel />)
  expect(hit).toHaveAttribute('aria-current', 'location')
  fireEvent.change(search, { target: { value: '合计 68.3%' } })
  expect(directory.getByRole('button')).toHaveTextContent('H1:I4 · 输入 C3 · 原值 23')
  fireEvent.change(search, { target: { value: 'c3' } })
  expect(directory.getByRole('button')).toHaveTextContent('H1:I4 · 输入 C3 · 原值 23')
  fireEvent.keyDown(search, { key: 'Escape' })
  fireEvent.click(directory.getByRole('button', { name: '回信' }))
  expect(activate).toHaveBeenCalledWith('chapter', undefined)
  expect(host.first.read().undoDepth).toBe(0)
})

it('duplicates a whole program and its real child from the root menu in one history step', async () => {
  const { host } = await fixture()
  fireEvent.contextMenu(screen.getByTestId('scene-item-story'))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '创建副本' })) })
  const project = host.model().project
  expect(project.rootIds).toHaveLength(3)
  const copy = project.rootIds[1]
  expect(store().courseView.rootInstanceId).toBe(copy)
  expect(project.instances[copy].definitionId).toBe('program')
  expect(project.instances[copy].childIds).toHaveLength(1)
  expect(project.instances[copy].childIds![0]).not.toBe('nested')
  expect(host.first.read().undoDepth).toBe(1)
})
