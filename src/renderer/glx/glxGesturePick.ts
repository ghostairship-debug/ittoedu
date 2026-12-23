import { blankHit, canWriteFrame, inlinePlacement, requestInlineHit } from './glxInlineTarget'
import { surfaceLocalPoint } from './glxSurfaceGeometry'
import type { GlxSurfaceProps } from './GlxSurface'
import type { EditorHit } from './glxSourceEditing'

export type PickRole = 'trigger' | 'appearance'
export type PptStep = { blockId:string; path:string; step:number; label:string }
export type PptPicker = { multiple:boolean; accept(steps:PptStep[]):void }
type Candidate = NonNullable<EditorHit['candidates']>[number]

function placementAt(viewport: HTMLElement, point: MouseEvent, role: PickRole) {
  // The page and its overlays live in separate frames. A gesture can never
  // address an object in another placement through the page's querySelector.
  const stack = document.elementsFromPoint?.(point.clientX, point.clientY) ?? [point.target as Element]
  for (const node of stack) {
    const layer = node.closest<HTMLElement>('.glx-surface-block')
    if (!layer || !viewport.contains(layer) || layer.hidden) continue
    if (role === 'appearance' && (layer.dataset.transparentTarget || layer.style.opacity === '0')) continue
    return layer
  }
}

function choicesAt(point: MouseEvent, name:string, title: string, items: { label:string; choose():void }[]) {
  const menu = document.createElement('div')
  menu.className = 'glx-gesture-layers'
  menu.setAttribute('role', 'group')
  menu.setAttribute('aria-label', name)
  menu.textContent = title
  for (const { label, choose } of items) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.onclick = () => { menu.remove(); choose() }
    menu.append(button)
  }
  document.body.append(menu)
  menu.style.left = Math.max(4, Math.min(point.clientX + 8, innerWidth - menu.offsetWidth - 4)) + 'px'
  menu.style.top = Math.max(4, Math.min(point.clientY + 8, innerHeight - menu.offsetHeight - 4)) + 'px'
  return menu
}

function layerPicker(point: MouseEvent, rows: Candidate[], choose: (index: number) => void) {
  return choicesAt(point, '让谁变化', '让谁变化 · 从上到下', rows.map(({ index, name, label, width, height }) => ({
    label: label + ' · ' + name + (width && height ? ' · ' + Math.round(width) + ' × ' + Math.round(height) : ''),
    choose: () => choose(index),
  })))
}

// Ask the actual rendered slide. A position in a PPT view is never a DOM
// path in the HTML source. Only the player knows which groups it can play.
function describePpt(layer:HTMLElement, path:string, blockId:string, signal:AbortSignal): Promise<PptStep[]> {
  const frame = layer.querySelector<HTMLIFrameElement>('iframe.glx-frame')
  const target = frame?.contentWindow
  if (!target) return Promise.resolve([])
  return new Promise(resolve=>{
    const { port1, port2 } = new MessageChannel()
    const stop = () => finish([])
    const timer = window.setTimeout(stop, 1000)
    function finish(rows:PptStep[]) {
      signal.removeEventListener('abort',stop)
      window.clearTimeout(timer)
      port1.close()
      resolve(rows)
    }
    signal.addEventListener('abort',stop,{once:true})
    port1.onmessage=({data})=>{
      const rows = data?.steps
      if (!Array.isArray(rows) || !rows.every((row,i)=>row?.step===i+1 && typeof row.label==='string')) return stop()
      finish(rows.map(({step,label})=>({blockId,path,step,label})))
    }
    target.postMessage({type:'glx.ppt.describe'},'*',[port2])
  })
}

