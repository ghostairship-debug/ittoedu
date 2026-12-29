// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { prepareDirectHtml } from '../../src/main/workbench/execution/directHtml'
import { slicePageFault } from '../../src/main/workbench/execution/pageFaultSlicer'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No screenshot requested') },
}

it('includes all 6 direct patch edits in the workflow receipt without dropping #5 and #6', async () => {
  const initial = '<!doctype html><meta charset="utf-8"><body>'
    + [1, 2, 3, 4, 5, 6].map(n => `<p id="p${n}">OLD_${n}</p>`).join('\n')
    + '</body>'
  const { host, send, workspaceRoot, requests } = await creationWorkspace(turn => turn === 1
    ? {
      name: 'write',
      input: {
        body: [1, 2, 3, 4, 5, 6].map(n => ({ old: `OLD_${n}`, text: `NEW_VALUE_${n}` })),
        finish: true,
      },
    }
    : '六处修改已全部完成。', undefined, true, preview, true)
  const file = join(workspaceRoot, 'index.html')
  await writeFile(file, initial)
  const { documentId, epoch, revision } = await host.open(file)
  const run = await send('一次修改六处。', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(run.status).toBe('completed')
  expect(requests).toHaveLength(2)
  const receipt = requests[1].messages.map(m => m.content).join('\n')
  expect(receipt).toContain('局改 6 处。')
  expect(receipt).toContain('已应用的替换内容节选')
  for (const n of [1, 2, 3, 4, 5, 6]) {
    expect(receipt).toContain(`NEW_VALUE_${n}`)
  }
  expect(receipt).not.toContain('另省略')
})

it('reports structural locations for produce edits without leaking raw worker text', async () => {
  const initial = '<!doctype html><meta charset="utf-8"><body><p>A 1</p><p>B 2</p></body>'
  const { send, workspaceRoot, requests } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { action: 'edit', to: 'index.html' } }
    if (turn === 2) return JSON.stringify([
      { old: 'A 1', text: 'WORKER_SECRET_ONE' },
      { old: 'B 2', text: 'WORKER_SECRET_TWO' },
    ])
    return '已委托修改完成。'
  }, undefined, true, preview)
  const file = join(workspaceRoot, 'index.html')
  await writeFile(file, initial)
  const run = await send('委托修改两处。')
  expect(run.status).toBe('completed')
  expect(await readFile(file, 'utf8')).toContain('WORKER_SECRET_TWO')
  const receipt = requests[2].messages.map(m => m.content).join('\n')
  expect(receipt).toContain('已修改位置')
  expect(receipt).toContain('index.html')
  expect(receipt).toContain('2 处')
  expect(receipt).not.toContain('WORKER_SECRET_ONE')
  expect(receipt).not.toContain('WORKER_SECRET_TWO')
})

it('surfaces script-parse errors in prepareDirectHtml without blocking valid or broken drafts', async () => {
  const valid = await prepareDirectHtml('<!doctype html><script>const x = 1 + 2;</script>', [], undefined)
  expect(valid.syntaxErrors).toBeUndefined()
  const broken = await prepareDirectHtml('<!doctype html><script>function oops( { return 1</script>', [], undefined)
  expect(broken.syntaxErrors?.length).toBeGreaterThan(0)
  expect(broken.source).toContain('function oops(')
})

it('surfaces syntax errors in the saved HTML workflow receipt without blocking save, and stays quiet on valid files', async () => {
  const validHtml = '<!doctype html><meta charset="utf-8"><script>const ok = 1;</script><p>hi</p>'
  const okRun = await creationWorkspace(turn => turn === 1
    ? { name: 'write', input: { to: 'good.html', body: validHtml, finish: true } }
    : '已保存。', undefined, true, preview, true)
  const okRes = await okRun.send('创建 good.html')
  expect(okRes.status).toBe('completed')
  expect(okRun.requests[1].messages.map(m => m.content).join('\n')).not.toContain('脚本语法错误')

  const badHtml = '<!doctype html><meta charset="utf-8"><script>const bad = (;</script><p>hi</p>'
  const badRun = await creationWorkspace(turn => turn === 1
    ? { name: 'write', input: { to: 'bad.html', body: badHtml, finish: true } }
    : '已保存，检测到语法错误。', undefined, true, preview, true)
  const badRes = await badRun.send('创建 bad.html')
  expect(badRes.status).toBe('completed')
  expect(badRun.requests).toHaveLength(2) // zero extra model calls
  expect(await readFile(join(badRun.workspaceRoot, 'bad.html'), 'utf8')).toBe(badHtml)
  expect(badRun.requests[1].messages.map(m => m.content).join('\n')).toContain('脚本语法错误（仅供定位，已保留原件）')
})

it('slices a bounded line-context Candidate with valid UTF-16 offsets on SyntaxError', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `const line_${i + 1} = ${i + 1};`)
  lines[21] = 'const broken = (;'
  const source = `<!doctype html><body><script>\n${lines.join('\n')}\n</script></body>`
  const errorLine = 23 // 1-based line inside source where broken script sits
  const identity = { documentId: 'doc-syntax', epoch: 'e1', revision: 1 }
  const slice = slicePageFault({
    page: { path: 'index.html', identity },
    source,
    observations: [{
      kind: 'read',
      data: {
        identity, readyState: 'complete', currentUrl: 'file:///index.html',
        errors: [{ level: 'error', message: "Uncaught SyntaxError: Unexpected token ';'", sourceLine: errorLine, source: 'file:///index.html' }],
      },
    }],
  })
  const syntaxCandidate = slice.scripts.find(c => c.runtime === 'syntax')
  expect(syntaxCandidate).toBeDefined()
  expect(syntaxCandidate!.basis).toBe('syntax-error-context')
  expect(syntaxCandidate!.startLine).toBeLessThanOrEqual(errorLine)
  expect(syntaxCandidate!.endLine).toBeGreaterThanOrEqual(errorLine)
  expect(syntaxCandidate!.text).toBe(source.slice(syntaxCandidate!.startOffset, syntaxCandidate!.endOffset))
  expect(syntaxCandidate!.text).toContain('const broken = (;')
})
