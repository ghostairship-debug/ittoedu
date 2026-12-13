import { z } from 'zod'
import { jsonValueSchema } from '../../shared/contracts/component-platform/schema'
import { chartTableDataSchema } from '../../components/chart/data'
import { shapeDataSchema } from '../../components/shape/data'
import { tableContentInputSchema } from '../../components/table/data'
import type { ComponentEdit, CourseProjectV10 } from '../../shared/contracts/component-platform'
import { captureComponentOperation, applyComponentOperation } from '../drivers/courseV10Operations'
import { planRelativeComponents } from '../course/composeRelativeComponents'
import { planComposeArtwork } from '../course/composeArtwork'
import { planComposeReveal } from '../course/composeReveal'

export const componentComposeDescription =
  '围绕已选原生对象创作，一次撤销。本体和新增原生项各用 appearance 和 style 指定专业外观和 CSS。add 在同一自由容器创建独立可编辑对象，移动锚点时跟随。behind/front 贴框并按 padding 外扩，其他方向按 gap 排开；上下默认同宽。kind=art 用 html 提供自绘 HTML/SVG 装饰，不覆盖本体。点击锚点时 reveal=true 的项出现，reveal="until-click" 的项退场，可同位替换。正文另用 text.replace，可与此操作同批。'

const fields = z.record(z.string(), jsonValueSchema)
const member = z.object({
  kind: z.enum(['text','formula','shape','table','chart','input','art']),
  name: z.string().trim().min(1).optional(),
  relation: z.enum(['behind','front','below','above','left','right']),
  gap: z.number().finite().optional(), padding: z.number().nonnegative().optional(),
  align: z.enum(['start','center','end','stretch']).optional(),
  width: z.number().positive().optional(), height: z.number().positive().optional(),
  reveal: z.union([z.boolean(), z.literal('until-click')]).optional(), appearance: fields.optional(), style: fields.optional(), text: z.string().optional(),
  html: z.string().trim().min(1).optional(), shapeType: shapeDataSchema.shape.shapeType.optional(),
  table: tableContentInputSchema.optional(), chart: chartTableDataSchema.optional(),
}).strict().superRefine((item,ctx) => {
  const overlay = item.relation === 'behind' || item.relation === 'front'
  if (item.align === 'stretch' && !overlay) {
    const axis = item.relation === 'above' || item.relation === 'below' ? 'width' : 'height'
    if (item[axis] !== undefined) ctx.addIssue({ code: 'custom', path: [axis], message: '拉伸时该尺寸跟随参考对象，指定尺寸时请去掉 stretch' })
  }
  if (item.kind === 'art' && (!overlay || !item.html)) ctx.addIssue({code:'custom',message:'装饰需要 html 和 behind 或 front 方位'})
  for (const [field,ok] of Object.entries({
    html:item.kind==='art', text:item.kind==='text'||item.kind==='formula', appearance:item.kind!=='art', style:item.kind!=='art',
    shapeType:item.kind==='shape', chart:item.kind==='chart', table:item.kind==='table',
    align:!overlay, gap:!overlay, padding:overlay, width:!overlay, height:!overlay,
  })) if (!ok && Object.hasOwn(item,field)) ctx.addIssue({code:'custom',path:[field],message:'此字段不适用于指定的对象或方位'})
})
export const componentComposeInputSchema = z.object({
  target: z.string().min(1), appearance: fields.optional(), style: fields.optional(),
  add: z.array(member).min(1).optional(),
}).strict().refine(input => input.add || Object.keys(input.appearance ?? {}).length || Object.keys(input.style ?? {}).length,
  '请提供要改的外观或要添加的对象')

type Member = z.infer<typeof member>
type Anchor = { surfaceId: string; instanceId: string; stateId?: string | null }

/** All creations use the same planners as native edits. Only local references are resolved here. */
export function composeAdditions(project: CourseProjectV10, anchor: Anchor, items: Member[]) {
  const edits: ComponentEdit[] = [], ids: string[] = [], reveal: string[] = [], hide: string[] = [], warnings: string[] = []
  let working = project
  const append = (next: ComponentEdit[]) => {
    edits.push(...next)
    working = applyComponentOperation(working, captureComponentOperation(working,next,[],{deferTextRelationships:true}))
  }
  const native = items.flatMap(({ kind, ...item }, index) => kind === 'art' ? [] : [{ index, item: { ...item, kind } }])
  if (native.length) {
    const plan = planRelativeComponents(working, anchor, native.map(row => row.item))
    append(plan.edits)
    warnings.push(...plan.diagnostics.map(d => d.message))
    native.forEach(({index}, i) => { ids[index] = plan.instanceIds[i] })
  }
  for (const [index,item] of items.entries()) {
    if (item.kind !== 'art') continue
    const layer = planComposeArtwork(working, anchor, { relation:item.relation === 'front' ? 'front' : 'behind',
      html:item.html!, padding:item.padding, name:item.name })
    append(layer.edits)
    ids[index] = layer.instanceIds[0]
  }
  items.forEach((item, index) => {
    if (item.reveal === true) reveal.push(ids[index])
    if (item.reveal === 'until-click') hide.push(ids[index])
  })
  if (reveal.length || hide.length) edits.push(...planComposeReveal(working, anchor.instanceId, reveal, hide))
  return { edits, ids, warnings, working }
}
