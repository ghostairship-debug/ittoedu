import type { PptxAdvancedEdit } from '../../../shared/workbench/officeFiles'
import { children, descendants, NS, OfficePackage } from './officePackage'
import { paragraphText, replaceParagraphs } from './pptxParagraphs'

// Slide numbers, headers and the slide image are separate placeholders on a notes page.
export function noteBodies(pkg: OfficePackage, part: string) {
  return descendants(pkg.xml(part), NS.slide, 'sp')
    .filter(shape => descendants(shape, NS.slide, 'ph')[0]?.getAttribute('type') === 'body')
    .flatMap(shape => children(shape, NS.slide, 'txBody'))
}

export function inspectSpeakerNotes(pkg: OfficePackage, part?: string) {
  if (!part || !pkg.parts[part]) return {}
  const bodies = noteBodies(pkg, part)
  const notes = bodies.flatMap(body => children(body, NS.drawing, 'p').map(paragraphText)).join('\n') || undefined
  return bodies.length === 1 ? { notes, notesPart: part, notesVersion: pkg.partVersion(part) } : { notes }
}

export function editSpeakerNotes(pkg: OfficePackage, part: string | undefined, edit: Extract<PptxAdvancedEdit, { type: 'notes' }>) {
  if (!part || part !== edit.notesPart || !pkg.parts[part] || pkg.partVersion(part) !== edit.notesVersion)
    throw new Error('演讲者备注部件或版本已改变，请重新读取本页备注。')
  const bodies = noteBodies(pkg, part)
  if (bodies.length !== 1) throw new Error('无法唯一定位本页演讲者备注正文。')
  const body = bodies[0], paragraphs = children(body, NS.drawing, 'p')
  if (!replaceParagraphs(body, paragraphs, edit.text, false)) return
  // A shorter script must not retain blank lines from the previous script.
  for (const extra of paragraphs.slice(edit.text.split('\n').length)) body.removeChild(extra)
  pkg.write(part)
}
