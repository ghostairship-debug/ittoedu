import { expect, it } from 'vitest'
import { lessonButtons } from '../../src/core/course/lessonButtons'
const source = '<main><section id="a" data-page><button data-go="next">继续</button><button data-go="#b">继续</button><nav><button data-go="#c">目录</button></nav></section></main>'

it('edits the exact source attribute without touching a sibling, directory, or script', () => {
  const start = source.lastIndexOf('继续')
  const buttons = lessonButtons(source, 'a', {
    kind: 'text', initialValue: '继续', sourceRegion: { kind: 'data', path: ['html'], start, end: start + 2 },
  })
  expect(buttons.map(b => b.selected)).toEqual([false, true])
  expect(buttons[1].change('#c"')).toEqual(source.replace('#b', '#c&quot;'))
})

it('does not infer a destination from an unresolved, reordered label', () => {
  const buttons = lessonButtons(source, 'a', {
    kind: 'text', initialValue: '继续', bindingStatus: 'unresolved',
    binding: { kind: 'dom', path: [{ tag: 'body', index: 0 }, { tag: 'main', index: 0 }, { tag: 'section', index: 0 }, { tag: 'button', index: 0 }], baseline: '继续' },
  })
  expect(buttons.some(b => b.selected)).toBe(false)
})

it('round trips a page-local host action, preserving the other button and authored script', () => {
  const separate = '<button data-guoling-nav="step.next">向前</button><button class="u" data-guoling-page-id="b" data-guoling-nav="scene.go">示例</button><script>go()</script>'
  const controls = lessonButtons(separate, null)
  expect(controls.map(c => c.to)).toEqual(['next', '#b'])
  const fixed = controls[1].change('#c')
  expect(lessonButtons(fixed, null).map(c => c.to)).toEqual(['next', '#c'])
  const relative = lessonButtons(fixed, null)[1].change('prev')
  expect(relative).not.toContain('data-guoling-page-id')
  expect(relative).toContain('class="u"')
  expect(lessonButtons(relative, null)[1].to).toBe('prev')
  expect(relative.endsWith('<script>go()</script>')).toBe(true)
})
