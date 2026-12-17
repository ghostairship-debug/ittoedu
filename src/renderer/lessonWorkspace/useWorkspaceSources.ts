import { useEffect, useMemo, useRef, useState } from 'react'
import type { RegisteredWorkspaceRoot, WorkspaceSourceMove } from '../../shared/workbench/workspaceFiles'

const key = (name: string) => name.replaceAll('\\', '/').toLowerCase()

/** A recovered group has its own relative sources. Looking at one of its
 * files from the parent tree must not reconnect it to today's originals. */
export function useRestoredRoots(root: RegisteredWorkspaceRoot | undefined, filenames: readonly string[]): ReadonlyMap<string, string | null> {
  const files = window.desktopAPI?.workspaceFiles
  const identity = JSON.stringify([...new Set(filenames.filter(Boolean))].sort())
  const entries = useMemo(() => {
    const prefix = root?.resolvedPath.replaceAll('\\', '/').replace(/\/$/, '') + '/'
    return (JSON.parse(identity) as string[]).map(name => {
      const path = name.replaceAll('\\', '/')
      return { name, relative: key(path).startsWith(key(prefix)) ? path.slice(prefix.length) : '' }
    })
  }, [root, identity])
  const [answer, setAnswer] = useState<{ root: RegisteredWorkspaceRoot; directories: Map<string, string | null> }>()
  useEffect(() => {
    if (!files || !root) return
    let active = true
    const nested = entries.filter(entry => entry.relative.includes('/'))
    if (!nested.length) return
    void Promise.all(nested.map(async ({ name, relative: path }) => {
      const directory = await files({ type: 'workspace-links', workspaceId: root.workspaceId, request: { action: 'scope', path } })
      return [name, directory] as const
    })).then(rows => { if (active) setAnswer({ root, directories: new Map(rows) }) })
      .catch(() => { if (active) setAnswer({ root, directories: new Map(nested.map(entry => [entry.name, '无法核实副本目录'])) }) })
    return () => { active = false }
  }, [entries, files, root])
  return useMemo(() => {
    const result = new Map<string, string | null>()
    if (root) for (const { name, relative } of entries) {
      if (!relative.includes('/')) result.set(name, null)
      else if (answer?.root === root && answer.directories.has(name)) result.set(name, answer.directories.get(name)!)
    }
    return result
  }, [entries, root, answer])
}

/** One native watcher per workspace is shared by the tree, Office and GLX.
 * Acquiring a watch is not an instruction to overwrite a reopened draft. */
export function useWorkspaceSources(directory: string | null | undefined, paths: readonly string[],
  onChange: (paths: string[]) => void, onError?: (message: string) => void, onMove?: (moves: readonly WorkspaceSourceMove[]) => void) {
  const [binding, setBinding] = useState<{ directory: string; root: RegisteredWorkspaceRoot }>()
  const callbacks = useRef({ paths, onChange, onError, onMove })
  callbacks.current = { paths, onChange, onError, onMove }
  const files = window.desktopAPI?.workspaceFiles
  const watching = paths.length > 0
  const listening = watching || !!onMove
  useEffect(() => {
    if (!directory || !files) return
    let active = true
    const error = (reason: unknown) => {
      if (active) callbacks.current.onError?.(reason instanceof Error ? reason.message : String(reason))
    }
    void files({ type: 'root', directory }).then(root => {
      if (active) setBinding({ directory, root })
    }, error)
    return () => { active = false }
  }, [directory, files])

  const root = binding && binding.directory === directory ? binding.root : undefined
  useEffect(() => {
    const subscribe = window.desktopAPI?.onWorkspaceFilesChanged ?? files?.subscribe
    if (!files || !root || !listening || !subscribe) return
    const { workspaceId } = root
    const release = subscribe(event => {
      if (event.workspaceId !== workspaceId) return
      // A second move can start at a proposed destination the author has yet to accept.
      if (event.relocations?.length) callbacks.current.onMove?.(event.relocations)
      const changes = event.changedPaths?.map(key)
      const { paths, onChange } = callbacks.current
      const hits = paths.filter(file => !changes || changes.some(path => key(file) === path || key(file).startsWith(path + '/')))
      if (hits.length) onChange([...new Set(hits)])
    })
    if (!watching) return release
    const watchId = 'sources-' + crypto.randomUUID()
    let active = true
    const started = files({ type: 'watch', workspaceId, watchId }).catch(reason => {
      if (active) callbacks.current.onError?.(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      active = false
      release()
      void started.then(() => files({ type: 'unwatch', workspaceId, watchId })).catch(() => {})
    }
  }, [root, files, watching, listening])
  return root
}
