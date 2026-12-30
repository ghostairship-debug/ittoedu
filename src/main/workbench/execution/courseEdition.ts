import type { CourseInput } from './coursePage'
import { fixedPlay } from './courseFixedPlay'
import { fixedRead } from './courseFixedRead'
import { fixedLab } from './courseFixedLab'
import { metaCourse } from './courseDuetMeta'

// Explicit preselection only. No inference from the user's wording, grade,
// manuscript or model. A normal desktop process has no assigned edition.
const editions = {
  'fixed-1': {name:'play', render:fixedPlay},
  'fixed-2': {name:'read', render:fixedRead},
  'fixed-3': {name:'lab', render:fixedLab},
  'meta-1': {name:'first', render:(input:CourseInput)=>metaCourse(1,input)},
  'meta-2': {name:'second', render:(input:CourseInput)=>metaCourse(2,input)},
  'meta-3': {name:'third', render:(input:CourseInput)=>metaCourse(3,input)},
} as const
export type CourseEdition = keyof typeof editions
const selected = process.env.GUOLING_DUET
export const assignedEdition = selected && Object.hasOwn(editions,selected) ? selected as CourseEdition : undefined

export function editionSurface(key:CourseEdition,input:CourseInput) {
  const {name,render} = editions[key]
  return {name,surface:render(input)}
}
