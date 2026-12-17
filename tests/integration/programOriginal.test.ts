// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { captureProgramOriginal } from '../../src/main/workbench/htmlImport/programOriginal'
import { readWorkspaceProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'

async function readProgram(home: string, folder: string, entry: string, sources: Record<string, Uint8Array>) {
  const root = join(home, folder)
  await Promise.all(Object.entries(sources).map(async ([path, bytes]) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), bytes)
  }))
  const files = new WorkspaceFiles()
  const { workspaceId } = await files.registerRoot(root)
  return readWorkspaceProgramFiles(files, workspaceId, entry, undefined, join(home, '历史'))
}

it('keeps the original HTML bytes and only the referenced files beside the entry', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'program-original-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const entry = '工作/春游/投票.HTM'
  const html = Buffer.from('\uFEFF<!doctype html>\r\n<script defer src="./脚本/投票.js?v=1"></script>\r\n')
  const js = Buffer.from('const 路线 = "花谷";\r\n')
  const read = await readProgram(home, '现场', entry, {
    [entry]: html, '工作/春游/脚本/投票.js': js, '工作/春游/未用.js': Buffer.from('unused'),
  })
  const original = captureProgramOriginal(entry, read.entryBytes, read.siblingFiles)
  expect(original).toEqual({ entry: '投票.HTM', files: [
    { path: '投票.HTM', bytes: html }, { path: '脚本/投票.js', bytes: js },
  ] })
})

it('reopens the extracted tree with the same parent dependencies, relative URLs and binary bytes', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'program-parents-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const entry = '不相关/课程/活动/一班/入口.html'
  const image = Buffer.from([137,80,78,71,13,10,26,10,0,255])
  const read = await readProgram(home, '现场', entry, {
    [entry]: Buffer.from('<link rel="stylesheet" href="../公共/样式.css"><img src="../../插图/春%20天.png">'),
    '不相关/课程/活动/公共/样式.css': Buffer.from('body{background:url("../../插图/春%20天.png")}'),
    '不相关/课程/插图/春 天.png': image,
  })
  const original = captureProgramOriginal(entry, read.entryBytes, read.siblingFiles)
  const tree = Object.fromEntries(original.files.map(({ path, bytes }) => [path, bytes]))
  expect(original.entry).toBe('活动/一班/入口.html')
  expect(Object.keys(tree).sort()).toEqual(['活动/一班/入口.html', '活动/公共/样式.css', '插图/春 天.png'].sort())
  expect(tree['插图/春 天.png']).toEqual(image)
  const restored = await readProgram(home, '取出', original.entry, tree)
  expect(restored.version).toBe(read.version)
})

it('retains a parent reached by a round trip and merges aliases only when they agree', () => {
  const html = Buffer.from('<img src="../图册/画.svg">'), svg = Buffer.from('<svg/>')
  const original = captureProgramOriginal('资料/图册/入口.html', html, new Map([
    ['../图册/画.svg', svg], ['./画.svg', Buffer.from(svg)], ['入口.html', html], ['第二幅.svg', svg],
  ]))
  expect(original.entry).toBe('图册/入口.html')
  expect(original.files.map(item => item.path)).toEqual(['图册/入口.html', '图册/画.svg', '图册/第二幅.svg'])
  for (const names of [['../外部.js'], ['/根.js'], ['C:/根.js'], ['..\\外部.js'], ['入口.html'],
    ['脚本.js','./脚本.js'], ['A.js','a.js'], ['目录','目录/a.js'], ['目录/a.js','目录']]) {
    expect(() => captureProgramOriginal('入口.html', html,
      new Map(names.map((name, i) => [name, Uint8Array.of(i)])))).toThrow()
  }
})
