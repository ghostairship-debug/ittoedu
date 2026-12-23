import { blocksForPage, blockVisibleForReader, entryPage, visualFrame, type ProjectData } from '../v2/guolingProject'
import { glxJourney } from '../../shared/workbench/glxJourney'
import { glxViewProjection } from '../../shared/workbench/glxViewProjection'
import { glxViewTransition } from '../../shared/workbench/glxViewTransition'
import { usesToc } from '../v2/chapterOperations'
import { escapeHtml, srcdocFragmentClick } from './html'
import { gestureEvidence, readerPlacements } from './placement'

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
      if ((playing || item.held) && player.paused && !player.ended) player.play().catch(() => {})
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
  const targets = cameras.map(({ id, pageId, blockId, viewport: area, sourceIds, initial, seconds, easing, rotation }) => {
    const block = blockId ? blocks.find(b => b.id === blockId) : undefined
    const viewport = block?.rotation ? visualFrame(block) : area
    const motion = initial || seconds || rotation ? { initial, seconds, easing, rotation } : undefined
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

function stateScript(project: ProjectData, compact: boolean, showControls: boolean) {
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
  const next = deck.pages.find(p => p.id === pageId)?.nextPageId
  return `(() => {
    let inputEvent, showing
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
      if (event.data?.type === 'glx.pageshow') visibility(true)
      if (event.data?.type === 'glx.pagehide') visibility(false)
    })
    window.addEventListener?.('pagehide', () => { if (showing) visibility(false) })
    window.addEventListener?.('glx.branch', event => {
      const { trigger, branch, reason } = event.detail ?? {}
      if (typeof trigger === 'string' && Number.isInteger(branch))
        parent.postMessage({type:'glx.branch', trigger, branch, reason:typeof reason === 'string' ? reason : undefined}, '*')
    })
    ${trackLinkClick(selectors)}
    const claim = trackLinkClick(document)
    const page = ${JSON.stringify(pageId)}, pages = ${JSON.stringify(deck.pages.map(p => p.id))}
    const pageFor = id => pages.includes(id)
    const go = (pageId, event, site) => { if (pageFor(pageId)) send({pageId},event,site) }
    const reader = window.reader = {go, previous: () => send({step:-1}), next: () => send({step:1}),
      restart: () => send({restart:true}), back: (event, site) => { claim(); send({back:true},event,site) },
      outlet: (id, event, site) => { claim(); send({outlet:id},event,site) }}
    ${canvas.blocks.some(b => /\.pptx$/i.test(b.path)) ? previewPpt : ''}
    ${next ? `reader.jump = () => go(${JSON.stringify(next)})` : ''}
    ${canvas.cameras.length ? `const cameras = ${targets(canvas.cameras)}
    reader.camera = (id, event, site) => send({cameraId:${controlId('camera', 'id')}},event,site)` : ''}
    ${canvas.states.length ? `const states = ${targets(canvas.states)}
    reader.state = id => send({stateId:${controlId('state', 'id')}})` : ''}
    ${code}
    ${selectors ? "document.addEventListener('click', action)" : ''}
  })();`
}

/** Emit only the selected controls and their handlers. go() is shared by
 * authored HTML, the chapter drawer, relative turns and fixed destinations. */
export function readerNavigation(project: ProjectData, documents: string[], compact = false, sharedMedia = false) {
  const { deck, canvas } = project
  const { pages } = deck
  const relative = pages.length > 1
  const linear = deck.navigation !== 'authored'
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
  const cameraMenu = cameras && showControls, stateMenu = states && showControls
  const { code, selectors, scoped } = authoredActions(project)
  const menus = [toc, cameraMenu, stateMenu].filter(Boolean).length
  const buttons = [
    toc && contents(deck),
    cameraMenu && '<button id="previousCamera">上一镜</button>',
    cameraMenu && choices('camera', '镜头', canvas.cameras),
    cameraMenu && '<button id="nextCamera">下一镜</button><button id="overview">全景</button>',
    stateMenu && choices('state', '状态', canvas.states),
    linear && fixed && '<button id="jump"></button>',
    linear && relative && '<button id="back">上一页</button><button id="next">下一页</button>',
  ].filter(Boolean).join('')
  const controls = buttons ? '<nav>' + buttons + '</nav>' : ''
  const styles = (buttons ? 'nav{position:fixed;bottom:8px;right:8px;left:8px;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;pointer-events:none}' +
    'nav>*{pointer-events:auto}nav button' + (menus ? ',summary' : '') +
    '{font:14px system-ui;cursor:pointer;border:1px solid #8391a2;border-radius:6px;padding:5px 9px;background:white;color:#132037;max-width:100%;overflow-wrap:anywhere}' +
    'nav button:disabled{cursor:default;color:#778}' : '') +
    (menus ? 'details>:nth-child(2){position:absolute;bottom:100%;right:0;margin:0 0 6px;max-height:70vh;overflow:auto;background:white;color:#132037;padding:12px;border-radius:8px;box-shadow:0 2px 12px #0003}' +
      'details button:not([hidden]){display:block;margin:4px 0}details button[aria-pressed=true]{background:#132037;color:white}' : '') +
    (cameras ? 'section[data-camera]{overflow:visible}' : '')

  const entry = pages.indexOf(entryPage(project))
  const runtime = `
    (() => {
      const pages = [...document.querySelectorAll('[data-page]')], views = ${JSON.stringify(documents)}
      const byId = id => document.getElementById(id)
      const pageFor = id => pages.find(page => page.dataset.page === id)
      let active, index
      const journey = (${glxJourney.toString()})()
      const current = () => ({pageId:active.dataset.page${cameras ? ',cameraId:focus?.id' : ''}${states ? ',stateId:active.dataset.state' : ''}})
      ${transitions ? `const transition = (${glxViewTransition.toString()})
      const transitions = ${JSON.stringify(pages.map(p => p.transition))}
      let moving` : ''}
      ${sharedMedia ? globalMediaScript : ''}
      const loaded = new WeakMap()
      ${slides.length ? `const slides = ${JSON.stringify(slides)}
      const pendingSlides = new Map()
      function startSlides() {
        for (const [target,source] of pendingSlides) {
          if (!loaded.get(source) || !loaded.get(target)) continue
          pendingSlides.delete(target)
          target.contentDocument?.getElementById('ppt-steps')?.pptStep?.(0)
        }
      }` : ''}
      function notifyFrame(frame) {
        const visible = !frame.closest('[hidden]')
        if (loaded.get(frame) === visible) return
        loaded.set(frame, visible)
        ${slides.length ? 'if (visible && pendingSlides.size) startSlides()' : ''}
        frame.contentDocument?.defaultView?.dispatchEvent(new Event(visible ? 'glx.pageshow' : 'glx.pagehide'))
      }
      function visibility(page) {
        for (const frame of page.querySelectorAll('[data-view]')) if (loaded.has(frame)) notifyFrame(frame)
      }
      ${menus ? `function closeMenus(except) {
        for (const menu of document.querySelectorAll('details[open]')) if (menu !== except) menu.open = false
      }` : ''}
      const projection = (${glxViewProjection.toString()})
      function fit() {
        const {x,y,w,h} = ${cameras ? `focus?.viewport ?? (focus ? {
          x:parseFloat(focus.block.style.left), y:parseFloat(focus.block.style.top),
          w:parseFloat(focus.block.style.width), h:parseFloat(focus.block.style.height)
        } : null) ??` : ''}
          {x:0, y:0, w:parseFloat(active.style.width), h:parseFloat(active.style.height)}
        // On mobile the unscaled page can inflate innerWidth and innerHeight.
        const width = document.documentElement.clientWidth || innerWidth
        let height = document.documentElement.clientHeight || innerHeight
        ${buttons ? `const bar = document.querySelector('nav').offsetHeight
        if (bar) height = Math.max(1, height - bar - 16)` : ''}
        active.style.transform = projection({x,y,w,h}, {w:width,h:height}${cameras ? ',focus?.rotation' : ''}).transform
      }
      function go(id, camera, returning = false) {
        const page = pageFor(id)
        if (!page) throw new Error('未知页面 ' + id)
        const pageChanged = active !== page
        ${cameras ? `if (!returning && camera === undefined)
          camera = cameras.find(c => c.pageId === id && c.initial && !c.block?.hidden)` : ''}
        if (active && !returning) journey.move(current(), {pageId:id${cameras ? ',cameraId:camera?.id' : ''}})
        ${transitions ? `const from = active?.style.transform
        moving?.cancel()` : ''}
        ${placements ? 'if (active) player.cancelPlacementClicks(active)' : ''}
        if (active && active !== page) {
          active.hidden = true
          visibility(active)
          ${cameras ? 'delete active.dataset.camera' : ''}
        }
        active = page
        index = pages.indexOf(page)
        page.hidden = false
        ${sharedMedia ? 'if (pageChanged) moveMedia(page)' : ''}
        ${cameras ? `focus = camera
          if (focus) active.dataset.camera = focus.id
          else delete active.dataset.camera` : ''}
        ${cameraMenu ? 'updateCameras()' : ''}
        ${stateMenu ? 'updateStates()' : ''}
        ${menus ? 'closeMenus()' : ''}
        ${linear && relative ? `byId('back').disabled = index === 0
          byId('next').disabled = index === pages.length - 1` : ''}
        ${linear && fixed ? `byId('jump').hidden = !destinations[index]
          byId('jump').textContent = destinations[index] ? '跳至 ' + destinations[index].title : ''` : ''}
        fit()
        ${transitions ? 'moving = transition(page, { from, camera, transition:transitions[index], pageChanged })' : ''}
        visibility(page)
      }
      const reader = window.reader = {go:id => go(id), restart: () => location.reload(), outlet() {}}
      reader.back = () => {
        const visit = journey.back(current(), () => true)
        if (!visit) return false
        ${states ? 'if (visit.stateId) show(states.find(s => s.id === visit.stateId))' : ''}
        go(visit.pageId, ${cameras ? 'cameras.find(c => c.id === visit.cameraId && !c.block?.hidden)' : 'undefined'}, true)
        return true
      }
      ${relative ? `reader.previous = () => { if (index) go(pages[index - 1].dataset.page) }
        reader.next = () => { if (pages[index + 1]) go(pages[index + 1].dataset.page) }` : ''}
      ${linear && relative ? `byId('back').onclick = reader.previous
        byId('next').onclick = reader.next` : ''}
      ${fixed ? `const destinations = ${JSON.stringify(pages.map(page => page.nextPageId && {
        id: page.nextPageId, title: linear ? pages.find(p => p.id === page.nextPageId)!.title : undefined,
      }))}
        reader.jump = () => { if (destinations[index]) go(destinations[index].id) }` : ''}
      ${linear && fixed ? "byId('jump').onclick = reader.jump" : ''}
      ${cameras ? cameraScript(canvas, compact, showControls) : ''}
      ${states ? stateScript(project, compact, showControls) : ''}
      ${code}
      ${menus ? "document.querySelector('nav').addEventListener('click', action)" : ''}
      ${menus > 1 ? `for (const item of document.querySelectorAll('summary')) {
        item.onclick = () => closeMenus(item.parentElement)
      }` : ''}
      ${outlets || placements ? `function goToTarget(target) {
        if (target.disabled) return
        if (target.back) return reader.back()
        ${cameras ? `if (target.cameraId) {
          const camera = cameras.find(c => c.id === target.cameraId)
          if (camera && !camera.block?.hidden) go(camera.pageId, camera)
          return
        }` : ''}
        go(target.pageId)
      }` : ''}
      ${placements ? readerPlacements(canvas.blocks.some(b => b.onClick?.trigger && !b.onClick.disabled)) : ''}
      go(pages[${entry}].dataset.page)
      addEventListener('resize', fit)
      ${buttons ? "if (window.ResizeObserver) new ResizeObserver(fit).observe(document.querySelector('nav'))" : ''}
      ${trackLinkClick(selectors)}
      for (const frame of document.querySelectorAll('[data-view]')) {
        ${outlets ? `const exits = JSON.parse(frame.dataset.outlets || '[]')` : ''}
        let claim
        frame.reader = { ...reader,
          back: () => { claim?.(); return reader.back() },
          ${scoped && cameras ? "camera: id => reader.camera(resolveId(cameras,frame.closest('[data-page]').dataset.page,id))," : ''}
          ${scoped && states ? "state: id => reader.state(resolveId(states,frame.closest('[data-page]').dataset.page,id))," : ''}
          ${outlets ? `outlet: id => {
            if (frame.closest('[hidden]')) return
            const target = exits.find(o => o.id === id)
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
          return target.contentDocument?.getElementById('ppt-steps')?.pptStep?.(step) ?? false
        }` : ''}
        frame.onload = () => {
          const doc = frame.contentDocument
          if (!doc) return
          claim = trackLinkClick(doc)
          ${selectors ? "doc.addEventListener('click', event => action(event,frame))" : ''}
          ${placements ? `const block = frame.closest('[data-placement]')
          if (block) bindPlacement(block,doc)` : ''}
          if (doc.URL.split('#')[0] === 'about:srcdoc') doc.defaultView.addEventListener('click', ${srcdocFragmentClick})
          loaded.delete(frame)
          notifyFrame(frame)
        }
        frame.srcdoc = views[frame.dataset.view]
      }
    })()`
  return { controls, styles, runtime }
}
