// @vitest-environment node
import { expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { projectEntryDirectory } from '../../src/core/projectFiles/componentPlatform'
import { courseAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { programSelectionContext } from '../../src/main/workbench/execution/programSelectionContext'
import { indexStyleTargets, relatedStyleBlocks } from '../../src/main/workbench/execution/relatedCssRules'

it('finds the selected branch, child artwork, interaction variants, shared uses and transitive theme sources', () => {
  const html = '<article data-key="north"><div><a class="link">介绍 <i class="glyph"></i></a></div></article>'
    + '<article data-key="south"><a id="other" class="link">介绍</a></article>'
  const index = indexStyleTargets(html)
  const target = index.select(html.indexOf('<a '))
  expect(target).toEqual({ selector: '[data-key="north"] .link',
    sharedClasses: [{ selector: '.link', sourceCount: 2, others: ['a#other'] }] })
  const blocks = [
    { text: ':root{--hue:green;--leaf:var(--hue);--paper:white}' },
    { text: '.link{background:var(--leaf)}.glyph{width:2rem}' + Array.from({length:12}, (_, i) =>
      '.branch' + i + ' .link{color:gray}').join('') + '[data-key="south"] .link{color:orange}'
      + '@media(hover:hover){.link:hover{color:navy}}.link:focus-visible{outline:1px solid}'
      + '@media(max-width:38em){article .link>.glyph{margin:0}}' },
  ]
  const styles = relatedStyleBlocks(blocks, [], index.targets)
  expect(styles.map(rule => rule.text)).toEqual(['--hue:green', '--leaf:var(--hue)', '.link{background:var(--leaf)}',
    '.glyph{width:2rem}', '.link:hover{color:navy}', '.link:focus-visible{outline:1px solid}', 'article .link>.glyph{margin:0}'])
  expect(styles.at(-1)?.conditions).toEqual(['@media(max-width:38em)'])
  for (const { block, offset, text } of styles) expect(block.text.slice(offset, offset + text.length)).toBe(text)
})

it('offers current text spans, never a positional selector for repeated items or a selector for transient state', async () => {
  await loadBuiltinComponentSource('guoling.html-program')
  const html = '<style>.action{display:flex}.action:hover{color:blue}</style><section>'
    + '<button class="action selected">日 &amp; 月</button><button class="action">日 &amp; 月</button></section>'
    + '<button class="fresh">重新开始</button>'
  const project = createBlankProgramProject(), id = project.rootIds[0]!
  project.instances[id]!.data = { html }
  const model = { kind: 'course-v10' as const, project, resources: { components: {}, assets: {} } }
  const target = courseAuthorFieldTarget(id, { instanceId: id, kind: 'text', authorKey: 'a', initialValue: '日 & 月',
    bindingStatus: 'bound', binding: { kind: 'dom', baseline: '日 & 月', textIndex: 0, path: [
      { tag: 'body', index: 1 }, { tag: 'section', index: 0 }, { tag: 'button', index: 0, attributes: { class: 'action' } },
    ] } })
  const context = programSelectionContext(model, projectEntryDirectory(model)!, [{ kind: 'document' }, target], '强调这个选项')
  expect(context?.anchors[0]).toBeUndefined()
  const anchor = context?.anchors[1]!
  expect(anchor.selector).toBeUndefined()
  expect(html.slice(anchor.elementSpan.start, anchor.elementSpan.end)).toBe('<button class="action selected">日 &amp; 月</button>')
  expect(html.slice(anchor.valueSpan!.start, anchor.valueSpan!.end)).toBe('日 &amp; 月')
  expect(indexStyleTargets(html).select(html.lastIndexOf('<button'))?.selector).toBe('.fresh')
})

it('distinguishes shared children through the enclosing item keys in the scope summary', () => {
  const html = '<section id="a"><b class="badge">3</b></section><section id="b"><b class="badge">3</b></section>'
  expect(indexStyleTargets(html).select(html.lastIndexOf('<b '))).toMatchObject({
    selector: '#b .badge', sharedClasses: [{ selector: '.badge', sourceCount: 2, others: ['#a .badge'] }],
  })
})
