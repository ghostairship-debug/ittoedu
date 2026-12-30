import { blocksForPage, blockVisibleForReader, entryPage, pageRequirements, visualFrame, type ProjectData } from '../v2/guolingProject'
import { glxJourney } from '../../shared/workbench/glxJourney'
import { glxVariables } from '../../shared/workbench/glxVariables'
import { glxViewProjection } from '../../shared/workbench/glxViewProjection'
import { glxViewTransition } from '../../shared/workbench/glxViewTransition'
import { usesToc } from '../v2/chapterOperations'
import { escapeHtml, srcdocFragmentClick } from './html'
import { gestureEvidence, readerPlacements } from './placement'
import { progressControl, readerProgress } from './progress'
import { previewRemote, readerPresentation } from './presentation'
import { readerPageDemo } from './pageDemo'
import { programReader } from './programReader'
import { mountTeacher, teacherLabels } from '../../shared/workbench/glxTeacher'
import { mixControl } from './media'
import { lensSource, visibleAtZoom, watchLens, webLens } from '../../shared/workbench/glxLens'

type Deck = ProjectData['deck']

export { usesToc }

// Keep the actual player between applicable pages. Leaving the range holds
// playing items only. A paused or never-started item must not autoplay.
const globalMediaScript = `
  const mediaItems = new Map()
  for (const slot of document.querySelectorAll('[data-shared-media]')) {
    const player = slot.querySelector('video,audio')
    if (player) mediaItems.set(slot.dataset.block, { node:slot.firstElementChild, player, held:false })
  }
  function moveMedia(page) {
    const slots = new Map([...page.querySelectorAll('[data-shared-media]')].map(slot => [slot.dataset.block, slot]))
    for (const [id, item] of mediaItems) {
      const { node, player } = item
      const slot = slots.get(id)
      const playing = !player.paused && !player.ended
      if (!slot || slot.hidden) {
        if (playing) { item.held = true; player.pause() }
        continue
      }
      if (node.parentElement !== slot) {
        if (slot.moveBefore) slot.moveBefore(node, null)
        else slot.append(node)
      }
      if ((playing || item.held) && player.paused && !player.ended) player.play().catch(error => {
        if (error.name === 'NotAllowedError') player.controls = true
      })
      item.held = false
    }
  }`

function contents(deck: Deck) {
  const titles = new Map(deck.pages.map(page => [page.id, page.title]))
  function list(nodes: Deck['toc']): string {
    return '<ol>' + nodes.map(node => {
      const entries = node.pageIds.map(id =>
        `<li><button data-jump="${escapeHtml(id)}">${escapeHtml(titles.get(id)!)}</button></li>`).join('')
      if (!node.chapter) return entries
      return '<li><strong>' + escapeHtml(node.chapter) + '</strong>' +
        (entries ? '<ol>' + entries + '</ol>' : '') + (node.children ? list(node.children) : '') + '</li>'
    }).join('') + '</ol>'
  }
  return '<details id="toc"><summary>目录</summary>' + list(deck.toc) + '</details>'
}

function choices(kind: 'camera' | 'state', label: string, items: { id: string; name: string }[]) {
  return `<details id="${kind}s"><summary>${label}</summary><div>` +
    items.map(item => `<button data-${kind}="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>`).join('') +
    '</div></details>'
}

// Camera order belongs to the canvas. A hidden block cannot be focused, and
// a change of view must not mutate the page's named state to make it visible.
function cameraScript({ cameras, blocks }: ProjectData['canvas'], compact: boolean, showControls: boolean) {
  const targets = cameras.map(({ id, pageId, blockId, viewport: area, sourceIds, initial, seconds, easing, rotation, follow }) => {
    const block = blockId ? blocks.find(b => b.id === blockId) : undefined
    const viewport = follow ? webLens(follow.rect,follow.factor,block) : block?.rotation ? visualFrame(block) : area
    const motion = initial || seconds || rotation || follow ? { initial, seconds, easing, rotation,
      ...(follow && {follow:{selector:follow.selector,factor:follow.factor},source:lensSource(block)}) } : undefined
    return compact ? [id, pageId, blockId, viewport, sourceIds, motion] : { id, pageId, blockId, viewport, sourceIds, motion }
  })
  return `
    const targets = ${JSON.stringify(targets)}
    const cameras = targets.map(target => {
      const ${compact ? '[id, pageId, blockId, viewport, sourceIds, motion]' : '{id, pageId, blockId, viewport, sourceIds, motion}'} = target
      const block = blockId && [...pageFor(pageId).children].find(node => node.dataset.block === blockId)
      return {id, pageId, block, viewport, sourceIds, ...motion}
    })
    let focus
    ${cameras.some(c => c.follow) ? `
    let unsubscribe
    function alignCamera() {
      unsubscribe?.()
      const shot = focus
      if (!shot?.follow) return
      shot.measured = undefined
      const frame = shot.block?.querySelector('iframe[data-view]') ?? active.querySelector(':scope > iframe[data-view]')
      if (!frame || !loaded.has(frame) || !frame.contentDocument) return
      unsubscribe = (${watchLens.toString()})(frame.contentDocument, shot.follow.selector, rect => {
        shot.measured = rect && (${webLens.toString()})(rect,shot.follow.factor,shot.source)
        if (focus === shot) fit()
      })
    }` : ''}
    function adjacent(step) {
      let i = cameras.indexOf(focus)
      do { i += step } while (cameras[i]?.block?.hidden)
      return cameras[i]
    }
    ${showControls ? `const cameraButtons = byId('cameras').querySelectorAll('button')
    function updateCameras() {
      for (const [i, camera] of cameras.entries()) {
        cameraButtons[i].disabled = !!camera.block?.hidden
        cameraButtons[i].setAttribute('aria-pressed', camera === focus)
      }
      byId('previousCamera').disabled = !adjacent(-1)
      byId('nextCamera').disabled = !adjacent(1)
      byId('overview').disabled = !focus
    }` : ''}
    reader.camera = id => {
      const camera = cameras.find(item => item.id === id)
      if (!camera) throw new Error('未知镜头 ' + id)
      if (camera.block?.hidden) throw new Error('当前状态已隐藏镜头目标 ' + id)
      go(camera.pageId, camera)
    }
    function stepCamera(step) {
      const camera = adjacent(step)
      if (camera) go(camera.pageId, camera)
    }
    reader.previousCamera = () => stepCamera(-1)
    reader.nextCamera = () => stepCamera(1)
    ${showControls ? `byId('previousCamera').onclick = reader.previousCamera
    byId('nextCamera').onclick = reader.nextCamera
    byId('overview').onclick = () => go(active.dataset.page, null)` : ''}`
}

