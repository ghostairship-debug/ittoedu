// @vitest-environment node
import { expect, it } from 'vitest'
import { compiledTextField } from '../../src/shared/html/compiledTextField'
import type { LiveTarget } from '../../src/shared/html/liveTarget'

const run = '<span data-document-path="[&quot;content&quot;]"><span>同名</span><br><span>同名</span></span>'
const root = (id: string) => '<div data-component-instance-id="' + id + '"><div data-compiled-runtime-root="' + id +
  '" data-compiled-static-variant="0">' + run + '</div></div>'
const instance = (id: string) => ({ id, definitionId: 'caption', frame: { width: 100, height: 60 },
  data: { content: { inlines: [{ type: 'text', text: '同名\n同名' }] } } })
function document() {
  const a = instance('a'), b = instance('b')
  const view = { signature: JSON.stringify([a.data, a.frame, null]), html: run }
  return {
    format: 'compiled-course-v2', title: '同名', html: root('a') + root('b'),
    course: { definitions: { caption: { implementation: { kind: 'builtin', key: 'guoling.text' } } }, instances: { a, b } },
    staticViews: { a: [{ ...view }], b: [{ ...view }] },
  }
}
const prefix = '<script id="course-data" type="application/json">'
const source = (data: ReturnType<typeof document>) => prefix +
  JSON.stringify(data).replaceAll('<', '\\u003c').replace('{"format"', '{"original":9007199254740993,"format"') +
  '</script><script>const note = "同名"</script>'
const target: LiveTarget = {
  selector: 'div[data-component-instance-id="a"] > div > span > span:nth-child(3)',
  text: '同名', index: 0, isolated: true, tag: 'span', display: 'inline', movable: true, rotatable: true,
  translate: 'none', rotate: 'none', scale: 'none',
}

it('updates only the selected component and line, its display and its one static signature', () => {
  const data = document(), html = source(data)
  const field = compiledTextField(html, target)!
  const replacement = '改 & </script> "新"'
  const changed = field.replace(replacement)
  expect(changed).toContain('"original":9007199254740993')
  expect(changed.endsWith('<script>const note = "同名"</script>')).toBe(true)
  const next = JSON.parse(changed.slice(prefix.length, changed.indexOf('</script>')))
  const a = next.course.instances.a
  expect(a.data.content.inlines[0].text).toBe('同名\n' + replacement)
  expect(next.staticViews.a[0].signature).toBe(JSON.stringify([a.data, a.frame, null]))
  expect(next.staticViews.a[0].html).toContain('<br><span>改 &amp; &lt;/script&gt; "新"</span>')
  expect(next.html).toContain(next.staticViews.a[0].html)
  expect(next.html).toContain(root('b'))
  expect(next.course.instances.b).toEqual(data.course.instances.b)
  expect(next.staticViews.b).toEqual(data.staticViews.b)
  expect(next.title).toBe(data.title)
  expect(compiledTextField(changed, target)).toBeUndefined()
  expect(compiledTextField(changed, { ...target, text: replacement })!.replace('同名')).toBe(html)
})

it('rejects computed components, mismatched identities, dynamic variants and stale source text', () => {
  const data = document()
  data.course.definitions.caption.implementation.kind = 'script'
  expect(compiledTextField(source(data), target)).toBeUndefined()
  const wrong = document()
  wrong.html = wrong.html.replace('data-compiled-runtime-root="a"', 'data-compiled-runtime-root="x"')
  expect(compiledTextField(source(wrong), target)).toBeUndefined()
  const variants = document()
  variants.staticViews.a.push(variants.staticViews.a[0])
  expect(compiledTextField(source(variants), target)).toBeUndefined()
  const stale = document()
  stale.course.instances.a.data.content.inlines[0].text = '新数据'
  expect(compiledTextField(source(stale), target)).toBeUndefined()
})
