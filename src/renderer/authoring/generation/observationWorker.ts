import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { backgroundForPage, blocksForPage, blockVisibleForReader, initialCamera, type ProjectData } from '../../../core/v2/guolingProject'
import type { GlxObservationInput } from '../../../shared/workbench/viewObservation'
import { cancelPlacementClicks, listenPlacementGestures, runPlacementClick } from '../../../shared/workbench/glxPlacementAction'
import { GlxSurface } from '../../glx/GlxSurface'
import { createGlxHistory } from '../../glx/glxNavigation'

export type ObservationWorkerInput = GlxObservationInput
export interface ObservationWorkerResult {
  locationId: string
  stateId: string | null
  structure: string[]
  diagnostics: string[]
}

function mount(input: ObservationWorkerInput) {
  const { manifest, deck, canvas } = input
  const project: ProjectData = { manifest, deck, canvas, files: {}, bindings: { links: [] } }
  const container = document.createElement('div')
  container.id = 'observation-root'
  document.body.replaceChildren(container)
  // A task can switch back to an experiment after reading another page. Keep
  // only visited pages alive, each with its own form values and script realm.
  const visits = new Map<string, { wrapper: HTMLDivElement; root: ReturnType<typeof createRoot>; loaded: Set<string> }>()
  const diagnostics: string[] = []
  const history = createGlxHistory(deck.variables)
  let stopGestures: (() => void) | undefined
  const showing = new WeakMap<HTMLIFrameElement, boolean>()
  const entered = new WeakMap<HTMLIFrameElement, string>()
  function visibility(frame: HTMLIFrameElement) {
    const visible = !frame.closest('[hidden]')
    if (showing.get(frame) !== visible) {
      showing.set(frame, visible)
      frame.contentWindow?.postMessage({ type: visible ? 'glx.pageshow' : 'glx.pagehide' }, '*')
      frame.contentWindow?.postMessage({ type: 'glx.media.control', playing: visible }, '*')
    }
    if (!visible || !state) entered.delete(frame)
    else if (entered.get(frame) !== state.id) {
      entered.set(frame,state.id)
      frame.contentWindow?.postMessage({ type:'glx.statechange', id:state.id, sourceIds:state.sourceIds }, '*')
    }
  }
  let active: ProjectData['deck']['pages'][number] | undefined
  let state: ProjectData['canvas']['states'][number] | undefined
  let cameraId: string | undefined
  let viewport = input.viewport
  let pending = Promise.resolve()
  let complete: (() => void) | undefined

  function show(id: string, stateId?: string | null, camera?: string) {
    stopGestures?.()
    cancelPlacementClicks(container)
    const page = deck.pages.find(p => p.id === id)
    if (!page) throw new Error('找不到工程页面')
    const nextState = canvas.states.find(s => s.pageId === id && (stateId === undefined ? s.initial : s.id === stateId))
    if (stateId && !nextState) throw new Error('找不到工程页面状态')
    let visit = visits.get(id)
    if (!visit) {
      const wrapper = document.createElement('div')
      wrapper.dataset.observationPage = id
      wrapper.style.height = '100%'
      container.append(wrapper)
      visit = { wrapper, root: createRoot(wrapper), loaded: new Set() }
      visits.set(id, visit)
    }
    const { root, loaded } = visit
    const frames = input.frames.filter(f => f.pageId === id)
    const image = backgroundForPage(project, page, nextState).image
    const backgroundUrl = image ? input.backgroundUrls?.[image] : undefined
    if (active !== page || state !== nextState) {
      complete?.()
      pending = loaded.size === frames.length ? Promise.resolve() : new Promise<void>(resolve => { complete = resolve })
      if (backgroundUrl) {
        const background = new Image()
        background.src = backgroundUrl
        const decoded = background.decode().catch(() => {
          if (active === page) diagnostics.push('无法显示页面背景图：' + image)
        })
        pending = Promise.all([pending, decoded]).then(() => undefined)
      }
      for (const [pageId, { wrapper }] of visits) wrapper.hidden = pageId !== id
      diagnostics.length = 0
    }
    active = page
    state = nextState
    cameraId = camera ?? initialCamera(project, id, state ?? null)?.id
    const size = viewport ?? page
    Object.assign(container.style, { width: size.width + 'px', height: size.height + 'px' })
    // A layout comparison measures responsive source at two explicit viewport sizes.
    // A normal observation always preserves the actual authored page dimensions.
    const display = input.responsive ? { ...project, deck: { ...deck, pages: [{ ...page, width: size.width, height: size.height }] } } : project
    flushSync(() => root.render(createElement(GlxSurface, {
      project: display, pageId: id, backgroundUrl, selected: [], stateId: state?.id ?? null, cameraId, preview: true,
      onSelect() {}, async onEdit() {}, onOpen() {}, onError: message => diagnostics.push(message),
      renderFile(path: string, blockId?: string) {
        const frame = frames.find(f => f.blockId === blockId)
        if (!frame) throw new Error('预览原件缺失：' + path)
        return createElement('iframe', { title: path, key: frame.url, sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
          src: frame.url, onLoad: event => {
            loaded.add(frame.url)
            visibility(event.currentTarget as HTMLIFrameElement)
            if (active?.id === id && loaded.size === frames.length) complete?.()
          } })
      },
    })))
    stopGestures = listenPlacementGestures(visit.wrapper, blocksForPage(project, id), navigate)
    for (const { wrapper, loaded } of visits.values()) {
      for (const frame of wrapper.querySelectorAll('iframe')) if (loaded.has(frame.src)) visibility(frame)
    }
  }

  function navigate(event: MessageEvent) {
    if (!['glx.navigate','glx.variable'].includes(event.data?.type) || !active) return
    const source = Array.from(container.querySelectorAll('iframe')).find(f => f.contentWindow === event.source)
    if (!source || source.closest('[hidden]')) return
    if (event.data.type === 'glx.variable') return history.variable(event)
    const holder = source.closest<HTMLElement>('[data-block-id]')
    const blockId = holder?.dataset.blockId
    const deliver = (command: Parameters<typeof history.resolve>[4]) => {
      if (!active) return
      const target = history.resolve(project, active.id, state?.id ?? null, cameraId, command, blockId, message => diagnostics.push(message))
      if (!target) return
      if (target.restart) clearVisits()
      show(target.pageId, target.stateId ?? (target.reset ? undefined : state?.id ?? null),
        target.cameraId ?? (target.reset ? undefined : cameraId))
    }
    if (event.data.placement === true) {
      const block = blocksForPage(project, active.id).find(b => b.id === blockId)
      if (holder && block?.onClick) runPlacementClick(holder, block.onClick, deliver)
    } else deliver(event.data)
  }
  window.addEventListener('message', navigate)
  async function read(): Promise<ObservationWorkerResult> {
    // A button can navigate between the trusted click and the next DOM sample.
    let waiting: Promise<void>
    do { waiting = pending; await waiting } while (waiting !== pending)
    if (!active) throw new Error('预览窗口已关闭')
    const locationId = active.id
    const visible = blocksForPage(project, locationId).filter(b => blockVisibleForReader(b, state))
    const camera = canvas.cameras.find(c => c.id === cameraId)
    return { locationId, stateId: state?.id ?? null, diagnostics: [...diagnostics],
      structure: [active.title, active.path, ...state ? [state.name] : [], ...camera ? [camera.name] : [], ...visible.map(b => b.path)] }
  }
  function clearVisits() {
    stopGestures?.()
    history.clear()
    cancelPlacementClicks(container)
    active = undefined
    complete?.()
    for (const { root } of visits.values()) root.unmount()
    visits.clear()
    container.replaceChildren()
  }
  function dispose() {
    window.removeEventListener('message', navigate)
    clearVisits()
    container.remove()
  }
  return {
    read, dispose,
    select(id: string, stateId?: string | null, size?: ObservationWorkerInput['viewport']) {
      viewport = size
      show(id, stateId)
      return read()
    },
  }
}

let current: ReturnType<typeof mount> | undefined
export async function renderObservationSnapshot(input: ObservationWorkerInput): Promise<ObservationWorkerResult> {
  current?.dispose()
  const owner = current = mount(input)
  try { return await owner.select(input.locationId, input.stateId, input.viewport) }
  catch (error) {
    if (owner === current) { owner.dispose(); current = undefined }
    throw error
  }
}

Object.defineProperty(window, '__COURSEWARE_OBSERVATION_RUN__', {
  value: async (payloadUrl: string) => {
    const response = await fetch(payloadUrl, { credentials: 'omit', cache: 'no-store' })
    if (!response.ok) throw new Error(`观察内容读取失败（${response.status}）`)
    return renderObservationSnapshot(await response.json())
  },
})
Object.defineProperty(window, '__COURSEWARE_OBSERVATION_READ__', { value: () => current?.read() })
Object.defineProperty(window, '__COURSEWARE_OBSERVATION_SELECT__', { value: (id: string, state: string | null,
  viewport: ObservationWorkerInput['viewport']) => current?.select(id, state, viewport) })
