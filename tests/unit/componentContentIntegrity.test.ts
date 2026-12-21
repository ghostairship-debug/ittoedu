// @vitest-environment node
import { createHash } from 'node:crypto'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { componentContentSha256 } from '@/shared/componentContentIntegrity'
import { createDocumentClipboardContext, documentComponentKey, readDocumentClipboardContext } from '@/renderer/document/documentClipboardContext'

function packageFiles(runtimeSuffix = ''): Record<string, Uint8Array> {
  return {
    'runtime.js': strToU8(
      `window.CoursewareComponent.define({id:'com.example.integrity',runtimeApiVersion:4,create(){return{destroy(){}}}})${runtimeSuffix}`,
    ),
    'manifest.json': strToU8(JSON.stringify({
      schemaVersion: 4,
      runtimeApiVersion: 4,
      id: 'com.example.integrity',
      name: 'Integrity',
      version: '4.0.0',
      entry: 'runtime.js',
      defaultSize: { width: 320, height: 180 },
      minSize: { width: 160, height: 90 },
      preserveAspectRatio: false,
      assets: { icon: 'assets/icon.txt' },
      defaultProps: {},
      supportedScopes: ['scene'],
      renderMode: 'dom',
    })),
    'assets/icon.txt': strToU8('icon'),
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

const ref = { packageId: 'com.example.integrity', version: '4.0.0',
  source: { kind: 'relative' as const, path: 'lesson.h5component' } }
const key = documentComponentKey(ref)
function clipboard(files: Record<string, Uint8Array>) {
  return createDocumentClipboardContext({ assets: [], components: [ref] }, {
    assets: {}, assetFiles: {}, componentPackages: { [key]: zipSync(files) },
  })
}

describe('document attachment content integrity', () => {
  it('retains UTF-8 bytes when copying an attachment and rejects an unsafe member or missing entry', async () => {
    const files = packageFiles('// 分数探索')
    const attachment = await readDocumentClipboardContext(clipboard(files)).resolveComponent(ref)
    expect(unzipSync(attachment)).toEqual(files)
    expect(() => clipboard({ ...files, '../escape.js': strToU8('x') })).toThrow()
    delete files['runtime.js']
    expect(() => clipboard(files)).toThrow('复制附件缺少文件')
  })
  it('matches the frozen v1 SHA-256 framing contract', () => {
    expect(componentContentSha256({
      'a.txt': strToU8('hello'),
      '目录/β.bin': new Uint8Array([0, 1, 255]),
    })).toBe('de26484191f1b4623799c3f39e6704dcc32288cf1f8e868b056d6931d796a18a')
  })

  it('is independent of entry order and ZIP encoding but sensitive to paths and bytes', () => {
    const files = packageFiles()
    const reordered = Object.fromEntries(Object.entries(files).reverse())
    const firstZip = zipSync(files, {
      level: 0,
      mtime: new Date('2026-08-12T00:00:00.000Z'),
    })
    const secondZip = zipSync(reordered, {
      level: 6,
      mtime: new Date('2026-08-12T01:00:00.000Z'),
    })

    expect(sha256(firstZip)).not.toBe(sha256(secondZip))
    expect(componentContentSha256(files)).toBe(componentContentSha256(reordered))
    expect(componentContentSha256({ ...files, 'assets/icon.txt': strToU8('changed') }))
      .not.toBe(componentContentSha256(files))
    const renamed: Record<string, Uint8Array> = {
      ...files,
      'assets/icon-2.txt': files['assets/icon.txt']!,
    }
    delete renamed['assets/icon.txt']
    expect(componentContentSha256(renamed)).not.toBe(componentContentSha256(files))
  })

  it('uses unambiguous file boundaries', () => {
    expect(componentContentSha256({ a: strToU8('bc') }))
      .not.toBe(componentContentSha256({ ab: strToU8('c') }))
    expect(componentContentSha256({ a: strToU8('b'), c: new Uint8Array() }))
      .not.toBe(componentContentSha256({ a: strToU8(''), bc: new Uint8Array() }))
  })

  it('rejects a changed attachment before resolving any of its contents', () => {
    const context = clipboard(packageFiles())
    context.components[key]!.bytes = Array.from(zipSync(packageFiles('// changed')))
    expect(() => readDocumentClipboardContext(context)).toThrow('复制附件内容与声明不符')
  })
})