function stateScript(project: ProjectData, compact: boolean, showControls: boolean, gated: boolean) {
  const { cameras, states } = project.canvas
  // Only these keys in our private state records are shortened. Neither HTML
  // data attributes nor the public reader API or any author object is renamed.
  const visible = compact ? 'v' : 'visibleBlockIds'
  const first = compact ? 'i' : 'initial'
  const targets = states.map(state => {
    const { id, pageId, initial, sourceIds } = state
    const blocks = blocksForPage(project, pageId)
    const shown = blocks.filter(block => blockVisibleForReader(block, state))
    return { id, pageId, [first]: initial, [visible]: shown.length === blocks.length ? undefined : shown.map(b => b.id), sourceIds }
  })
  return `
    const states = ${JSON.stringify(targets)}
    function show(state) {
      const page = pageFor(state.pageId)
      page.dataset.state = state.id
      for (const block of page.querySelectorAll('[data-block]')) {
        block.hidden = !!state.${visible} && !state.${visible}.includes(block.dataset.block)
      }
    }
    ${showControls ? `const stateButtons = byId('states').querySelectorAll('button')
    function updateStates() {
      for (const [i, state] of states.entries()) {
        stateButtons[i].hidden = state.pageId !== active.dataset.page
        stateButtons[i].setAttribute('aria-pressed', state.id === active.dataset.state)
      }
      byId('states').hidden = !states.some(state => state.pageId === active.dataset.page)
    }` : ''}
    reader.state = id => {
      const state = states.find(s => s.id === id)
      if (!state) throw new Error('未知状态 ' + id)
      ${gated ? 'if (!canVisit(state.pageId)) return false' : ''}
      show(state)
      go(state.pageId${cameras.length ? ', state.pageId !== active.dataset.page ? undefined : focus?.block?.hidden ? null : focus ?? null' : ''})
    }
    states.filter(s => s.${first}).forEach(show)`
}

// A synchronous outlet on a link takes ownership of that click, including
// the browser's default anchor action. A later timer or gesture cannot claim it.
const trackLinkClick = (selectors: string) => `function trackLinkClick(doc) {
  let click
  doc.addEventListener('click', event => {
    click = event.target.closest?.('a[href],area[href]${selectors && ',' + selectors}') ? event : undefined
  }, true)
  return () => { if (click?.eventPhase) click.preventDefault() }
}`

// In the editor each sandbox owns one view. In an exported reader, the
// parent dispatches the same actions on behalf of each authored frame.
function authoredActions({ deck, canvas }: ProjectData, preview = false) {
  const cameras = canvas.cameras.length > 0
  const states = canvas.states.length > 0
  const jump = deck.pages.length > 1 || usesToc(deck) || states
  const scoped = canvas.cameras.some(c => c.sourceIds?.length) || canvas.states.some(s => s.sourceIds?.length)
  const controlId = (kind: 'camera' | 'state', id: string, owner = preview ? 'page' : "frame?.closest('[data-page]').dataset.page") => scoped ?
    `resolveId(${kind}s,${owner},${id})` : id
  // A jump resolves the camera in its destination. The preview's public
  // reader.camera() would resolve the same ID again relative to the caller.
  const jumpCamera = preview ? `send({cameraId${states ? ',when' : ''}},event,{element:target})` : 'reader.camera(cameraId)'
  const selectors = [jump && '[data-jump]', cameras && '[data-camera]', states && '[data-state]'].filter(Boolean).join(',')
  const code = `
      ${scoped ? `function resolveId(items, page, id) {
        if (!page || !id) return id
        return items.find(item => item.pageId === page && item.sourceIds?.includes(id))?.id ?? id
      }` : ''}
      ${selectors ? `function action(event, frame) {
        ${preview ? '' : "if (frame?.closest('[hidden]')) return"}
        const target = event.target.closest('${selectors}')
        if (!target || event.defaultPrevented) return
        ${jump ? `const jump = target.dataset.jump
        if (pageFor(jump)) {
          event.preventDefault()
          ${states ? `let when
          if (target.hasAttribute('data-jump-when')) {
            try { when = JSON.parse(target.dataset.jumpWhen) } catch { return }
            if (!Array.isArray(when)) return
            ${scoped ? `when = when.map(id => ${controlId('state', 'id')})` : ''}
            ${preview ? '' : 'if (!when.includes(active.dataset.state)) return'}
          }` : "if (target.hasAttribute('data-jump-when')) return"}
          ${states ? `const stateId = ${controlId('state', 'target.dataset.state', 'jump')}
          if (states.some(s => s.pageId === jump && s.id === stateId))
            return ${preview ? 'send({stateId,when},event,{element:target})' : 'reader.state(stateId)'}` : ''}
          ${cameras ? `const cameraId = ${controlId('camera', 'target.dataset.camera', 'jump')}
          if (cameras.some(c => c.pageId === jump && c.id === cameraId && !c.block?.hidden))
            return ${jumpCamera}` : ''}
          return ${preview ? `send({pageId:jump${states ? ',when' : ''}},event,{element:target})` : 'go(jump)'}
        }` : ''}
        ${cameras ? `const camera = ${controlId('camera', 'target.dataset.camera')}
        if (cameras.some(c => c.id === camera && !c.block?.hidden)) {
          event.preventDefault(); return ${preview ? 'send({cameraId:camera},event,{element:target})' : 'reader.camera(camera)'}
        }` : ''}
        ${states ? `const state = ${controlId('state', 'target.dataset.state')}
        if (states.some(s => s.id === state)) {
          event.preventDefault(); return ${preview ? 'send({stateId:state},event,{element:target})' : 'reader.state(state)'}
        }` : ''}
      }` : ''}`
  return { code, selectors, scoped, controlId }
}

