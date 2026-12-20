import { domAuthoringFactorySource } from '../../components/web/authoringDom'
import { captionFormat } from '../../components/web/workbookCaption'
import type { ComponentAuthorField, ComponentEdit, CourseProjectV10, JsonValue } from '../../shared/contracts/component-platform'
import { projectWorkbookRuntime, workbookReadings } from '../../shared/workbench/workbookRuntime'
import { linkedWorkbookCells } from './programCellReadings'
import { runProgramProbe } from './programDiscovery'

// Use the normal playback resolver in an inert copy. No input, navigation,
// worksheet write or selector inferred from the text being edited.
export function observeCaption(project: CourseProjectV10, spot: ComponentAuthorField & { instanceId: string },
  value: JsonValue, edits: ComponentEdit[]) {
  const { instanceId, authorKey, binding, scope } = spot
  const instance = project.instances[instanceId]
  if (!instance?.authoring?.workbookProgram || !authorKey || !binding || binding.textSlot || spot.kind !== 'text'
    || spot.sourceRegion || typeof value !== 'string' || instance.authoring.records?.[authorKey]?.workbookReading
    || !edits.some(e => e.type === 'authoring.set' && e.path[0] === 'records')) return
  const format = captionFormat(binding.baseline, value)
  if (!format) return
  const candidates = linkedWorkbookCells(project, instance).filter(cell => cell.value === format.value)
  const original = workbookReadings(instance.authoring)
  if (!original || !candidates.length) return
  const factory = domAuthoringFactorySource(false, 'playback')
  const location = (workbookSnapshot: string, baseline: string) => {
    const authoring = { ...instance.authoring, workbookProgram: undefined, workbookSnapshot }
    const { html } = projectWorkbookRuntime({ ...instance, authoring }).data as { html: string }
    const record = { kind: 'text', scope, binding: { ...binding, baseline }, overrides: {} }
    return runProgramProbe<string | null>(nonce => {
      const script = `addEventListener('load',()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
        const session=(${factory})(document.documentElement,{records:()=>({label:${JSON.stringify(record)}})})
        let node=session.boundTarget('label')
        const path=[]
        while(node?.parentNode){
          path.push(Array.prototype.indexOf.call(node.parentNode.childNodes,node))
          node=node.parentNode
        }
        const result=node===document ? path.join('/') : null
        session.dispose()
        parent.postMessage({nonce:${JSON.stringify(nonce)},result},'*')
      })),{once:true})`
      return html + '<script>' + script.replace(/<\/script/gi, '<\\/script') + '</script>'
    })
  }
  return (async (): Promise<ComponentEdit | undefined> => {
    // Recovery may follow moved text. An adjacent static label must not
    // stand in for the observed node when only a reading was varied.
    const before = await location(original, binding.baseline)
    if (!before) return
    const data = JSON.parse(original)
    const sheets = [data, ...data.additional ?? []]
    let observed
    for (const { reading } of candidates) {
      const cells = sheets.find(s => (s.originalName ?? s.name) === reading.sheet)?.cells
      if (cells?.[reading.cell] !== format.value) continue
      cells[reading.cell] = format.value + 1
      const hit = await location(JSON.stringify(data), format.original(format.value + 1))
      cells[reading.cell] = format.value
      if (hit === undefined) return
      if (hit !== before) continue
      if (observed) return
      observed = reading
    }
    if (observed) return { type: 'authoring.set', instanceId, path: ['records', authorKey, 'workbookReading'],
      value: { sheet: observed.sheet, cell: observed.cell } }
  })().catch(() => undefined)
}
