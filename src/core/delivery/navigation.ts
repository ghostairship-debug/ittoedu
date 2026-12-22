import type { ProjectData } from '../v2/guolingProject'
import { usesToc } from '../v2/chapterOperations'
import { escapeHtml, srcdocFragmentClick } from './html'

type Deck = ProjectData['deck']

export { usesToc }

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
function cameraScript({ cameras, states }: ProjectData['canvas'], compact: boolean) {
  const targets = cameras.map(({ pageId, blockId, viewport, sourceIds }) => compact
    ? [pageId, blockId, viewport, sourceIds] : { pageId, blockId, viewport, sourceIds })
  return `
    const targets = ${JSON.stringify(targets)}
    const cameras = [...byId('cameras').querySelectorAll('button')].map((button, i) => {
      const ${compact ? '[pageId, blockId, viewport, sourceIds]' : '{pageId, blockId, viewport, sourceIds}'} = targets[i]
      const block = blockId && [...pageFor(pageId).children].find(node => node.dataset.block === blockId)
      return {button, id:button.dataset.camera, pageId, block, viewport, sourceIds}
    })
    let focus
    function adjacent(step) {
      let i = cameras.indexOf(focus)
      do { i += step } while (cameras[i]?.button.disabled)
      return cameras[i]
    }
    function updateCameras() {
      for (const camera of cameras) {
        ${states.length ? 'camera.button.disabled = !!camera.block?.hidden' : ''}
        camera.button.setAttribute('aria-pressed', camera === focus)
      }
      byId('previousCamera').disabled = !adjacent(-1)
      byId('nextCamera').disabled = !adjacent(1)
      byId('overview').disabled = !focus
    }
    reader.camera = id => {
      const camera = cameras.find(item => item.id === id)
      if (!camera) throw new Error('未知镜头 ' + id)
      ${states.length ? "if (camera.block?.hidden) throw new Error('当前状态已隐藏镜头目标 ' + id)" : ''}
      go(camera.pageId, camera)
    }
    function stepCamera(step) {
      const camera = adjacent(step)
      if (camera) go(camera.pageId, camera)
    }
    byId('previousCamera').onclick = reader.previousCamera = () => stepCamera(-1)
    byId('nextCamera').onclick = reader.nextCamera = () => stepCamera(1)
    byId('overview').onclick = () => go(active.dataset.page)`
}

function stateScript({ cameras, states }: ProjectData['canvas'], compact: boolean) {
  // Only these keys in our private state records are shortened. Neither HTML
  // data attributes nor the public reader API or any author object is renamed.
  const visible = compact ? 'v' : 'visibleBlockIds'
  const first = compact ? 'i' : 'initial'
  const targets = states.map(({ pageId, initial, visibleBlockIds, sourceIds }) =>
    ({ pageId, [first]: initial, [visible]: visibleBlockIds, sourceIds }))
  return `
    const definitions = ${JSON.stringify(targets)}
    const states = [...byId('states').querySelectorAll('button')].map((button,i) =>
      ({...definitions[i], button, id:button.dataset.state}))
    function show(state) {
      const page = pageFor(state.pageId)
      page.dataset.state = state.id
      for (const block of page.querySelectorAll('[data-block]')) {
        block.hidden = !!state.${visible} && !state.${visible}.includes(block.dataset.block)
      }
    }
    function updateStates() {
      for (const state of states) {
        state.button.hidden = state.pageId !== active.dataset.page
        state.button.setAttribute('aria-pressed', state.id === active.dataset.state)
      }
      byId('states').hidden = states.every(state => state.button.hidden)
    }
    reader.state = id => {
      const state = states.find(s => s.id === id)
      if (!state) throw new Error('未知状态 ' + id)
      show(state)
      go(state.pageId${cameras.length ? ', state.pageId === active.dataset.page && !focus?.block?.hidden ? focus : undefined' : ''})
    }
    states.filter(s => s.${first}).forEach(show)`
}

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
  const jumpCamera = preview ? `send({cameraId${states ? ',when' : ''}})` : 'reader.camera(cameraId)'
  const selectors = [jump && '[data-jump]', cameras && '[data-camera]', states && '[data-state]'].filter(Boolean).join(',')
  const code = `
      ${scoped ? `function resolveId(items, page, id) {
        if (!page || !id) return id
        return items.find(item => item.pageId === page && item.sourceIds?.includes(id))?.id ?? id
      }` : ''}
      ${selectors ? `function action(event, frame) {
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
            return ${preview ? 'send({stateId,when})' : 'reader.state(stateId)'}` : ''}
          ${cameras ? `const cameraId = ${controlId('camera', 'target.dataset.camera', 'jump')}
          if (cameras.some(c => c.pageId === jump && c.id === cameraId && !c.button?.disabled))
            return ${jumpCamera}` : ''}
          return ${preview && states ? 'send({pageId:jump,when})' : 'go(jump)'}
        }` : ''}
        ${cameras ? `const camera = ${controlId('camera', 'target.dataset.camera')}
        if (cameras.some(c => c.id === camera && !c.button?.disabled)) {
          event.preventDefault(); return reader.camera(camera)
        }` : ''}
        ${states ? `const state = ${controlId('state', 'target.dataset.state')}
        if (states.some(s => s.id === state)) {
          event.preventDefault(); return reader.state(state)
        }` : ''}
      }` : ''}`
  return { code, selectors, scoped, controlId }
}

