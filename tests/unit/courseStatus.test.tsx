import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '@/core/course/createCourseProjectV10'
import type { ComponentAuthorSpot } from '@/shared/contracts/component-platform/runtime'
import type { ComponentPlatformRuntime } from '@/player/components/ComponentPlatformRuntime'
import type { CourseV10DocumentBridge } from '@/renderer/documents/CourseV10DocumentBridge'
import { registerRuntimeLightEditDocument } from '@/renderer/composition/runtime/runtimeLightEditCommands'
import { authorFieldFromSpot } from '@/renderer/documents/interactionSelection'
import { CourseStatus } from '@/renderer/ui/CourseStatus'

afterEach(cleanup)

it('reports the active program and its painted selection even without a container page', () => {
  const project = createBlankCourseProjectV10('混合稿')
  project.rootIds.push('story')
  project.instances.story = { id: 'story', name: '雨天的十分钟', definitionId: 'web', data: {} }
  project.definitions.web = { id: 'web', title: 'Web 程序', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.html-program' } }
  const view = { project, rootInstanceId: 'story', surfaceId: null, activeDocumentId: 'doc', selectedInstanceId: 'story', selectedInstanceIds: ['story'] }
  const spot: ComponentAuthorSpot = { id: 's', authorKey: 'option', instanceId: 'story', mountGeneration: 1, kind: 'text',
    initialValue: '原文', displayText: '撑开伞', localBounds: { width: 90, height: 20, transform: [1, 0, 0, 1, 0, 0] } }
  const stop = registerRuntimeLightEditDocument('doc', {
    authorSpots: () => [spot, { ...spot, id: 'other', instanceId: 'elsewhere' }], subscribeAuthorSpots: () => () => {},
  } as unknown as ComponentPlatformRuntime, {} as CourseV10DocumentBridge)
  try {
    const { container, rerender } = render(<CourseStatus view={view} scope="scene" />)
    expect(container).toHaveTextContent('雨天的十分钟·1 个程序 · 当前画面 1 处内容·已选整个程序')
    const selected = { ...view, interactionSelection: { kind: 'author-field' as const, instanceId: 'story', field: authorFieldFromSpot(spot) } }
    rerender(<CourseStatus view={selected} scope="scene" />)
    expect(container).toHaveTextContent('已选文字「撑开伞」')
    expect(container).not.toHaveTextContent(/未打开课程|0 个节点|Web 程序|原文/)
  } finally { cleanup(); stop() }
  const { container } = render(<CourseStatus view={view} scope="scene" />)
  expect(container).toHaveTextContent('雨天的十分钟·1 个程序·已选整个程序')
})

it('keeps native and global counts tied to their real containers', () => {
  const project = createBlankCourseProjectV10()
  const surfaceId = project.rootIds[0]
  project.instances[surfaceId].childIds = ['one', 'two']
  project.global.overlay = ['global']
  const view = { project, rootInstanceId: surfaceId, surfaceId, activeDocumentId: 'doc', selectedInstanceId: null, selectedInstanceIds: [] }
  const { container, rerender } = render(<CourseStatus view={view} scope="scene" />)
  expect(container).toHaveTextContent('第 1 页·2 个节点·未选择节点')
  rerender(<CourseStatus view={view} scope="global" />)
  expect(container).toHaveTextContent('全局层·1 个全局元素·未选择全局元素')
})
