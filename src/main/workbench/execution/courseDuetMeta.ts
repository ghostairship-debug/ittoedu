import type { CourseInput } from './coursePage'
import type { Surface } from './courseRoutes'
import { materials, materialSets } from './courseMaterials'
import { duetNav } from './courseDuetNav'
import { spread } from './courseLayouts'

// Authored combinations, not an inference from lesson text or grade. The same
// composition also accepts individual changes to paper, rhythm and geometry.
const editions = {
  1:{material:materialSets[1], nav:'trail', heading:'pennant', body:'stage', options:'press'},
  2:{material:materialSets[2], nav:'folio', heading:'rule', body:'spread', options:'line'},
  3:{material:materialSets[3], nav:'studio', heading:'rule', body:'spread', options:'press'},
} as const

export function metaCourse(index:keyof typeof editions, input:CourseInput): Surface {
  const config = editions[index]
  const parts = [materials(config.material), spread(config), duetNav(config.nav,input)]
  return {
    html:parts.map(p => p.html).join('\n'),
    css:parts.map(p => p.css).join('\n'),
    script:parts.map(p => p.script).join('\n;'),
  }
}
