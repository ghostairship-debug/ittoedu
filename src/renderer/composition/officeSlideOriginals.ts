import { reparsePptxSlideWithLayout, releasePptxLayoutReparseSession, type OpcPackage, type Slide } from '@web-ppt/core'
import { strToU8 } from 'fflate'
import type { FormulaAstNode } from '../../shared/formulaAst'
import { expandPptxDiagram } from '../project/pptxDiagramImport'
import { parsePptxEquation } from '../project/pptxEquationImport'
import { pptxPackageFromParts, xmlAll, xmlFirst } from '../project/pptxPackage'

type Equation = NonNullable<ReturnType<typeof parsePptxEquation>>
const mathNS = 'http://www.w3.org/1998/Math/MathML'

function mathNode(node: FormulaAstNode): Element {
  function tag(name: string, ...children: (Element | string)[]) {
    const item = document.createElementNS(mathNS, name)
    item.append(...children)
    return item
  }
  switch (node.type) {
    case 'token': return tag(/^\d+(?:\.\d+)?$/.test(node.value) ? 'mn' : 'mi', node.value)
    case 'operator': return tag('mo', node.value)
    case 'row': return tag('mrow', ...node.children.map(mathNode))
    case 'fraction': return tag('mfrac', mathNode(node.numerator), mathNode(node.denominator))
    case 'root': return node.index ? tag('mroot', mathNode(node.radicand), mathNode(node.index)) : tag('msqrt', mathNode(node.radicand))
    case 'fenced': return tag('mrow', tag('mo', node.open), mathNode(node.body), tag('mo', node.close))
    case 'script': {
      const base = mathNode(node.base), sub = node.subscript, sup = node.superscript
      if (sub && sup) return tag('msubsup', base, mathNode(sub), mathNode(sup))
      return sub ? tag('msub', base, mathNode(sub)) : tag('msup', base, mathNode(sup!))
    }
  }
}

function renderEquations(svg: string, equations: Map<number, Equation>) {
  if (!equations.size) return svg
  const page = document.createElement('template')
  page.innerHTML = svg
  for (const [id, equation] of equations) {
    // Preserve PowerPoint's z-order, origin and rotation on the SVG group.
    const target = page.content.querySelector('g[data-el="' + id + '"] > g')
    if (!target) continue
    const { width, height } = equation.frame
    const box = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
    box.setAttribute('width', String(width))
    box.setAttribute('height', String(height))
    const body = document.createElement('div')
    body.style.cssText = 'position:fixed;visibility:hidden;font-size:32px;width:max-content'
    const math = document.createElementNS(mathNS, 'math')
    math.setAttribute('display', 'block')
    math.setAttribute('aria-label', equation.accessibleText)
    // Keep the same face when measuring in Electron and inside the slide,
    // which would otherwise inherit the SVG's presentation font.
    math.style.fontFamily = '"Cambria Math", "STIX Two Math", math'
    math.append(mathNode(equation.ast))
    body.append(math)
    document.body.append(body)
    const bounds = math.getBoundingClientRect()
    body.remove()
    body.style.cssText = 'display:grid;grid-template:minmax(0,1fr) / minmax(0,1fr);place-items:center;width:100%;height:100%'
    body.style.color = equation.color
    body.style.fontSize = 32 * Math.min(width / Math.max(bounds.width, 1), height / Math.max(bounds.height, 1)) * .85 + 'px'
    box.append(body)
    target.replaceChildren(box)
  }
  return page.innerHTML
}

/** Resolve the supported SmartArt drawing caches and Equation Native streams
 * only for SDK placeholders. Never replace editable OOXML in the user's file. */
export function recoverSlideObjects(pkg: OpcPackage, slide: Slide, part: string, index: number) {
  const source = pptxPackageFromParts(pkg.parts)
  const xml = source.xml(part)
  const diagrams = new Map<number, number>()
  const equations = new Map<number, Equation>()
  for (const frame of xmlAll(xml, 'graphicFrame')) {
    const identity = xmlFirst(frame, 'cNvPr')
    if (!identity?.hasAttribute('id')) continue
    const id = Number(identity.getAttribute('id'))
    const offset = slide.elements.findIndex(item => item.kind === 'unsupported' && item.id === id)
    if (offset < 0 || slide.elements.filter(item => item.id === id).length !== 1) continue
    try {
      const diagram = expandPptxDiagram(frame, source, part)
      if (diagram) {
        // Cache IDs are local to the diagram and must not become other
        // shapes' click targets. Only the containing frame has a slide ID.
        for (const node of xmlAll(diagram.object, 'cNvPr')) node.removeAttribute('id')
        xmlFirst(diagram.object, 'nvGrpSpPr')!.append(identity.cloneNode(true))
        frame.replaceWith(diagram.object)
        diagrams.set(id, offset)
        continue
      }
      const equation = parsePptxEquation(frame, source, part, 1 / 9525, { x: 0, y: 0 })
      if (equation) equations.set(id, equation)
    } catch { /* Keep the SDK placeholder and its unsupported-object notice. */ }
  }
  if (diagrams.size) {
    const parts = { ...pkg.parts, [part]: strToU8(new XMLSerializer().serializeToString(xml)) }
    // Layout-free files can still carry explicit drawing coordinates.
    const layout = slide.editInfo?.layoutId ?? 'ppt/slideLayouts/empty.xml'
    if (!parts[layout]) parts[layout] = strToU8('<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sldLayout>')
    const projection = { ...pkg, parts }
    try {
      const preview = reparsePptxSlideWithLayout(projection, part, layout, index + 1).slide
      for (const [id, offset] of diagrams) {
        const group = preview.elements.find(item => item.id === id && item.kind === 'group')
        if (group) slide.elements[offset] = group
      }
    } catch { /* Unsupported layout inheritance can still use the original SVG. */ }
    finally { releasePptxLayoutReparseSession(projection) }
  }
  return {
    unsupported: slide.elements.some(item => item.kind === 'unsupported' && !equations.has(item.id!)),
    render: (svg: string) => renderEquations(svg, equations),
  }
}
