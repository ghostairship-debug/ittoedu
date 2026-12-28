// @vitest-environment node
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const to = 'notice.txt'
const create = { name: 'produce', input: { action: 'create', to } }
const repair = { name: 'produce', input: { action: 'repair', to } }
const truncated = { content: '不完整', finishReason: 'length' as const }

it('keeps an incomplete manuscript outstanding after a final chat response', async () => {
  const f = await creationWorkspace(n => n === 1 ? create : n === 2 ? truncated : '未能写入。')
  const end = await f.send('制作 notice.txt。')
  expect(end.tools[0]).toMatchObject({ call: { name: 'produce' }, result: { code: 'production-incomplete' } })
  expect(await readdir(f.workspaceRoot)).not.toContain(to)
  expect(end.status).toBe('partial')
  expect(end.remainingGoal?.join(' ')).toContain(to)
})

it('clears the failed handoff on a later confirmed save of that target', async () => {
  const f = await creationWorkspace(n => n === 1 || n === 3 ? create : n === 2 ? truncated : n === 4 ? '今天开放' : '已交付。')
  const end = await f.send('制作 notice.txt。')
  expect(await readFile(join(f.workspaceRoot, to), 'utf8')).toBe('今天开放')
  expect(end.status).toBe('completed')
  expect(end.remainingGoal).toBeUndefined()
})

it.each(['invalid manuscript', 'rejected patch'])('does not count an earlier saved draft as a successful repair (%s)', async mode => {
  const f = await creationWorkspace(n => {
    if (n === 1) return repair
    if (n === 2) return JSON.stringify([{ old: '昨天', text: '今天' }])
    if (n === 3) return repair
    if (n === 4) return mode === 'invalid manuscript' ? 'invalid' : JSON.stringify([{ old: '下午', text: '傍晚' }])
    return '第二处未完成。'
  })
  const file = join(f.workspaceRoot, to)
  await writeFile(file, '昨天开放')
  const end = await f.send('修正 notice.txt 的日期和时段。')
  expect(await readFile(file, 'utf8')).toBe('今天开放')
  expect(end.tools.at(-1)?.result?.kind).toBe('error')
  expect(end.status).toBe('partial')
  expect(end.remainingGoal?.join(' ')).toContain(to)
})
