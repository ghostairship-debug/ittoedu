import type { GlxGesture, GlxTrigger } from './glxGesture'

// All listeners are local to a single authored element. Generate only the gestures in use.
export function nativeListeners(rules: GlxGesture[], legacyTiming = false) {
  const names = (kind: GlxTrigger['kind']) => rules.flatMap((rule, index) =>
    rule.trigger.kind === kind && rule.enabled !== false ? [kind + index] : [])
  const [click] = names('click'), [double] = names('dblclick'), [drag] = names('drag')
  const timer = legacyTiming ? '' : 'clock.'
  const cancelClick = timer + 'clearTimeout(pendingClick)'
  const stepped = click && rules[Number(click.slice(5))].branches.some(b => b.actions.some((a, i) => i && a.nextClick))
  const swipes = names('swipe'), drops = names('drop')
  const pointer = !!(swipes.length || drops.length || drag)
  const code: string[] = []
  const add = (line: string) => code.push(line)
  const call = (name: string, args = 'event') => `${name}(${args}).catch(error => report("${name}", -1, error.message))`
  const guard = 'blocked(event)'
  if (click || double || pointer) add(`    function blocked(event) {
      const control = event.target.closest?.("input,textarea,select,button,a[href],[contenteditable]")
      return event.defaultPrevented || control && control !== element && element.contains(control)
    }`)

  if (click && double) add('    let pendingClick')
  if (stepped) add(`    let clicks = Promise.resolve()
    function enqueue(event) {
      if (!active) return
      const visit = epoch
      clicks = clicks.then(() => visit === epoch && ${call(click)})
    }`)
  if (pointer) add('    let pointer, moved = false')
  add(`    window.addEventListener("glx.pagehide", () => {
      active = false
      epoch++${stepped ? '\n      clicks = Promise.resolve()' : ''}${pointer ? '\n      resetPointer()' : ''}${click && double ? '\n      ' + cancelClick : ''}
    })
    window.addEventListener("glx.pageshow", event => {
      active = true${names('enter').map(name => '\n      ' + call(name)).join('')}
    })`)
  for (const name of names('event')) add(`    element.addEventListener(${name}Target, event => ${call(name)})`)
  for (const name of names('state')) add(`    window.addEventListener("glx.statechange", event => {
      if (event.detail.id === ${name}Target || event.detail.sourceIds?.includes(${name}Target)) ${call(name)}
    })`)
  for (const name of names('ended')) add(`    element.addEventListener("ended", event => ${call(name)})`)
  for (const name of names('animationend')) add(`    element.addEventListener("animationend", event => {
      if (event.target === element && (!${name}Target || event.animationName === ${name}Target)) ${call(name)}
    })`)
  for (const name of names('time')) add(`    let ${name}Previous = 0
    if (${name}Target === 0) element.addEventListener("play", event => {
      if (element.currentTime === 0) ${call(name)}
    })
    element.addEventListener("timeupdate", event => {
      const now = element.currentTime
      if (${name}Previous < ${name}Target && now >= ${name}Target) ${call(name)}
      ${name}Previous = now
    })`)
  const skip = pointer ? 'moved && event.detail !== 0 || ' : ''
  const invoke = stepped ? 'enqueue(event)' : call(click)
  if (click) add(`    element.addEventListener("click", event => {
      if (${skip}${guard}) return
      ${double ? `${cancelClick}
      if (event.detail < 2) pendingClick = ${timer}setTimeout(() => ${invoke}, 300)` : invoke}
    })`)
  if (double) add(`    element.addEventListener("dblclick", event => {
      if (${skip}${guard}) return
      ${click ? cancelClick + '\n      ' : ''}${call(double)}
    })`)
  if (!pointer) return code.join('\n')

  const drop = drops.filter(name => !!rules[Number(name.slice(4))].trigger.target)
  const miss = drops.find(name => !drop.includes(name))
  const directions = swipes.map(name => rules[Number(name.slice(5))].trigger.direction)
  const horizontal = directions.some(dir => dir === 'left' || dir === 'right')
  const vertical = directions.some(dir => dir === 'up' || dir === 'down')
  const move = !!(drag || drops.length)
  const action = move || horizontal && vertical ? 'none' : horizontal ? 'pan-y' : 'pan-x'
  add(`    element.style.touchAction = "${action}"
    element.addEventListener("dragstart", event => { if (pointer) event.preventDefault() })
    element.addEventListener("pointerdown", event => {
      if (!active || event.button !== 0 || !event.isPrimary || pointer || ${guard}) return
      moved = false
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, translate: element.style.translate }
    })
    function resetPointer() {
      if (pointer) element.style.translate = pointer.translate
      pointer = undefined
    }
    element.addEventListener("pointercancel", event => {
      if (pointer?.id !== event.pointerId) return
      moved = true
      resetPointer()
    })
    element.addEventListener("lostpointercapture", event => {
      if (pointer?.id === event.pointerId) resetPointer()
    })
    function position(event) {
      const x = event.clientX, y = event.clientY
      const box = (element.parentElement || element).getBoundingClientRect()
      return { x, y, dx: x - pointer.x, dy: y - pointer.y, progress: Math.max(0, Math.min(1, (x - box.left) / (box.width || 1))) }
    }
    window.addEventListener("pointermove", event => {
      if (pointer?.id !== event.pointerId) return
      const point = position(event)
      if (!moved && Math.hypot(point.dx, point.dy) < 6) return
      if (!moved) {
        moved = true
        element.setPointerCapture?.(event.pointerId)${click && double ? '\n        ' + cancelClick : ''}
      }${move ? '\n      element.style.translate = point.dx + "px " + point.dy + "px"' : ''}${drag ? '\n      ' + call(drag, 'event, point') : ''}
    })
    window.addEventListener("pointerup", event => {
      if (pointer?.id !== event.pointerId) return
      const point = position(event)
      moved ||= Math.hypot(point.dx, point.dy) >= 6
      resetPointer()
      if (!moved) return`)
  if (drops.length) {
    add(`      const hits = document.elementsFromPoint(point.x, point.y).filter(node => !element.contains(node))
      const hit = hits[0]`)
    for (const name of drop) add(`      if (hit?.closest(${name}Target)) return ${call(name, 'event, point')}`)
    add(miss ? `      ${call(miss, 'event, point')}` : '      report("drop", -1, "请拖到指定位置再试。")')
  } else if (swipes.length) {
    add(`      const { dx, dy } = point
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 32) return
      const direction = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? "left" : "right") : (dy < 0 ? "up" : "down")`)
    for (const name of swipes) add(`      if (direction === ${name}Target) ${call(name, 'event, { ...point, direction }')}`)
  }
  add('    })')
  return code.join('\n')
}
