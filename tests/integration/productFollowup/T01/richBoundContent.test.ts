// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { htmlBlock, withProject } from '../glxFixture'

it('carries captured rich copy, literal math delimiters and protected neighbors through a source edit and cold reopen', async () => {
  const captured = JSON.parse(await readFile(new URL('./fixtures/live-first-tool-rich.json', import.meta.url), 'utf8'))
  const sample = captured.call.input.content as string
  const block = htmlBlock('formula.html')
  const original = '<a href="https://example.org/teacher">教师原链接</a><p id="lesson">旧正文</p><strong>保留</strong>'
  await withProject({ [block.path]: original, '.guoling/canvas.json': JSON.stringify({ blocks: [block], states: [], cameras: [] }) },
    async ({ run, current, history, inspect, reopen }) => {
      const file = { source: 'project', path: block.path }
      const edit = await run('file.patch', { ...file, oldText: '旧正文', newText: sample })
      expect(edit).toMatchObject({ kind: 'read', data: { status: 'applied' } })
      expect((await current()).undoDepth).toBe(1)
      await history('undo')
      expect((await inspect()).files[block.path]).toBe(original)
      await history('redo')
      const project = await reopen()
      expect(project.files[block.path]).toBe(original.replace('旧正文', sample))
      expect(project.canvas.blocks).toEqual([block])
    })
})
