import { componentDefinitionBuiltinKey, componentSurface, isComponentVisibleAtSurface, resolveComponentPresentation,
  type CourseProjectV10 } from '../../../shared/contracts/component-platform/project'
import type { CreationCandidateScope, CreationNecessaryEvidence, CreationRequirements } from '../../../shared/workbench/creationWorkflow'
import type { ObservationResult } from '../../../shared/workbench/toolPorts'
import type { ViewObservationSnapshot } from '../../../shared/workbench/viewObservation'

const normalized = (text: string) => text.replace(/\s+/gu, '').normalize('NFC')
const pathKey = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//u, '')
export const conditionsForScope = (requirements: CreationRequirements, path: string) =>
  (requirements.conditions ?? []).filter(condition => !condition.paths || condition.paths.some(value => pathKey(value) === pathKey(path)))

function hasEditableNativeText(project: CourseProjectV10, locationId: string, required: string): boolean {
  const surface = componentSurface(project, locationId)
  const roots = [...(surface?.childIds ?? []), ...project.global.underlay, ...project.global.overlay]
  return [null, ...(surface?.presentation?.states ?? []).map(state => state.id)].some(stateId => {
    const effective = resolveComponentPresentation(project, locationId, stateId)
    const seen = new Set<string>()
    const visit = (ids: readonly string[]): boolean => ids.some(id => {
      const instance = effective.instances[id]
      if (!instance || seen.has(id) || instance.locked || instance.visible === false || instance.playbackInitialVisibility === 'hidden'
        || !isComponentVisibleAtSurface(instance, locationId)) return false
      seen.add(id)
      if (componentDefinitionBuiltinKey(effective.definitions[instance.definitionId]) === 'guoling.text') {
        const data = instance.data as { content?: { inlines?: Array<{ type?: string; text?: string }> } }
        const text = (data.content?.inlines ?? []).map(inline => inline.type === 'text' ? inline.text ?? '' : '').join('')
        if (normalized(text).includes(required)) return true
      }
      return visit(instance.childIds ?? [])
    })
    return visit(roots)
  })
}

/** Original task requirements, actual formal instances and version-bound render
 * facts. No producer capability flag, diagnostic prose or host fallback can pass. */
export function evaluateNecessaryConditions(requirements: CreationRequirements, scopes: readonly CreationCandidateScope[],
  snapshots: ReadonlyMap<string, ViewObservationSnapshot>, observations: ReadonlyMap<string, ObservationResult>): CreationNecessaryEvidence {
  const assessments: CreationNecessaryEvidence['assessments'] = [], issues: CreationNecessaryEvidence['issues'] = []
  for (const scope of scopes) for (const condition of conditionsForScope(requirements, scope.path)) {
    let verdict: 'pass' | 'blocking' | 'unverified' = 'unverified', evidence = '缺少原范围的实际观察证据'
    const snapshot = snapshots.get(scope.path), observation = observations.get(scope.path)
    const container = (scope.target as { container?: { kind?: string; surfaceId?: string } }).container
    const locationId = container?.kind === 'surface' ? container.surfaceId : undefined
    const sameSnapshot = snapshot?.documentId === scope.documentId && snapshot.epoch === scope.epoch && snapshot.revision === scope.revision
    const sameObservation = observation?.source === 'isolated-published' && observation.identity.documentId === scope.documentId
      && observation.identity.epoch === scope.epoch && observation.identity.revision === scope.revision && observation.identity.locationId === locationId
    if (condition.kind === 'native-text' && sameSnapshot && locationId) {
      verdict = hasEditableNativeText(snapshot.model.project, locationId, normalized(condition.text)) ? 'pass' : 'blocking'
      evidence = verdict === 'pass' ? '正式页面或命名状态存在所需的可编辑原生文字' : `正式范围缺少所需可编辑原生文字：${condition.text}`
    } else if (condition.kind === 'visible-text' && sameObservation && observation.renderedContent?.source === 'rendered-dom') {
      const required = normalized(condition.text)
      const found = observation.renderedContent.texts.flatMap(item => {
        const text = normalized(item.text), matches: Array<{ clipped: boolean; uncertain?: true }> = []
        let offset = text.indexOf(required)
        while (offset >= 0) {
          if (!item.segments) matches.push(item)
          else {
            let prefix = '', before = 0
            const parts = item.segments.filter(segment => {
              prefix += segment.text
              const end = normalized(prefix).length, overlaps = end > offset && before < offset + required.length
              before = end; return overlaps
            })
            matches.push({ clipped: parts.some(part => part.clipped), ...(parts.some(part => part.uncertain) ? { uncertain: true as const } : {}) })
          }
          offset = text.indexOf(required, offset + Math.max(1, required.length))
        }
        return matches
      })
      if (found.some(item => !item.clipped && !item.uncertain)) { verdict = 'pass'; evidence = '真实渲染文字在其有效裁切区域内完整可见' }
      else if (found.length && found.every(item => item.clipped)) { verdict = 'blocking'; evidence = `真实渲染的必需文字被裁切：${condition.text}` }
      else if (!found.length && observation.renderedContent.complete) { verdict = 'blocking'; evidence = `真实渲染缺少必需可见文字：${condition.text}` }
    } else if (condition.kind === 'author-navigation' && sameObservation && observation.navigation?.source === 'live-formal-bindings'
      && observation.navigation.locationId === locationId) {
      const actions = observation.navigation.formalBindings.map(action => action.type)
      const missing = condition.actions.filter(action => action === 'directory' ? !actions.includes('scene.open-picker')
        : action === 'next' ? !actions.includes('step.next') && !actions.includes('scene.next')
          : !actions.includes('step.previous') && !actions.includes('scene.previous'))
      // A collapsed author control may reveal its real bindings after an
      // ordinary action. Current mounts cannot prove that path is absent.
      verdict = missing.length ? 'unverified' : 'pass'
      evidence = missing.length ? `当前观察尚未证明所要求的作者导航：${missing.join('、')}；需在原冻结范围沿实际作者入口取得动作与观察证据，宿主补充入口不代替作者实例`
        : '所要求动作已由当前正式作者实例注册；未以宿主兜底计数'
    }
    assessments.push({ conditionId: condition.id, scope: scope.path, scopeVersion: scope.version, verdict, evidence })
    if (verdict !== 'pass') issues.push({ severity: verdict === 'blocking' ? 'blocking' : 'advisory', scope: scope.path,
      description: `${condition.description}：${evidence}`,
      ...(verdict === 'blocking' ? { defect: { kind: 'requirement', target: condition.id,
        expected: condition.description, evidence } } : {}) })
  }
  return { requirements: structuredClone(requirements), assessments, issues,
    verdict: assessments.some(item => item.verdict === 'blocking') ? 'blocking' : assessments.some(item => item.verdict === 'unverified') ? 'unverified' : 'pass' }
}
