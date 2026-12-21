// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { domAuthoringFactorySource, type createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { scanPageText } from '../../src/shared/runtimeText/scanPageText'
import { launchTestChromium } from '../helpers/launchTestChromium'

const root = resolve(__dirname, '../..')

it('recognizes unregistered DOM text and images without inventing text fields from painted scores', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    const hero = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><circle r="30"/></svg>')
    await page.setContent('<h2>第一关</h2><button>开始挑战</button><img src="' + hero + '"><canvas width="320" height="180"></canvas>')
    const observations = await page.evaluate(async source => {
      await document.images[0]!.decode()
      const ctx = document.querySelector('canvas')!.getContext('2d')!
      ctx.font = '30px sans-serif'
      ctx.fillText(String(2 * 60), 10, 60)
      const create = new Function('return ' + source)() as typeof createDomAuthoring
      const adapter = create(document.body, { records: () => ({}) })
      try {
        return adapter.scan().map(({ record, initialValue, bindingStatus, node }) => ({
          kind: record.kind, initialValue, bindingStatus, tag: node.nodeName,
        }))
      } finally { adapter.dispose() }
    }, domAuthoringFactorySource())
    expect(observations.filter(item => item.kind === 'text').map(item => item.initialValue)).toEqual(['第一关', '开始挑战'])
    expect(observations).toContainEqual({ tag: 'IMG', kind: 'image', initialValue: hero, bindingStatus: 'bound' })
  } finally { await browser.close() }
}, 30_000)

it('scans a bundled page with no static text, including text of states not shown yet', () => {
  // A React-style bundle: the HTML has only a mount point; the words live in the script, some only in later states.
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body><div id="root"></div><script src="app.js"></script></body></html>'
  const bundle = 'import{useState as u}from"react";import{jsx as j,jsxs as k}from"react/jsx-runtime";'
    + 'function A(){const[s,t]=u(0);return k("main",{className:"quiz-panel",children:[j("h1",{children:"听力练习"}),'
    + 's===0?j("button",{onClick:()=>t(1),children:"播放录音"}):s===1?j("p",{children:"请选出你听到的图片"}):j("p",{children:"答对了，真棒！"}),'
    + 'j("img",{alt:"小猫在睡觉",src:"assets/cat.png"})]})}export default A;'
  const result = scanPageText([{ path: 'index.html', kind: 'html', text: html }, { path: 'app.js', kind: 'js', text: bundle }])
  const texts = result.entries.map(entry => entry.text)
  expect(texts).toEqual(expect.arrayContaining(['听力练习', '播放录音', '请选出你听到的图片', '答对了，真棒！', '小猫在睡觉']))
  // Code, not copy: class names, module names and file paths are left out.
  expect(texts).not.toEqual(expect.arrayContaining(['quiz-panel']))
  expect(texts.some(text => text.includes('react') || text.includes('assets/'))).toBe(false)
})

it('current creation and editing guides support ordinary HTML without private target registration', () => {
  const guide = (file: string) => readFileSync(join(root, 'artifacts/ai-capabilities/skills', file), 'utf8')
  const html = guide('build-courseware-project/references/html-draft-contract.md')
  const edit = guide('edit-content/SKILL.md')
  const representation = guide('build-courseware-project/references/representation-capabilities.md')
  expect(html).toContain('普通 HTML')
  expect(html).toContain('原件路径')
  expect(edit).toContain('块内内容按原件编辑')
  expect(representation).toContain('文字、图片和布局')
  expect(representation).toContain('实际源码')
  for (const text of [html, edit, representation]) {
    for (const requirement of ['必须来自 `content.values`', '所有人工可见文字都来自 `content.values`',
      '所有组件文字必须放入 `props.content`', '必须显式登记命中区域', '组件必须通过 DOM `data-courseware-edit-key`',
      '所有可达状态的可见文案都必须出现在有效 `props.content` 中']) expect(text).not.toContain(requirement)
  }
})
