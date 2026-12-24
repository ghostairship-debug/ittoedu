import { useEffect, useRef } from 'react'
import { z } from 'zod'
import { blockOnPage, type ProjectData } from '../../core/v2/guolingProject'
import type { AuthoringRecoveryClaim, DocumentHostAPI, PropertyDraftRecovery } from '../../shared/workbench/desktop'
import type { Draft } from './useGlxInspectorDrafts'

export type InspectorRecoveryOwner = {
  api: Pick<DocumentHostAPI, 'readAuthoringDrafts' | 'claimAuthoringDrafts' | 'writeAuthoringDrafts'>
  documentId: string
  epoch: string
}

const addressSchema = z.tuple([z.string(), z.string(), z.literal('glx-numbers'), z.string(),
  z.enum(['frame', 'clip', 'appearance']), z.string(), z.string(), z.array(z.tuple([z.string(), z.string()]))])
const fieldsSchema = z.array(z.tuple([z.enum(['x', 'y', 'w', 'h', 'rotation', 'opacity', 'start', 'end']), z.string()])).min(1)

export function rememberField(draft: Draft, name: string, project: ProjectData, owner: InspectorRecoveryOwner) {
  if (!draft.blockId || !/^(frame|clip|appearance):/.test(draft.key)) return
  if (!draft.input) {
    const paths = (draft.selection ?? [draft.blockId]).map(id => [id, project.canvas.blocks.find(b => b.id === id)?.path])
    const binding = [owner.documentId, owner.epoch, 'glx-numbers', project.manifest.projectId,
      draft.key.split(':', 1)[0], draft.pageId, draft.blockId, paths]
    draft.input = { bindingKey: JSON.stringify(binding), fields: new Set() }
  }
  draft.input.fields.add(name)
}

// Restore field values only. The form must capture a fresh baseline on explicit
// submit or correction. Merely revisiting the object cannot replay a command.
function restore(record: PropertyDraftRecovery, project: ProjectData, owner: InspectorRecoveryOwner): Draft | undefined {
  if (record.kind !== 'structured') return
  try {
    const binding = addressSchema.parse(JSON.parse(record.bindingKey))
    const [, , , projectId, kind, pageId, blockId, paths] = binding
    if (project.manifest.projectId !== projectId || !project.deck.pages.some(p => p.id === pageId) ||
      !paths.some(([id]) => id === blockId) || !paths.every(([id, path]) =>
        project.canvas.blocks.some(b => b.id === id && b.path === path && blockOnPage(b, pageId)))) return
    const selection = kind === 'appearance' ? paths.map(([id]) => id) : undefined
    const key = kind + ':' + (selection ? JSON.stringify([pageId, selection]) : blockId)
    const data = new FormData()
    for (const [name, raw] of fieldsSchema.parse(JSON.parse(record.raw))) data.set(name, raw)
    binding[0] = owner.documentId
    binding[1] = owner.epoch
    return { key, pageId, blockId, selection, label: record.label, data, recovered: true,
      input: { bindingKey: JSON.stringify(binding), fields: new Set(data.keys()), restored: true },
      prepare() { throw new Error('已恢复上次输入，请核对后应用或放弃') } }
  } catch { return }
}

function start(owner: InspectorRecoveryOwner, drafts: Map<string, Draft>, current: {
  project: ProjectData; redraw(): void; onError(message: string): void
}) {
  const { api, documentId, epoch } = owner
  const retainedRecords: AuthoringRecoveryClaim[] = []
  let live = true, saved = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function failed(error: unknown) {
    if (live) current.onError('属性输入暂未保全：' + (error instanceof Error ? error.message : String(error)))
  }
  const ready = api.readAuthoringDrafts(documentId).then(async recovery => {
    if (!live || !recovery) return
    const adopted = new Set<string>()
    for (const record of recovery.properties) {
      const draft = restore(record, current.project, owner)
      if (!draft || drafts.has(draft.key)) continue
      drafts.set(draft.key, draft)
      adopted.add(JSON.stringify(record))
    }
    const claims: AuthoringRecoveryClaim[] = []
    for (const { kind, id, digest, value } of recovery.recoveryRecords ?? []) {
      if (kind === 'properties') (adopted.has(JSON.stringify(value)) ? claims : retainedRecords).push({ id, digest })
    }
    if (!adopted.size) return
    saved = true
    current.redraw()
    if (claims.length) await api.claimAuthoringDrafts?.(documentId, epoch, claims)
  })
  let tail = ready.catch(failed)
  function persist() {
    clearTimeout(timer)
    timer = undefined
    tail = tail.then(async () => {
      await ready
      const properties: PropertyDraftRecovery[] = []
      for (const { input, label, data } of drafts.values()) if (input) {
        const raw = JSON.stringify([...input.fields].map(name => [name, data.get(name)]))
        properties.push({ bindingKey: input.bindingKey, label, kind: 'structured', raw, composing: false })
      }
      if (!properties.length && !saved) return
      await api.writeAuthoringDrafts(documentId, { properties, retainedRecords }, epoch)
      saved = properties.length > 0
    }).catch(failed)
    return tail
  }
  return {
    ready: tail,
    persist,
    schedule() { clearTimeout(timer); timer = setTimeout(persist, 450) },
    stop() { live = false; if (timer) void persist() },
  }
}

export function useGlxInspectorRecovery(owner: InspectorRecoveryOwner | undefined, drafts: Map<string, Draft>,
  project: ProjectData, redraw: () => void, onError: (message: string) => void) {
  const current = useRef({ project, redraw, onError })
  Object.assign(current.current, { project, redraw, onError })
  const session = useRef<ReturnType<typeof start> | undefined>(undefined)
  useEffect(() => {
    if (!owner?.api.readAuthoringDrafts) return
    const active = session.current = start(owner, drafts, current.current)
    return () => { active.stop(); session.current = undefined }
  }, [owner?.api, owner?.documentId, owner?.epoch])
  return session
}
