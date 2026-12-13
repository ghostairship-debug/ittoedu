// @vitest-environment jsdom
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createNavigationControlBinder } from '../../src/player/behaviors/navigation/bindNavigationControl'
import { componentFragmentProjectionSource, createComponentFragmentProjection } from '../../src/player/componentPlatform/fragments'
import { mountPublishedCourseV4 } from '../../src/player/componentPlatform/publishedPlayer'
import { bindPresentationNavigation, parsePresentationScriptPages } from '../../src/shared/html/presentationScriptPages'

it.each([
  ['native', createComponentFragmentProjection],
  ['isolated', runInNewContext(componentFragmentProjectionSource()) as typeof createComponentFragmentProjection],
] as const)('uses the same page after reordering and resets only on explicit restart (%s)', async (_, projectControls) => {
  const { revision: _revision, ...project } = createBlankCourseProjectV10()
  const first = project.rootIds[0]!
  const { pages } = parsePresentationScriptPages(['~~~html', '<p>封面</p>', '~~~', '~~~html', '<p>初判</p>', '~~~',
    '~~~html', '<button data-guoling-nav="page-2">回看初判</button><button data-guoling-nav="page-1">回到封面</button>', '~~~'].join('\n'))
  const links = bindPresentationNavigation(pages[2]!, [first, 'judgment', 'end'])
  for (const id of ['inserted', 'judgment', 'end']) {
    project.instances[id] = { ...project.instances[first]!, id }
    project.rootIds.push(id)
  }
  project.logic = { courseState: [{ key: 'draft', valueType: 'string', defaultValue: '' }], navigationGuards: [] }
  const host = document.createElement('main'), controls = document.createElement('section')
  document.body.append(host, controls)
  const player = await mountPublishedCourseV4({ ...project, schemaVersion: 4 }, host, { keyboardNavigation: false })
  const navigation = player.navigation
  const pending: Promise<boolean>[] = []
  const binder = createNavigationControlBinder({ root: controls, live: () => true,
    read: () => navigation.read(), canExecute: action => navigation.canExecute(action),
    execute: action => {
      const result = navigation.execute(action)
      pending.push(result)
      return result
    },
    report() {}, remove() {},
  })
  controls.innerHTML = '<button>重新开始</button><button data-guoling-nav="step.goTo:1">首页</button>' +
    '<button data-guoling-nav="step.next">回首页</button><button data-guoling-nav="course.restart">再来一轮</button>' +
    '<button data-guoling-nav="page-2">旧稿自定义</button>' + links
  const projection = projectControls(controls, () => 0, () => false, binder.bind)
  try {
    expect(await navigation.execute({ type: 'scene.go', sceneId: 'end' })).toBe(true)
    await player.ready
    player.runtime.setState('draft', '暂缓刊发')
    const buttons = controls.querySelectorAll('button')
    buttons[0]!.click(); buttons[1]!.click(); buttons[2]!.click(); buttons[4]!.click()
    expect(pending).toHaveLength(0)
    expect(navigation.read().locationId).toBe('end')
    expect(player.runtime.getState('draft')).toBe('暂缓刊发')
    for (const [index, destination] of [[5, 'judgment'], [6, first]] as const) {
      buttons[index]!.click()
      expect(await pending.shift()).toBe(true)
      expect(navigation.read().locationId).toBe(destination)
      expect(player.runtime.getState('draft')).toBe('暂缓刊发')
      expect(await navigation.execute({ type: 'scene.go', sceneId: 'end' })).toBe(true)
    }
    const jump = buttons[5]!
    jump.dataset.guolingPageId = 'inserted'
    await Promise.resolve()
    jump.click()
    expect(await Promise.all(pending.splice(0))).toEqual([true])
    expect(navigation.read().locationId).toBe('inserted')
    delete jump.dataset.guolingPageId
    await Promise.resolve()
    jump.click()
    expect(pending).toHaveLength(0)
    jump.dataset.guolingPageId = 'judgment'
    await Promise.resolve()
    jump.click()
    expect(await Promise.all(pending.splice(0))).toEqual([true])
    expect(navigation.read().locationId).toBe('judgment')
    buttons[3]!.click()
    expect(await Promise.all(pending)).toEqual([true])
    await player.ready
    expect(navigation.read().locationId).toBe(first)
    expect(player.runtime.getState('draft')).toBe('')
  } finally {
    projection.dispose(); binder.dispose(); await player.dispose()
    controls.remove(); host.remove()
  }
})
