// @vitest-environment node
import { expect, it } from 'vitest'
import { htmlBlock, withProject } from '../glxFixture'

it('keeps original Markdown table syntax and a neighboring live HTML exercise after source edits', async () => {
  const markdown = '| A | B |\n|---|---|\n| 可用正文 | 1 | 额外列 |'
  const exercise = '<details><summary>问答</summary>答案</details>'
  const block = htmlBlock('问答.html')
  await withProject({ '讲义.md': markdown, '问答.html': exercise,
    '.guoling/canvas.json': JSON.stringify({ blocks: [block], states: [], cameras: [] }) }, async ({ run, reopen }) => {
    expect(await run('file.patch', { source: 'project', path: '讲义.md', oldText: '可用正文', newText: '修订正文' }))
      .toMatchObject({ kind: 'read', data: { status: 'applied' } })
    const project = await reopen()
    expect(project.canvas.blocks).toEqual([block])
    expect(project.files['问答.html']).toBe(exercise)
    expect(project.files['讲义.md']).toBe(markdown.replace('可用正文', '修订正文'))
  })
})
