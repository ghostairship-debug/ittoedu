import { useCallback, useLayoutEffect, useState } from 'react'
import { blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'

type Scene = ProjectData['canvas']['states'][number]
type Block = ProjectData['canvas']['blocks'][number]

export function pageScene(project: ProjectData | undefined, pageId: string | undefined, id?: string | null) {
  if (!project || !pageId || id === null) return
  const states = project.canvas.states
  return (id && states.find(s => s.pageId === pageId && s.id === id)) ||
    states.find(s => s.pageId === pageId && s.initial)
}

export function inScene(state: Scene | undefined, block: Block) {
  // A page can have no initial step, or lose its final step. Do not stack
  // all local copies over their original unless the author asks to see all.
  return !!block.global || !state && !block.stepSourceId || blockVisibleForReader(block, state)
}

/** “显示全部”只是临时查看，不能把试玩停留的分支、放置目标或返回位置改成初始场景。 */
export function useGlxScene(project: ProjectData | undefined, pageId: string | undefined, preview: boolean) {
  const [id, setId] = useState<string>()
  const [all, onAllLayers] = useState(false)
  const scene = useCallback((next?: string) => {
    setId(next)
    onAllLayers(false)
  }, [])
  useLayoutEffect(() => { if (preview) onAllLayers(false) }, [preview])
  const current = pageScene(project, pageId, id)
  const showAllLayers = !preview && all
  return {
    stateId: current?.id, scene, showAllLayers, onAllLayers,
    visibleInScene: (block: Block) => showAllLayers || inScene(current, block),
  }
}
