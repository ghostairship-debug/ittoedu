import { expect, it } from 'vitest'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createPptx, inspectPptx } from '../../src/main/workbench/office/pptxContent'
import { vectorStrokes } from '../../src/main/workbench/office/pptxVector'
import type { OfficeDiagnostic } from '../../src/shared/workbench/officeFiles'

const colors = { ink: '17223A', accent: '#CC4488', background: 'FAFAFA' }

it('keeps the viewport, nested transforms, inherited colors and independent fill and stroke opacity', () => {
  const diagnostics: OfficeDiagnostic[] = []
  const [rect, line, polygon, polyline] = vectorStrokes(`<svg viewBox="-5 2 120 80" fill="var(--background)">
    <g transform="translate(10 20) scale(2)" stroke="currentColor" stroke-width="1.5" opacity=".5">
      <rect x="3" y="4" width="5" height="2" style="fill:var(--accent);fill-opacity:40%"/>
      <g transform="rotate(90 1 2)" color="#abc">
        <line x1="1" y1="2" x2="3" y2="2" stroke-opacity="0.2"/>
      </g>
    </g>
    <polygon points="2,4 6,8 6,4"/>
    <polyline points="1 2 3 4 5 2" fill="none" stroke="var(--ink)"/>
  </svg>`, colors, diagnostics)
  expect(diagnostics).toEqual([])
  expect(rect).toMatchObject({
    points: [[16, 28], [26, 28], [26, 32], [16, 32]], fill: 'CC4488', stroke: '17223A', width: 3,
    vector: { viewBox: { left: -5, top: 2, w: 120, h: 80 }, fillOpacity: .2, strokeOpacity: .5 },
  })
  expect(line).toMatchObject({ fill: undefined, stroke: 'AABBCC', vector: { strokeOpacity: .1 } })
  expect(line.points[1][0]).toBeCloseTo(12)
  expect(line.points[1][1]).toBeCloseTo(28)
  expect(polygon.fill).toBe('FAFAFA')
  expect(polygon.vector!.commands.at(-1)?.key).toBe('Z')
  expect(polyline.vector!.commands.at(-1)?.key).toBe('L')
  expect(polyline.stroke).toBe(colors.ink)
})

it('expands smooth and relative commands, rounded rectangles and ellipses without flattening curves', () => {
  const diagnostics: OfficeDiagnostic[] = []
  const [path, ellipse, rounded] = vectorStrokes(`
    <path d="M2 3h4v5l-1-2q1 2 3 4t3 4c1 1 2 2 3 3s2 3 5 2zm6 1a5 5 0 0110 0"/>
    <ellipse cx="5" cy="6" rx="2" ry="3" transform="matrix(1 0 0 1 1 2)" fill="rgb(16 32 48 / .6)"/>
    <rect width="24" height="16" rx="3"/>
  `, colors, diagnostics)
  expect(diagnostics).toEqual([])
  const commands = path.vector!.commands
  expect(commands[5]).toEqual({ key: 'Q', data: [10, 12, 11, 14] })
  expect(commands[7]).toEqual({ key: 'C', data: [15, 18, 16, 20, 19, 19] })
  expect(commands[9]).toEqual({ key: 'M', data: [8, 4] })
  expect(commands.at(-1)?.key).toBe('C')
  expect(commands.at(-1)?.data[4]).toBeCloseTo(18)
  expect(ellipse).toMatchObject({ fill: '102030', vector: { fillOpacity: .6 } })
  expect(ellipse.points[0]).toEqual([4, 8])
  for (const stroke of [ellipse, rounded]) expect(stroke.vector!.commands.filter(c => c.key === 'C')).toHaveLength(4)
})