export function previewNavigation(project: ProjectData, pageId?: string) {
  const { deck, canvas } = project
  const { code, selectors, controlId } = authoredActions(project, true)
  const targets = (items: ProjectData['canvas']['states'] | ProjectData['canvas']['cameras']) =>
    JSON.stringify(items.map(({ id, pageId, sourceIds }) => ({ id, pageId, sourceIds })))
  const next = deck.pages.find(p => p.id === pageId)?.nextPageId
  return `(() => {
    const send = target => parent.postMessage({type:'glx.navigate', ...target}, '*')
    const page = ${JSON.stringify(pageId)}, pages = ${JSON.stringify(deck.pages.map(p => p.id))}
    const pageFor = id => pages.includes(id)
    const go = pageId => { if (pageFor(pageId)) send({pageId}) }
    const reader = window.reader = {go, previous: () => send({step:-1}), next: () => send({step:1}),
      restart: () => send({restart:true})}
    ${next ? `reader.jump = () => go(${JSON.stringify(next)})` : ''}
    ${canvas.cameras.length ? `const cameras = ${targets(canvas.cameras)}
    reader.camera = id => send({cameraId:${controlId('camera', 'id')}})` : ''}
    ${canvas.states.length ? `const states = ${targets(canvas.states)}
    reader.state = id => send({stateId:${controlId('state', 'id')}})` : ''}
    ${code}
    ${selectors ? "document.addEventListener('click', action)" : ''}
  })();`
}

/** Emit only the selected controls and their handlers. go() is shared by
 * authored HTML, the chapter drawer, relative turns and fixed destinations. */
