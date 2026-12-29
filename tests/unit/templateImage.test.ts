import { expect, it } from 'vitest'
import { templateImage } from '../../src/shared/html/templateImage'

it('按唯一模板挂载与图片路径定位同图的不同位置，共享挂载留给单实例编辑', () => {
  const page = (extra = '') => `<body><main id="mount"></main><aside></aside>
    <template id="fragment"><article><img src="same.png"><img alt="second" src="same.png"></article></template>
    <script>const byId = name => document.getElementById(name)
      const host = byId('mount'), picture = byId('fragment')
      host.replaceChildren(picture.content.cloneNode(true))
      ${extra}
    </script></body>`
  const target = { selector: 'article > img:nth-child(2)', tag: 'img', src: 'same.png',
    domPath: ['main', 'article', 'img'].map((name, i) => ({ name, index: i === 2 ? 1 : 0 })) }
  expect(templateImage(page(), target)?.start).toBe(page().indexOf('<img alt='))
  expect(templateImage(page(), { ...target, src: 'other.png' })).toBeUndefined()
  expect(templateImage(page('document.querySelector("aside").append(picture.content.cloneNode(true))'), target)).toBeUndefined()
})
