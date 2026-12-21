import { expect, it } from 'vitest'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { placeHtmlImage } from '../../src/shared/html/htmlImagePlacement'
import { HTML_AUTHORING_CONSUMER_ID, HTML_IMAGE_LAYOUT_ID, patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

const image = { src: 'data:image/svg+xml,%3Csvg%2F%3E', alt: '灯 "亮" & <夜游>', width: 72, height: 88 }
const intro = '同行的孩子和大人都要计入人数。<em>刚好满员</em>可以报名。'
const tail = '<script>const sample = "</body>"</script></body></html>'

it('preserves one editable text and inline marks across center, author edits and release', () => {
  const original = new HtmlSourceAnalysis(`<html><body><p>${intro}</p>${tail}`)
  const placed = placeHtmlImage(original, image, { paragraph: original.nodes.find(n => n.name === 'p')!, side: 'both' })
  const centered = new HtmlSourceAnalysis(placed.source)
  const node = centered.nodes.find(n => n.address?.from === placed.from)!
  expect(node.attributes.style).toContain('--flow-bilateral: 1')
  expect(centered.authoring.source.slice(node.address!.to)).toBe(`${intro}</p>${tail}`)
  expect(centered.authoring.source).not.toContain('data-flow-bilateral-gap')
  expect(centered.source).toContain(`<script id="${HTML_IMAGE_LAYOUT_ID}">`)
  expect(centered.source).not.toContain(HTML_AUTHORING_CONSUMER_ID)
  const free = placeHtmlImage(centered, node, { x: 15, y: 46 })
  expect(free.source.slice(free.from)).toMatch(/^<img [^>]+><\/body><\/html>$/)
  expect(free.source).not.toContain(HTML_AUTHORING_CONSUMER_ID)
  const withRecords = new HtmlSourceAnalysis(patchHtmlAuthoringRecords(centered.source, {}))
  expect(withRecords.source.split(`<script id="${HTML_IMAGE_LAYOUT_ID}">`)).toHaveLength(2)
  expect(withRecords.authoring.source).toBe(centered.authoring.source)
  const right = placeHtmlImage(withRecords, withRecords.nodes.find(n => n.name === 'img')!,
    { paragraph: withRecords.nodes.find(n => n.name === 'p')!, side: 'right' })
  expect(right.source).not.toContain(HTML_AUTHORING_CONSUMER_ID)
  expect(right.source).not.toContain(HTML_IMAGE_LAYOUT_ID)
  expect(right.source).not.toContain('data-flow-bilateral-gap')
  const rightImage = new HtmlSourceAnalysis(right.source).nodes.find(n => n.address?.from === right.from)!
  expect(rightImage.attributes.style).toContain('float: right')
  expect(rightImage.attributes.style).not.toContain('--flow-bilateral')
})

it('inserts an ordinary float before the selected text, then moves that image outside its container', () => {
  const original = new HtmlSourceAnalysis('<html><body><header><p>夜游指南</p></header>\r\n' +
    `<aside><p style='color:gold'>${intro}</p></aside>${tail}`)
  const paragraph = original.nodes.filter(node => node.name === 'p')[1]
  const placed = placeHtmlImage(original, image, { paragraph, side: 'right' })
  const current = new HtmlSourceAnalysis(placed.source)
  const node = current.nodes.find(n => n.address?.from === placed.from)!
  expect(node.name).toBe('img')
  expect(node.attributes).toMatchObject({ src: image.src, alt: image.alt, width: '72', height: '88' })
  expect(node.attributes.style).toContain('float: right')
  expect(placed.source).toContain(`<p style='color:gold; display: flow-root;'><img`)
  expect(placed.source.slice(node.address!.to)).toBe(`${intro}</p></aside>${tail}`)
  const free = placeHtmlImage(current, node, { x: 24, y: 53 })
  const doc = new DOMParser().parseFromString(free.source, 'text/html')
  expect(doc.images).toHaveLength(1)
  expect(doc.images[0].parentNode).toBe(doc.body)
  expect(doc.images[0].style).toMatchObject({ position: 'absolute', left: '24px', top: '53px', cssFloat: '' })
  expect(free.source.slice(free.from)).toMatch(/^<img [^>]+><\/body><\/html>$/)
  expect(free.source).toContain(`>${intro}</p></aside><script>const sample = "</body>"</script>`)
})

it('moves back into an unstyled paragraph without losing the source or touching adjacent scripts', () => {
  const script = '<script>const pinText = "📍"</script>'
  const original = new HtmlSourceAnalysis(`<html><body><p>介绍</p>${script}</html>`)
  const free = placeHtmlImage(original, image, { x: 10, y: 10 })
  const current = new HtmlSourceAnalysis(free.source)
  const placed = placeHtmlImage(current, current.nodes.find(node => node.address?.from === free.from)!,
    { paragraph: current.nodes.find(node => node.name === 'p')!, side: 'left' })
  expect(placed.source.slice(0, placed.from)).toBe('<html><body><p style="display: flow-root;">')
  const wrapped = new HtmlSourceAnalysis(placed.source)
  const node = wrapped.nodes.find(n => n.address?.from === placed.from)!
  expect(node.attributes).toMatchObject({ src: image.src, alt: image.alt })
  expect(placed.source.slice(node.address!.to)).toBe(`介绍</p>${script}</html>`)
  const released = placeHtmlImage(wrapped, node, { x: 20, y: 30, width: 52 })
  expect(released.source.slice(0, released.from)).toContain(`介绍</p>${script}`)
  const final = new HtmlSourceAnalysis(released.source).nodes.find(n => n.address?.from === released.from)!
  expect(final.attributes).toMatchObject({ src: image.src, alt: image.alt })
  expect(final.attributes.style).toContain('width: 52px')
  expect(released.source.slice(final.address!.to)).toBe('</html>')
})

it('can move a picked image both ways across repeated paragraphs without changing its siblings or losing edits', () => {
  const sibling = `<img src='${image.src}'>`
  const original = new HtmlSourceAnalysis(`<p>介绍</p>${sibling}<img src='${image.src}' alt="已改" style="border:0; translate:1px 2px"><p>介绍</p>`)
  const after = placeHtmlImage(original, original.nodes.filter(n => n.name === 'img')[1],
    { paragraph: original.nodes.filter(n => n.name === 'p')[1], side: 'left' })
  expect(after.source).toContain(`<p>介绍</p>${sibling}<p`)
  const current = new HtmlSourceAnalysis(after.source)
  const before = placeHtmlImage(current, current.nodes.find(n => n.address?.from === after.from)!,
    { paragraph: current.nodes.find(n => n.name === 'p')!, side: 'right' })
  const result = new HtmlSourceAnalysis(before.source)
  const moved = result.nodes.find(n => n.address?.from === before.from)!
  expect(moved.attributes.alt).toBe('已改')
  expect(moved.attributes.style).toContain('border:0;')
  expect(moved.attributes.style).toContain('float: right')
  expect(moved.attributes.style).not.toMatch(/translate|float: left/)
  expect(before.source.slice(moved.address!.to)).toContain(`介绍</p>${sibling}`)
})
