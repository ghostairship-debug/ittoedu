import type { ComponentAuthorBindingStep, ComponentAuthorSpot } from '../../shared/contracts/component-platform/runtime'
import { documentTextContentSchema, plainDocumentText } from '../../shared/document/content'
import { authorFieldIdentity } from '../documents/interactionSelection'
import { authorInlineGraphic } from '../../shared/html/inlineGraphic'

export type ProgramLayerField = { id: string; label: string; spot: ComponentAuthorSpot }
type LayerBlock = { key: string; control?: string; text?: string; fields: ProgramLayerField[] }
type LayerRegion = { key: string; title: string; blocks: LayerBlock[] }

const landmarks = new Map(Object.entries({
  main: '正文', header: '页眉', footer: '页脚', article: '文章', section: '内容区', aside: '侧栏',
  nav: '导航', navigation: '导航', region: '内容区', dialog: '对话框', form: '表单', table: '表格', figure: '图表',
}))
const controls = new Map(Object.entries({
  button: '按钮', a: '链接', link: '链接', summary: '展开项', tab: '选项卡', checkbox: '复选项', radio: '单选项',
}))
const tag = (step: ComponentAuthorBindingStep) => step.attributes?.role || step.tag
const clean = (value?: string) => value?.replace(/\s+/gu, ' ').trim() ?? ''
const name = (step?: ComponentAuthorBindingStep) => clean(step?.attributes?.['aria-label'])

function labelOf(spot: ComponentAuthorSpot) {
  const graphic = authorInlineGraphic(spot)
  if (graphic) return [graphic, clean(spot.displayText) || spot.binding?.path.at(-1)?.attributes?.id].filter(Boolean).join(' · ')
  if (spot.kind === 'image') return clean(spot.displayText) || name(spot.binding?.path.at(-1)) || '图片'
  if (typeof spot.displayText === 'string') return clean(spot.displayText) || '空文字'
  if (typeof spot.initialValue === 'string') return clean(spot.initialValue) || '空文字'
  const content = documentTextContentSchema.safeParse(spot.initialValue)
  return content.success ? clean(plainDocumentText(content.data)) || '空文字' : '文字'
}

// Registrations can change order after a drag or an edit. Use DOM order only for
// display within the current document. Selection and writes use real field addresses.
function compareFields(a: ComponentAuthorSpot, b: ComponentAuthorSpot) {
  const left = a.layerPath ?? a.binding?.path ?? [], right = b.layerPath ?? b.binding?.path ?? []
  for (let i = 0; i < Math.min(left.length, right.length); ++i) {
    if (left[i].index !== right[i].index) return left[i].index - right[i].index
  }
  return left.length - right.length || (a.binding?.textIndex ?? 0) - (b.binding?.textIndex ?? 0)
    || (a.sourceRegion?.start ?? 0) - (b.sourceRegion?.start ?? 0)
}

export function programLayerTree(spots: readonly ComponentAuthorSpot[]): LayerRegion[] {
  const regions = new Map<string, LayerRegion & { fallback: string; heading?: LayerBlock }>()
  const blocks = new Map<string, LayerBlock>()
  for (const spot of [...spots].sort(compareFields)) {
    const path = spot.layerPath ?? spot.binding?.path ?? []
    let control = -1, region = -1
    for (let i = path.length - 1; i >= 0; i--) {
      if (controls.has(tag(path[i]))) { control = i; continue }
      if (landmarks.has(tag(path[i])) || name(path[i]) && i < path.length - 1) { region = i; break }
    }
    const documentPath = spot.scope?.['document:path']
    const keyFor = (end: number) => JSON.stringify([documentPath, path.slice(0, end + 1)])
    const key = keyFor(region)
    let area = regions.get(key)
    if (!area) {
      const fallback = region >= 0 ? landmarks.get(tag(path[region])) ?? '内容区' : documentPath ? '嵌入内容' : '当前画面'
      area = { key, title: name(path[region]), fallback, blocks: [] }
      regions.set(key, area)
    }
    const field = { id: authorFieldIdentity(spot.instanceId, spot), label: labelOf(spot), spot }
    const anchor = spot.geometry?.textBlock
    const blockKey = control >= 0 ? keyFor(control) : anchor ? JSON.stringify([key, anchor.authorKey]) : field.id
    let block = blocks.get(blockKey)
    if (!block) {
      const button = path[control]
      block = { key: blockKey, fields: [], control: button && (name(button) || controls.get(tag(button))) }
      blocks.set(blockKey, block)
      area.blocks.push(block)
    }
    block.fields.push(field)
    if (!area.heading && path.some(step => /^h[1-6]$|^figcaption$/.test(step.tag))) area.heading = block
  }
  // Parent textIndex ignores inline children. Only the live block knows where
  // its emphasis belongs between two direct text nodes.
  for (const block of blocks.values()) {
    if (block.fields.length < 2 || !block.fields[0].spot.geometry?.textBlock) continue
    block.fields.sort((a, b) => (a.spot.geometry?.textBlock?.runIndex ?? 0) - (b.spot.geometry?.textBlock?.runIndex ?? 0))
    block.text = block.fields.map(field => field.label).join('')
  }
  return [...regions.values()].map(({ key, title, fallback, heading, blocks }) =>
    ({ key, title: title || heading?.text || heading?.fields[0].label || fallback, blocks }))
}

export function filterProgramLayers(regions: LayerRegion[], query: string): LayerRegion[] {
  const needle = clean(query).toLowerCase()
  if (!needle) return regions
  const matches = (value?: string) => value?.toLowerCase().includes(needle)
  return regions.flatMap(region => {
    // A heading can name the entire page. Prefer actual field hits, or a
    // search for that sentence would also include every unrelated paragraph.
    const blocks = region.blocks.filter(block => matches(block.control) || matches(block.text) || block.fields.some(field => matches(field.label)))
    return blocks.length ? [{ ...region, blocks }] : matches(region.title) ? [region] : []
  })
}
