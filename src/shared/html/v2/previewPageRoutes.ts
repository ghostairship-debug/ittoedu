import { inspectProgramRoutes } from '../programRoutes'
import type { Syntax } from '../programRouteSyntax'
import { htmlMenuRoutes, type MenuRoute } from './htmlMenuRoutes'

/** A temporary projection in the editing sandbox. The original program names
 * its own setter and its cursor. Neither is supplied by a navigation request. */
export function previewPageRoutes(source: string, inline?: (preview: string) => void,
  inspectSyntax?:(ast:Syntax)=>void) {
  let menu: MenuRoute[] = []
  const routes = inspectProgramRoutes(source, 'html', undefined, ast => { menu = htmlMenuRoutes(ast) }, inspectSyntax)
  const binding = routes?.previewBinding
  if (binding && inline) {
    const { offset, name, cursor } = binding
    const slot = 'globalThis[Symbol.for("guoling.glx.innerPage")]'
    inline(source.slice(0, offset) + ';' + slot + '=[' + name + ',()=>' + cursor + '];' + source.slice(offset))
  }
  const program = routes?.previewFunction ? {
    name: routes.previewFunction, selector: routes.previewSelector, bound: !!binding,
    titles: routes.pages.map(page => page.title),
  } : undefined
  // Create the getter in the document's global lexical environment. An
  // editor bridge local variable can have the same name as the page cursor.
  const cursor = routes?.previewCursor ? '()=>' + routes.previewCursor : 'undefined'
  return { program, menu, cursor, binding, position: binding?.cursor ?? routes?.previewCursor }
}