// The HTML lives across edits and trial pauses. Keep the last *completed*
// step with its click cursor, even when the Office projection loads later.
const previewPpt = `
    const positions = new Map()
    let playing = false
    function playPpt(blockId, step, restore) {
      return new Promise(resolve => {
        const {port1,port2} = new MessageChannel()
        const finish = ok => { clearTimeout(timeout); port1.close(); resolve(ok) }
        const wait = duration => setTimeout(() => finish(false), 2000 + duration)
        let timeout = wait(0)
        port1.onmessage = ({data}) => {
          if (!Number.isFinite(data?.duration)) return finish(data === true)
          clearTimeout(timeout)
          timeout = wait(data.duration)
        }
        parent.postMessage({type:'glx.ppt.step',blockId,step,restore},'*',[port2])
      })
    }
    reader.pptStep = async (id, step) => {
      if (step === 0) {
        if (positions.has(id)) return true
        positions.set(id,0)
        if (!playing) return true
      }
      if (!playing || !await playPpt(id,step,false)) return false
      positions.set(id,step)
      return true
    }
    window.addEventListener('message', event => {
      if (event.source !== parent) return
      const {type,blockId} = event.data ?? {}
      if (type === 'glx.edit.control') {
        if (event.data.playing === playing) return
        playing = event.data.playing
        if (playing) for (const [id,step] of positions) playPpt(id,step,true)
      }
      if (type === 'glx.ppt.ready' && playing && positions.has(blockId))
        playPpt(blockId,positions.get(blockId),true)
    })`

export function previewNavigation(project: ProjectData, pageId?: string) {
  const { deck, canvas } = project
  const { code, selectors, controlId } = authoredActions(project, true)
  const targets = (items: ProjectData['canvas']['states'] | ProjectData['canvas']['cameras']) =>
    JSON.stringify(items.map(({ id, pageId, sourceIds }) => ({ id, pageId, sourceIds })))
  const owner = deck.pages.find(p => p.id === pageId), next = owner?.nextPageId
  const group = owner?.view && deck.pages.filter(p => p.view?.group === owner.view!.group)
  return `(() => {
    let inputEvent, showing
    ${canvas.cameras.some(c => c.follow) ? `
    window.addEventListener?.('message',event => {
      if (event.source !== parent || event.data?.type !== 'glx.edit.follow' || !event.ports[0]) return
      const port = event.ports[0], __name = fn => fn
      const release = (${watchLens.toString()})(document,event.data.selector,rect => port.postMessage(rect))
      port.onmessage = () => { release(); port.close() }
    })` : ''}
    ${previewRemote}
    ${gestureEvidence}
    for (const type of ['click','dblclick','pointerdown','pointerup','keydown','keyup'])
      document.addEventListener(type, event => { inputEvent = event }, true)
    const send = (target, event, site) => {
      if (!event && inputEvent?.eventPhase) event = inputEvent
      parent.postMessage({type:'glx.navigate', ...target, ...gestureEvidence(event, site)}, '*')
    }
    const visibility = visible => {
      if (visible === showing) return
      showing = visible
      window.dispatchEvent(new Event(visible ? 'glx.pageshow' : 'glx.pagehide'))
    }
    window.addEventListener?.('message', event => {
      if (event.source !== parent) return
      ${group ? "if (event.data?.type === 'glx.view.owner' && owners.has(event.data.pageId)) page = event.data.pageId" : ''}
      if (event.data?.type === 'glx.pageshow') visibility(true)
      if (event.data?.type === 'glx.pagehide') visibility(false)
      ${canvas.states.length ? `if (showing && event.data?.type === 'glx.statechange')
        window.dispatchEvent(new CustomEvent('glx.statechange',{ detail:event.data }))` : ''}
    })
    window.addEventListener?.('pagehide', () => { if (showing) visibility(false) })
    window.addEventListener?.('glx.branch', event => {
      const { trigger, branch, reason } = event.detail ?? {}
      if (typeof trigger === 'string' && Number.isInteger(branch))
        parent.postMessage({type:'glx.branch', trigger, branch, reason:typeof reason === 'string' ? reason : undefined}, '*')
    })
    ${trackLinkClick(selectors)}
    const claim = trackLinkClick(document)
    ${group ? 'const owners = new Map(' + JSON.stringify(group.map(p => [p.id, p.nextPageId])) + ')' : ''}
    let page = ${JSON.stringify(pageId)}
    const pages = ${JSON.stringify(deck.pages.map(p => p.id))}
    const pageFor = id => pages.includes(id)
    const go = (pageId, event, site) => { if (pageFor(pageId)) send({pageId},event,site) }
    const reader = window.reader = {go, previous: () => send({step:-1}), next: () => send({step:1}),
      restart: () => send({restart:true}), back: (event, site) => { claim(); send({back:true},event,site) },
      outlet: (id, event, site) => { claim(); send({outlet:id},event,site) }}
    for (const method of ['testVariable','setVariable','readVariable','addVariable','clearVariable']) {
      reader[method] = (...args) => new Promise(resolve => {
        const {port1,port2} = new MessageChannel()
        const stop = value => { clearTimeout(timeout); port1.close(); resolve(value) }
        const timeout = setTimeout(() => stop(false),5000)
        port1.onmessage = event => stop(event.data)
        parent.postMessage({type:'glx.variable',method,args},'*',[port2])
      })
    }
    ${canvas.blocks.some(b => /\.pptx$/i.test(b.path)) ? previewPpt : ''}
    ${group ? 'reader.jump = () => go(owners.get(page))' : next ? `reader.jump = () => go(${JSON.stringify(next)})` : ''}
    ${canvas.cameras.length ? `const cameras = ${targets(canvas.cameras)}
    reader.camera = (id, event, site) => send({cameraId:${controlId('camera', 'id')}},event,site)` : ''}
    ${canvas.states.length ? `const states = ${targets(canvas.states)}
    reader.state = (id, event, site) => send({stateId:${controlId('state', 'id')}},event,site)` : ''}
    ${code}
    ${selectors ? "document.addEventListener('click', action)" : ''}
  })();`
}