it('diagnoses unsupported elements and invalid geometry locally and carries no script or URL into strokes', () => {
  const diagnostics: OfficeDiagnostic[] = []
  const strokes = vectorStrokes(`<g>
    <script>throw 1</script>
    <image href="https://invalid.example/pic"/>
    <path id="broken" d="M0 1 Z 2"/>
    <path d="M0 3H8" fill="#222"/>
    <rect width="3" height="4" fill="url(#g)" stroke="red" onclick="throw 2"/>
    <circle cx="4" cy="6" r="2" fill="#abc"/>
  </g>`, colors, diagnostics)
  expect(strokes).toHaveLength(2)
  expect(strokes[0]).toMatchObject({ stroke: 'FF0000', fill: undefined })
  expect(strokes[1]).toMatchObject({ fill: 'AABBCC', stroke: undefined })
  expect(JSON.stringify(strokes)).not.toMatch(/throw|https:|url\(/)
  expect(diagnostics.map(d => d.location)).toEqual(expect.arrayContaining([
    'svg/g[1]/script[1]', 'svg/g[1]/image[1]', 'svg/g[1]/path[1]#broken', 'svg/g[1]/rect[1]',
  ]))
})

it('writes separate editable PowerPoint geometries, including open subpaths and a fill-only circle', async () => {
  const svg = `<svg viewBox="0 0 100 80">
    <circle id="marker-ring" cx="40" cy="30" r="12" fill="var(--accent)" opacity=".65"/>
    <path d="M1 2Q3 4 5 6M7 9L11 13" fill="none" stroke="currentColor" stroke-opacity=".4"/>
  </svg>`
  const pkg = new OfficePackage(await createPptx({ format: 'pptx', operation: 'create', design: colors, slides: [{ title: '', svg }] }))
  const [page] = inspectPptx(pkg).slides
  const art = page.shapes.filter(shape => shape.name.startsWith('sketch-'))
  expect(art).toHaveLength(2)
  expect(art[0].name).toBe('sketch-marker-ring')
  for (const shape of art) expect(shape.editable).toEqual(expect.arrayContaining(['transform', 'shapeStyle']))
  const xml = pkg.xml(page.part)
  expect(descendants(xml, NS.slide, 'pic')).toHaveLength(0)
  expect(descendants(xml, NS.drawing, 'custGeom')).toHaveLength(2)
  const [circle, curve] = descendants(xml, NS.drawing, 'custGeom').map(geometry => geometry.parentNode as Element)
  expect(descendants(circle, NS.drawing, 'cubicBezTo')).toHaveLength(4)
  expect(descendants(circle, NS.drawing, 'alpha')[0].getAttribute('val')).toBe('65000')
  expect(descendants(circle, NS.drawing, 'srgbClr')[0].getAttribute('val')).toBe('CC4488')
  expect(descendants(descendants(circle, NS.drawing, 'ln')[0], NS.drawing, 'solidFill')).toHaveLength(0)
  expect(descendants(circle, NS.drawing, 'close')).toHaveLength(1)
  expect(children(curve, NS.drawing, 'noFill')).toHaveLength(1)
  expect(descendants(curve, NS.drawing, 'alpha')[0].getAttribute('val')).toBe('40000')
  expect(descendants(curve, NS.drawing, 'moveTo')).toHaveLength(2)
  expect(descendants(curve, NS.drawing, 'quadBezTo')).toHaveLength(1)
  expect(descendants(curve, NS.drawing, 'close')).toHaveLength(0)
})

it('keeps SVG caps and exact dash lengths on editable strokes alongside dots and repeated shape names', async () => {
  const diagnostics: OfficeDiagnostic[] = []
  const svg = `<svg viewBox="0 0 160 80">
    <g stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="8 9" transform="scale(2)">
      <line id="1" x1="1" y1="1" x2="70" y2="1"/>
      <path id="1" style="stroke-linecap:square;stroke-dasharray:1px,2px,3px" d="M1 12H70"/>
      <line x1="1" y1="20" x2="70" y2="20" stroke-linecap="butt" stroke-dasharray="none"/>
      <circle cx="5" cy="27" r="3" stroke="none"/>
    </g>
  </svg>`
  const pkg = new OfficePackage(await createPptx({ format: 'pptx', operation: 'create', slides: [
    { title: '', svg: '<line stroke="red" x2="10"/>' },
    { title: '', sketch: [{ points: [[0, 0], [5, 5]], dots: 2 }], svg },
  ] }, diagnostics))
  expect(diagnostics).toEqual([])
  const [first, page] = inspectPptx(pkg).slides
  expect(descendants(pkg.xml(first.part), NS.drawing, 'custDash')).toHaveLength(0)
  const xml = pkg.xml(page.part)
  const lines = descendants(xml, NS.drawing, 'custGeom').map(geometry =>
    children(geometry.parentNode as Element, NS.drawing, 'ln')[0])
  expect(lines.map(line => line.getAttribute('cap') || '')).toEqual(['', 'rnd', 'sq', 'flat', ''])
  const dashes = (line: Element) => descendants(line, NS.drawing, 'ds').map(stop =>
    [Number(stop.getAttribute('d')), Number(stop.getAttribute('sp'))])
  expect(dashes(lines[1])).toEqual([[400000, 450000]])
  expect(dashes(lines[2])).toEqual([[50000, 100000], [150000, 50000], [100000, 150000]])
  expect(dashes(lines[3])).toEqual([])
  expect(children(lines[1], NS.drawing, 'prstDash')).toHaveLength(0)
  expect(descendants(xml, NS.slide, 'pic')).toHaveLength(0)
})

it('keeps a usable native line and locates an unsupported dash value without discarding its cap', () => {
  const diagnostics: OfficeDiagnostic[] = []
  const [stroke] = vectorStrokes('<line id="sample" x2="20" stroke="red" stroke-linecap="round" stroke-dasharray="3 -1"/>', colors, diagnostics)
  expect(stroke.vector?.line).toEqual({ cap: 'rnd' })
  expect(diagnostics).toMatchObject([{ location: 'svg/line[1]#sample', message: expect.stringContaining('stroke-dasharray') }])
})

it('resolves forward and backward local uses in drawing order with transforms and inherited stroke styles', () => {
  const diagnostics: OfficeDiagnostic[] = []
  const strokes = vectorStrokes(`<svg xmlns:xlink="http://www.w3.org/1999/xlink" fill="none" stroke="currentColor">
    <use href="#pair" x="5" y="7" transform="scale(2)" style="color:var(--accent);stroke-width:2;stroke-linecap:round"/>
    <defs><g id="pair" transform="translate(2 3)" opacity=".5">
      <path id="edge" d="M1 2h3" stroke-dasharray="8 9"/>
      <line x2="5" stroke="#abc"/>
    </g></defs>
    <use xlink:href="#edge" x="10px" y="1"/>
    <path id="visible" d="M0 5h8"/>
    <use href="#visible" transform="translate(3 4)"/>
  </svg>`, colors, diagnostics)
  expect(diagnostics).toEqual([])
  expect(strokes).toHaveLength(5)
  expect(strokes[0]).toMatchObject({ points: [[16, 24], [22, 24]], stroke: 'CC4488', width: 4,
    vector: { name: 'edge', strokeOpacity: .5, line: { cap: 'rnd', dash: [400000, 450000] } } })
  expect(strokes[1].stroke).toBe('AABBCC')
  expect(strokes[2]).toMatchObject({ points: [[11, 3], [14, 3]], stroke: colors.ink, width: 1, vector: { strokeOpacity: 1 } })
  expect(strokes[3].points).toEqual([[0, 5], [8, 5]])
  expect(strokes[4].points).toEqual([[3, 9], [11, 9]])
})

it('uses only referenced library geometry, giving author IDs and viewport priority even inside nested uses', () => {
  const diagnostics: OfficeDiagnostic[] = []
  const library = `<svg viewBox="0 0 900 900">
    <rect width="900" height="900"/>
    <defs>
      <g id="badge" transform="translate(1 2)"><use href="#mark"/><use href="#bar" y="2"/></g>
      <path id="mark" d="M0 0h30v30Z" fill="red"/>
      <path id="bar" d="M0 0h5v1Z" fill="currentColor"/>
    </defs>
  </svg>`
  const strokes = vectorStrokes(`<svg viewBox="-5 -5 30 30">
    <use href="#badge" x="3" color="var(--accent)" fill="var(--ink)"/>
    <defs><path id="mark" d="M0 0h3v3Z"/></defs>
  </svg>`, colors, diagnostics, library)
  expect(diagnostics).toEqual([])
  expect(strokes).toHaveLength(2)
  expect(strokes[0]).toMatchObject({ points: [[4, 2], [7, 2], [7, 5]], fill: colors.ink,
    vector: { viewBox: { left: -5, top: -5, w: 30, h: 30 } } })
  expect(strokes[1]).toMatchObject({ points: [[4, 4], [9, 4], [9, 5]], fill: 'CC4488' })
})

it('skips external, missing, cyclic and excessive uses locally and still paints explicit siblings', () => {
  const diagnostics: OfficeDiagnostic[] = []
  const fanout = Array.from({ length: 18 }, (_, i) =>
    `<g id="n${i+1}"><use href="#n${i}"/><use href="#n${i}"/></g>`).join('')
  const strokes = vectorStrokes(`<svg>
    <use href="other.svg#shape"/><use href="#missing"/>
    <g id="loop"><rect width="3" height="4"/><use href="#alias"/></g>
    <defs><use id="alias" href="#loop"/><g id="n0"/>${fanout}</defs>
    <use href="#n18"/>
    <line x2="7" stroke="red"/>
  </svg>`, colors, diagnostics)
  expect(strokes).toHaveLength(2)
  expect(strokes[1].stroke).toBe('FF0000')
  expect(diagnostics).toMatchObject([
    { location: 'svg/use[1]', message: expect.stringContaining('本地 #id') },
    { location: 'svg/use[2]', message: expect.stringContaining('#missing') },
    { location: 'svg/g[1]#loop/use[1]/use#alias', message: expect.stringContaining('循环引用') },
    { message: expect.stringContaining('展开过大') },
  ])
})
