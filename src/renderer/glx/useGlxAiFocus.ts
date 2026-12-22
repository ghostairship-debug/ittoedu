import { createContext, useCallback, useContext, useLayoutEffect } from 'react'
import { workbenchSelection } from '../workbench/SelectionContextController'
import type { GlxAiFocus } from './glxAiFocus'

export type { GlxAiFocus } from './glxAiFocus'
export const GlxAiDocument = createContext<string | undefined>(undefined)

async function appendOnce(documentId: string, focus: GlxAiFocus) {
  const release = workbenchSelection.registerGlxFocus(documentId, focus)
  try { await workbenchSelection.appendGlxFocus(documentId, focus) }
  finally { release() }
}

/** The passage popover closes on use. Hold its actual HTML coordinates only
 * until the composer has copied this reference into the current draft. */
export function useGlxPassageReference(path: string, kind: 'source' | 'passage' = 'passage') {
  const documentId = useContext(GlxAiDocument)
  return useCallback(async (text: string, from: number, to: number, draft = false) => {
    if (!documentId || !text || to <= from) throw new Error('请先选择要引用的内容。')
    await appendOnce(documentId, { kind, path, text, from, to, draft })
  }, [documentId, kind, path])
}

export function useGlxAiFocus(focus?: GlxAiFocus) {
  const documentId = useContext(GlxAiDocument)
  // These are small plain values, often recreated on every input render.
  const identity = JSON.stringify(focus)
  useLayoutEffect(() => {
    if (!documentId || !focus) return
    return workbenchSelection.registerGlxFocus(documentId, focus)
  }, [documentId, identity])
  return useCallback(async () => {
    if (!documentId || !focus) throw new Error('请先选择要引用的内容。')
    await workbenchSelection.appendGlxFocus(documentId, focus)
  }, [documentId, focus])
}
