import { expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { programBookmarkEdit, readProgramBookmarks } from '../../src/renderer/course/programBookmarks'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

it('persists repeated, ordered program references through GLX history and reload without storing the discovered routes', async () => {
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject(), id = project.rootIds[0], source = project.instances[id]
  source.data = { html: '<h2 id="intro">开场</h2><p>正文</p>' }
  source.authoring = { records: { heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'h2', index: 0 }], baseline: '开场' },
    overrides: { text: '引言' } } } }
  const intro = { id: 'id:intro', title: '引言' }, scene = { id: 'scene:window', title: '值班窗' }
  const trial = { id: 'trial:cost', title: '试算' }, recap = { ...intro, title: '回顾' }
  const discovered = { ...scene, route: { steps: ['go'] }, html: '<button>出发</button>', current: true }
  const host = await createV10StoreHost(project)
  const { bridge, first: session } = host
  const instance = () => host.model().project.instances[id]
  try {
    expect(readProgramBookmarks(instance())).toEqual([])
    await bridge.edit([programBookmarkEdit(instance(), [intro, trial, discovered, recap])])
    expect(readProgramBookmarks(instance())).toEqual([intro, trial, scene, recap])
    await bridge.edit([programBookmarkEdit(instance(), [intro, scene, trial, recap])])
    await bridge.edit([programBookmarkEdit(instance(), [])])
    expect(session.read().undoDepth).toBe(3)
    expect(readProgramBookmarks(instance())).toEqual([])
    await bridge.undo(session.documentId)
    expect(await bridge.save(false, undefined, session.documentId)).toBe(true)
    expect(await bridge.close(session.documentId)).toBe(true)
    const { model } = await host.api.open('saved.glx')
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    expect(model.project.instances[id]).toEqual({ ...source,
      authoring: { ...source.authoring, programBookmarks: [intro, scene, trial, recap] } })
  } finally { bridge.dispose() }
})
