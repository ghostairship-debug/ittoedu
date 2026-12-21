import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { isInsideRoot, type ExecutionPermissionMode } from '../../../../shared/workbench/executionPermission'
import type { AcpPermissionRequest } from './AcpAgentSession'

/** Resolve existing ancestors as well as future output names, so a symlink cannot widen a known location. */
async function locationInside(root: string, filename: string): Promise<boolean> {
  let current = path.resolve(root, filename)
  if (!isInsideRoot(root, current)) return false
  for (;;) {
    try { return isInsideRoot(root, await realpath(current)) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
      const parent = path.dirname(current)
      if (parent === current) return false
      current = parent
    }
  }
}

/** Native ACP permission requests are distinct from Gateway grants; titles never grant authority. */
export function acpWorkerPermissionPolicy(options: {
  permission: ExecutionPermissionMode
  cwd: string
  confirm(request: AcpPermissionRequest, signal: AbortSignal): Promise<boolean>
}) {
  return async (request: AcpPermissionRequest, signal: AbortSignal): Promise<string | undefined> => {
    if (signal.aborted) return undefined
    // Neither the worker's task grant nor its confirmation authorizes a persistent Agent rule.
    const allow = request.options.find(value => value.kind === 'allow_once')
    if (!allow) return undefined
    if (options.permission === 'full') return allow.optionId
    const locations = Array.isArray(request.toolCall.locations) ? request.toolCall.locations : []
    const paths = locations.flatMap(value => value && typeof value === 'object' && typeof (value as { path?: unknown }).path === 'string'
      ? [(value as { path: string }).path] : [])
    if (paths.length && !(await Promise.all(paths.map(filename => locationInside(options.cwd, filename)))).every(Boolean)) return undefined
    if (signal.aborted) return undefined
    const kind = request.toolCall.kind
    const read = ['read', 'search', 'fetch', 'think'].includes(String(kind))
    if (options.permission === 'read-only') return read ? allow.optionId : undefined
    if (options.permission === 'workspace' && (read || kind === 'edit' && paths.length > 0)) return allow.optionId
    // Unknown targets and native commands keep the existing explicit confirmation path.
    // Known outside targets above are rejected, rather than escalating a worker's scope.
    return await options.confirm(request, signal) && !signal.aborted ? allow.optionId : undefined
  }
}
