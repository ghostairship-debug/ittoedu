import { expect, it } from 'vitest'
import { programSourceAt, type EditorHit } from '../../src/renderer/glx/glxSourceEditing'

function locate(files: Record<string, string>, src = '/src/main.ts', overrides: Partial<EditorHit> = {}) {
  const html = '<body><h1 id="title"></h1><script type="module" src="' + src + '"></script></body>'
  const hit = { path: [{ name: 'body', index: 0 }, { name: 'h1', id: 'title', index: 0 }], text: '标题', ...overrides } as EditorHit
  const point = programSourceAt('pages/index.html', html, files, hit)
  if (point) return [point.path, files[point.path].slice(point.from, point.to)]
}

it('follows the selected JSX host through a real entry, preserving original JSON offsets and rejecting competing sites', () => {
  const files = {
    'src/main.ts': 'import { App } from "./App"; mount(App)',
    'src/App.tsx': 'import copy from "./data.json"; export const App = () => <h1 id="title">{copy.name}</h1>',
    'src/data.json': '\uFEFF{\r\n  "name": "标题"\r\n}',
    'elsewhere/App.tsx': 'export const App = () => <h1 id="title">标题</h1>',
  }
  expect(locate(files)).toEqual(['src/data.json', '"标题"'])
  files['src/App.tsx'] = 'export const App = () => <h1 id="title">标题</h1>'
  expect(locate(files)).toEqual(['src/App.tsx', '标题'])
  files['src/main.ts'] += '; import "../elsewhere/App.tsx"'
  expect(locate(files)).toBeUndefined()
  expect(locate(files, '/src/App.tsx', { staticRun: false })).toBeUndefined()
  expect(locate(files, '/src/App.tsx', { jsxSite: { token: 'old', depth: 1 } })).toBeUndefined()
})

it('shares Vue script setup constant resolution with the development preview and keeps ambiguous text unresolved', () => {
  const files = {
    'src/main.ts': 'import App from "./App.vue"; createApp(App).mount("#root")',
    'src/App.vue': '<template><h1 id="title">{{ copy.name }}</h1></template>\n<script setup lang="ts">import { copy } from "./copy"</script>',
    'src/copy.ts': 'export const copy = {name:"标题"} as const',
  }
  expect(locate(files)).toEqual(['src/copy.ts', '"标题"'])
  files['src/App.vue'] = '<template><h1 id="title">标题</h1><h1 id="other">标题</h1></template>'
  expect(locate(files)).toEqual(['src/App.vue', '标题'])
  files['src/App.vue'] = files['src/App.vue'].replace('other', 'title')
  expect(locate(files)).toBeUndefined()
})

it('uses the exact DOM write destination and the constant actually imported by this JavaScript file', () => {
  const files = {
    'src/main.js': 'import { copy } from "./records.js"; document.getElementById("title").textContent=copy.name',
    'src/records.js': 'export const copy = {name:"标题"}',
  }
  expect(locate(files, '../src/main.js')).toEqual(['src/records.js', '"标题"'])
  files['src/main.js'] += '; document.getElementById("title").innerText="标题"'
  expect(locate(files, '../src/main.js')).toBeUndefined()
})

it('resolves only the picked text node next to inline markup in Vue and JSX', () => {
  const live = { tag: 'h1', text: '标题', index: 1 } as EditorHit['live']
  for (const [path, start, end] of [['app.vue', '<template>', '</template>'], ['panel.tsx', 'export const Panel = () => ', '']]) {
    const source = start + '<h1 id="title">标题<small>注</small>标题</h1>' + end
    const html = '<div id="root"></div><script type="module" src="/' + path + '"></script>'
    const hit = { path: [{ name: 'body', index: 0 }, { name: 'h1', id: 'title', index: 0 }], text: '标题', live } as EditorHit
    const files = { [path]: source }
    expect(programSourceAt('index.html', html, files, hit)).toEqual({
      path, from: source.lastIndexOf('标题'), to: source.lastIndexOf('标题') + 2,
    })
    expect(programSourceAt('index.html', html, files, { ...hit, live: undefined })).toBeUndefined()
    files[path] = source.replace('<small>', path.endsWith('.vue') ? '<small v-if="ok">' : '{ok && <small>注</small>}<small>')
    expect(programSourceAt('index.html', html, files, hit)).toBeUndefined()
  }
})