export function readerNavigation(project: ProjectData, documents: string[], compact = false) {
  const { manifest, deck, canvas } = project
  const { pages } = deck
  const relative = pages.length > 1
  const linear = deck.navigation !== 'authored'
  const fixed = pages.some(page => page.nextPageId)
  const toc = usesToc(deck)
  const cameras = canvas.cameras.length > 0
  const states = canvas.states.length > 0
  const { code, selectors, scoped } = authoredActions(project)
  const menus = [toc, cameras, states].filter(Boolean).length
  const buttons = [
    toc && contents(deck),
    cameras && '<button id="previousCamera">上一镜</button>',
    cameras && choices('camera', '镜头', canvas.cameras),
    cameras && '<button id="nextCamera">下一镜</button><button id="overview">全景</button>',
    states && choices('state', '状态', canvas.states),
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

  const entry = Math.max(0, pages.findIndex(page => page.path === manifest.entry))
  const runtime = `
    (() => {
      const pages = [...document.querySelectorAll('[data-page]')], views = ${JSON.stringify(documents)}
      const byId = id => document.getElementById(id)
      const pageFor = id => pages.find(page => page.dataset.page === id)
      let active, index
      ${menus ? `function closeMenus(except) {
        for (const menu of document.querySelectorAll('details[open]')) if (menu !== except) menu.open = false
      }` : ''}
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
        const zoom = Math.min(width / w, height / h)
        active.style.transform = 'translate(' + ((width - w * zoom)/2 - x * zoom) + 'px,' +
          ((height - h * zoom)/2 - y * zoom) + 'px) scale(' + zoom + ')'
      }
      function go(id${cameras ? ', camera' : ''}) {
        const page = pageFor(id)
        if (!page) throw new Error('未知页面 ' + id)
        if (active && active !== page) {
          active.hidden = true
          ${cameras ? 'delete active.dataset.camera' : ''}
        }
        active = page
        index = pages.indexOf(page)
        page.hidden = false
        ${cameras ? `focus = camera
          if (focus) active.dataset.camera = focus.id
          else delete active.dataset.camera
          updateCameras()` : ''}
        ${states ? 'updateStates()' : ''}
        ${menus ? 'closeMenus()' : ''}
        ${linear && relative ? `byId('back').disabled = index === 0
          byId('next').disabled = index === pages.length - 1` : ''}
        ${linear && fixed ? `byId('jump').hidden = !destinations[index]
          byId('jump').textContent = destinations[index] ? '跳至 ' + destinations[index].title : ''` : ''}
        fit()
      }
      const reader = window.reader = {go:id => go(id), restart: () => location.reload()}
      ${relative ? `reader.previous = () => { if (index) go(pages[index - 1].dataset.page) }
        reader.next = () => { if (pages[index + 1]) go(pages[index + 1].dataset.page) }` : ''}
      ${linear && relative ? `byId('back').onclick = reader.previous
        byId('next').onclick = reader.next` : ''}
      ${fixed ? `const destinations = ${JSON.stringify(pages.map(page => page.nextPageId && {
        id: page.nextPageId, title: linear ? pages.find(p => p.id === page.nextPageId)!.title : undefined,
      }))}
        reader.jump = () => { if (destinations[index]) go(destinations[index].id) }` : ''}
      ${linear && fixed ? "byId('jump').onclick = reader.jump" : ''}
      ${cameras ? cameraScript(canvas, compact) : ''}
      ${states ? stateScript(canvas, compact) : ''}
      ${code}
      ${menus ? "document.querySelector('nav').addEventListener('click', action)" : ''}
      ${menus > 1 ? `for (const item of document.querySelectorAll('summary')) {
        item.onclick = () => closeMenus(item.parentElement)
      }` : ''}
      go(pages[${entry}].dataset.page)
      addEventListener('resize', fit)
      ${buttons ? "if (window.ResizeObserver) new ResizeObserver(fit).observe(document.querySelector('nav'))" : ''}
      for (const frame of document.querySelectorAll('[data-view]')) {
        ${scoped ? `frame.reader = { ...reader,
          ${cameras ? "camera: id => reader.camera(resolveId(cameras,frame.closest('[data-page]').dataset.page,id))," : ''}
          ${states ? "state: id => reader.state(resolveId(states,frame.closest('[data-page]').dataset.page,id))," : ''}
        }` : ''}
        frame.onload = () => {
          const doc = frame.contentDocument
          if (!doc) return
          ${selectors ? "doc.addEventListener('click', event => action(event,frame))" : ''}
          if (doc.URL.split('#')[0] === 'about:srcdoc') doc.defaultView.addEventListener('click', ${srcdocFragmentClick})
        }
        frame.srcdoc = views[frame.dataset.view]
      }
    })()`
  return { controls, styles, runtime }
}
