// 从仓库根目录运行 node --import tsx docs/creative-production/quality/evidence/art/crop.ts
// 默认使用已安装的 Chrome，结果仅写入 output/q13/art。
import { mkdir, readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { professionalHtmlDraft } from '../../../../../src/main/workbench/contentApply/application/professionalHtml'

async function run() {
  const root = 'output/q13/art'
  const [glx, bundle] = await Promise.all([
    readFile('docs/creative-production/editions/2026-12-13/雾港夜报·闭版前二十分钟.glx'),
    build({ entryPoints: ['src/components/image/runtime.ts'], format: 'iife', globalName: 'artImage', bundle: true, write: false }),
    mkdir(root, { recursive: true })
  ])
  const files = unzipSync(glx)
  const project = JSON.parse(strFromU8(files['project.json']))
  const asset = Object.values(project.assets).find((a: any) => a.filename === '雾港.png') as any
  const key = JSON.parse(strFromU8(files['resource-index.json'])).paths[asset.path]
  const url = 'data:image/png;base64,' + Buffer.from(files['resources/sha256/' + key]).toString('base64')
  // 模拟已测量、资源已接纳的独立 img。调用真实的专业对象映射与运行组件，不经过文件装配、保存或导出。
  const panels = [
    { fit: 'cover', x: 50, name: '居中填满', note: '50% 50%' },
    { fit: 'cover', x: 83, name: '向右取景', note: '83% 50%' },
    { fit: 'contain', x: 50, name: '完整保留', note: '50% 50%' },
  ].map(({ fit, x, name, note }) => {
    const style = { 'object-fit': fit, 'object-position': x + '% 50%' }
    const result = professionalHtmlDraft({
      label: name, kind: 'image', sourcePath: [0],
      frame: { width: 324, height: 324, transform: [1, 0, 0, 1, 0, 0] },
      style, pseudoElements: {}, children: [], decorations: [], sourceRegions: [],
      content: { kind: 'element', tagName: 'img', style, pseudoElements: {}, children: [],
        attributes: { src: asset.filename, alt: '月下渡轮与码头，虚构插画' } },
    }, { [asset.filename]: asset.id }, () => 'unused')
    if (result?.kind !== 'native') throw new Error(JSON.stringify(result))
    return { name, note: fit + ' · ' + note, instance: { ...result.draft, id: name } }
  })
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1068, height: 410 } })
    await page.setContent('<style>body{display:flex;gap:24px;margin:24px;background:#f6f4ee;color:#153241;font:18px "Microsoft YaHei",sans-serif}section{width:324px;height:324px;background:#0d2531}p{margin:12px 0}span{float:right;font:16px/26px Consolas,monospace}</style>')
    // tsx 为序列化的 evaluate 函数追加名称标注，浏览器端只需要其原函数。
    await page.addScriptTag({ content: 'var __name = fn => fn;\n' + bundle.outputFiles[0].text })
    const result = await page.evaluate(async ({ panels, url }) => {
      const runtime = (window as any).artImage.createImageRuntimeImplementation(() => ({ url }))
      const scope = { events: { subscribe: () => () => {} }, signal: new AbortController().signal, cleanup() {}, isActive: () => true }
      return Promise.all(panels.map(async ({ name, note, instance }) => {
        const item = document.body.appendChild(document.createElement('div'))
        const root = item.appendChild(document.createElement('section'))
        const caption = item.appendChild(document.createElement('p'))
        caption.textContent = name
        caption.appendChild(document.createElement('span')).textContent = note
        runtime.mount({ root, instance, scope })
        const img = root.querySelector('img')!
        await img.decode()
        await new Promise(requestAnimationFrame)
        return { name, id: instance.definitionId, width: img.naturalWidth, height: img.naturalHeight, left: img.style.left, top: img.style.top, drawnWidth: img.style.width }
      }))
    }, { panels, url })
    console.log(browser.version(), result)
    await page.screenshot({ path: root + '/crop.png' })
  } finally { await browser.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
