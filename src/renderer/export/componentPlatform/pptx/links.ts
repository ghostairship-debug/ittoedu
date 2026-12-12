import { strFromU8, strToU8 } from 'fflate'
import { componentInteractionDataSchema } from '../../../../shared/componentInteractionData'
import type { ComponentInstance } from '../../../../shared/contracts/component-platform'
import type { ComponentPptxPage, ComponentPptxDiagnostic } from './types'

const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const drawings = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const officeRelations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRelations = 'http://schemas.openxmlformats.org/package/2006/relationships'

/** Resolve after final page filtering and capture failures. A skipped page must
 * never send a click to the slide that happens to take its original number. */
export class PptxPageLinks {
  private names = new Map<string, string[]>()
  private jumps = new Map<string, string | null>()
  constructor(private surfaceId: string, private report: (diagnostic: ComponentPptxDiagnostic) => void) {}

  record(id: string, name: string) {
    if (!this.names.has(id)) this.names.set(id, [])
    this.names.get(id)!.push(name)
  }
  collect(instance: ComponentInstance) {
    if (!instance.attachments?.some(({ instanceId, target }) => instanceId === instance.id &&
      (target.kind === 'surface' && target.surfaceId === this.surfaceId || target.kind === 'instance' && target.instanceId === this.surfaceId))) return false
    const parsed = componentInteractionDataSchema.safeParse(instance.data)
    if (!parsed.success) return false
    let complete = true
    for (const rule of parsed.data.rules) {
      if (!rule.enabled) continue
      if (rule.trigger.type !== 'node.click') { complete = false; continue }
      const id = rule.trigger.nodeId, step = rule.actions[0]
      if (this.jumps.has(id) || rule.conditions.length || rule.actions.length !== 1 || step.delayMs ||
          step.action.type !== 'scene.go' || step.action.targetStateId || step.action.transition) {
        complete = false; this.jumps.set(id, null); continue
      }
      this.jumps.set(id, step.action.sceneId)
    }
    return complete
  }
  get needed() { return [...this.jumps.values()].some(Boolean) }
  apply(files: Record<string, Uint8Array>, index: number, pages: ComponentPptxPage[]) {
    const path = `ppt/slides/slide${index}.xml`, relPath = `ppt/slides/_rels/slide${index}.xml.rels`
    const parser = new DOMParser()
    const slide = parser.parseFromString(strFromU8(files[path]!), 'application/xml')
    const rels = parser.parseFromString(strFromU8(files[relPath]!), 'application/xml')
    const destinations = new Map(pages.map((page, n) => [page.id, n + 1]))
    const relationIds = new Set(Array.from(rels.documentElement.children, node => node.getAttribute('Id')))
    const nodes = new Map<string, Element | null>()
    for (const node of Array.from(slide.getElementsByTagNameNS(presentation, 'cNvPr'))) {
      const name = node.getAttribute('name')
      if (name) nodes.set(name, nodes.has(name) ? null : node)
    }
    let counter = 0
    for (const [id, target] of this.jumps) {
      if (!target) continue
      const number = destinations.get(target)
      const shapes = (this.names.get(id) ?? []).map(name => nodes.get(name))
      if (!number || !shapes.length || shapes.some(node => !node || node.getElementsByTagNameNS(drawings, 'hlinkClick').length)) {
        this.report({ severity: 'warning', code: 'page-link-omitted', instanceId: id, surfaceId: this.surfaceId,
          message: number ? '无法唯一对应原生对象，点击跳转保留在工程中。' : '目标页未包含在输出中，已省略该点击跳转。' })
        continue
      }
      let rid = ''
      do { rid = 'rIdGuoling' + ++counter } while (relationIds.has(rid))
      const rel = rels.createElementNS(packageRelations, 'Relationship')
      rel.setAttribute('Id', rid); rel.setAttribute('Type', officeRelations + '/slide')
      rel.setAttribute('Target', `slide${number}.xml`)
      rels.documentElement.appendChild(rel)
      for (const node of shapes) {
        const link = slide.createElementNS(drawings, 'a:hlinkClick')
        link.setAttributeNS(officeRelations, 'r:id', rid)
        link.setAttribute('action', 'ppaction://hlinksldjump')
        node!.prepend(link)
      }
    }
    if (!counter) return
    const serializer = new XMLSerializer()
    files[path] = strToU8(serializer.serializeToString(slide))
    files[relPath] = strToU8(serializer.serializeToString(rels))
  }
}
