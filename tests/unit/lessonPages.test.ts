import { afterEach, expect, it, vi } from 'vitest'
import type { WebData } from '../../src/components/web/data'
import { connectLessonPages, lessonProjection } from '../../src/components/web/lessonPages'
import { createLessonProject } from '../../src/core/course/createLessonProject'
import { ComponentNavigationOwner } from '../../src/renderer/components/ComponentNavigationOwner'

afterEach(() => vi.unstubAllGlobals())

function setup() {
  const project = createLessonProject('<!doctype html>', {
    title: 'Navigation', show: true, go: true, shared: true,
    items: ['one', 'two', 'three'].map((id, index) => ({ id, name: id, visible: index === 0 })),
  })!
  const [a, b, c] = project.rootIds
  project.rootIds = [a, c, b]
  const commits: string[] = []
  let current = a, interactive = true
  const navigation = new ComponentNavigationOwner({
    project: () => project, surfaceId: () => current, interactive: () => interactive,
    select(id, _, commit) { current = id; commits.push(id); commit?.() },
  })
  const mapping = lessonProjection(project)!
  return { a, b, c, project, mapping, navigation, port: navigation.forInstance(mapping.id), commits, pause() { interactive = false } }
}

it('asks before committing, preserves the refusal prompt, and leaves paused editing unconditional', async () => {
  const { navigation, port, mapping, pause, commits, c } = setup()
  const original = vi.fn(() => false)
  const script = { show: vi.fn(), go: original }
  vi.stubGlobal('lesson', script)
  const mounted = connectLessonPages(mapping, port)
  const off = port.attachLesson!(mounted)
  try {
    const onCommit = vi.fn()
    expect(await navigation.editorPort().execute({ type: 'scene.go', sceneId: c }, undefined, onCommit)).toBe(false)
    expect(commits).toEqual([])
    expect(onCommit).not.toHaveBeenCalled()
    expect(script.show).not.toHaveBeenCalled()
    pause()
    expect(await navigation.editorPort().execute({ type: 'scene.go', sceneId: c })).toBe(true)
    expect(script.show).toHaveBeenCalledWith('three')
    expect(original).toHaveBeenCalledTimes(1)
  } finally { off(); mounted.dispose(); navigation.dispose() }
})

it('separates teaching steps from reordered cards and never replays an authored go', async () => {
  const { navigation, port, mapping, commits, a, b, c } = setup()
  const original = vi.fn()
  const script = { show: vi.fn(), go: original }
  vi.stubGlobal('lesson', script)
  const mounted = connectLessonPages(mapping, port)
  const off = port.attachLesson!(mounted)
  try {
    await navigation.execute({ type: 'step.next' })
    expect(navigation.canExecute({ type: 'scene.next' })).toBe(false)
    expect(navigation.canExecute({ type: 'step.next' })).toBe(true)
    await navigation.execute({ type: 'scene.previous' })
    await navigation.execute({ type: 'step.previous' })
    await navigation.execute({ type: 'step.previous' })
    script.go('next')
    await vi.waitFor(() => expect(commits).toEqual([b, c, b, a, c]))
    expect(original.mock.calls.flat()).toEqual(['#two', '#three', '#two', '#one', '#three'])
  } finally { off(); mounted.dispose(); navigation.dispose() }
})

