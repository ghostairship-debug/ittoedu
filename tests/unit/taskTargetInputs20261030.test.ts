// @vitest-environment node
import { expect, it } from 'vitest'
import { firstPage, opening, openTaskProject } from '../helpers/glxTaskProject'

it('freezes the unsaved page, canvas blocks and transitive modules without adjacent pages or a parent grant', async () => {
  const { run, tools, session, documentId, humanEdit, close } = await openTaskProject()
  try {
    await humanEdit({ [firstPage]: Buffer.from(opening + '<iframe src="other.html"></iframe>未保存') })
    const current = session.read()
    const { context, sources } = await tools.prepareTaskTargetInputs(run, { project: documentId, path: firstPage })
    expect(context.inputs.files.map(item => item.projectPath).sort()).toEqual(
      ['card.html', 'pages/app.js', 'pages/lib.js', 'pages/start.html', 'pages/theme.css'])
    expect(context.inputs.entry).toMatchObject({ kind: 'html', projectPath: firstPage,
      read: { tool: 'file.read', path: '__task_target/' + firstPage } })
    expect(context).not.toHaveProperty('project')
    expect(sources.every(item => item.version === 'document:' + documentId + ':' + current.epoch + ':' + current.revision)).toBe(true)
    expect(sources.map(item => item.name)).toEqual(context.inputs.files.map(file => file.path))
    const text = sources.map(item => Buffer.from(item.bytes).toString()).join('\n')
    expect(text).toContain('未保存')
    expect(text).not.toMatch(/旁页私稿|privateDraft/)
    expect(session.read()).toMatchObject({ revision: current.revision, dirty: true })
    await humanEdit({ [firstPage]: Buffer.from('<p>晚到手改</p>') })
    expect(Buffer.from(sources.find(s => s.name === context.inputs.entry.path)!.bytes).toString()).toContain('未保存')
  } finally { await close() }
})

it('moves the complete tree together on a case-insensitive input name collision', async () => {
  const { run, tools, close } = await openTaskProject()
  try {
    const material = { name: '__TASK_TARGET\\a.md', source: 'a', mimeType: 'text/plain', bytes: new Uint8Array([97]), version: 'v1' }
    const { sources, context } = await tools.prepareTaskTargetInputs(run, { path: firstPage }, undefined, [material, { ...material, name: '__Task_Target-2' }])
    expect(sources.every(s => s.name.startsWith('__task_target-3/'))).toBe(true)
    expect(context.inputs.entry.read.path).toBe('__task_target-3/' + firstPage)
    expect(material.name).toBe('__TASK_TARGET\\a.md')
    const reuse = await tools.prepareTaskTargetInputs(run, { path: firstPage }, undefined, sources)
    expect(reuse.sources).toEqual([])
    expect(reuse.context.inputs).toEqual(context.inputs)
    for (const changed of [{ version: 'old' }, { name: 'elsewhere/file.js' }, { bytes: Buffer.from('不同') }]) {
      const input = sources.map((source, index) => index ? source : { ...source, ...changed })
      const fresh = await tools.prepareTaskTargetInputs(run, { path: firstPage }, undefined, input)
      expect(fresh.sources).toHaveLength(sources.length)
      expect(fresh.context.inputs.entry.path).not.toBe(context.inputs.entry.path)
    }
  } finally { await close() }
})