export function variableRuntime(deck: Deck, documents: string[]) {
  if (!deck.variables?.length && !deck.pages.some(p => p.requires && pageRequirements(p.requires).some(group => group.variables?.length)) &&
    !documents.some(source => /(?:test|set|read|add|clear)Variable\b/.test(source))) return ''
  return `(${glxVariables.toString()})(${JSON.stringify(deck.variables ?? [])})`
}

/** Emit only the selected controls and their handlers. go() is shared by
 * authored HTML, the chapter drawer, relative turns and fixed destinations. */
export function readerNavigation(project: ProjectData, documents: string[], compact = false, sharedMedia = false,
  loading: 'visit' | 'all' | 'print' = 'visit', progress = false, presentation = false) {
  const { deck, canvas } = project
  const { pages } = deck
  const relative = pages.length > 1
  const entries = pages.flatMap(page => page.view ? [{ id: page.id, ...page.view }] : [])
  const shared = loading !== 'print' && entries.length > 0
  // The imported application controls only its own screens. A foreign page
  // inserted among them still needs a way in and out of that application.
  const mixed = shared && pages.some(page => page.view?.group !== entries[0].group)
  const linear = deck.navigation !== 'authored' || mixed
  const fixed = pages.some(page => page.nextPageId)
  const toc = usesToc(deck)
  const cameras = canvas.cameras.length > 0
  const states = canvas.states.length > 0
  const outlets = pages.some(p => p.outlets?.length) || canvas.blocks.some(b => b.outlets?.length)
  const placements = canvas.blocks.some(b => b.onClick && !b.onClick.disabled)
  const slides = canvas.blocks.filter(b => /\.pptx$/i.test(b.path)).map(b => b.id)
  const transitions = pages.some(p => p.transition?.seconds) || canvas.cameras.some(c => c.seconds)
  // An omitted preference preserves the reader of older projects.
  const showControls = deck.showControls !== false
  // Give a whole-page HTML original its own viewport on request. A placed
  // layer shares the authored coordinate system and must stay registered.
  // The page bar belongs to linear navigation. showControls independently
  // controls the camera and named-state menus, including in linear decks.
  const canReflow = loading !== 'print' && deck.navigation !== 'authored' && relative && pages.map(page =>
    /\.html?$/i.test(page.path) && !blocksForPage(project, page.id).length)
  const reflow = canReflow && canReflow.some(Boolean) && canReflow
  const cameraMenu = cameras && showControls, stateMenu = states && showControls
  const { code, selectors, scoped } = authoredActions(project)
  const present = presentation && loading !== 'print' ? readerPresentation(project) : undefined
  // A saved position and a presentation stop both select their camera only
  // after the original program accepts the turn.
  const onArrival = progress || present?.routes
  const demo = loading !== 'print' ? readerPageDemo(project) : undefined
  const teacher = loading === 'print' ? undefined : deck.teacher
  const mix = loading === 'print' ? '' : mixControl(project)
  const webCamera = loading !== 'print' && canvas.cameras.some(c => c.follow)
  const zoomLayers = loading !== 'print' && canvas.blocks.some(b => b.zoomBand)
  const menus = [toc, cameraMenu, stateMenu, progress, present, present?.routes, mix].filter(Boolean).length
  const buttons = [
    mix,
    toc && contents(deck),
    cameraMenu && '<button id="previousCamera">上一镜</button>',
    cameraMenu && choices('camera', '镜头', canvas.cameras),
    cameraMenu && '<button id="nextCamera">下一镜</button><button id="overview">全景</button>',
    stateMenu && choices('state', '状态', canvas.states),
    progress && progressControl,
    present?.controls,
    demo?.control,
    linear && fixed && '<button id="jump"></button>',
    reflow && '<button id="reflow" title="按屏幕大小查看网页，再点可恢复原画幅">展开网页</button>',
    linear && relative && '<button id="back">上一页</button><button id="next">下一页</button>',
  ].filter(Boolean).join('')
  const gated = loading !== 'print' && pages.some(p => p.requires)
  const variables = variableRuntime(deck, documents)
  const controls = (buttons ? '<nav>' + buttons + '</nav>' : '') +
    (gated || shared ? '<button id="blocked" hidden aria-live="polite" title="点击关闭" style="position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:1000;max-width:90vw;padding:.75em 1.2em;color:white;background:#20354a;border:0;border-radius:10px;font:16px system-ui;cursor:pointer"></button>' : '')
  const styles = (buttons ? 'nav{position:fixed;bottom:8px;right:8px;left:8px;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;pointer-events:none}' +
    'nav>*{pointer-events:auto}nav button' + (menus ? ',summary' : '') +
    '{font:14px system-ui;cursor:pointer;border:1px solid #8391a2;border-radius:6px;padding:5px 9px;background:white;color:#132037;max-width:100%;overflow-wrap:anywhere}' +
    'nav button:disabled{cursor:default;color:#778}' : '') +
    (menus ? 'details>:nth-child(2){position:absolute;bottom:100%;right:0;margin:0 0 6px;max-height:70vh;overflow:auto;background:white;color:#132037;padding:12px;border-radius:8px;box-shadow:0 2px 12px #0003}' +
      'details button:not([hidden]){display:block;margin:4px 0}details button[aria-pressed=true]{background:#132037;color:white}' : '') +
    (reflow ? '@media screen and (orientation:landscape) and (pointer:fine){#reflow:not([aria-pressed=true]){display:none}}' +
      '@media screen{section[data-reflow]{width:100%!important;height:var(--reader-height)!important;transform:none!important}}' : '') +
    (cameras ? 'section[data-camera]{overflow:visible}' : '') + (present?.styles ?? '') +
    // Before fit() scales a new page it can inflate the fixed bar's containing
    // block. Keep its line wrapping tied to the viewport when measuring it.
    (buttons && loading !== 'print' ? '@media screen and (pointer:coarse){' +
      'nav{max-width:calc(100vw - 16px)}nav button,nav summary{box-sizing:border-box;min-width:44px;min-height:44px}' +
      (menus ? 'nav summary{line-height:32px}nav details>:nth-child(2){max-height:min(70vh,calc(100vh - 100% - 46px))}' : '') +
      (present || mix ? 'nav details label{display:flex;align-items:center;gap:6px;min-height:44px;margin:0}' +
        'nav select,nav input[type=range]{min-width:44px;min-height:44px}' : '') +
      '}' + (menus ? '@media screen and (pointer:coarse) and (max-height:420px){nav>button,nav summary{padding-inline:3px}}' : '') : '')

  const entry = pages.indexOf(entryPage(project))
  const runtime = `
    (() => {
      const pages = [...document.querySelectorAll('[data-page]')]
      const __name = value => value
      const byId = id => document.getElementById(id)
      const pageFor = id => pages.find(page => page.dataset.page === id)
      let active, index, visit
      ${variables ? 'const variables = ' + variables : ''}
      const journey = (${glxJourney.toString()})(${variables ? 'variables' : ''})
      ${gated || shared ? `const message = byId('blocked')
      message.onclick = () => message.hidden = true` : ''}
      ${gated ? `const requirements = new Map(${JSON.stringify(pages.filter(p => p.requires).map(p => [p.id,p.requires]))})
      function canVisit(id) {
        const reason = active && id !== active.dataset.page && journey.blocked(requirements.get(id),active.dataset.page)
        message.hidden = !reason
        if (reason) message.textContent = reason + '  ×'
        return !reason
      }` : ''}
      const current = () => ({pageId:active.dataset.page${cameras ? ',cameraId:focus?.id' : ''}${states ? ',stateId:active.dataset.state' : ''}})
      ${transitions ? `const transition = (${glxViewTransition.toString()})
      const transitions = ${JSON.stringify(pages.map(p => p.transition))}
      let moving` : ''}
      ${sharedMedia ? globalMediaScript : ''}
      const mounted = new WeakMap(), loaded = new WeakMap()
      function load(frame) {
        if (!mounted.has(frame)) mounted.set(frame, mount(frame))
        return mounted.get(frame)
      }
      ${shared ? `const programs = (${programReader.toString()})(pages,${JSON.stringify(entries)},load,() => active,
        (id, arrived) => go(id, undefined, false, false, arrived ? 'arrived' : undefined))` : ''}
      ${outlets && shared ? `const pageExits = new Map(${JSON.stringify(pages.filter(p => p.view && p.outlets?.length).map(p => [p.id,p.outlets]))})` : ''}
      // A visit owns the result, not the frame. Superseding a visit releases
      // its callers immediately, but never restarts a partially loaded program.
      function mountPage(page) {
        for (const slot of page.querySelectorAll('template[data-frame]')) {
          ${shared ? "if (slot.parentElement === page && programs.has(page.dataset.page)) continue" : ''}
          slot.replaceWith(slot.content)
        }
        const frames = [...page.querySelectorAll('[data-view]')]${loading === 'print' ? ".filter(frame => !frame.closest('[data-block][hidden]'))" : ''}
        return Promise.all(frames.map(load)).then(results => results.every(Boolean))
      }
      ${slides.length ? `const slides = ${JSON.stringify(slides)}
      const pendingSlides = new Map()
      function startSlides() {
        for (const [target,source] of pendingSlides) {
          if (!loaded.has(target) || source.closest('[hidden]') || target.closest('[hidden]')) continue
          pendingSlides.delete(target)
          target.contentDocument?.getElementById('ppt-steps')?.pptStep?.(0)
        }
      }` : ''}
      ${states ? 'const enteredState = new WeakMap()' : ''}
      function notifyFrame(frame) {
        const visible = !frame.closest('[hidden],[data-band-hidden]')
        const view = frame.contentDocument?.defaultView
        function notify(event) {
          ${progress && variables ? 'if (visit?.restoring) event.glxRestore = true' : ''}
          view?.dispatchEvent(event)
        }
        if (loaded.get(frame) !== visible) {
          loaded.set(frame, visible)
          notify(new Event(visible ? 'glx.pageshow' : 'glx.pagehide'))
        }
        ${states ? `const id = visible && frame.closest('[data-page]').dataset.state
        if (enteredState.get(frame) !== id) {
          enteredState.set(frame,id)
          if (id) notify(new CustomEvent('glx.statechange',{ detail:{id,sourceIds:states.find(s=>s.id===id)?.sourceIds} }))
        }` : ''}
      }
      function visibility(page${shared ? ', retained' : ''}) {
        ${slides.length ? 'if (pendingSlides.size) startSlides()' : ''}
        for (const frame of page.querySelectorAll('[data-view]')) if (${shared ? 'frame !== retained && ' : ''}loaded.has(frame)) notifyFrame(frame)
      }
      ${menus ? `function closeMenus(except) {
        for (const menu of document.querySelectorAll('details[open]')) if (menu !== except) menu.open = false
      }` : ''}
      const projection = (${glxViewProjection.toString()})
      ${reflow ? `
      const expandable = ${JSON.stringify(reflow)}
      const expand = byId('reflow')
      let expanded = false
      expand.onclick = () => {
        expanded = !expanded
        expand.textContent = expanded ? '还原画幅' : '展开网页'
        expand.setAttribute('aria-pressed', expanded)
        fit()
      }` : ''}
      function fit() {
        ${shared ? 'if (!active) return' : ''}
        const {x,y,w,h} = ${cameras ? `focus?.measured ?? focus?.viewport ?? (focus ? {
          x:parseFloat(focus.block.style.left), y:parseFloat(focus.block.style.top),
          w:parseFloat(focus.block.style.width), h:parseFloat(focus.block.style.height)
        } : null) ??` : ''}
          {x:0, y:0, w:parseFloat(active.style.width), h:parseFloat(active.style.height)}
        // On mobile the unscaled page can inflate innerWidth and innerHeight.
        const width = document.documentElement.clientWidth || innerWidth
        let height = document.documentElement.clientHeight || innerHeight
        ${reflow ? `expand.hidden = !expandable[index]${cameras ? ' || !!focus' : ''}` : ''}
        ${buttons ? `const bar = document.querySelector('nav').offsetHeight
        if (bar) height = Math.max(1, height - bar - 16)` : ''}
        ${reflow ? `// Keep the same frame mounted. Restoring the canvas reveals its
        // original inline dimensions and projection, without loading a new page.
        if (active.toggleAttribute('data-reflow', expanded && !expand.hidden))
          active.style.setProperty('--reader-height',height+'px')` : ''}
        const view = projection({x,y,w,h}, {w:width,h:height}${cameras ? ',focus?.rotation' : ''})
        active.style.transform = view.transform
        ${zoomLayers ? `
        const zoom = view.zoom / Math.min(width / parseFloat(active.style.width), height / parseFloat(active.style.height))
        let changed = false
        for (const block of active.querySelectorAll('[data-zoom-band]')) {
          const shown = (${visibleAtZoom.toString()})(JSON.parse(block.dataset.zoomBand),zoom)
          if (shown === block.hasAttribute('data-band-hidden')) {
            block.toggleAttribute('data-band-hidden', !shown)
            block.style.visibility = shown ? '' : 'hidden'
            changed = true
          }
        }
        if (changed) visibility(active)` : ''}
      }
      function go(id, camera, returning = false${shared || onArrival ? ', arrive' : ''}${shared ? ', turn' : ''}) {
        ${loading === 'print' ? 'return false' : ''}
        let page = pageFor(id)
        if (!page) throw new Error('未知页面 ' + id)
        ${gated ? 'if (!returning && !canVisit(id)) return false' : ''}
        visit?.finish(false)
        const next = visit = {}
        next.ready = new Promise(resolve => { next.finish = resolve })
        ${shared ? `message.hidden = true
        const switching = programs.has(id) && turn !== 'arrived'
        const opening = switching && !active && programs.origin(id) === id ? '${deck.entryPageId ? 'entry' : 'program'}' : undefined
        if (switching) {
          if (opening) {
            // Inline startup code can navigate, and needs a visible viewport.
            active = page
            index = pages.indexOf(page)
            page.hidden = false
            fit()
          }
          programs.prepare(page, turn, () => visit === next, opening).catch(() => false).then(position => {
            if (visit !== next) return
            if (position) {
              id = position
              page = pageFor(id)
              return commit()
            }
            message.textContent = '原网页未能进入该页，请先完成当前步骤。 ×'
            message.hidden = false
            if (!active || opening) {
              const first = programs.origin(id)
              if (first && first !== id) return go(first)
              // A single copied scene can require the program's own start.
              // Keep those controls usable without reporting arrival.
              message.textContent = '无法直接进入所选页，请先在原网页中完成前面的步骤。 ×'
              return commit(false)
            }
            next.finish(false)
          })
          return next.ready
        }
        return commit()
        function commit(entered = true) {` : ''}
        ${present?.routes ? 'if (!arrive || returning) endPresentation()' : ''}
        ${onArrival ? `if (arrive) {
          ${progress && variables ? 'next.restoring = returning' : ''}
          camera = arrive()
        }` : ''}
        const pageChanged = ${shared ? '!!opening || ' : ''}active !== page
        ${cameras ? `if (!returning && camera === undefined)
          camera = cameras.find(c => c.pageId === id && c.initial && !c.block?.hidden)` : ''}
        if (active && !returning${shared ? ' && !opening' : ''}) journey.move(current(), {pageId:id${cameras ? ',cameraId:camera?.id' : ''}})
        ${transitions ? `const from = active?.style.transform
        moving?.cancel()` : ''}
        ${placements ? 'if (active) player.cancelPlacementClicks(active)' : ''}
        if (active && active !== page) {
          active.hidden = true
          visibility(active${shared ? ', programs.frame(page)' : ''})
          ${cameras ? 'delete active.dataset.camera' : ''}
        }
        ${shared ? 'page = programs.activate(page)' : ''}
        active = page
        ${gated ? 'if (page.dataset.state) journey.visited.add(page.dataset.state)' : ''}
        index = pages.indexOf(page)
        ${demo ? 'pageDemo(index, pageChanged)' : ''}
        page.hidden = false
        ${teacher ? `teacher.show(id${present?.routes ? `,order && {
          previous: byId('present-prev').disabled, next: byId('present-next').disabled,
          skip: byId('present-skip').disabled, replay: byId('present-start').disabled,
        }` : ''})` : ''}
        ${sharedMedia ? 'moveMedia(page)' : ''}
        ${cameras ? `focus = camera
          if (focus) active.dataset.camera = focus.id
          else delete active.dataset.camera` : ''}
        ${cameraMenu ? 'updateCameras()' : ''}
        ${webCamera ? 'alignCamera()' : ''}
        ${stateMenu ? 'updateStates()' : ''}
        ${menus ? 'closeMenus()' : ''}
        ${linear && relative ? `byId('back').disabled = index === 0
          byId('next').disabled = index === pages.length - 1` : ''}
        ${linear && fixed ? `byId('jump').hidden = !destinations[index]
          byId('jump').textContent = destinations[index] ? '跳至 ' + destinations[index].title : ''` : ''}
        fit()
        ${transitions ? 'moving = transition(page, { from, camera, transition:transitions[index], pageChanged })' : ''}
        mountPage(page).then(ok => {
          if (visit !== next) return
          visibility(page)
          ${progress && variables ? 'next.restoring = false' : ''}
          next.finish(ok && visit === next${shared ? ' && entered' : ''})
        })
        return next.ready
        ${shared ? '}' : ''}
      }
      const reader = window.reader = {go:id => go(id), ready: () => visit.ready, restart: () => location.reload(), outlet() {}}
      ${variables ? 'Object.assign(reader,variables.api)' : ''}
      reader.back = () => {
        const visit = journey.back(current(), () => true${gated ? ',item => canVisit(item.pageId)' : ''})
        if (!visit) return false
        ${states ? 'if (visit.stateId) show(states.find(s => s.id === visit.stateId))' : ''}
        ${shared ? 'const previous = active, outcome =' : ''} go(visit.pageId, ${cameras ? 'cameras.find(c => c.id === visit.cameraId && !c.block?.hidden)' : 'undefined'}, true)
        ${shared ? 'Promise.resolve(outcome).then(ok => { if (!ok && previous === active) journey.move(visit,current()) })' : ''}
        return true
      }
      ${relative ? `reader.previous = () => { if (index) return go(pages[index - 1].dataset.page${shared ? ', undefined, false, false, -1' : ''}) }
        reader.next = () => { if (pages[index + 1]) return go(pages[index + 1].dataset.page${shared ? ', undefined, false, false, 1' : ''}) }` : ''}
      ${linear && relative ? `byId('back').onclick = reader.previous
        byId('next').onclick = reader.next` : ''}
      ${fixed ? `const destinations = ${JSON.stringify(pages.map(page => page.nextPageId && {
        id: page.nextPageId, title: linear ? pages.find(p => p.id === page.nextPageId)!.title : undefined,
      }))}
        reader.jump = () => { if (destinations[index]) go(destinations[index].id) }` : ''}
      ${linear && fixed ? "byId('jump').onclick = reader.jump" : ''}
      ${cameras ? cameraScript(canvas, compact, showControls) : ''}
      ${states ? stateScript(project, compact, showControls, gated) : ''}
      ${code}
      ${menus && selectors ? "document.querySelector('nav').addEventListener('click', action)" : ''}
      ${menus > 1 ? `for (const item of document.querySelectorAll('summary')) {
        item.onclick = () => closeMenus(item.parentElement)
      }` : ''}
      ${outlets || placements ? `function goToTarget(target) {
        if (target.disabled) return
        if (target.back) return reader.back()
        ${states ? 'if (target.stateId) return reader.state(target.stateId)' : ''}
        ${cameras ? `if (target.cameraId) {
          const camera = cameras.find(c => c.id === target.cameraId)
          if (camera && !camera.block?.hidden) go(camera.pageId, camera)
          return
        }` : ''}
        go(target.pageId)
      }` : ''}
      ${canvas.blocks.some(b => b.outlets?.some(o => o.id.startsWith('svg:'))) ? `
        for (const button of document.querySelectorAll('[data-svg-outlet]'))
          button.addEventListener('click', () => goToTarget(JSON.parse(button.dataset.svgOutlet)))` : ''}
      ${placements ? readerPlacements(canvas.blocks.some(b => b.onClick?.trigger && !b.onClick.disabled)) : ''}
      ${trackLinkClick(selectors)}
      function mount(frame) {
        ${outlets ? `const exits = JSON.parse(frame.dataset.outlets || '[]')` : ''}
        let claim
        frame.reader = { ...reader,
          back: () => { claim?.(); return reader.back() },
          ${scoped && cameras ? "camera: id => reader.camera(resolveId(cameras,frame.closest('[data-page]').dataset.page,id))," : ''}
          ${scoped && states ? "state: id => reader.state(resolveId(states,frame.closest('[data-page]').dataset.page,id))," : ''}
          ${outlets ? `outlet: id => {
            if (frame.closest('[hidden]')) return
            const target = ${shared ? `(frame.parentElement?.matches('[data-page]') && programs.has(frame.parentElement.dataset.page)
              ? pageExits.get(frame.parentElement.dataset.page) ?? [] : exits)` : 'exits'}.find(o => o.id === id)
            if (!target) return
            claim?.()
            goToTarget(target)
          }` : ''}
        }
        for (const [key, run] of Object.entries(frame.reader)) frame.reader[key] = (...args) => {
          if (!frame.closest('[hidden]')) return run(...args)
        }
        ${slides.length ? `frame.reader.pptStep = async (id,step) => {
          if (!slides.includes(id)) return false
          const page = frame.closest('[data-page]')
          const target = [...page.children].find(n => n.dataset.block === id)?.querySelector('iframe[data-view]')
          if (!target) return false
          if (step === 0) {
            pendingSlides.set(target,frame)
            startSlides()
            return true
          }
          if (page !== active || frame.closest('[hidden]') || target.closest('[hidden]')) return false
          const turn = visit
          // A click already reached its source. Wait only for the slide,
          // or cancellation, even if other assets on this page are slow.
          if (!await Promise.race([mounted.get(target), turn.ready]) ||
              turn !== visit || frame.closest('[hidden]') || target.closest('[hidden]')) return false
          const ok = await target.contentDocument?.getElementById('ppt-steps')?.pptStep?.(step)
          return turn === visit && ok === true
        }` : ''}
        // Bind at parse time. Native clicks (in particular media play)
        // cannot be replayed after an unrelated image finishes loading.
        let attached
        frame.attachReader = doc => {
          if (attached === doc) return
          attached = doc
          claim = trackLinkClick(doc)
          ${present ? 'bindRemote(doc,frame)' : ''}
          ${selectors ? "doc.addEventListener('click', event => action(event,frame))" : ''}
          ${placements ? `const block = frame.closest('[data-placement]')
          if (block) bindPlacement(block,doc)` : ''}
          if (doc.URL.split('#')[0] === 'about:srcdoc') doc.defaultView.addEventListener('click', ${srcdocFragmentClick})
        }
        let finish
        const ready = new Promise(resolve => { finish = resolve })
        frame.onload = () => {
          const doc = frame.contentDocument
          if (!doc) return finish(false)
          if (doc.URL === 'about:blank' && !loaded.has(frame)) return
          frame.attachReader(doc)
          const first = !loaded.has(frame)
          loaded.set(frame, undefined)
          ${webCamera ? "if (focus?.follow && frame.closest('[data-page]') === active && frame.closest('[data-block]') === (focus.block || null)) alignCamera()" : ''}
          ${slides.length ? 'if (pendingSlides.has(frame)) startSlides()' : ''}
          ${loading === 'print' ? '' : "if (!first || frame.closest('[hidden]')) notifyFrame(frame)"}
          finish(true)
        }
        frame.srcdoc = views[frame.dataset.view]
        return ready
      }
      ${loading === 'print' ? entries.length ? `
        const printEntries = new Map(${JSON.stringify(entries)}.map(e => [e.id,e]))
        reader.prepareSheet = async id => {
          const page = pageFor(id)
          if (!await mountPage(page)) return false
          const entry = printEntries.get(id)
          if (!entry) return true
          const frame = page.querySelector(':scope > iframe[data-view]')
          return frame?.contentWindow?.[Symbol.for('guoling.pages')]?.show(entry.index,entry.key) ?? false
        }` : `reader.prepareSheet = id => mountPage(pageFor(id))` : `
      ${present?.runtime ?? ''}
      ${demo?.script ?? ''}
      ${teacher ? `const teacher = (${mountTeacher.toString()})(document.body,${JSON.stringify(teacher)},
        ${JSON.stringify(pages.map(({id,title})=>({id,title})))},${JSON.stringify(teacherLabels)},(key,target) => {
          ${present?.routes ? `if (order) {
            if (key === 'previous' || key === 'next') return turn(key === 'previous' ? -1 : 1)
            if (key === 'replay') return present(pageEdge(-1)+1)
            if (key === 'skip') return turn(1,true)
          }` : ''}
          if (key === 'previous') return reader.previous?.()
          if (key === 'next') return reader.next?.()
          go(target ?? pages[${entry}].dataset.page)
        })` : ''}
      ${progress ? readerProgress(project, states, cameras, !!variables) : ''}
      go(pages[${entry}].dataset.page)
      ${loading === 'all' ? `for (const page of pages) if (page !== active) {
        ${shared ? 'if (programs.has(page.dataset.page) && !programs.frame(page)) programs.activate(page)' : ''}
        mountPage(page)
      }` : ''}
      addEventListener('resize', fit)
      ${buttons ? "if (window.ResizeObserver) new ResizeObserver(fit).observe(document.querySelector('nav'))" : ''}`}
    })()`
  return { controls, styles, runtime }
}