export function pickGestureTarget(frame: HTMLIFrameElement | null | undefined, revision: number | undefined,
  accept: (hit: EditorHit) => void, onError: (message: string) => void, role: PickRole = 'appearance',
  open?: GlxSurfaceProps['onOpen'], pptPicker?:PptPicker) {
  const viewport = frame?.closest<HTMLElement>('.glx-surface-viewport')
  if (!frame || !viewport || !canWriteFrame(frame) || revision === undefined)
    throw new Error('当前原件还在刷新，请稍后再选。')
  const picker = new AbortController(), { signal } = picker
  const block = frame.closest<HTMLElement>('[data-block-id]')?.dataset.blockId
  let menu: HTMLElement | undefined, foreign: HTMLElement | undefined
  const clear = () => { menu?.remove(); foreign?.removeAttribute('data-gesture-placement') }
  viewport.classList.add('glx-picking-gesture')
  signal.addEventListener('abort', () => { clear(); viewport.classList.remove('glx-picking-gesture') }, { once: true })
  for (const type of ['click', 'dblclick']) viewport.addEventListener(type, event => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }, { capture: true, signal })
  let waiting = false
  viewport.addEventListener('pointerdown', event => {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (waiting || event.button !== 0 || !(event.target instanceof Element)) return
    clear()
    const layer = placementAt(viewport, event, role)
    const id = layer?.dataset.blockId
    if (block !== id) {
      foreign = layer
      foreign?.setAttribute('data-gesture-placement', 'true')
      const name = (layer ?? viewport.querySelector<HTMLElement>('.glx-surface-page'))?.dataset.sourcePath
      if ((open || pptPicker) && role === 'appearance' && name && layer && id && layer.dataset.locked !== 'true') {
        const ppt = /\.pptx$/i.test(name)
        const original = layer.querySelector<HTMLElement>('.glx-surface-original') ?? layer
        const point = { ...surfaceLocalPoint(layer, event), blockId: id, width: original.offsetWidth, height: original.offsetHeight }
        const valid = () => !signal.aborted && layer.isConnected && !layer.hidden && layer.dataset.sourcePath===name
        const show = (steps:PptStep[]) => {
          if (!valid()) return
          const add = (items:PptStep[]) => {
            clear()
            if (valid()) pptPicker?.accept(items)
          }
          const title = steps.length ? 'PPT 放映步骤' : ppt ? 'PPT 原件动画' : '独立放置'
          const detail = steps.length ? '按放映顺序播放到所选步骤。' : ppt && pptPicker ?
            '未找到可联动的单页步骤。可在 PPT 的「放映」中设置单击进入。' : '请在该原件内编辑。'
          const items = steps.map(item=>({label:'第 '+item.step+' 步 · '+item.label,choose:()=>add([item])}))
          if (pptPicker?.multiple && steps.length>1)
            items.unshift({label:'按顺序加入 '+steps.length+' 步',choose:()=>add(steps)})
          if (open) items.push({ label: ppt ? '编辑 PPT 对象动画' : '编辑该原件', choose: () => {
            if (valid()) open(name, point)
          } })
          items.push({label:'继续点选',choose:clear})
          menu = choicesAt(event,title,name+' · '+detail+(open ? '打开原件将放弃本次点选。' : ''),items)
        }
        if (ppt && pptPicker) {
          waiting=true
          void describePpt(layer,name,id,signal).then(show,()=>show([])).finally(()=>{waiting=false})
        } else show([])
        return
      }
      onError((name || '这里') + ' 属于另一原件。当前手势只能控制本原件，' +
        (layer ? '请退出点选后双击该放置编辑原件。' : '请在原放置内点选。'))
      return
    }
    const owner = inlinePlacement(viewport, id, event, frame.title, '', revision)
    if (!owner || owner.frame !== frame || !canWriteFrame(frame)) {
      onError('请在当前原件内点选。')
      return
    }
    // Ask for the actual topmost control on the trigger side, including
    // transparent hit areas. Only the effect side looks through those areas.
    const select = (index?: number) => {
      waiting = true
      const read = (candidate?: number) => requestInlineHit({ ...owner, candidate }, signal, undefined, true)
      void read(index ?? (role === 'trigger' ? 0 : undefined)).then(async hit => {
        if (signal.aborted) return
        if (!hit || blankHit(frame, hit)) { onError('未选到对象，请直接点文字、图片或控件。'); return }
        if (role === 'appearance') {
          if (index === undefined && hit.candidates) {
            const visible = hit.candidates.filter(row => !row.nonVisual)
            if (visible.length > 1) { menu = layerPicker(event, visible, select); return }
            if (visible.length === 1 && visible[0].index !== (hit.candidate ?? 0)) {
              hit = await read(visible[0].index)
              if (signal.aborted || !hit) return
            }
          }
          if (hit.nonVisual) { onError('这里是透明热区。可将它用作触发物，或改选可见的文字和图形。'); return }
        }
        accept(hit)
      }).catch(error => {
        if (!signal.aborted) onError(error instanceof Error ? error.message : '画面已改变，请重新选择。')
      }).finally(() => { waiting = false })
    }
    select()
  }, { capture: true, signal })
  return () => picker.abort()
}

export function pickGesturePage(frame: HTMLElement | null | undefined, accept:(pageId:string)=>void) {
  const rail = frame?.closest('.glx-workspace')?.querySelector<HTMLElement>('.glx-pages-slot:not([hidden])')
  if (!rail?.querySelector('.glx-rail-page[data-page-id]')) throw new Error('请展开页带，或从列表选择目标页。')
  const picker = new AbortController()
  rail.classList.add('glx-picking-gesture')
  rail.addEventListener('click', event => {
    const id = event.target instanceof Element && event.target.closest<HTMLElement>('.glx-rail-page')?.dataset.pageId
    if (!id) return
    event.preventDefault()
    event.stopImmediatePropagation()
    accept(id)
  }, { capture:true, signal:picker.signal })
  return () => { picker.abort(); rail.classList.remove('glx-picking-gesture') }
}
