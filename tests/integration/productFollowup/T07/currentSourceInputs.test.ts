// @vitest-environment node
import { expect, it } from 'vitest'
import { withProject } from '../glxFixture'

it('reads and patches a long project member path returned by the public catalog', async () => {
  const filename = '教师材料/'.repeat(46) + '课堂.js'
  await withProject({ [filename]: 'const count = 42' }, async ({ run, inspect }) => {
    const listing = await run('file.list', { source: 'project', query: '课堂.js' })
    if (listing.kind !== 'read') throw new Error(JSON.stringify(listing))
    const [{ path }] = (listing.data as { files: { path: string }[] }).files
    expect(path).toBe(filename)
    expect(await run('file.read', { source: 'project', path })).toMatchObject({ kind: 'read', data: { content: 'const count = 42' } })
    expect(await run('file.patch', { source: 'project', path, oldText: '42', newText: '46' })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    expect((await inspect()).files[path]).toBe('const count = 46')
  })
})

it('preserves telephone and ordinary relative links across a local text revision and real save', async () => {
  const source = '<a href="tel:+8612345678">电话</a> 原稿 <a href="./资料/讲义.html#练习" title="课内参考">参考</a>'
  await withProject({ 'index.html': source, '资料/讲义.html': '<p id="练习">练习</p>' }, async ({ run, reopen }) => {
    expect(await run('file.patch', { source: 'project', path: 'index.html', oldText: '原稿', newText: '修订' }))
      .toMatchObject({ kind: 'read', data: { status: 'applied' } })
    expect((await reopen()).files['index.html']).toBe(source.replace('原稿', '修订'))
  })
})
