// @vitest-environment node
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { lastSourceEdit, sameVersionContext } from '../../src/main/workbench/execution/productionWorkflow'

const file = 'index.html'
const page = '<!doctype html><title>站牌</title><section id="other">昨天</section>' + ' '.repeat(28000)
  + '<script>function fee(){return 22}</script>'
const job = { name: 'produce', input: { action: 'edit', to: file } }
const change = JSON.stringify([{ old: 'return 22', text: 'return 23' }])

it.each([0, 1, 2])('keeps an automatic single-page quote independent of source delivery (pages: %i)', async count => {
  const f = await creationWorkspace(n => n === 1 ? job : n === 2 && count > 1 ? { name: 'read', input: {} }
    : n === (count > 1 ? 3 : 2) ? change : '已修改。', undefined, true, undefined, true)
  const target = join(f.workspaceRoot, file)
  await writeFile(target, page)
  const { documentId, epoch, revision } = await f.host.open(target)
  const run = await f.send('费用改成 23。', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }],
    htmlReferences: count ? [{ page: { index: 0, count, title: '站牌', text: '候车大厅' } }] : undefined }])
  expect(run.status).toBe('completed')
  const input = JSON.stringify(f.requests[1].messages)
  expect(input.includes('候车大厅')).toBe(count > 0)
  expect(input.includes('return 22')).toBe(count < 2)
  expect(await readFile(target, 'utf8')).toBe(page.replace('22', '23'))
})

it('can read beyond an unrelated reference and patch the authorized document', async () => {
  const f = await creationWorkspace(n => n === 1 ? job : n === 2 ? { name: 'read', input: { from: file } }
    : n === 3 ? change : '已修改。', undefined, true, undefined, true)
  const target = join(f.workspaceRoot, file)
  await writeFile(target, page)
  const { documentId, epoch, revision } = await f.host.open(target)
  const run = await f.send('计费改成 23，保留标题。', [], [{ documentId, epoch, revision,
    writable: [{ kind: 'document' }], htmlReferences: [{ element: { label: '引用的页眉', location: '#other' } }] }])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(f.requests[1].tools?.map(t => t.name)).toEqual(['read'])
  const input = JSON.stringify(f.requests[1].messages)
  expect(input).toContain('引用的页眉')
  expect(input).not.toContain('return 22')
  expect(JSON.stringify(f.requests[2].messages)).toContain('return 22')
  expect(await readFile(target,'utf8')).toBe(page.replace('22','23'))
})

it('lets the main session pass a location after reading without forwarding its tool history', async () => {
  const range = [page.indexOf('function'), page.indexOf('</script>')]
  const issue = '计费函数在 [' + range.join(',') + ')'
  const f = await creationWorkspace(n => n === 1 ? { name: 'read', input: { from: file, find: ['fee'] } }
    : n === 2 ? { name: 'produce', input: { ...job.input, issue } }
    : n === 3 ? { name: 'read', input: { range } } : n === 4 ? change : '已修改。', undefined, true, undefined, true)
  const target = join(f.workspaceRoot, file)
  await writeFile(target, page)
  const { documentId, epoch, revision } = await f.host.open(target)
  const run = await f.send('计费改成 23，保留标题。', [], [{ documentId, epoch, revision,
    writable: [{ kind: 'document' }], htmlReferences: [{ element: { label: '引用的页眉', location: '#other' } }] }])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(JSON.stringify(f.requests[1].messages)).toContain('return 22')
  const author = f.requests[2]
  expect(author.tools?.map(t => t.name)).toEqual(['read'])
  const input = JSON.stringify(author.messages)
  expect(input.split(issue)).toHaveLength(2)
  expect(input).not.toContain('return 22')
  expect(JSON.stringify(f.requests[3].messages)).toContain('return 22')
  expect(await readFile(target, 'utf8')).toBe(page.replace('22', '23'))
})

it('only reuses the location of a persisted edit at the same path and version', async () => {
  const f = await creationWorkspace(n => n === 1 ? job : n === 2 ? change : '已修改。', undefined, true)
  const target = join(f.workspaceRoot, file)
  await writeFile(target, page)
  const run = await f.send('把费用从22改成23。')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(f.requests).toHaveLength(3)
  expect(f.requests[1].tools?.map(t => t.name)).toEqual(['read'])
  expect(JSON.stringify(f.requests[1].messages)).toContain('return 22')
  const receipt = lastSourceEdit(run)!
  const current = await readFile(target, 'utf8')
  expect(sameVersionContext(target, receipt.version, current, receipt)).toContain('return 23')
  expect(sameVersionContext(target, 'changed', current, receipt)).toBe('')
  expect(sameVersionContext(target + '.other', receipt.version, current, receipt)).toBe('')
  expect(sameVersionContext(target, receipt.version, current + 'return 23', receipt)).toBe('')
})
