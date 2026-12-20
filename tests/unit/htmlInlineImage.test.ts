import { expect, it } from 'vitest'
import { createDomAuthoring, domAuthoringFactorySource } from '../../src/components/web/authoringDom'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords, refreshHtmlAuthoringConsumer, type HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { createFlowBilateralDom } from '../../src/shared/flowBilateralLayout'

it('keeps both sides of a projected image in a single editable text record', () => {
  const root = document.createElement('div')
  document.body.append(root)
  root.innerHTML = '<p>前半句，后半句。</p>'
  const records: HtmlAuthoringRecords = {}
  const factory = new Function('return ' + domAuthoringFactorySource())() as typeof createDomAuthoring
  const consumer = factory(root, { records: () => records })
  try {
    const paragraph = root.querySelector('p')!, text = paragraph.firstChild as Text
    const { authorKey, record } = consumer.describe(text)!
    const inlineImage = { src: 'a.png', alt: '', side: 'both', width: 60 } as const
    records[authorKey] = { ...record, overrides: { inlineImage } }
    consumer.refresh()
    const image = paragraph.querySelector('img')!
    createFlowBilateralDom().applyFlowBilateralDomGaps(paragraph, [{ node: text, offset: 4, width: 100 }])
    const right = paragraph.lastChild as Text
    consumer.refresh()
    expect(consumer.targets()).toEqual([text])
    expect(consumer.describe(right)).toMatchObject({ authorKey, bindingStatus: 'bound', initialValue: '前半句，后半句。' })
    expect(paragraph.querySelector('img')).toBe(image)
    records[authorKey] = { ...record, overrides: { inlineImage, text: '前半句，新后句。' } }
    consumer.refresh()
    expect(paragraph.textContent).toBe('前半句，新后句。')
    const saved = patchHtmlAuthoringRecords('<html><body></body></html>', records)
    expect(readHtmlAuthoringRecords(saved)[authorKey]?.overrides.inlineImage?.side).toBe('both')
    expect(refreshHtmlAuthoringConsumer(saved)).toContain('data-flow-bilateral-gap')
    records[authorKey] = { ...record, overrides: { inlineImage: { ...inlineImage, side: 'right' } } }
    consumer.refresh()
    expect(image.style.cssFloat).toBe('right')
    expect(paragraph.textContent).toBe('前半句，后半句。')
    expect(paragraph.childNodes).toHaveLength(2)
    const sided = patchHtmlAuthoringRecords(saved, records)
    expect(sided).not.toContain('data-flow-bilateral-gap')
    expect(refreshHtmlAuthoringConsumer(sided, undefined, { editing: true })).toContain('data-flow-bilateral-gap')
  } finally { consumer.dispose(); root.remove() }
})

it('keeps a renamed keyed JSX leaf bound after projecting its image', () => {
  const root = document.createElement('div')
  document.body.append(root)
  root.innerHTML = '<p data-id="place">室外</p>'
  const records: HtmlAuthoringRecords = {}
  const consumer = createDomAuthoring(root, { records: () => records })
  try {
    const paragraph = root.querySelector('p')!
    const { authorKey, record } = consumer.describe(paragraph.firstChild!)!
    records[authorKey] = { ...record, binding: { ...record.binding, jsxLiteral: true },
      overrides: { inlineImage: { src: 'place.png', alt: '', side: 'left', width: 50 } } }
    paragraph.textContent = '室内'
    consumer.refresh()
    const image = paragraph.querySelector('img')
    expect(image).not.toBeNull()
    consumer.refresh()
    expect(paragraph.querySelector('img')).toBe(image)
    expect(paragraph.textContent).toBe('室内')
  } finally { consumer.dispose(); root.remove() }
})

it('keeps the image with one generated paragraph through redraw, editing, undo and standalone replay', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  const opening = '<section id="story"><p>雨还在下。</p><p>下一步？</p></section>'
  root.innerHTML = opening
  let records: HtmlAuthoringRecords = {}
  let consumer = createDomAuthoring(root, { records: () => records })
  try {
    const paragraph = root.querySelector('p')!, text = paragraph.firstChild!
    const { authorKey, record } = consumer.describe(text)!
    const inlineImage = { src: 'data:image/svg+xml,%3Csvg%2F%3E', alt: '小伞', side: 'right', width: 80 } as const
    records[authorKey] = { ...record, overrides: { inlineImage } }
    consumer.refresh()
    const image = paragraph.querySelector('img')!
    expect(image).toMatchObject({ alt: '小伞', width: 80, style: { cssFloat: 'right', maxWidth: '42%' } })
    expect(paragraph.style.display).toBe('flow-root')
    expect(consumer.targets()).toEqual([text, root.querySelector('p + p')!.firstChild])
    expect(consumer.describe(text)).toMatchObject({ authorKey, bindingStatus: 'bound' })
    records[authorKey] = { ...record, overrides: { inlineImage, text: '撑起小伞。' } }
    consumer.refresh()
    expect(paragraph.querySelector('img')).toBe(image)
    expect(text.nodeValue).toBe('撑起小伞。')
    const saved = patchHtmlAuthoringRecords('<html><body></body></html>', records)
    records[authorKey] = { ...record, overrides: { text: '撑起小伞。' } }
    consumer.refresh()
    expect(root.querySelector('img')).toBeNull()
    expect(paragraph.style.display).toBe('')
    expect(text.nodeValue).toBe('撑起小伞。')
    consumer.dispose()

    root.replaceChildren()
    records = readHtmlAuthoringRecords(saved)
    const factory = new Function('return ' + domAuthoringFactorySource())() as typeof createDomAuthoring
    consumer = factory(root, { records: () => records })
    const render = async (markup: string) => {
      root.innerHTML = markup
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    await render(opening)
    expect(root.querySelector('p > img')?.getAttribute('src')).toBe(inlineImage.src)
    await render('<section id="story"><p>天晴了。</p><p>下一步？</p></section>')
    expect(root.querySelector('img')).toBeNull()
    await render(opening)
    expect(root.querySelectorAll('img')).toHaveLength(1)
    expect(root.querySelector('p')!.textContent).toBe('撑起小伞。')
    await render('<section id="story"><p>雨还在下。</p><p>雨还在下。</p></section>')
    expect(root.querySelector('img')).toBeNull()
  } finally { consumer.dispose(); root.remove() }
})
