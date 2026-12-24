import { backgroundLayers, type BackgroundScope, type ProjectData } from './guolingProject'
import type { ProjectEditInput } from './projectEdit'

type Page = ProjectData['deck']['pages'][number]
type Background = Page['background']

export function backgroundKey(scope: BackgroundScope) {
  return typeof scope === 'string' ? scope === 'deck' ? 'all' : 'page' :
    'depth' in scope ? 'chapter-' + scope.depth : 'state-' + scope.stateId
}

export function assignedBackground(project: ProjectData, page: Page, scope: BackgroundScope): Background {
  if (scope === 'deck') return project.deck.background
  if (scope === 'page') return page.background
  if ('stateId' in scope) {
    const state = project.canvas.states.find(s => s.pageId === page.id && s.id === scope.stateId)
    if (!state) throw new Error('步骤已移除。')
    return state.background
  }
  const layer = backgroundLayers(project, page)[scope.depth]
  if (!layer || layer.scope === 'page') throw new Error('章节已移除。')
  return layer.background
}

export function editBackground(pageId: string, scope: BackgroundScope, next: Background): ProjectEditInput['operations'][number] {
  const background = next?.color || next?.image ? next : null
  if (scope === 'deck') return { op: 'page.update', pageId, patch: {}, projectBackground: background }
  if (scope === 'page') return { op: 'page.update', pageId, patch: { background } }
  if ('stateId' in scope) return { op: 'state.update', stateId: scope.stateId, patch: { background } }
  return { op: 'page.update', pageId, patch: {}, sectionBackground: { depth: scope.depth, background } }
}
