// @vitest-environment node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { glxProjectGateway } from '../helpers/glxProjectGateway'
import { projectModel } from '../helpers/glxOfficeSession'

it('discovers only source files in the selected authorized project, including same-name originals', async () => {
  const source = 'project'
  const path = '图表/柱形图.html', other = '图表/另例/柱形图.html'
  const h = await glxProjectGateway({ [path]: '当前工程', [other]: '另一个例子' })
  const sibling = await h.host.createGlx(projectModel({ 'index.html': '外部文档', [path]: '不可见的同名来源' }))
  const project = await h.host.tools.issueTarget(h.runId, h.documentId, { kind: 'document' }, { readOnly: true })
  const query = '柱形图'
  const { files } = await h.data<{ files: { path: string }[] }>('file.list', { source, project, query })
  expect(files).toHaveLength(2)
  expect(new Set(files.map(file => file.path))).toEqual(new Set([path, other]))
  for (const item of files) {
    const result = await h.tool('file.read', { source, project, path: item.path })
    expect(result).toMatchObject({ kind: 'read', data: { documentId: h.documentId, path: item.path,
      content: item.path === path ? '当前工程' : '另一个例子' } })
  }
  for (const name of ['file.list', 'file.read']) {
    const result = await h.tool(name, { source, project: sibling.documentId, ...(name === 'file.read' ? { path } : { query }) })
    expect(result).toMatchObject({ kind: 'error', code: 'target-required' })
    expect(JSON.stringify(result)).not.toContain('不可见的同名来源')
  }
})

it('keeps real asset search and reads inside the read-only file grant', async () => {
  const h = await glxProjectGateway()
  const workspaceRoot = join(h.root, '授权素材'), outside = join(h.root, '未授权素材')
  const filename = '折线图.svg', svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>曲线</title></svg>'
  for (const directory of [workspaceRoot, outside]) {
    await mkdir(directory)
    await writeFile(join(directory, filename), directory === workspaceRoot ? svg : '未授权')
  }
  const files = h.host.agentFiles, context = { runId: 'resources', workspaceRoot, permission: 'read-only' as const }
  const listed = await files.execute(context, 'file.list', { query: '折线' }, 'search')
  expect(listed.data).toMatchObject({ matches: [join(workspaceRoot, filename)] })
  expect((await files.execute(context, 'file.read', { path: filename }, 'read')).data).toMatchObject({ text: svg })
  await expect(files.execute(context, 'file.list', { path: outside, query: '折线' }, 'outside-search')).rejects.toThrow('工作空间外')
  await expect(files.execute(context, 'file.read', { path: join(outside, filename) }, 'outside-read')).rejects.toThrow('工作空间外')
  await expect(files.execute(context, 'file.patch', { path: filename, oldText: '曲线', newText: '越权' }, 'write')).rejects.toThrow('只读')
  expect(await readFile(join(workspaceRoot, filename), 'utf8')).toBe(svg)
})
