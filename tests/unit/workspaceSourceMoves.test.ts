import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWorkspaceSources } from '../../src/renderer/lessonWorkspace/useWorkspaceSources'
import type { WorkspaceFilesChange } from '../../src/shared/workbench/workspaceFiles'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('reports formal moves before refreshing sources and keeps following proposed destinations without a live watch', async () => {
  const handlers = new Set<(event: WorkspaceFilesChange) => void>()
  const files = vi.fn(async () => ({ workspaceId: 'here', rootEntryId: 'dir', resolvedPath: '/work' }))
  vi.stubGlobal('desktopAPI', {
    workspaceFiles: files,
    onWorkspaceFilesChanged(listener: (event: WorkspaceFilesChange) => void) {
      handlers.add(listener)
      return () => { handlers.delete(listener) }
    },
  })
  const calls: string[] = []
  const { rerender } = renderHook((paths: string[]) => useWorkspaceSources('/work', paths,
    hits => calls.push('read ' + hits.join()), undefined, moves => calls.push('move ' + moves[0].to)),
  { initialProps: [] as string[] })
  await waitFor(() => expect(handlers.size).toBe(1))
  expect(files).toHaveBeenCalledTimes(1)
  function move(workspaceId: string, from: string, to: string) {
    for (const handler of handlers) handler({ workspaceId, changedPaths: [from, to], relocations: [{ from, to }] })
  }
  move('elsewhere', 'A', 'B')
  move('here', 'A', 'B')
  rerender(['B/表.xlsx'])
  move('here', 'B', 'C')
  move('here', 'C', 'D')
  for (const handler of handlers) handler({ workspaceId: 'here', changedPaths: ['B/表.xlsx', '外部.xlsx'] })
  expect(calls).toEqual(['move B', 'move C', 'read B/表.xlsx', 'move D', 'read B/表.xlsx'])
})
