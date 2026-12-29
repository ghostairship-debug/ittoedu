// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { textTarget } from '../../src/core/v2/guolingLinkageTargets'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { applyOfficeContentOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { htmlReadingFields, stageReading } from '../../src/renderer/glx/GlxBindingsHtml'
import { artwork } from '../../src/renderer/glx/GlxInsertMenu'
import { svgEdit } from '../../src/renderer/glx/GlxSvgEditor'
import { SvgSourceEditor } from '../../src/renderer/ui/SvgSourceEditor'
import { svgMediaContext } from '../../src/renderer/ui/svgMediaContext'
import { bend, svgVertices } from '../../src/renderer/ui/svgVertices'
import { drawShape } from '../../src/renderer/ui/svgShapes'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const shape = (raw: string) => new DOMParser().parseFromString(raw, 'image/svg+xml')

it('applies an AI suggestion to the selected vector layer and preserves its event, binding and sibling', async () => {
  const svg = shape('<svg xmlns="http://www.w3.org/2000/svg"><text id="prompt" onclick="ask()" transform="scale(2)">原句</text><text>原句</text></svg>')
  const layer = svg.querySelector('text')!
  const context = (linked: boolean) => svgMediaContext({ id: 'svg', version: '1', label: '文字', linked, layer,
    preview: () => undefined, edit: action => action(layer) })
  await expect(context(true).apply({ text: '改写', fill: '#112233' })).rejects.toThrow('原格')
  await expect(context(false).apply({ onclick: 'replace()' })).rejects.toThrow('图层属性')
  expect(layer.hasAttribute('fill')).toBe(false)
  await context(false).apply({ text: '<示例>', fill: '#112233', fontSize: 22, dx: 12 })
  expect(layer.getAttribute('onclick')).toBe('ask()')
  expect(layer.id).toBe('prompt')
  expect(layer.getAttribute('transform')).toBe('translate(12 0) scale(2)')
  expect(layer.getAttribute('fill')).toBe('#112233')
  expect(layer.getAttribute('font-size')).toBe('22')
  expect(layer.textContent).toBe('<示例>')
  expect(layer.childElementCount).toBe(0)
  expect(layer.nextElementSibling?.textContent).toBe('原句')
})

it('edits a standard arrow, its bend and a relative path without rewriting the remaining geometry', () => {
  const arrow = shape(artwork('箭头'))
  const shaft = arrow.querySelector('line')!
  svgVertices(shaft)[1].apply(shaft, 210, 44)
  bend(shaft)
  const line = arrow.querySelector('polyline')!
  expect(line.getAttribute('marker-end')).toBe('url(#arrow)')
  expect(line.getAttribute('points')).toBe('8,32 109,38 210,44')
  svgVertices(line)[1].apply(line, 60, 14)
  expect(line.getAttribute('points')).toBe('8,32 60,14 210,44')
  bend(line, 1)
  expect(line.getAttribute('points')).toBe('8,32 210,44')
  const leaf = arrow.querySelector('path')!
  leaf.setAttribute('d', 'M0 0 l40 0 c10 0 20 10 20 40Z')
  const points = svgVertices(leaf)
  expect(points).toHaveLength(5)
  expect(points[3].anchors).toEqual([{ x: 40, y: 0 }])
  points[4].apply(leaf, 55, 21)
  expect(leaf.getAttribute('d')).toBe('M0 0 l40 0 c10 0 15 21 20 40Z')
  points[1].apply(leaf, 50, 8)
  expect(leaf.getAttribute('d')).toBe('M0 0 l50 8 c0 -8 10 2 10 32Z')
})

it('keeps existing shared paint servers and isolates new color stops, line caps and arrows', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const applied = vi.fn(async (_source: string) => {})
  const source = '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="both">' +
    '<stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>' +
    '<path d="M1 1L20 1L20 20Z" fill="url(#both)" stroke="#003322"/><rect fill="url(#both)" width="8" height="8"/></svg>'
  render(<SvgSourceEditor source={source} onApply={applied} onClose={() => {}} />)
  const change = (key: string, value: string) => fireEvent.change(screen.getByLabelText(key), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: '添加填充色标' }))
  change('填充色标 2', '#ac4621')
  change('填充色标 2位置', '38')
  change('起点箭头', 'open')
  change('终点箭头', 'triangle')
  change('线型', '12 8')
  change('描边', '#f04516')
  fireEvent.click(screen.getByRole('button', { name: '应用到当前图片' }))
  await waitFor(() => expect(applied).toHaveBeenCalledTimes(1))
  const svg = shape(applied.mock.calls[0][0])
  const path = svg.querySelector('svg > path')!
  expect(svg.querySelector('rect')?.getAttribute('fill')).toBe('url(#both)')
  expect(svg.getElementById('both')!.childElementCount).toBe(2)
  const gradient = svg.getElementById(path.getAttribute('fill')!.slice(5,-1))!
  expect(gradient.childElementCount).toBe(3)
  expect(gradient.children[1].getAttribute('stop-color')).toBe('#ac4621')
  expect(gradient.children[1].getAttribute('offset')).toBe('38%')
  expect(path.getAttribute('stroke-dasharray')).toBe('12 8')
  for (const side of ['start','end']) {
    const marker = svg.getElementById(path.getAttribute('marker-'+side)!.slice(5,-1))!
    expect(marker.getAttribute('orient')).toBe('auto-start-reverse')
    expect(marker.firstElementChild?.getAttribute(side==='start'?'stroke':'fill')).toBe('#f04516')
  }
})

