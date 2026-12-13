import path from 'node:path'
import { children, descendants, NS, type OfficePackage } from './officePackage'

/** Read outline metadata without substituting or rewriting localized style IDs. */
export function readDocxOutline(pkg: OfficePackage, paragraphs: Element[]): Array<{ index: number; level: number }> {
  const main = pkg.main(), relPart = path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')
  const relation = pkg.parts[relPart] && descendants(pkg.xml(relPart), NS.relationship, 'Relationship').find(node => node.getAttribute('Type')?.endsWith('/styles'))
  const part = relation && pkg.relationships(main).get(relation.getAttribute('Id') ?? '')
  const styles = part && pkg.parts[part] ? descendants(pkg.xml(part), NS.word, 'style').filter(style => style.getAttributeNS(NS.word, 'type') === 'paragraph') : []
  const byId = new Map(styles.map(style => [style.getAttributeNS(NS.word, 'styleId') ?? '', style]))
  const defaultStyle = styles.find(style => style.hasAttributeNS(NS.word, 'default') && !['0', 'false', 'off'].includes(style.getAttributeNS(NS.word, 'default') ?? ''))?.getAttributeNS(NS.word, 'styleId')
  const levelOf = (properties?: Element): number | undefined => {
    const node = properties && children(properties, NS.word, 'outlineLvl')[0]
    if (!node) return undefined
    const value = node.hasAttributeNS(NS.word, 'val') ? Number(node.getAttributeNS(NS.word, 'val')) : 9
    return Number.isInteger(value) && value >= 0 && value <= 9 ? value : 9
  }
  const cached = new Map<string, number | undefined>()
  const styleLevel = (id?: string | null) => {
    if (!id) return undefined
    if (cached.has(id)) return cached.get(id)
    const seen = new Set<string>()
    let current: string | undefined | null = id, level: number | undefined, builtInLevel: number | undefined
    while (current && !seen.has(current) && seen.size < 64) {
      seen.add(current); const style = byId.get(current)
      if (!style) break
      level = levelOf(children(style, NS.word, 'pPr')[0]); if (level !== undefined) break
      // The docx writer's built-in Heading styles can omit outlineLvl. Explicit
      // paragraph or inherited levels, including body text (9), take precedence.
      const heading = /^Heading([1-9])$/.exec(current)
      if (heading && children(style, NS.word, 'name')[0]?.getAttributeNS(NS.word, 'val')?.toLowerCase() === `heading ${heading[1]}`) {
        builtInLevel ??= Number(heading[1]) - 1
      }
      current = children(style, NS.word, 'basedOn')[0]?.getAttributeNS(NS.word, 'val')
    }
    level ??= builtInLevel
    cached.set(id, level); return level
  }
  return paragraphs.flatMap((paragraph, index) => {
    const properties = children(paragraph, NS.word, 'pPr')[0]
    const level = levelOf(properties) ?? styleLevel(properties && children(properties, NS.word, 'pStyle')[0]?.getAttributeNS(NS.word, 'val') || defaultStyle)
    return level !== undefined && level < 9 ? [{ index, level }] : []
  })
}