it('follows the teacher’s card order in steps and complete directories without changing their click actions', async () => {
  const { navigation, port, mapping, project, commits, a, b, c } = setup()
  const authored = (project.instances[mapping.id].data as WebData).lessonPages!
  authored.followCards = true
  const menu = document.createElement('nav')
  const row = '<button data-go="#one"><span>01</span>A</button><i></i><button data-go="#two"><span>02</span>B</button><i></i><button data-go="#three"><span>03</span>C</button>'
  menu.innerHTML = row
  const repeated = document.createElement('nav')
  repeated.innerHTML = row.replace('#three', '#two')
  document.body.append(menu, repeated)
  const second = menu.querySelectorAll('button')[1]
  const original = vi.fn()
  const script = { show: vi.fn(), go: original }
  second.addEventListener('click', () => script.go(second.dataset.go))
  vi.stubGlobal('lesson', script)
  const mounted = connectLessonPages(authored, port)
  const off = port.attachLesson!(mounted)
  try {
    expect(menu.textContent).toBe('01A02C03B')
    expect(menu.lastChild).toBe(second)
    expect(repeated.textContent).toBe('01A02B03C')
    await navigation.execute({ type: 'step.next' })
    second.click()
    await vi.waitFor(() => expect(commits).toEqual([c, b]))
    expect(original.mock.calls.flat()).toEqual(['#three', '#two'])
    expect(navigation.read().lessonOrder).toEqual([a, c, b])
    menu.innerHTML = row
    await Promise.resolve()
    expect(menu.textContent).toBe('01A02C03B')
    project.rootIds = [a, b, c]
    navigation.changed()
    expect(menu.textContent).toBe('01A02B03C')
    project.rootIds = [a, c, b]
    navigation.changed()
    expect(menu.textContent).toBe('01A02C03B')
    authored.followCards = false
    mounted.setFollowCards(false)
    expect(navigation.read().lessonOrder).toEqual([a, b, c])
    expect(menu.textContent).toBe('01A02B03C')
  } finally { off(); mounted.dispose(); navigation.dispose(); menu.remove(); repeated.remove() }
})

it('returns to the last committed source across a refusal and forgets it on reset', async () => {
  const { navigation, port, mapping, commits, a, b } = setup()
  const script = { show: vi.fn(), go: vi.fn((to: string) => to !== '#three') }
  vi.stubGlobal('lesson', script)
  const mounted = connectLessonPages(mapping, port)
  const off = port.attachLesson!(mounted)
  try {
    await navigation.execute({ type: 'scene.go', sceneId: b })
    expect(script.go('#three')).toBe(false)
    script.go('glx:return')
    await vi.waitFor(() => expect(commits).toEqual([b, a]))
    script.go('reset')
    expect(script.go('glx:return')).toBe(false)
    expect(commits).toEqual([b, a])
  } finally { off(); mounted.dispose(); navigation.dispose() }
})

it('discards late renders and cancels an unsettled move when a student immediately returns', async () => {
  const { navigation, port, mapping, commits, a } = setup()
  let screen = 'one', resume!: () => void
  const show = (id: string) => { screen = id }
  const delayed = new Promise<void>(resolve => { resume = resolve })
  const script = { show, go: vi.fn((to: string) => to === '#three' ? delayed.then(() => show('three')) : show(to.slice(1))) }
  vi.stubGlobal('lesson', script)
  const mounted = connectLessonPages(mapping, port)
  const off = port.attachLesson!(mounted)
  try {
    const late = script.go('#three')
    script.go('#two')
    script.go('#one')
    resume()
    await late
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(screen).toBe('one')
    expect(navigation.readLocation()).toBe(a)
    expect(commits).toEqual([])
  } finally { off(); mounted.dispose(); navigation.dispose() }
})

it('keeps a teacher selection when a delayed student action finishes', async () => {
  const { navigation, port, mapping, pause, b } = setup()
  let screen = 'one', resume!: () => void
  const show = (id: string) => { screen = id }
  const script = { show, go: (to: string) => new Promise<void>(resolve => { resume = () => { show(to.slice(1)); resolve() } }) }
  vi.stubGlobal('lesson', script)
  const mounted = connectLessonPages(mapping, port)
  try {
    const late = script.go('#three')
    pause()
    await navigation.editorPort().execute({ type: 'scene.go', sceneId: b })
    resume()
    await late
    expect(screen).toBe('two')
    expect(navigation.readLocation()).toBe(b)
  } finally { mounted.dispose(); navigation.dispose() }
})

it('releases an interrupted toolbar request without waiting for the document', async () => {
  const { navigation, port, commits, b } = setup()
  let resume!: (result: boolean) => void
  const answer = new Promise<boolean>(resolve => { resume = resolve })
  const restore = vi.fn()
  const off = port.attachLesson!({ beforeSelect: () => answer, restore })
  try {
    const waiting = navigation.editorPort().execute({ type: 'step.next' })
    navigation.cancel()
    expect(await waiting).toBe(false)
    resume(true)
    await answer
    expect(restore).toHaveBeenCalledWith(b)
    expect(commits).toEqual([])
  } finally { off(); navigation.dispose() }
})
