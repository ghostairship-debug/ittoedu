import { Fragment } from 'react'
import { markerPaths } from './svgShapes'

type Change = { layer: SVGElement; edit(action: (node: SVGElement) => void): void }
const ns = 'http://www.w3.org/2000/svg'

export function read(node: SVGElement, name: string) {
  return node.style.getPropertyValue(name) || node.getAttribute(name) || ''
}
function swatch(value: string) {
  if (/^#[\da-f]{6}$/i.test(value)) return value
  if (/^#[\da-f]{3}$/i.test(value)) return '#' + value.slice(1).split('').map(c => c + c).join('')
  const rgb = /^rgb\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)\s*\)$/.exec(value)
  if (rgb) return '#' + rgb.slice(1).map(s => Math.min(255, Number(s)).toString(16).padStart(2, '0')).join('')
  return '#218a7c'
}
function reference(node: SVGElement, property: string) {
  const id = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)/.exec(read(node, property))?.[1]
  const target = id ? node.ownerDocument.getElementById(id) : null
  return target?.namespaceURI === ns ? target as unknown as SVGElement : undefined
}
function shared(def: SVGElement) {
  const doc = def.ownerDocument
  const token = '#' + def.id
  let count = 0
  for (const el of doc.querySelectorAll('*')) {
    if (el.localName === 'style' && el.textContent?.includes(token)) return true
    for (const attr of el.attributes) {
      if (!attr.value.includes(token)) continue
      count++
      if (count > 1 || attr.value.indexOf(token) !== attr.value.lastIndexOf(token)) return true
    }
  }
  return false
}
function append(node: SVGElement, def: SVGElement) {
  const root = node.ownerDocument.documentElement
  let defs = root.querySelector(':scope > defs')
  if (!defs) { defs = node.ownerDocument.createElementNS(ns, 'defs'); root.prepend(defs) }
  def.id = 'gl-paint-' + crypto.randomUUID()
  defs.append(def)
  return 'url(#' + def.id + ')'
}
export function paint(node: SVGElement, property: string, value: string) {
  const old = read(node, property)
  const def = reference(node, property)
  if (old === value) return
  if (def?.id.startsWith('gl-paint-') && !shared(def)) def.remove()
  if (node.style.getPropertyValue(property)) node.style.setProperty(property, value, node.style.getPropertyPriority(property))
  else node.setAttribute(property, value)
  if (property !== 'stroke' || !old) return
  for (const end of ['marker-start', 'marker-end']) {
    const marker = reference(node, end)
    if (!marker || marker.localName !== 'marker' || marker.children.length !== 1) continue
    const tip = marker.firstElementChild as SVGElement
    for (const key of ['fill','stroke']) {
      if (read(tip, key) && read(tip, key) !== 'none' && read(tip, key) === old && !shared(marker)) paint(tip, key, value)
    }
  }
}

function offset(stop: SVGElement) {
  const value = stop.getAttribute('offset') || '0'
  return Math.max(0, Math.min(100, parseFloat(value) * (value.endsWith('%') ? 1 : 100))) || 0
}
function addStop(gradient: SVGElement, pos: number, color: string, before?: SVGElement) {
  const stop = gradient.ownerDocument.createElementNS(ns, 'stop')
  stop.setAttribute('stop-color', color)
  stop.setAttribute('offset', pos + '%')
  gradient.insertBefore(stop, before ?? null)
}
function stops(def: SVGElement) { return Array.from(def.querySelectorAll<SVGElement>(':scope > stop')) }