it('keeps reversed stroke endpoints and adjusts brace curvature inside its viewport', async () => {
  const { frame, source } = drawShape('箭头',{ x:420,y:222 },{ x:16,y:222 })
  const points = svgVertices(shape(source).querySelector('line')!)
  expect(points.map(p => [frame.x+p.x, frame.y+p.y])).toEqual([[420,222],[16,222]])
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const applied = vi.fn(async (_source: string) => {})
  const brace = artwork('括号')
  render(<SvgSourceEditor source={brace} onApply={applied} onClose={() => {}} />)
  fireEvent.change(screen.getByLabelText('括号曲率'), { target: { value: '90' } })
  fireEvent.click(screen.getByRole('button', { name: '应用到当前图片' }))
  await waitFor(() => expect(applied).toHaveBeenCalledTimes(1))
  const path = shape(applied.mock.calls[0][0]).querySelector('path')!
  expect(path.getAttribute('d')).not.toBe(shape(brace).querySelector('path')!.getAttribute('d'))
  expect(svgVertices(path).filter(p => p.anchors)).toHaveLength(4)
})

it('keeps SVG styles and a new label together and forwards the exact text layer to binding', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const applied = vi.fn(async (_source: string, _action?: unknown) => {})
  render(<SvgSourceEditor source={artwork('矩形')} bindings={new Map()} onApply={applied} onClose={() => {}} />)
  for (const [key, value] of [['填充', '#d18165'], ['描边', '#387812'], ['圆角', '15'], ['线宽', '3']])
    fireEvent.change(screen.getByLabelText(key), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: '添加文字' }))
  fireEvent.change(screen.getByLabelText('图层文字'), { target: { value: '42 人' } })
  fireEvent.click(screen.getByRole('button', { name: '应用并联动原格' }))
  await waitFor(() => expect(applied).toHaveBeenCalledTimes(1))
  const [source, action] = applied.mock.calls[0]
  const svg = shape(source)
  const rect = svg.querySelector('rect')!
  expect(['fill', 'stroke', 'rx', 'stroke-width'].map(attr => rect.getAttribute(attr))).toEqual(['#d18165', '#387812', '15', '3'])
  const label = svg.querySelector('text')!
  expect(action).toMatchObject({ type: 'bind', id: label.id })
  expect(textTarget('标注.svg', label.id, source).current).toBe('42 人')
})

it('adds a field id to imported SVG text and skips definitions and non-text elements', () => {
  const imported = '<svg xmlns="http://www.w3.org/2000/svg"><title>图题</title><defs><text>示例</text></defs><text>42 人</text></svg>'
  const fields = htmlReadingFields(imported, true)
  expect(fields.map(field => field.value)).toEqual(['42 人'])
  const target = stageReading('标注.svg', imported, fields[0].element!)
  expect(textTarget(target.targetPath, target.targetField, target.staged!.after).current).toBe('42 人')
})

it('edits only the chosen SVG, retaining its jump and live cell through undo, redo and save', async () => {
  const browserArray = globalThis.Uint8Array
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
  onTestFinished(() => { globalThis.Uint8Array = browserArray })
  const { bytes } = await applyOfficeContentOffThread(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '原表', rows: [['人数', 42]] }] })
  const path = '图形/名单.svg', book = '原表.xlsx'
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text id="count" fill="red">42 人</text></svg>'
  const blocks = ['one', 'two'].map((id, i) => ({ id, pageId: 'start', shared: true, path,
    frame: { x: i * 120, y: 0, w: 100, h: 40, z: 1 }, onClick: { pageId: 'start' } }))
  const h = await glxOfficeSession({ [path]: svg, [book]: bytes,
    '.guoling/canvas.json': JSON.stringify({ blocks, cameras: [], states: [] }) }, { links: [
    { id: 'read', from: { path: book, sheet: '原表', field: 'B1' }, to: { path, field: 'count', suffix: ' 人' } },
  ] })
  const project = h.snapshot(), updated = svg.replace('red', 'green')
  const change = svgEdit(project, project.canvas.blocks[1], updated, true)
  await operateGlx(h.host, undefined!, { type: 'sources', changes: change.changes, operations: change.operations,
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision })
  expect(h.snapshot().canvas.blocks[1]).toMatchObject({ ...blocks[1], path: change.path })
  expect(h.snapshot().files[path]).toBe(svg)
  expect((await h.history('undo')).canvas.blocks).toEqual(project.canvas.blocks)
  await h.history('redo')
  await h.edit(book, [{ sheet: '原表', cell: 'B1', value: 87 }])
  const saved = await h.save()
  expect(saved.files[path]).toBe(svg.replace('42', '87'))
  expect(saved.files[change.path]).toBe(updated.replace('42', '87'))
}, 20000)
