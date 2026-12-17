import type { WebData } from '../../../components/web/data'
import type { ComponentAuthorRecord } from '../../../shared/contracts/component-platform/runtime'
import type { WorkspaceSourceComparison } from '../../composition/workspaceSourceComparison'

export type ProgramComparison = Extract<WorkspaceSourceComparison, { format: 'html' }>
export interface ProgramFileChange {
  path: string
  state: string
  before?: string | Uint8Array
  after?: string | Uint8Array
}

function sameBytes(a?: Uint8Array, b?: Uint8Array) {
  if (!a || !b || a.length !== b.length) return false
  if (a !== b) for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// The original folder may gain an ancestor when a new ../ dependency is used.
// Pair the two entry points, then name each other file from its own entry.
function relativePath(entry: string, file: string) {
  if (entry === file) return ''
  const base = entry.split('/').slice(0, -1), parts = file.split('/')
  let i = 0
  while (i < base.length && base[i] === parts[i]) i++
  return '../'.repeat(base.length - i) + parts.slice(i).join('/')
}

export function originalFiles({ current, assets, incoming }: ProgramComparison) {
  const old = current.authoring?.programOriginal, next = incoming.original
  if (!old || !next) return
  const left = new Map(old.files.map(file => [relativePath(old.entry, file.path), assets[file.assetId]]))
  const right = new Map(next.files.map(file => [relativePath(next.entry, file.path), file.bytes]))
  const changes: ProgramFileChange[] = []
  let same = 0
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const before = left.get(key), after = right.get(key)
    if (sameBytes(before, after)) { same++; continue }
    const state = !left.has(key) ? '所选来源新增' : !before ? '原稿缺失' : !after ? '仅原稿有' : '内容变化'
    changes.push({ path: key || '入口 · ' + next.entry.split('/').at(-1), state, before, after })
  }
  return { changes, same, previousEntry: old.entry, nextEntry: next.entry }
}

function editedText(previous: Record<string, ComponentAuthorRecord>, incoming: Record<string, ComponentAuthorRecord>) {
  return [...new Set([...Object.keys(previous), ...Object.keys(incoming)])].flatMap(key => {
    const old = previous[key], next = incoming[key]
    const left = old?.overrides.text, right = next?.overrides.text
    if (left === undefined && right === undefined) return []
    const before = left ?? (old ?? next).binding.baseline
    const after = right ?? (next ?? old).binding.baseline
    return [{ key, before, after, kept: left !== undefined && left === right }]
  })
}

export function currentProgram({ current, assets, incoming }: ProgramComparison) {
  if (!incoming.data) return
  const a = current.data as WebData, b = incoming.data as WebData
  const records = current.authoring?.records ?? {}
  let nextRecords = records
  const additions = new Map<string, Uint8Array>()
  for (const edit of incoming.edits ?? []) {
    if (edit.type === 'asset.add') additions.set(edit.asset.id, edit.bytes)
    if (edit.type === 'authoring.set' && edit.path[0] === 'records')
      nextRecords = edit.value as unknown as typeof records
  }
  const left = { ...a.resourceBindings, ...current.authoring?.resourceBindings }
  const right = { ...b.resourceBindings, ...current.authoring?.resourceBindings }
  const sameResource = (old: string, next: string) => old === next || sameBytes(assets[old], additions.get(next) ?? assets[next])
  const changes: ProgramFileChange[] = []
  function compare(path: string, before?: string, after?: string) {
    if (before === after) return
    // Locally edited markup can use a different token for the same mounted file.
    if (before && after && before.includes('cw-resource:') && after.includes('cw-resource:')) {
      const token = /cw-resource:[a-zA-Z0-9_.-]+/g
      const prior = before.match(token) ?? []
      let i = 0
      const aligned = after.replace(token, key => {
        const old = prior[i++]
        return old && old !== key && left[old] && right[key] && sameResource(left[old], right[key]) ? old : key
      })
      if (aligned === before) return
    }
    const state = before === undefined ? '新增' : after === undefined ? '移除' : '内容变化'
    changes.push({ path, state, before, after })
  }
  compare('HTML（含内联脚本与样式）', a.html, b.html)
  compare('附加样式 CSS', a.css ?? '', b.css ?? '')
  for (const path of new Set([...Object.keys(a.modules ?? {}), ...Object.keys(b.modules ?? {})]))
    compare('模块 · ' + path, a.modules?.[path], b.modules?.[path])

  // A resource may change behind the same URL. Mount IDs alone are not a change.
  let changedResources = 0
  for (const [key, id] of Object.entries(left)) {
    if (right[key] && !sameResource(id, right[key])) changedResources++
  }
  return { changes, text: editedText(records, nextRecords), changedResources }
}
