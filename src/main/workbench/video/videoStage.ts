type StageOptions = { stageSelector?: string; hideSelector?: string }

// Run inside the playback copy, after the author has mounted the scene. Keep
// the DOM (including controls and their listeners) intact for timeline scripts.
function fitVideoStage({ stageSelector, hideSelector }: StageOptions): { warning?: string } {
  const media = 'svg,canvas,video'
  const root = document.documentElement
  function select(selector: string, name: string) {
    try { return Array.from(document.querySelectorAll<HTMLElement | SVGElement>(selector)) }
    catch { throw new Error(`${name}的 CSS 选择器无效，请检查 ${selector}。`) }
  }
  function style(element: HTMLElement | SVGElement, values: Record<string, string>) {
    for (const [key, value] of Object.entries(values)) element.style.setProperty(key, value, 'important')
  }
  function visible(element: Element) {
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && element.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })
  }
  function sameBox(a: DOMRect, b: DOMRect) {
    return Math.abs(a.left - b.left) <= 4 && Math.abs(a.top - b.top) <= 4 &&
      Math.abs(a.right - b.right) <= 4 && Math.abs(a.bottom - b.bottom) <= 4
  }

  const hide = select('[data-video-hide]', '隐藏元素')
  if (hideSelector !== undefined) hide.push(...select(hideSelector, '隐藏元素'))
  const marker = stageSelector ?? '[data-video-stage]'
  const stage: HTMLElement | SVGElement | undefined = select(marker, '画面区域')[0]
  if (stageSelector !== undefined && !stage) throw new Error(`找不到指定的画面区域 ${marker}。`)
  if (stage && (!visible(stage) || (stage instanceof SVGElement && !(stage instanceof SVGSVGElement))))
    throw new Error(`指定的画面区域 ${marker} 不可见或没有独立布局，请指定可见容器或完整的 SVG。`)

  if (stage && hide.some(element => element.contains(stage)))
    throw new Error('隐藏元素包含画面区域，请调整隐藏选择器。')
  for (const element of hide) style(element, { display: 'none' })
  if (!stage) return {}

  style(root, { overflow: 'hidden' })
  const bounds = stage.getBoundingClientRect()
  const layers = stage.matches(media) ? [stage] : [...stage.querySelectorAll<HTMLElement | SVGSVGElement>(media)]
    .filter(element => sameBox(bounds, element.getBoundingClientRect()))

  // Ancestors can otherwise clip or transform even a fixed-position child.
  // Preserve a measurable parent for resize handlers that read clientWidth.
  const full = {
    width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none', 'min-width': '0', 'min-height': '0',
    margin: '0', padding: '0', border: 'none', 'border-radius': '0', 'box-shadow': 'none', overflow: 'hidden'
  }
  for (let parent = stage.parentElement; parent; parent = parent.parentElement) {
    style(parent, { ...full, display: 'block', visibility: 'hidden', transform: 'none', position: 'static' })
  }
  style(stage, { ...full, position: stage === root ? 'relative' : 'fixed',
    inset: '0', visibility: 'visible', transform: 'none' })
  // Fit the SVG's entire coordinate system, including percentage-positioned
  // HTML annotations. Responsive canvases instead get the whole viewport.
  if (layers[0] instanceof SVGSVGElement && layers.every(layer => layer instanceof SVGSVGElement)) {
    const box = layers[0].viewBox.baseVal
    if (box.width && box.height) {
      const ratio = box.width / box.height
      style(stage, { margin: 'auto', width: `min(100vw, ${100 * ratio}vh)`, height: `min(100vh, ${100 / ratio}vw)` })
    }
  }
  for (const layer of layers) {
    if (layer !== stage) style(layer, { ...full, width: '100%', height: '100%' })
    style(layer, { display: 'block', 'object-fit': 'contain' })
  }
  window.dispatchEvent(new Event('resize'))
  return {}
}

export function videoStageSource(options: StageOptions): string {
  const json = JSON.stringify(options).replace(/</g, '\\u003c')
  return `((__name) => (${fitVideoStage.toString()})(${json}))(fn => fn)`
}
