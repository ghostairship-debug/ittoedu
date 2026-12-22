import { createContext, useCallback, useContext, useLayoutEffect } from 'react'
import { workbenchSelection } from '../workbench/SelectionContextController'
import type { GlxAiFocus } from './glxAiFocus'

export type { GlxAiFocus } from './glxAiFocus'
export const GlxAiDocument = createContext<string | undefined>(undefined)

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