export function SvgPaint({ layer, edit }: Change) {
  return <>{(['fill','stroke'] as const).map(property => {
    if (property === 'fill' && layer.localName === 'line') return null
    const actual = read(layer, property) || (property === 'stroke' ? 'none' : '#000000')
    const label = property === 'fill' ? '填充' : '描边'
    const gradient = reference(layer, property)
    const colors = gradient && /^(linear|radial)Gradient$/.test(gradient.localName) ? stops(gradient) : []
    function change(action: (items: SVGElement[], def: SVGElement) => void) {
      edit(node => {
        let def = reference(node, property)!
        if (shared(def)) {
          def = def.cloneNode(true) as SVGElement
          for (const el of def.querySelectorAll('[id]')) el.removeAttribute('id')
          paint(node, property, append(node, def))
        }
        action(stops(def), def)
      })
    }
    return <Fragment key={property}>
      <div className="svg-paint">
        <label>{label}<span className="svg-swatch" data-none={actual === 'none'} title={actual}>
          <input type="color" aria-label={label} value={swatch(actual)}
            onChange={e => edit(node => paint(node, property, e.target.value))} />
        </span></label>
        <button type="button" aria-label={label+'渐变'} aria-pressed={!!colors.length}
          onClick={() => edit(node => {
            if (colors.length) { paint(node, property, read(colors[0], 'stop-color') || '#000'); return }
            const def = node.ownerDocument.createElementNS(ns, 'linearGradient')
            if (property === 'stroke') {
              // A horizontal/vertical stroke has a zero-size object bounding box.
              def.setAttribute('gradientUnits', 'userSpaceOnUse')
              def.setAttribute('x2', '100%')
              def.setAttribute('y2', '100%')
            }
            addStop(def, 0, actual === 'none' || gradient ? '#218a7c' : actual)
            addStop(def, 100, '#ffd089')
            paint(node, property, append(node, def))
          })}>{colors.length ? '纯色' : '渐变'}</button>
        <button type="button" title={'移除' + label} aria-pressed={actual === 'none'}
          onClick={() => edit(node => paint(node, property, actual === 'none' ? '#218a7c' : 'none'))}>无{label}</button>
      </div>
      {!!colors.length && <div className="svg-stops">
        <div style={{ background: 'linear-gradient(to right,' + colors.map(c => swatch(read(c,'stop-color'))+' '+offset(c)+'%').join(',')+')' }} />
        {colors.map((stop, i) => {
          const name = label + '色标 ' + (i+1)
          const min = i ? offset(colors[i-1]) : 0, max = colors[i+1] ? offset(colors[i+1]) : 100
          return <div key={i}>
            <input type="color" aria-label={name} value={swatch(read(stop,'stop-color') || '#000')}
              onChange={e => change(items => paint(items[i], 'stop-color', e.target.value))} />
            <input type="range" aria-label={name+'位置'} min="0" max="100" value={offset(stop)}
              onChange={e => change(items => items[i].setAttribute('offset', Math.min(max,Math.max(min,+e.target.value))+'%'))} />
            <span>{Math.round(offset(stop))}%</span>
            <button type="button" disabled={colors.length < 3} aria-label={'删除'+name}
              onClick={() => change(items => items[i].remove())}>−</button>
          </div>
        })}
        <button type="button" onClick={() => change((items, def) => {
          const positions = [0, ...items.map(offset), 100]
          let i = 0
          for (let j=1; j<positions.length-1; j++)
            if (positions[j+1]-positions[j] > positions[i+1]-positions[i]) i = j
          addStop(def, (positions[i]+positions[i+1])/2, '#ffffff', items[i])
        })}>添加{label}色标</button>
      </div>}
    </Fragment>
  })}</>
}

const tips = { triangle: '三角', open: '开口', circle: '圆点' }
type Tip = keyof typeof tips
function marker(node: SVGElement, property: string, shape: Tip | '') {
  if (!shape) { paint(node, property, 'none'); return }
  const doc = node.ownerDocument
  const def = doc.createElementNS(ns, 'marker')
  const at = shape === 'circle' ? '3' : '5'
  for (const [key,value] of Object.entries({ markerWidth:'6', markerHeight:'6', refX:at, refY:'3', orient:'auto-start-reverse' }))
    def.setAttribute(key,value)
  const tip = doc.createElementNS(ns, 'path')
  tip.setAttribute('d', markerPaths[shape])
  const color = read(node, 'stroke') || 'currentColor'
  if (shape === 'open') { tip.setAttribute('fill','none'); tip.setAttribute('stroke',color) }
  else tip.setAttribute('fill',color)
  def.append(tip)
  paint(node, property, append(node, def))
}

export function SvgStroke({ layer, edit }: Change) {
  const line = read(layer, 'stroke-dasharray') || 'none'
  const patterns: Record<string,string> = { none:'实线', '12 8':'虚线', '1 9':'点线', '14 7 2 7':'点划线' }
  return <>
    <label>线型<select aria-label="线型" value={line} onChange={e => edit(node => {
      paint(node, 'stroke-dasharray', e.target.value)
      if (e.target.value === '1 9') paint(node, 'stroke-linecap','round')
    })}>
      {!Object.hasOwn(patterns, line) && <option value={line}>自定义</option>}
      {Object.entries(patterns).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select></label>
    {['line','polyline','path','polygon'].includes(layer.localName) && <div className="svg-bends">
      {(['marker-start','marker-end'] as const).map((prop,i) => {
        const def = reference(layer,prop)
        const path = def?.firstElementChild?.getAttribute('d')
        const kind = !def ? '' : Object.entries(markerPaths).find(([,d]) => d===path)?.[0] ?? 'custom'
        return <label key={prop}>{i?'终点':'起点'}<select aria-label={i?'终点箭头':'起点箭头'} value={kind}
          onChange={e => edit(node => marker(node, prop, e.target.value as Tip | ''))}>
          <option value="">无</option>
          {kind==='custom' && <option value="custom">原样</option>}
          {Object.entries(tips).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
        </select></label>
      })}
    </div>}
  </>
}
