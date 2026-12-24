// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it, expect } from 'vitest'
import { instrumentVuePreview } from '../../src/shared/html/modules/viteVueText'
import { locateJsxText, rememberJsxMap, type ViteJsxMaps } from '../../src/shared/html/modules/viteJsxText'
import { replaceJsxText } from '../../src/renderer/documentFiles/html/HtmlJsxTextEditor'

it('maps one rendered Vue site, preserves template escaping and follows the actual keyed row', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vue-source-'))
  const url = 'courseware-preview://test/src.vue?t=44'
  const maps: ViteJsxMaps = new Map()
  const lookup = (line: number, value: string, vueKey?: string) => locateJsxText(root, maps, {
    call: { line, column: 1, child: 0, count: 1, url, vueKey }, value, tag: 'button' })
  const source = [
    '<script setup lang="ts">',
    "const rows=[{id:'a', label:'取票'}, {id:'b', label:'取票'}] as const",
    '</script><template>',
    '<button>退票</button>',
    '<button>退票</button>',
    '<button v-for="(row, i) of rows" :key="row.id">{{ row.label }}</button>',
    '</template>',
  ].join('\r\n')
  const remember = (s: string) => {
    const data = { version: 3, mappings: ';AAIA;AACA', sources: ['src.vue'], sourcesContent: [s], names: [] }
    const js = ['function _sfc_render(){', '_createElementVNode("button", null, "退票");',
      '_createElementBlock("button", null, row.label);', '}', '//# sourceMappingURL=data:application/json;base64,'
        + Buffer.from(JSON.stringify(data)).toString('base64')].join('\n')
    const bytes = Buffer.from(js)
    rememberJsxMap(maps, url, url, '/', bytes)
    return new TextDecoder().decode(instrumentVuePreview(maps, url, bytes))
  }
  try {
    await writeFile(path.join(root, 'src.vue'), source)
    expect(remember(source)).toContain('import.meta.url,line:2,column:1')
    const template = await lookup(2, '退票')
    expect(template?.line).toBe(5)
    expect(replaceJsxText(template!, '{{ x }} & <b>')).toContain('<button>退票</button>\r\n<button>&#123;&#123; x }} &amp; &lt;b></button>')
    const hit = await lookup(3, '取票', 'b')
    expect(hit?.declaration).toContain('id 为 b')
    expect(replaceJsxText(hit!, '</script>')).toContain(String.raw`{id:'a', label:'取票'}, {id:'b', label:"\u003c/script>"}`)
    expect(await lookup(3, '取票')).toBeNull()
    expect(await lookup(3, '变过', 'a')).toBeNull()
    remember(source.replace("id:'a'", "id:'b'"))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    remember(source.replace('row.id', 'i'))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    const filtered = source.replace('of rows', "of rows.filter(item => item.id !== 'x').toReversed()")
    remember(filtered)
    expect((await lookup(3, '取票', 'b'))?.declaration).toContain('id 为 b')
    remember(filtered.replace("item.id !== 'x'", "item.id = 'x'"))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    const sorted = source.replace('of rows', 'of flip ? [...rows].reverse() : rows')
    remember(sorted)
    expect((await lookup(3, '取票', 'b'))?.declaration).toContain('id 为 b')
    remember(sorted.replace(': rows"', ': others"'))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    const data = "export const seats = [{id:'a', label:'取票'}, {id:'b', label:'取票'}]"
    await writeFile(path.join(root, 'data.ts'), data)
    const module = { version: 3, mappings: 'AAAA', sources: ['data.ts'], sourcesContent: [data], names: [] }
    maps.set('courseware-preview://test/data.ts', { name: 'data.ts', encoded: Buffer.from(JSON.stringify(module)).toString('base64') })
    remember(sorted.replace(/const rows=.+/, "import { seats as rows } from './data'"))
    const external = await lookup(3, '取票', 'b')
    expect(external?.name).toBe('data.ts')
    expect(external?.from).toBe(data.lastIndexOf("'取票'"))
    const nestedData = "export const layout = [{items:[{id:'b', label:'取票'}]},{items:[{id:'a', label:'取票'}, {id:'b', label:'取票'}]}]"
    const nested = { ...module, sourcesContent: [nestedData] }
    const nestedSource = sorted.replace(/const rows=.+/, "import { layout } from './data'; const period = 1; const {items:rows} = layout[period]")
    maps.set('courseware-preview://test/data.ts', { name: 'data.ts', encoded: Buffer.from(JSON.stringify(nested)).toString('base64') })
    remember(nestedSource)
    const nestedHit = await lookup(3, '取票', 'b')
    expect(nestedHit?.name).toBe('data.ts')
    expect(nestedHit?.from).toBe(nestedData.lastIndexOf("'取票'"))
    remember(nestedSource.replace('period = 1', 'period = choose()'))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    remember(nestedSource.replace('period = 1', 'period = 1; layout.reverse()'))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    maps.set('courseware-preview://test/data.ts', { name: 'data.ts', encoded: Buffer.from(JSON.stringify(module)).toString('base64') })
    const swap = '; [rows[0].id, rows[1].id] = [rows[1].id, rows[0].id]'
    remember(source.replace(' as const', swap))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    remember(source.replace(/const rows=.+/, "import { seats as rows } from './data'" + swap))
    expect(await lookup(3, '取票', 'b')).toBeNull()
    remember(source.replaceAll('退票', '{{ " 留  位 " }}'))
    const spaced = await lookup(2, ' 留  位 ')
    expect(replaceJsxText(spaced!, '继续')).toContain('<button>{{ "继续" }}</button>')
  } finally { await rm(root, { recursive: true, force: true }) }
})
