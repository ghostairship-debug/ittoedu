import { analyzeHtmlAuthoringRecords, type HtmlAuthoringAnalysis } from '../../../shared/html/htmlAuthoringRecords'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { inspectHtmlSource, flattenHtmlSourceNodes, type HtmlSourceStructure, type HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { syntax, type Syntax } from '../../../shared/html/programRouteSyntax'
import { inspectProgramStructure } from '../../../shared/html/programStructure'
import { parse } from 'acorn'

/** One committed source value belongs to its HTML document's views. Results are
 * lazy, pure and discarded with those views; runtime handles never enter here. */
export class HtmlSourceAnalysis {
  private scanned?: ReturnType<typeof scanHtmlSource>
  private authoringValue?: HtmlAuthoringAnalysis
  private structureValue?: HtmlSourceStructure
  private nodesValue?: HtmlSourceNode[]
  private scripts = new Map<number, Syntax>()
  private programValue?: ReturnType<typeof inspectProgramStructure>
  constructor(readonly source: string) {}
  get scan() { return this.scanned ??= scanHtmlSource(this.source) }
  get authoring() { return this.authoringValue ??= analyzeHtmlAuthoringRecords(this.source, () => this.scan.tokens) }
  get structure() { return this.structureValue ??= inspectHtmlSource(this.source) }
  get nodes() { return this.nodesValue ??= flattenHtmlSourceNodes(this.structure.roots) }
  get program() { return this.programValue ??= inspectProgramStructure(this.authoring.source) }
  /** Only inspect the inline script that actually populated the picked DOM. */
  inlineProgram(index: number) {
    const cached = this.scripts.get(index)
    if (cached) return cached
    const span = this.nodes.filter(node => node.name === 'script' && !Object.hasOwn(node.attributes, 'src')
      && !node.attributes.id?.startsWith('cw-html-'))[index]?.contentSpan
    if (!span) return
    const code = this.source.slice(span.from, span.to)
    try {
      const ast = syntax([{ code, root: parse(code, { ecmaVersion: 'latest' }), offset: span.from, module: false }])
      this.scripts.set(index, ast)
      return ast
    } catch { /* Keep the live selection and static source clues. */ }
  }
}
