import type { ComponentAuthorField } from '../../shared/contracts/component-platform/runtime'
import { locateHtmlAuthorRecordSource } from '../../shared/html/htmlSourceLocator'
import { HtmlSourceAnalysis } from '../documentFiles/html/htmlSourceAnalysis'
import { htmlSourceClues, lineAt } from '../documentFiles/html/htmlSourceClues'

/** Rebind on the editable entry. The canvas may be running a different, assembled copy. */
export function programSourceFocus(source?: string, field?: ComponentAuthorField) {
  if (!source || !field?.binding || field.bindingStatus === 'unresolved' || field.scope?.['document:path']) return
  const hit = locateHtmlAuthorRecordSource(source, {
    kind: field.kind, binding: field.binding, scope: field.scope, overrides: {},
  }, field.authorKey ?? '')
  const step = hit?.path.at(-1)
  if (!hit || !step) return
  const { start: from, end: to } = hit.elementSpan
  const clues = htmlSourceClues(new HtmlSourceAnalysis(source), {
    path: [{ name: step.tag, id: step.attributes?.id ?? '', classes: step.attributes?.class ?? '' }],
    directText: field.kind === 'text' ? hit.value.trim() : '',
  })
  return { element: { from, to }, line: lineAt(source, from),
    clues: clues.map(clue => ({ ...clue, line: lineAt(source, clue.address.from) })) }
}
