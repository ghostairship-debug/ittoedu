import type { ProjectData } from '../../core/v2/guolingProject'

export type TeacherSetup = NonNullable<ProjectData['deck']['teacher']>
export type TeacherButton = TeacherSetup['buttons'][number]
export const teacherLabels: Record<TeacherButton,string> = {
  previous:'后退', next:'前进', home:'首页', jump:'定位', back:'回看', replay:'重播本页', skip:'跳过本页',
}

type Page = { id:string; title:string }
// This control is shared by a trial and the optional standalone console.
// Its temporary position, visibility and back list never mutate the project.
export function mountTeacher(host: HTMLElement, setup: TeacherSetup, pages: Page[], labels: typeof teacherLabels,
  act: (key: TeacherButton, page?:string)=>void) {
  const panel = document.createElement('div')
  panel.setAttribute('role','group')
  panel.setAttribute('aria-label','教师控制台')
  const base = setup.theme === 'dark' ? '#1e2736' : setup.theme === 'blue' ? '#165cc2' : '#fff'
  panel.style.cssText = 'display:flex;align-items:center;gap:4px;flex-wrap:wrap;width:max-content;max-width:calc(100% - 28px);padding:5px;' +
    'font:14px system-ui;border-radius:12px;box-shadow:0 2px 12px #0003;z-index:20;pointer-events:auto;position:' +
    (host === document.body ? 'fixed' : 'absolute') + ';background:' + base + ';color:' + (setup.theme === 'light' ? '#192231' : '#fff')
  const controls = document.createElement('div')
  controls.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;align-items:center'
  const button = (text:string, press:()=>void, parent = panel) => {
    const node = document.createElement('button')
    node.type = 'button'
    node.textContent = text
    node.style.cssText = 'font:inherit;color:inherit;background:#8882;border:none;padding:6px 9px;cursor:pointer;border-radius:7px'
    node.onclick = press
    parent.append(node)
    return node
  }
  const small = button('教师台',()=>{ collapsed = !minimized && !collapsed; minimized = false; layout() })
  small.setAttribute('aria-label','展开或收起教师控制台')
  panel.append(controls)
  const choices = new Map<TeacherButton,HTMLButtonElement>()
  const picker = document.createElement('select')
  const back: string[] = []
  let returning: string | undefined
  let current = '', position = -1, collapsed = setup.collapsed, minimized = false
  for (const key of setup.buttons) {
    if (key === 'jump') {
      picker.setAttribute('aria-label','教师台定位页面')
      picker.style.cssText = 'max-width:145px;font:inherit;padding:5px;border-radius:7px;color:#192231;background:white'
      pages.forEach((page,i) => picker.add(new Option((i+1)+' · '+page.title,page.id)))
      picker.onchange = () => {
        const id = picker.value
        picker.value = current
        act('jump',id)
      }
      controls.append(picker)
    } else choices.set(key,button(labels[key],()=>{
      if (key !== 'back') return act(key)
      const id = back.at(-1)
      if (id) { returning=id; act('jump',id) }
    },controls))
  }
  let point: {x:number;y:number} | undefined
  let drag: {x:number;y:number;left:number;top:number;id:number} | undefined
  const handle = button('⠿',()=>{})
  handle.title = '拖动教师控制台'
  handle.setAttribute('aria-label',handle.title)
  handle.style.touchAction = 'none'
  handle.style.cursor = 'move'
  const reset = button('复位',()=>{point=undefined;layout()})
  const hide = button('隐藏',()=>{minimized=true;layout()})
  host.append(panel)
  function layout() {
    controls.style.display = collapsed || minimized ? 'none' : 'flex'
    small.setAttribute('aria-expanded',String(!collapsed && !minimized))
    small.textContent = minimized ? '显示教师台' : collapsed ? '教师台 ▸' : '收起'
    handle.hidden = minimized
    hide.hidden = reset.hidden = minimized || collapsed
    const w = host === document.body ? innerWidth : host.clientWidth
    const h = host === document.body ? innerHeight : host.clientHeight
    const right = Math.max(0,w-panel.offsetWidth), bottom = Math.max(0,h-panel.offsetHeight)
    const x = point?.x ?? (setup.corner === 'left' ? 12 : right-12)
    const y = point?.y ?? (setup.corner === 'top' ? 12 : bottom - 62)
    panel.style.left = Math.min(right,Math.max(0,x))+'px'
    panel.style.top = Math.min(bottom,Math.max(0,y))+'px'
  }
  handle.onpointerdown = e => {
    if (e.button !== 0) return
    drag = {x:e.clientX,y:e.clientY,left:panel.offsetLeft,top:panel.offsetTop,id:e.pointerId}
    handle.setPointerCapture(e.pointerId)
  }
  handle.onpointermove = e => {
    if (e.pointerId !== drag?.id) return
    point = {x:drag.left + e.clientX-drag.x, y:drag.top + e.clientY-drag.y}
    layout()
  }
  handle.onlostpointercapture = () => {drag=undefined}
  const resize = new ResizeObserver(layout)
  resize.observe(host === document.body ? document.documentElement : host)
  window.addEventListener('resize',layout)
  return {
    dispose() { resize.disconnect(); window.removeEventListener('resize',layout); panel.remove() },
    show(id:string, disabled?:Partial<Record<TeacherButton,boolean>>) {
      if (returning === id) back.pop()
      else if (current && current !== id) back.push(current)
      returning = undefined
      current = picker.value = id
      position = pages.findIndex(page=>page.id===id)
      panel.style.display = setup.pages && !setup.pages.includes(id) ? 'none' : 'flex'
      for (const [key,node] of choices) {
        node.hidden = !disabled && (key==='skip' || key==='replay')
        node.disabled = key === 'back' ? !back.length : disabled ? !!disabled[key] :
          (key === 'previous' && position <= 0 || key === 'next' && position+1 >= pages.length)
        node.style.opacity = node.disabled ? '.42' : ''
      }
      layout()
    },
  }
}
