import { strFromU8, unzipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { buildComponentHtml, buildComponentWebPackage } from '../../src/renderer/export/componentPlatform/buildHtml'
import '../../src/renderer/export/bundledFontEmbedSourceNode'
import { collectBundledFontFamiliesInUse } from '../../src/renderer/export/bundledFontEmbedding'
import { bundledFontCharacterUse } from '../../src/renderer/export/bundledFontSelection'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

vi.mock('../../src/renderer/export/loadCompiledPlayerBundle', () => ({ loadCompiledPlayerBundle: () => 'var CoursewareCompiledPlayer={};' }))
const compile = async () => { throw new Error('No scripts to compile') }

function web(html: string): DocumentSnapshot {
  return { documentId: 'web', epoch: 'epoch', revision: 0, binding: { kind: 'untitled', suggestedName: 'Fonts' },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
    model: { kind: 'course-v10', resources: { assets: {}, components: {} }, project: {
      schemaVersion: 11, id: 'web', revision: 0, title: '教学示例', rootIds: ['app'], entry: { rootInstanceId: 'app' },
      assets: {}, global: { underlay: [], overlay: [] },
      definitions: { web: { id: 'web', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.web' } } },
      instances: { app: { id: 'app', definitionId: 'web', data: { html } } },
    } } }
}

it('embeds the final CSS family before !important without treating priority as part of its name', async () => {
  const source = web('<style>body{font-family:"Noto Sans SC" !important}</style><p>春风</p>')
  const single = await buildComponentHtml(source, compile)
  const files = unzipSync((await buildComponentWebPackage(source, compile)).bytes)
  expect(single.html.includes('data:font/woff2;base64,')).toBe(true)
  expect(Object.keys(files).some(name => name.endsWith('.woff2'))).toBe(true)
  expect(strFromU8(files['course-fonts.js']!).includes('data:font/woff2;base64,')).toBe(true)
  expect(collectBundledFontFamiliesInUse({ css: 'p{font:24px "Noto Sans SC"! IMPORTANT;}' })).toEqual(['Noto Sans SC'])
  expect(collectBundledFontFamiliesInUse({ css: 'p{font-family:"Noto Sans SC !important"}' })).toEqual([])
})

it('exports literal out-of-range Unicode examples without losing the authored text or valid escapes', async () => {
  const literal = '\\u{110000}'
  const source = web('<code style="font-family: Noto Sans SC">' + literal + '</code>')
  const single = await buildComponentHtml(source, compile)
  const files = unzipSync((await buildComponentWebPackage(source, compile)).bytes)
  for (const html of [single.html, strFromU8(files['index.html']!)]) {
    const payload = new DOMParser().parseFromString(html, 'text/html').getElementById('course-data')!.textContent!
    expect(payload.includes(JSON.stringify(literal).slice(1, -1))).toBe(true)
  }
  const use = bundledFontCharacterUse({ html: literal + ' \\u{6625}' })
  expect(use.dynamic).toBe(false)
  expect(use.codePoints.has(0x6625)).toBe(true)
})
